/**
 * 自动报名 —— 支持多账号同时抢。
 *
 * 两条路并行，谁先到点谁执行，靠 store 里的 result 去重：
 *   1. App 前台：自适应定时器轮询
 *        - 开抢后前 60 秒：每 300ms 提交一次
 *        - 之后：每 1 秒一次
 *        - 直到成功、名额满、明确失败，或整个 5 分钟窗口结束
 *   2. App 后台/未打开：原生 AlarmManager 精确闹钟唤醒 Receiver，由原生发同一个请求
 *        （原生侧是同样的节奏：一轮密集爆发 + 链式补发，详见 AutoEnrolReceiver）
 *
 * 多账号：收藏按账号分别存（favorite.uid），前台轮询会把所有账号的收藏都过一遍，
 * 每条都用「收藏它的人」自己的 cookie 发请求，互不串号；原生任务以 uid+acid 为键，
 * 同一个活动两个人都在抢也不会互相覆盖。替别人发请求时如果会话失效，
 * 不做静默重登（CAS 里那个会话是当前账号的），直接标成"该账号登录已失效"，
 * 提醒用户切过去点「刷新登录」。
 *
 * 关于失败：学校服务器在开抢瞬间经常回「服务器繁忙」「系统异常」，这些都必须重试，
 * 不能当成最终失败。只有「名额已满」「报名已结束」「参数不正确」这类才停。
 * 所以结果分了四种 kind（enrol / retry / fatal / warm），界面据此显示"正在重试"还是"失败"。
 *
 * 关于掉登录：学校会话是空闲超时制，收藏后放一夜再抢必然失效。
 * 定时静默重登已被移除（频繁换票会被认证中心风控、还会和多设备互踢），
 * 改成开抢前由原生只读探活 + 用户在收藏页手动「刷新登录」。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { enrol } from '@/api'
import { SessionExpiredError } from '@/api/client'
import { accountOf, accountState, currentUid } from '@/store/account'
import { coEnrol, coEnrolActivity } from '@/store/coEnrol'
import { autoEnrolFavorites, enrolStartOf, getFavorite, setResult, type Favorite } from '@/store/favorite'

const AutoEnrol = registerPlugin<any>('AutoEnrol')

export const NATIVE = Capacitor.isNativePlatform()

/** 开抢后多久内还值得尝试。超过这个窗口说明早开始了，再抢也没名额 */
const WINDOW_MS = 5 * 60 * 1000
/** 开抢后的密集阶段：这 60 秒里每 300ms 打一次 */
const FAST_PHASE_MS = 60_000
const FAST_MS = 300
/** 密集阶段之后：每秒一次，直到成功或满员 */
const SLOW_MS = 1_000
/** 平时多久扫一次 */
const IDLE_MS = 10_000
/** 距开抢不到 60 秒时也要提到每秒一次，别错过开抢那一刻 */
const NEAR_WINDOW_MS = 60_000
/**
 * 单次报名的超时。
 * 服务器卡住时请求可能挂二三十秒，不放超时会把轮询堵在 inFlight 上，
 * 看起来就是"卡了一下就再也没动静"。
 */
const REQ_TIMEOUT_MS = 8_000

/**
 * 开抢前的探活点。原生只做一次「会话还有效吗」的查询，不换会话，
 * 失效就提醒用户手动登录；真正换会话留给用户点「刷新登录」。
 */
const PREWARM_LEAD_MS = 60 * 60 * 1000
/** 开抢前 3 分钟再探一次底 */
const PREFLIGHT_LEAD_MS = 3 * 60 * 1000

/** 可重试：服务器繁忙、超时、网关错误，都是"等会儿再来" */
const RETRY_MSG =
  /繁忙|忙碌|busy|服务器|系统(?:异常|错误|忙|升级)|稍后|稍候|请(?:重|再)试|重试|超时|网络|timeout|too\s*many|bad\s*gateway/i
/** 终结失败：再试也没用 */
const FATAL_MSG =
  /名额|已满|人数|报名(?:已|已经)?结束|活动(?:已)?结束|已过|不在.*(?:时间|范围)|无权限|不符合|不可报名|已达上限|不存在|参数/
/** 服务端说"你已经在名单里了"——这就是成功 */
const DONE_MSG = /已报名|重复报名|已报过|已在名单/

let timer: ReturnType<typeof setTimeout> | null = null
let running = false
/** 正在进行中的报名，键是 uid@acid：同一个活动不同账号要各打各的 */
const inFlight = new Set<string>()
/** 每次尝试的序号：请求超时后原来那次才返回时，不能让它覆盖新结果 */
const seq = new Map<string, number>()

function jobKey(f: { uid: string; acid: string }): string {
  return `${f.uid}@${f.acid}`
}

/** 显示用的账号称呼 */
function whoOf(uid: string): string {
  const acc = accountOf(uid)
  return acc?.name || acc?.xh || '该账号'
}

type Verdict = 'ok' | 'retry' | 'fatal'

/**
 * 服务端返回到底算哪一种。
 *
 * 默认走 retry：学校接口错误码没统一，未知错误多半是临时故障，
 * 而重试有 5 分钟上限兜着，代价可控。反过来把"服务器繁忙"当最终失败，
 * 才是真正会让人错过报名的错。
 */
function classify(msg: string, code?: number): Verdict {
  const m = (msg || '').trim()
  if (DONE_MSG.test(m)) return 'ok'
  if (FATAL_MSG.test(m)) return 'fatal'
  if (code != null) {
    if (code === 400 || code === 403 || code === 404) return 'fatal'
    if (code >= 500 || code === 408 || code === 429) return 'retry'
  }
  if (RETRY_MSG.test(m)) return 'retry'
  return 'retry'
}

class EnrolTimeout extends Error {
  constructor() {
    super('请求超时')
    this.name = 'EnrolTimeout'
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: any
  const killer = new Promise<T>((_, rej) => {
    t = setTimeout(() => rej(new EnrolTimeout()), ms)
  })
  return Promise.race([p, killer]).finally(() => clearTimeout(t))
}

/**
 * 是否还该为这次开抢尝试报名。
 * 成功过、已判定终结失败、已经报过名、或超出窗口都跳过。
 * 注意 retry 类型的失败要继续（那正是"服务器繁忙"的情况）。
 */
function shouldTry(f: Favorite, start: number, now: number): boolean {
  if (!f.autoEnrol) return false
  if (now < start || now > start + WINDOW_MS) return false
  const r = f.result
  if (!r || r.kind === 'warm') return true
  if (r.at < start) return true // 上次结果是更早一轮的，这次仍要试
  if (r.ok) return false
  if (r.kind === 'fatal') return false
  if (r.kind === 'enrol' && /已报名|重复报名/.test(r.msg)) return false
  // retry 或旧的失败记录：继续
  return true
}

/**
 * 距下一次"需要动手"还有多久。
 * 只盯最近的一个动作，所以不会因为收藏了一堆远期活动而空转。
 */
function nextDelay(now: number): number {
  let delay = IDLE_MS
  for (const f of autoEnrolFavorites()) {
    const start = enrolStartOf(f)
    if (start === null) continue
    if (now >= start && now <= start + WINDOW_MS) {
      if (!shouldTry(f, start, now)) continue
      // 开抢后 1 分钟内 300ms 一次，之后放慢到 1 秒
      const gap = now - start < FAST_PHASE_MS ? FAST_MS : SLOW_MS
      delay = Math.min(delay, gap)
      continue
    }
    if (start > now && start - now <= NEAR_WINDOW_MS) {
      delay = Math.min(delay, SLOW_MS)
    }
  }
  return delay
}

/* ---------------- 共同报名联动 ---------------- */

/** 同一个「谁 + 哪个活动」只扩散一次，避免每轮重试都发一遍 */
const spreadDone = new Set<string>()

/**
 * 自己抢上之后，顺手用其他人还没报的账号也报一遍。
 * 这是"搭把手"，失败不改变自己的结论，所以全程吞错。
 * 后台由原生广播接手时不会扩散（原生侧拿不到其他账号的 cookie）。
 */
async function spreadCoEnrol(f: Favorite) {
  if (!coEnrol.on) return
  const tk = `${f.uid}@${f.acid}`
  if (spreadDone.has(tk)) return
  const partners = accountState.accounts.filter(
    (a) => a.uid !== f.uid && !coEnrol.skip.includes(a.uid) && !!a.cookie
  )
  if (!partners.length) return
  spreadDone.add(tk)
  try {
    await coEnrolActivity(
      f.acid,
      partners.map((p) => p.uid)
    )
  } catch {
    /* 帮别人失败不该影响自己的结果 */
  }
}

async function tryEnrol(f: Favorite) {
  const key = jobKey(f)
  if (inFlight.has(key)) return

  const acc = accountOf(f.uid)
  if (!acc?.cookie) {
    setResult(
      f.acid,
      { at: Date.now(), ok: false, msg: `${whoOf(f.uid)}的登录信息不在了，需要重新登录`, kind: 'fatal' },
      f.uid
    )
    return
  }

  inFlight.add(key)
  const my = (seq.get(key) || 0) + 1
  seq.set(key, my)

  const start = enrolStartOf(f) || 0
  const prev = f.result
  const sameRound = prev && prev.kind !== 'warm' && prev.at >= start
  const attempts = (sameRound ? prev!.attempts ?? 0 : 0) + 1

  try {
    // 用收藏者的身份打：cookie 每轮重新取，刷新登录后立刻生效
    const r = await withTimeout(
      enrol(f.acid, [], { uid: acc.uid, cookie: acc.cookie }),
      REQ_TIMEOUT_MS
    )
    if (seq.get(key) !== my) return // 有更新的结果了，这次作废

    if (r.ok) {
      setResult(f.acid, { at: Date.now(), ok: true, msg: r.status, attempts, kind: 'enrol' }, f.uid)
      spreadCoEnrol(f)
      await cancelNativeSchedule(f.acid, f.uid)
      return
    }

    const verdict = classify(r.status, r.code)
    if (verdict === 'ok') {
      // 服务端说"已报名"，对用户来说就是报上了
      setResult(f.acid, { at: Date.now(), ok: true, msg: r.status, attempts, kind: 'enrol' }, f.uid)
      spreadCoEnrol(f)
      await cancelNativeSchedule(f.acid, f.uid)
      return
    }
    if (verdict === 'fatal') {
      setResult(
        f.acid,
        { at: Date.now(), ok: false, msg: r.status, attempts, kind: 'fatal' },
        f.uid
      )
      await cancelNativeSchedule(f.acid, f.uid)
      return
    }
    // 可重试：不写"失败"，否则界面会闪一下失败再变成成功
    setResult(
      f.acid,
      { at: Date.now(), ok: false, msg: `${r.status}，正在重试…`, attempts, kind: 'retry' },
      f.uid
    )
  } catch (e: any) {
    if (seq.get(key) !== my) return
    if (e instanceof SessionExpiredError) {
      // 当前账号的请求层已经试过一次静默重登；替别人发的请求不会重登
      const mine = f.uid === currentUid.value
      setResult(
        f.acid,
        {
          at: Date.now(),
          ok: false,
          msg: mine
            ? '登录已失效，需要手动登录后重报'
            : `${whoOf(f.uid)}登录已失效，切到该账号点「刷新登录」后才会继续抢`,
          attempts,
          kind: 'fatal'
        },
        f.uid
      )
      return
    }
    const msg = e?.name === 'EnrolTimeout' ? '请求超时' : e?.message || '网络异常'
    setResult(
      f.acid,
      { at: Date.now(), ok: false, msg: `${msg}，正在重试…`, attempts, kind: 'retry' },
      f.uid
    )
  } finally {
    inFlight.delete(key)
  }
}

async function tick() {
  const now = Date.now()
  const due = autoEnrolFavorites().filter((f) => {
    const s = enrolStartOf(f)
    return s !== null && shouldTry(f, s, now)
  })
  // 多个账号、多个活动同时开抢时并发提交，不要串行排队
  await Promise.all(due.map((f) => tryEnrol(f)))
}

function scheduleNext() {
  if (!running) return
  if (timer) clearTimeout(timer)
  timer = setTimeout(async () => {
    try {
      await tick()
    } catch {
      /* 单次异常不能停掉轮询 */
    } finally {
      scheduleNext()
    }
  }, nextDelay(Date.now()))
}

/** App 内启动轮询。重复调用无副作用 */
export function startAutoEnrolWatcher() {
  if (running) return
  running = true
  tick().finally(scheduleNext)
}

export function stopAutoEnrolWatcher() {
  running = false
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

/* ---------------- 原生后台闹钟 ---------------- */

/**
 * 排程失败的原因记在这里。
 * 以前这些分支是静默 return 的，界面上完全看不出"这个收藏根本没排上闹钟"，
 * 只能靠 adb 翻 SharedPreferences 猜。现在保活页会把它显示出来。
 */
const SCHED_ERR_KEY = 'erke.autoenrol.schedErr'

export interface ScheduleProblem {
  at: number
  acid: string
  name: string
  reason: string
}

function recordProblem(acid: string, name: string, reason: string) {
  try {
    localStorage.setItem(SCHED_ERR_KEY, JSON.stringify({ at: Date.now(), acid, name, reason }))
  } catch {
    /* 存不进去就算了，不能影响报名 */
  }
}

export function lastScheduleProblem(): ScheduleProblem | null {
  try {
    const raw = localStorage.getItem(SCHED_ERR_KEY)
    return raw ? (JSON.parse(raw) as ScheduleProblem) : null
  } catch {
    return null
  }
}

export function clearScheduleProblem() {
  try {
    localStorage.removeItem(SCHED_ERR_KEY)
  } catch {
    /* 忽略 */
  }
}

export interface NativeJob {
  acid: string
  uid: string
  name: string
  account: string
  at: number
  attempts: number
  bursts: number
  /** 开抢时间已过 5 分钟窗口，只剩空壳 */
  expired: boolean
  resultKind?: string
  resultMsg?: string
  resultAt?: number
}

/** 一条收藏的自检结论：为什么排上了、为什么没排上 */
export interface FavDiag {
  acid: string
  name: string
  uid: string
  account: string
  startAt: number | null
  scheduled: boolean
  ok: boolean
  reason: string
}

/**
 * 逐条回答「这个收藏为什么没有后台任务」。
 *
 * 只显示「0 个任务」是不够的——0 可能是没开自动报名、没报名时间、没存会话，
 * 每种修法都不一样。这里把收藏、账号、原生任务三方对着看，直接给出结论。
 */
export function diagnoseFavorites(
  jobs: NativeJob[],
  now = Date.now(),
  problem: ScheduleProblem | null = null
): FavDiag[] {
  const byKey = new Map(jobs.map((j) => [`${j.uid}@${j.acid}`, j]))
  return autoEnrolFavorites().map((f) => {
    const uid = String(f.uid || '')
    const acc = accountOf(uid)
    const start = enrolStartOf(f)
    const job = byKey.get(`${uid}@${f.acid}`)
    const base = {
      acid: String(f.acid),
      name: f.name || String(f.acid),
      uid,
      account: acc?.name || acc?.xh || uid,
      startAt: start
    }
    const no = (reason: string): FavDiag => ({ ...base, scheduled: false, ok: false, reason })
    const yes = (reason: string): FavDiag => ({ ...base, scheduled: true, ok: true, reason })

    if (!uid) return no('收藏缺 uid，定位不到账号')
    if (start === null) return no('没有报名开始时间（或格式解析不出来）')
    if (start + WINDOW_MS <= now) return no('报名时间已经过了 5 分钟窗口')
    if (!acc?.cookie) return no('这个账号没保存会话（cookie 为空）')
    if (!job) {
      const hit = problem && problem.acid === String(f.acid) ? `（上次失败：${problem.reason}）` : ''
      return no('条件都满足但没排上——重新关一次再开自动报名试试' + hit)
    }
    return yes(job.expired ? '已排（窗口已过）' : '已排，等待触发')
  })
}

/**
 * 补排：条件都满足、但原生那边没有任务的收藏，重新排一遍。
 *
 * 为什么需要：闹钟可能在几种情况下丢——登录太晚（开关自动报名时 cookie 还没落盘）、
 * 覆盖安装、被 ROM 清理、旧版本没排上。以前只能让用户自己"关一次再开一次"，
 * 现在 App 启动和回到前台时自动补。
 */
export async function repairSchedule(): Promise<number> {
  if (!NATIVE) return 0
  const r = await listNativeJobs()
  if (!r) return 0
  const now = Date.now()
  let fixed = 0
  for (const d of diagnoseFavorites(r.items, now)) {
    if (d.scheduled || !d.startAt || d.startAt + WINDOW_MS <= now) continue
    const f = getFavorite(d.acid, d.uid)
    if (!f?.autoEnrol) continue
    await scheduleNative(f)
    fixed++
  }
  return fixed
}

/** 读出原生那边排着的后台任务（保活页的自检用） */
export async function listNativeJobs(): Promise<{ items: NativeJob[]; exact: boolean } | null> {
  if (!NATIVE) return null
  try {
    const r = await AutoEnrol.list()
    return { items: (r?.items || []) as NativeJob[], exact: !!r?.exact }
  } catch {
    return null
  }
}

/**
 * 把一次开抢排进系统闹钟。没有报名时间或已过时间就取消。
 * f 必须带 uid —— 后台到点要用「收藏者本人」的 cookie 发请求。
 */
export async function scheduleNative(f: any) {
  if (!NATIVE) return
  const start = enrolStartOf(f)
  const uid = String(f.uid || '')
  if (!f.autoEnrol || start === null || start + WINDOW_MS <= Date.now()) {
    // 开了自动报名却解析不出开抢时间，是最难查的一种"没抢"：不排闹钟，也不提示
    if (f.autoEnrol && start === null) {
      recordProblem(String(f.acid || ''), f.name || '', '解析不出报名开始时间，排不了闹钟')
    }
    await cancelNativeSchedule(f.acid, uid)
    return
  }
  // NaN 能绕过上面的所有比较（NaN === null 是 false，NaN <= x 也是 false），
  // 一路传到原生就变成 "缺少参数：at"——报错里看不出真正原因
  if (!Number.isFinite(start)) {
    recordProblem(
      String(f.acid || ''),
      f.name || '',
      '报名时间不是有效时间（原值：' + String(f.enrolStart || '空') + '）'
    )
    return
  }

  const acc = accountOf(uid)
  const cookie = acc?.cookie || ''

  if (!uid || !cookie) {
    recordProblem(
      String(f.acid || ''),
      f.name || '',
      uid ? '这个账号没保存会话（cookie 为空），后台任务排不上' : '收藏项缺少 uid，无法定位账号'
    )
    return
  }

  const now = Date.now()
  // 开抢前 1 小时：后台探活。只查会话还能不能用，不换会话（换会话交给用户在收藏页手动点）
  const prewarmAt = start - PREWARM_LEAD_MS > now + 5000 ? start - PREWARM_LEAD_MS : 0
  // 开抢前 3 分钟：再探一次，过期就立刻通知用户救场
  const warmAt = start - PREFLIGHT_LEAD_MS > now + 5000 ? start - PREFLIGHT_LEAD_MS : 0

  try {
    await AutoEnrol.schedule({
      acid: f.acid,
      uid,
      at: start,
      warmAt,
      prewarmAt,
      cookie,
      name: f.name || '',
      // 通知里带上是谁的活动：两个账号同时在抢时不会看串
      account: acc?.name || acc?.xh || ''
    })
    clearScheduleProblem()
  } catch (e: any) {
    // 排闹钟失败不影响前台路径，但要把原因留下来，否则界面上完全看不出来
    const msg = String(e?.message || e)
    recordProblem(
      String(f.acid || ''),
      f.name || '',
      `原生排程失败：${msg}｜acid=${f.acid || '空'} at=${start} uid=${uid || '空'} cookie=${cookie.length}字`
    )
  }
}

export async function cancelNativeSchedule(acid: string, uid?: string) {
  if (!NATIVE) return
  try {
    await AutoEnrol.cancel({ acid, uid: uid || currentUid.value })
  } catch {
    /* 无闹钟可取消 */
  }
}

/**
 * 把后台执行结果合并回 store，并清掉已经处理过的闹钟记录。
 * App 启动、回到前台时都要调一次——否则后台报成功了，界面还显示"等待报名"。
 * 预热/续期的结果只用来提示用户，不进报名状态判断。
 */
export async function syncBackgroundResults() {
  if (!NATIVE) return
  let items: any[] = []
  try {
    const r = await AutoEnrol.results()
    items = r?.items || []
  } catch {
    return
  }
  for (const it of items) {
    if (!it?.acid) continue
    if (it.kind === 'warm') continue
    // 老版本原生结果没带 uid，按当前账号处理
    const uid = String(it.uid || currentUid.value || '')
    if (!uid) continue
    const f = autoEnrolFavorites().find((x) => x.acid === it.acid && x.uid === uid)
    if (!f) continue
    // 同一时间点不要被后端的旧结果覆盖掉新结果
    if (f.result && f.result.at >= it.at) continue
    const kind = it.kind === 'retry' ? 'retry' : it.kind === 'fatal' ? 'fatal' : 'enrol'
    setResult(
      it.acid,
      {
        at: it.at,
        ok: !!it.ok,
        msg: it.msg || (it.ok ? '自动报名成功' : '自动报名失败'),
        background: true,
        attempts: it.attempts || 1,
        kind
      },
      uid
    )
  }
  // 拉取过的结果原生侧会清空，这里不需要额外确认
}

/** 原生能否排精确闹钟（Android 12+ 需要用户授权） */
export async function canScheduleExact(): Promise<boolean> {
  if (!NATIVE) return false
  try {
    const r = await AutoEnrol.canExact()
    return !!r?.exact
  } catch {
    return false
  }
}

export async function openExactAlarmSettings() {
  if (!NATIVE) return
  try {
    await AutoEnrol.openExactSettings()
  } catch {
    /* 部分机型没有该设置页 */
  }
}
