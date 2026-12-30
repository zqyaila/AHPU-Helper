/**
 * 抢课任务运行器（纯逻辑，不直接碰网络/界面）。
 *
 * 移植自浏览器扩展「许明思选课助手」的核心行为：
 *   - 多目标（同一教师多个教学班 / 备选班）按优先级轮流尝试，遇到规则限制的班暂停并继续备选；
 *   - 定时开抢：提前预热会话，到点前 ~preStartMs 开始发请求；等待期间每 2 分钟保活；
 *   - 满员继续捡漏（可关）；同一课程其他班已选时自动停止（可关）；
 *   - 提示分类：成功/已选过/未开放/已满/规则限制/限流降速/会话失效重新初始化/网络异常回查；
 *   - 结果以已选列表回查为准，定期回查（25s）防止「提示失败但实际已选上」；
 *   - 限流指数退避（最长 12s），间隔加随机抖动避免整点齐发。
 */
import { classifyGrabMessage, findSelectedMatch, type GrabSelection, type GrabTarget } from './elect'

export interface GrabLog {
  at: number
  level: 'info' | 'warn' | 'success' | 'error'
  msg: string
}

export interface GrabTick {
  phase: 'waiting' | 'preheat' | 'running' | 'verifying'
  attempts: number
  serverNow: number
  remainMs: number
  target?: string
  paused: Record<number, string>
}

export type GrabStatus = 'success' | 'stopped' | 'auth_error' | 'all_paused' | 'already_other_class' | 'deadline' | 'error'

export interface GrabFinish {
  status: GrabStatus
  title: string
  detail: string
  attempts: number
  target?: GrabTarget
}

export interface GrabRunConfig {
  profileId: string
  profileName?: string
  targets: GrabTarget[]
  /** 每次请求间隔（毫秒，最小 120） */
  intervalMs: number
  retryFull: boolean
  stopOnOtherClassSameCourse: boolean
  scheduled: boolean
  /** 开抢时间戳（毫秒）；scheduled 且 >0 时生效 */
  startAtMs: number
  /** 截止时间戳（毫秒）；0 表示不自动截止 */
  deadlineAtMs: number
  /** 提前多少毫秒开始发第一个请求（默认 800） */
  preStartMs: number
  /** 提前多少毫秒预热会话（默认 45000） */
  preHeatMs: number
}

export interface GrabDeps {
  /** 服务器校准后的当前时间（毫秒） */
  now(): number
  /** 初始化/重新初始化选课会话（defaultPage） */
  init(profileId: string): Promise<void>
  /** 提交一次选课请求；返回教务提示文本 */
  electOne(target: GrabTarget, profileId: string): Promise<{ message: string }>
  /** 回查已选课程列表 */
  verify(profileId: string): Promise<GrabSelection>
  /** 保活（查询人数等轻量请求） */
  keepalive(profileId: string): Promise<void>
  emit(ev: { type: 'log'; log: GrabLog } | { type: 'tick'; tick: GrabTick } | { type: 'finish'; finish: GrabFinish }): void
}

const MAX_BACKOFF_MS = 12000

interface VerifyOutcome {
  sel?: GrabSelection
  match?: ReturnType<typeof findSelectedMatch> | null
  error?: any
}

export class GrabRunner {
  running = false
  private stopRequested = false
  private attempts = 0
  private deps!: GrabDeps
  private cfg!: GrabRunConfig
  private active: GrabTarget[] = []
  private paused: Record<number, string> = {}
  private lastDefaultPageAt = 0
  private lastVerifyAt = 0
  private verifyPromise: Promise<VerifyOutcome> | null = null
  private wake: (() => void) | null = null
  private stopReason = ''

  private log(level: GrabLog['level'], msg: string) {
    this.deps?.emit({ type: 'log', log: { at: this.deps.now(), level, msg } })
  }

  private tick(phase: GrabTick['phase'], target?: GrabTarget, remainMs = 0) {
    this.deps.emit({
      type: 'tick',
      tick: { phase, attempts: this.attempts, serverNow: this.deps.now(), remainMs, target: target?.name, paused: { ...this.paused } }
    })
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0 || this.stopRequested) return Promise.resolve()
    return new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        if (this.wake === finish) this.wake = null
        resolve()
      }
      this.wake = finish
      setTimeout(finish, ms)
    })
  }

  stop(reason = '手动停止') {
    if (!this.running) return
    this.stopReason = reason
    this.stopRequested = true
    this.wake?.()
  }

  private finish(status: GrabStatus, title: string, detail: string, target?: GrabTarget) {
    if (!this.running) return
    this.running = false
    this.stopRequested = true
    this.wake?.()
    const finish: GrabFinish = { status, title, detail, attempts: this.attempts, target }
    this.deps.emit({ type: 'finish', finish })
  }

  private verifyNow(reason: string): Promise<VerifyOutcome> {
    if (this.verifyPromise) return this.verifyPromise
    const job: Promise<VerifyOutcome> = this.deps
      .verify(this.cfg.profileId)
      .then((s): VerifyOutcome => {
        this.lastVerifyAt = this.deps.now()
        return { sel: s, match: findSelectedMatch(this.active, s) ?? undefined }
      })
      .catch((e): VerifyOutcome => {
        this.log('warn', `回查已选列表失败（${reason}）：${e?.message || e}`)
        return { error: e }
      })
      .finally(() => {
        if (this.verifyPromise === job) this.verifyPromise = null
      })
    this.verifyPromise = job
    return job
  }

  async start(cfg: GrabRunConfig, deps: GrabDeps): Promise<void> {
    if (this.running) throw new Error('任务已在运行中')
    this.running = true
    this.stopRequested = false
    this.stopReason = ''
    this.attempts = 0
    this.cfg = cfg
    this.deps = deps
    this.paused = {}
    this.lastDefaultPageAt = deps.now()
    this.lastVerifyAt = 0
    this.active = cfg.targets.filter((t) => t && Number(t.id) > 0)

    try {
      if (!this.active.length) throw new Error('请先勾选/添加至少一个目标教学班')

      this.log('info', `正在初始化选课会话（轮次 ${cfg.profileName || cfg.profileId}）…`)
      try {
        await deps.init(cfg.profileId)
      } catch (e: any) {
        if (classifyGrabMessage(String(e?.message || e)) === 'auth') {
          this.finish('auth_error', '登录已失效', '教务会话已过期，请重新登录教务后再启动。')
          return
        }
        throw e
      }
      if (this.stopRequested) return
      this.lastDefaultPageAt = deps.now()

      // 启动前先回查：目标已在已选里 / 同课程其他班已选
      this.tick('verifying')
      const v0 = await this.verifyNow('启动前检查')
      if (this.stopRequested) return
      if (v0.match?.kind === 'target') {
        this.finish('success', '目标课程已在已选列表中', `${v0.match.target.name}（${v0.match.target.no}）无需重复抢。`, v0.match.target)
        return
      }
      if (v0.match?.kind === 'other' && cfg.stopOnOtherClassSameCourse) {
        this.finish(
          'already_other_class',
          '已选过同课程的其他班，已停止',
          `${v0.match.target.name}（课程代码 ${v0.match.target.code}）已在已选列表中，系统不允许重复选同课程；如需更换请先退掉原班。`,
          v0.match.target
        )
        return
      }

      // 定时等待 + 预热 + 保活
      if (cfg.scheduled && cfg.startAtMs > 0) {
        const preHeatMs = cfg.preHeatMs ?? 45000
        const preStartMs = cfg.preStartMs ?? 800
        const preHeatAt = cfg.startAtMs - preHeatMs
        const goAt = Math.max(deps.now(), cfg.startAtMs - preStartMs)
        let lastKeepalive = deps.now()
        let didPreHeat = false
        while (!this.stopRequested && deps.now() < goAt) {
          const nowSrv = deps.now()
          if (!didPreHeat && nowSrv >= preHeatAt) {
            didPreHeat = true
            this.log('info', '到达预热时间点，刷新选课会话状态…')
            try {
              await deps.init(cfg.profileId)
              this.lastDefaultPageAt = deps.now()
              this.log('success', '会话预热完成，等待到点自动开抢。')
            } catch (e: any) {
              if (classifyGrabMessage(String(e?.message || e)) === 'auth') {
                this.finish('auth_error', '登录已失效', '请重新登录教务后再启动。')
                return
              }
              this.log('warn', `预热请求异常：${e?.message || e}（将继续尝试开抢）`)
            }
          }
          if (nowSrv - lastKeepalive > 120000 && nowSrv < goAt - 5000) {
            lastKeepalive = nowSrv
            try {
              await deps.keepalive(cfg.profileId)
            } catch {
              /* 保活失败不影响 */
            }
          }
          const remain = goAt - deps.now()
          this.tick(didPreHeat ? 'preheat' : 'waiting', undefined, Math.max(0, cfg.startAtMs - nowSrv))
          const step = remain > 5000 ? 1000 : remain > 500 ? 50 : 20
          await this.sleep(Math.min(step, Math.max(5, remain)))
        }
        if (this.stopRequested) {
          this.finish('stopped', '已停止抢课', '')
          return
        }
      }

      const intervalMs = Math.max(120, Number(cfg.intervalMs) || 300)
      this.log('success', `${cfg.scheduled ? '定时时间到，' : ''}开始提交选课请求！按优先级：${this.active.map((t, i) => `${i + 1}.${t.no || t.id}`).join('、')}`)

      let cursor = 0
      let backoffLevel = 0
      let consecutiveErrors = 0
      let lastAmbiguousVerify = 0
      const deadline = cfg.deadlineAtMs || 0

      while (!this.stopRequested && (!deadline || deps.now() <= deadline)) {
        const available = this.active.filter((t) => !this.paused[t.id])
        if (!available.length) {
          this.finish('all_paused', '所有目标班均因规则限制暂停', '查看日志中的具体原因（如时间冲突、授课对象限制等），调整目标后重新启动。')
          return
        }
        const target = available[cursor % available.length]
        cursor = (cursor + 1) % Math.max(1, available.length)
        this.attempts++
        this.tick('running', target)

        let kind: ReturnType<typeof classifyGrabMessage> | 'network' = 'retry'
        let outcomeMsg = ''
        try {
          const r = await deps.electOne(target, cfg.profileId)
          outcomeMsg = r.message || ''
          kind = classifyGrabMessage(outcomeMsg)
        } catch (e: any) {
          outcomeMsg = String(e?.message || e || '请求失败')
          kind = /连不上|超时|网络|timeout|abort/i.test(outcomeMsg) ? 'network' : classifyGrabMessage(outcomeMsg)
          if (kind === 'retry' || kind === 'unknown') kind = 'network'
        }
        if (this.stopRequested) break

        const nowMs = deps.now()
        if (kind === 'auth') {
          this.finish('auth_error', '登录状态已失效', '教务系统会话已过期，请重新登录教务后再试。')
          return
        } else if (kind === 'success' || kind === 'already') {
          consecutiveErrors = 0
          backoffLevel = 0
          this.log('info', `服务器响应 [${target.no || target.id}]：${outcomeMsg || kind} → 正在回查已选列表确认…`)
          this.tick('verifying', target)
          const v = await this.verifyNow('结果确认')
          if (this.stopRequested && !v.match) break
          if (v.match?.kind === 'target') {
            this.finish('success', '抢到啦！已确认选课成功', `${v.match.target.name}（${v.match.target.no}，${v.match.target.teacher}）已出现在已选课程列表中。`, v.match.target)
            return
          }
          if (v.match?.kind === 'other' && cfg.stopOnOtherClassSameCourse) {
            this.finish('already_other_class', '已选过该课程，自动停止', `已选列表中已有课程代码 ${v.match.target.code} 的课程。`, v.match.target)
            return
          }
          if (kind === 'already') {
            this.paused[target.id] = '服务器提示已选过，但已选列表暂未查到该班'
            this.log('warn', '提示已选过，但回查未匹配到该教学班，已暂停该班（可稍后手动刷新核对）。')
          } else {
            this.log('warn', '响应疑似成功但回查暂未查到，继续尝试：' + (target.no || target.id))
            await this.sleep(400)
          }
        } else if (kind === 'not_open') {
          consecutiveErrors = 0
          if (this.attempts === 1 || this.attempts % 20 === 0) {
            this.log('info', `#${this.attempts} [${target.no || target.id}] ${outcomeMsg || '当前选课不开放'}`)
          }
        } else if (kind === 'full') {
          consecutiveErrors = 0
          backoffLevel = 0
          if (this.attempts === 1 || this.attempts % 25 === 0) {
            this.log('info', `#${this.attempts} [${target.no || target.id}] ${outcomeMsg || '人数已满'}`)
          }
          if (cfg.retryFull === false) {
            this.paused[target.id] = '人数已满且关闭了满员重试'
            this.log('warn', `[${target.no || target.id}] 人数已满，已按设置暂停该班`)
          }
        } else if (kind === 'ratelimit') {
          consecutiveErrors++
          backoffLevel = Math.min(backoffLevel + 1, 6)
          const cool = Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, Math.min(backoffLevel - 1, 4)))
          this.log('warn', `#${this.attempts} 触发限流/繁忙（${outcomeMsg}），降速冷却 ${(cool / 1000).toFixed(1)} 秒`)
          await this.sleep(cool)
        } else if (kind === 'state_invalid') {
          consecutiveErrors++
          if (nowMs - this.lastDefaultPageAt > 15000) {
            this.lastDefaultPageAt = nowMs
            this.log('warn', '选课会话状态异常，正在重新初始化…')
            try {
              await deps.init(cfg.profileId)
            } catch (e: any) {
              if (classifyGrabMessage(String(e?.message || e)) === 'auth') {
                this.finish('auth_error', '登录状态已失效', '请重新登录教务后再试。')
                return
              }
              this.log('warn', `重新初始化失败：${e?.message || e}`)
            }
          } else {
            await this.sleep(1000)
          }
        } else if (kind === 'rule_blocked') {
          consecutiveErrors = 0
          this.paused[target.id] = outcomeMsg || '不符合选课规则'
          this.log('warn', `教学班 ${target.no || target.id} 遇到规则限制，暂停该班并尝试其它备选：${outcomeMsg}`)
        } else if (kind === 'network') {
          consecutiveErrors++
          this.log('warn', `#${this.attempts} ${outcomeMsg}`)
          if (nowMs - lastAmbiguousVerify > 5000) {
            lastAmbiguousVerify = nowMs
            this.tick('verifying', target)
            const vt = await this.verifyNow('异常后确认')
            if (vt.match?.kind === 'target') {
              this.finish('success', '抢到啦！异常请求已在服务端生效', `${vt.match.target.name}（${vt.match.target.no}）已确认在已选列表中。`, vt.match.target)
              return
            }
          }
          await this.sleep(Math.min(4000, 500 * Math.min(consecutiveErrors, 8)))
        } else {
          consecutiveErrors++
          if (this.attempts % 5 === 1) {
            this.log('info', `#${this.attempts} [${target.no || target.id}] ${outcomeMsg.slice(0, 140)}`)
          }
          if (nowMs - lastAmbiguousVerify > 30000) {
            lastAmbiguousVerify = nowMs
            this.tick('verifying', target)
            const vu = await this.verifyNow('定期确认')
            if (vu.match?.kind === 'target') {
              this.finish('success', '抢到啦！已确认选课成功', `${vu.match.target.name}（${vu.match.target.no}）已确认在已选列表中。`, vu.match.target)
              return
            }
          }
        }

        // 定时回查（25 秒）：防止提示失败但实际已选上
        if (!this.stopRequested && nowMs - this.lastVerifyAt > 25000) {
          this.lastVerifyAt = nowMs
          this.tick('verifying', target)
          const vp = await this.verifyNow('定时回查')
          if (vp.match?.kind === 'target') {
            this.finish('success', '抢到啦！定期回查确认成功', `${vp.match.target.name}（${vp.match.target.no}）已在已选列表中。`, vp.match.target)
            return
          }
        }

        const jitter = 0.85 + Math.random() * 0.3
        await this.sleep(intervalMs * jitter)
      }

      if (this.stopRequested) {
        this.finish('stopped', '已停止抢课', `共尝试 ${this.attempts} 次。${this.stopReason && this.stopReason !== '手动停止' ? '原因：' + this.stopReason : ''}`)
      } else if (deadline && deps.now() > deadline) {
        this.finish('deadline', '已到达截止时间，自动停止', `共尝试 ${this.attempts} 次。`)
      } else {
        this.finish('stopped', '已停止抢课', `共尝试 ${this.attempts} 次。`)
      }
    } catch (err: any) {
      if (this.stopRequested) {
        this.finish('stopped', '已停止抢课', `共尝试 ${this.attempts} 次。`)
      } else {
        this.finish('error', '任务异常终止', err?.message || String(err))
      }
    } finally {
      this.running = false
    }
  }
}
