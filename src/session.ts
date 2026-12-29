/**
 * 会话恢复只服务当前账号。拿到二课回跳后仍须核实学号；错号、核验失败、
 * 切换期间的旧结果都不能写入任何账号。显式点选与恢复共用同一个原生登录锁。
 */
import { Capacitor } from '@capacitor/core'
import { AutoEnrol, CasLogin } from '@/core/native'
import { currentAccount } from '@/store/account'
import { acceptNativeLogin, loginInProgress, withLoginWindow } from '@/core/auth/verified'

const NATIVE = Capacitor.isNativePlatform()
/** 认证中心也没会话时，这么久内不再自动重试（用户主动点仍可强制）
 *
 * 原来 20 秒太长：用户连着点几下刷新，前两下都被自己的冷却拦住，
 * 看到的永远是同一句「操作受限」。短一点，重试的机会就多一点。 */
const FAIL_COOLDOWN_MS = 6_000
/** 两次静默之间的间隔：给 Activity 启动和首帧留点时间 */
const RETRY_GAP_MS = 700
/** 自动弹可见登录窗口的最小间隔，避免一屏请求轮番弹窗 */
const VISIBLE_COOLDOWN_MS = 15_000
/** 最近一次失败原因，供「保活设置」页展示 */
const DIAG_KEY = 'erke.session.diag'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface ReloginResult {
  ok: boolean
  /** 这次真正登录成功的 uid（可能不是目标账号） */
  uid: string
  reason: string
  /**
   * 失败原因是「别的账号正在登录 / 刚失败过还在冷却」，而不是「这个账号的会话确认死了」。
   *
   * 这两种要区别对待：会话真死了才值得把用户领到登录页；只是暂时占不到窗口
   * （比如收藏页一屏十几个请求同时失效，替别人发的那几条抢不到窗口）时
   * 把界面跳走，用户看到的就是「莫名其妙蹦到选账号的登录页」。
   */
  busy?: boolean
}

// 同一账号合并请求；设备级窗口锁同时覆盖手动切换。
const inflightByTarget = new Map<string, Promise<ReloginResult>>()
let lastVisibleAt = 0
/** 每个账号自己的失败冷却与原因（同上：别人的失败不该挡住你） */
const failAtByTarget = new Map<string, number>()
const failReasonByTarget = new Map<string, string>()
/** 供界面展示"已自动续上登录" */
let lastSuccessAt = 0

export function silentReloginSucceeded(): boolean {
  return Date.now() - lastSuccessAt < 3000
}

export interface SessionFailure {
  at: number
  reason: string
}

export function lastSessionFailure(): SessionFailure | null {
  try {
    const raw = localStorage.getItem(DIAG_KEY)
    if (!raw) return null
    const o = JSON.parse(raw)
    if (!o || typeof o.at !== 'number') return null
    return { at: o.at, reason: String(o.reason || '') }
  } catch {
    return null
  }
}

/**
 * 记一次失败。
 *
 * @param quiet 后台请求（App 不可见）走这里：不写冷却、不写诊断。
 *              以前后台定时刷新失败也会写进全局冷却和诊断，结果用户切回前台
 *              点「刷新登录」被拦住 20 秒，设置页里看到的还是「后台不处理重新登录」，
 *              真正该显示的原因反而被覆盖了。
 */
function fail(target: string, reason: string, quiet = false): ReloginResult {
  if (quiet) return { ok: false, uid: '', reason }
  // 只冷却出问题的那一个账号
  failAtByTarget.set(target, Date.now())
  failReasonByTarget.set(target, reason)
  try {
    localStorage.setItem(DIAG_KEY, JSON.stringify({ at: Date.now(), reason, uid: target }))
  } catch {
    /* 记不上就只是少一条诊断信息 */
  }
  return { ok: false, uid: '', reason }
}

/**
 * 登录成功后的订阅。
 *
 * 教务和请假的凭据都要用认证中心的票据去换，而票据只在这个时候才是最新的，
 * 所以校园模块在这里挂一个回调，登录成功就顺手把教务、请假也登了。
 */
type SuccessHandler = (uid: string) => void
const successHandlers = new Set<SuccessHandler>()

export function onReloginSuccess(fn: SuccessHandler) {
  successHandlers.add(fn)
  return () => successHandlers.delete(fn)
}

/**
 * 记一次成功。
 *
 * @param target 原本要救的账号。uid 与它不同时（同一个人换了 uid 已被迁移），
 *               旧 target 的失败冷却也要一起清，否则迁移后马上又点重登会被拦住。
 */
function succeed(uid: string, target?: string): ReloginResult {
  try {
    localStorage.removeItem(DIAG_KEY)
  } catch {
    /* 忽略 */
  }
  lastSuccessAt = Date.now()
  failAtByTarget.delete(uid)
  failReasonByTarget.delete(uid)
  if (target && target !== uid) {
    failAtByTarget.delete(target)
    failReasonByTarget.delete(target)
  }
  for (const fn of successHandlers) {
    try {
      fn(uid)
    } catch {
      /* 订阅方出错不影响登录本身 */
    }
  }
  return { ok: true, uid, reason: '' }
}

/** 静默登录的原始结果 */
interface SilentOut {
  uid: string
  cookie: string
  /** 认证中心已经停在登录表单上：再静默多少次都没用，必须人工登录 */
  needHuman: boolean
  /** 网络/窗口超时等暂时性失败：不能当成原有登录态真的失效，更不能清理认证状态 */
  transient: boolean
}

/** 跑一次静默登录，拿到原始结果（不判断账号）
 *
 * 带上 uid 与 expectXh：原生端据此取出本机存的那份学号密码。
 * 认证中心会话过期时它会自己把表单填好、提交，用户同样无感——
 * 账号密码正确时 CAS 不会出滑块，这条路基本都能过。
 */
async function silentRaw(target: string, expectXh: string): Promise<SilentOut> {
  try {
    const r = await CasLogin.silent({ uid: target, expectXh })
    const uid = r?.uid ? String(r.uid).trim() : ''
    const cookie = r?.cookie ? String(r.cookie).trim() : ''
    if (!uid || !cookie) return { uid: '', cookie: '', needHuman: false, transient: false }
    return { uid, cookie, needHuman: false, transient: false }
  } catch (e: any) {
    const m = String(e?.message || '')
    // 原生侧的这几种结论再跑一次静默也不会有别的结果，直接交给可见窗口：
    //   认证中心需要重新登录 / 要滑块验证 / 保存的密码不正确 / 自动登录没有成功
    const needHuman = /需要重新登录|需要人工|密码|滑块|自动登录/.test(m)
    // 网络/超时/窗口没响应不等于登录态失效：保留原认证状态，不清理、不弹窗口
    const transient = !needHuman && /连不上|网络|超时|timeout|无法启动|没有响应|已有登录窗口|未响应/i.test(m)
    return { uid: '', cookie: '', needHuman, transient }
  }
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

export interface ReloginOptions {
  /** 跳过失败冷却（请求层已确证会话失效时用） */
  force?: boolean
  /** 允许自动弹一次可见登录窗口（一般都要开，这就是"免点击"的关键） */
  interactive?: boolean
}

/**
 * 把指定账号的会话救回来。
 *
 * @param targetUid 需要恢复的账号，默认当前账号。
 *                  不允许非当前账号的请求改变设备登录状态。
 */
export async function reloginFor(
  targetUid?: string,
  opts: ReloginOptions = {}
): Promise<ReloginResult> {
  if (!NATIVE) return { ok: false, uid: '', reason: '网页版由浏览器会话负责' }
  const acc = currentAccount.value
  if (!acc?.uid) return { ok: false, uid: '', reason: '还没有登录' }
  const target = targetUid || acc.uid

  // 后台不启动 Activity：系统会拦，而且这时也没人在看。
  // quiet=true：后台失败不能写冷却/诊断，否则用户切回前台点「刷新登录」
  // 会先被这条后台失败拦住 20 秒，看到的原因也变成「后台不处理重新登录」。
  if (!visible()) return fail(target, '后台不处理重新登录', true)

  if (target !== acc.uid) return fail(target, '请先切换到该账号再登录', true)
  const running = inflightByTarget.get(target)
  if (running) return running
  if (loginInProgress()) return { ok: false, uid: '', reason: '正在切换账号，请稍后再试', busy: true }

  if (!opts.force) {
    const at = failAtByTarget.get(target) || 0
    if (Date.now() - at < FAIL_COOLDOWN_MS) {
      return {
        ok: false,
        uid: '',
        reason: failReasonByTarget.get(target) || '刚刚失败过，稍后再试',
        // 冷却不是「确认死了」：上一次尝试刚结束不久，页面先别跳走
        busy: true
      }
    }
  }

  const expected = acc.xh?.trim() || ''
  const job = withLoginWindow(async assertCurrent => {
    async function accept(result: { uid: string; cookie: string; user?: string }) {
      const uid = await acceptNativeLogin(result, target, expected, assertCurrent)
      // 仅同步通过身份核验的本次结果。
      void AutoEnrol.updateCookie({ uid, cookie: result.cookie }).catch(() => undefined)
      return succeed(uid, target)
    }
    try {
      let reason = '需要本人确认学号后登录'
      let transient = false
      if (expected) {
        let result = await silentRaw(target, expected)
        assertCurrent()
        if (!result.uid && !result.needHuman && !result.transient) {
          await sleep(RETRY_GAP_MS)
          assertCurrent()
          result = await silentRaw(target, expected)
          assertCurrent()
        }
        if (result.uid) {
          try {
            return await accept(result)
          } catch (e: any) {
            assertCurrent()
            reason = e?.message || '无法核实二课账号'
          }
        }
        // 网络/超时/窗口未响应：保留原登录状态，不弹窗口、不清理认证状态
        transient = result.transient
        if (transient) reason = '登录服务暂时没有响应（网络或登录窗口暂未就绪），已保留原登录状态，请稍后重试'
      }
      if (!opts.interactive || !visible()) return fail(target, reason)
      if (transient) return fail(target, reason)
      if (!opts.force && Date.now() - lastVisibleAt < VISIBLE_COOLDOWN_MS) {
        return { ok: false, uid: '', reason, busy: true }
      }
      lastVisibleAt = Date.now()
      // 窗口必须等清理成功；切号时让用户确认，不提交遗留表单。
      const result = await CasLogin.login({
        uid: target, expectXh: expected, expectName: acc.name || '', forceClear: true, autoSubmit: false
      })
      return await accept(result)
    } catch (e: any) {
      const message = String(e?.message || '登录失败')
      if (message === '账号已切换') return { ok: false, uid: '', reason: message, busy: true }
      return fail(target, message)
    }
  })
  inflightByTarget.set(target, job)
  try {
    return await job
  } finally {
    if (inflightByTarget.get(target) === job) inflightByTarget.delete(target)
  }
}

/** 兼容旧调用：只要一个布尔值 */
export async function silentRelogin(force = false): Promise<boolean> {
  const r = await reloginFor(undefined, { force, interactive: false })
  return r.ok
}

/**
 * 界面上的「刷新登录」用它：静默不成会自动把可见窗口也走完，
 * 用户点一次就够了，不用先点刷新再点去登录。
 */
export async function ensureSession(force = true): Promise<ReloginResult> {
  return reloginFor(undefined, { force, interactive: true })
}
