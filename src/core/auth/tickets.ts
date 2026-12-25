/**
 * 校园凭据（CASTGC）与「换票」编排。
 *
 * 内核只认 CASTGC 和注册进来的 TicketProvider，不认识教务/请假的登录实现：
 * 各模块在 setup 里 registerTicketProvider({ id, ready, get, exchange, reportError })，
 * 这里统一负责：读/续 CASTGC、并发合并、票据失效自动续登重试、登录后串行换票。
 *
 * 两条踩坑经验必须保留：
 *   - 登录后先教务后请假要【串行】：两条链同时换票时，后一条常把前一张判失效；
 *   - 会改服务端数据的请假调用要带 sessionOnly（只对会话类报错重试），防止重复提交。
 */
import { Capacitor } from '@capacitor/core'
import { CasLogin } from '@/core/native'
import { campus, saveCampus, clearCampus, jwReady, leaveReady } from '@/store/campus'
import { accountGuard, currentAccount, onAccountSwitch } from '@/store/account'
import { onReloginSuccess, reloginFor } from '@/session'

const NATIVE = Capacitor.isNativePlatform()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface TicketProvider<T = any> {
  id: string
  label: string
  /** 缓存的凭据是否还在有效期（读自己模块在 campus store 里的字段） */
  ready(): boolean
  /** 把缓存凭据组装成业务调用要的形状 */
  get(): T
  /** 换票和落盘分开：切换账号后不能把旧结果写给新账号。 */
  exchange(castgc: string): Promise<T>
  commit(cred: T, castgc: string): void
  /** 换票失败时记下原因，不能把上一张还能用的票清掉 */
  reportError(message: string, castgc: string): void
}

const providers: TicketProvider[] = []

export function registerTicketProvider<T>(p: TicketProvider<T>): void {
  const i = providers.findIndex((x) => x.id === p.id)
  if (i >= 0) providers[i] = p
  else providers.push(p)
}

/** 从原生 WebView 的 CookieManager 读 CASTGC */
export async function readCastgc(): Promise<string> {
  if (!NATIVE) return ''
  try {
    const r = await CasLogin.castgc()
    return String(r?.castgc || '')
  } catch {
    return ''
  }
}

/**
 * 取当前可用的 CASTGC：以认证中心 WebView 里的为准。
 *
 * 缓存里有也不直接用：重新登录换了新票据后，旧缓存会让换票一直报「CASTGC 已失效」。
 */
export async function getCastgc(): Promise<string> {
  const assertCurrent = accountGuard()
  const live = await readCastgc()
  assertCurrent()
  if (live) {
    if (live !== campus.castgc) saveCampus({ castgc: live })
    return live
  }
  return campus.castgc || ''
}

/** 拿 CASTGC：短等 Cookie 落盘；真没有就用记住的密码静默续一次认证中心会话 */
async function ensureCastgc(): Promise<string> {
  const assertCurrent = accountGuard()
  let castgc = await getCastgc()
  for (let i = 0; i < 3 && !castgc; i++) {
    await sleep(300)
    assertCurrent()
    castgc = await getCastgc()
  }
  assertCurrent()
  if (castgc) return castgc

  const uid = currentAccount.value?.uid
  if (uid) {
    const r = await reloginFor(uid).catch(() => null)
    assertCurrent()
    if (r?.ok) {
      castgc = await getCastgc()
      if (castgc) return castgc
    }
  }
  throw new Error('没有统一认证票据（CASTGC）：请在登录页重新登录一次')
}

function msgOf(e: any): string {
  return String(e?.message || e || '未知错误')
}

/** 这些报错说明问题出在认证中心的票据上，换多少次票都没用，要先续上认证中心会话 */
const CASTGC_ERR = /CASTGC|没有跳转|没有拿到 ticket|没有统一认证票据/
/** 会话本身失效类报错，换票重试才有机会；其它报错重试没用 */
const SESSION_ERR = /会话|失效|过期|CASTGC|统一认证票据|重新登录|HTTP 401|HTTP 403/

function owner(): string {
  return currentAccount.value?.uid || campus.owner || ''
}

const jobs = new Map<string, Promise<any>>()
onAccountSwitch(() => {
  jobs.clear()
  renewJob = null
})

/** 取某模块凭据：缓存有效直接用，否则用 CASTGC 换一次（同一时刻只换一次） */
export async function ensureTicket<T = any>(id: string, force = false): Promise<T> {
  const p = providers.find((x) => x.id === id)
  if (!p) throw new Error(`模块未就绪：${id}`)
  if (!force && p.ready()) return p.get() as T
  const running = jobs.get(id)
  if (running) return running as Promise<T>

  const assertCurrent = accountGuard()
  const job = (async () => {
    let castgc = await ensureCastgc()
    assertCurrent()
    try {
      let cred: T
      try {
        cred = await p.exchange(castgc)
      } catch (e: any) {
        assertCurrent()
        if (!CASTGC_ERR.test(msgOf(e))) throw e
        // 票据被判失效：先静默续一次认证中心会话再试，别让用户手动重登
        const uid = currentAccount.value?.uid
        const r = uid ? await reloginFor(uid).catch(() => null) : null
        assertCurrent()
        if (!r?.ok) throw e
        castgc = await getCastgc()
        assertCurrent()
        if (!castgc) throw e
        cred = await p.exchange(castgc)
      }
      assertCurrent()
      p.commit(cred, castgc)
      return cred
    } catch (e) {
      assertCurrent()
      p.reportError(msgOf(e), castgc)
      throw e
    }
  })()
  jobs.set(id, job)
  try {
    return await job
  } finally {
    if (jobs.get(id) === job) jobs.delete(id)
  }
}

/** 带着某模块凭据做一件事；凭据过期/会话失效会自动重换一次再重试 */
export async function withTicket<T = any, R = any>(
  id: string,
  fn: (cred: T) => Promise<R>,
  opts: { sessionOnly?: boolean } = {}
): Promise<R> {
  const assertCurrent = accountGuard()
  async function run(force: boolean) {
    assertCurrent()
    const cred = await ensureTicket<T>(id, force)
    assertCurrent()
    const result = await fn(cred)
    assertCurrent()
    return result
  }
  try {
    return await run(false)
  } catch (e: any) {
    assertCurrent()
    const m = msgOf(e)
    if (!NATIVE || /仅 App 内可用/.test(m)) throw e
    // 连不上（网络/代理证书）不是票据问题：原样抛出，别续登也别说会话失效
    if (/^连不上/.test(m)) throw e
    if (opts.sessionOnly && !SESSION_ERR.test(m)) throw e
    if (CASTGC_ERR.test(m)) await renewCastgc()
    return run(true)
  }
}

/** 同一时刻只续一次，别让并发的几个请求各清各的会话 */
let renewJob: Promise<void> | null = null

/** 认证中心的票据作废了：清掉它，用本机保存的学号密码静默再登一次认证中心 */
function renewCastgc(): Promise<void> {
  if (renewJob) return renewJob
  const assertCurrent = accountGuard()
  const job = (async () => {
    try {
      await CasLogin.clearSession()
    } catch {
      /* 清不掉也照样试，登录窗口里还会再清 */
    }
    assertCurrent()
    saveCampus({ castgc: '' })
    const r = await reloginFor(undefined, { force: true, interactive: false }).catch(() => null)
    if (!r?.ok) {
      throw new Error('统一认证已过期，请在「登录」页用自己的账号重新登录一次（教务和请假都要靠这次登录）')
    }
  })()
  renewJob = job
  job.finally(() => { if (renewJob === job) renewJob = null }).catch(() => undefined)
  return job
}

/* ---------------- 内核对外保留的语义化包装（页面里按业务名调用） ---------------- */

export const ensureJw = <T = any>(force = false): Promise<T> => ensureTicket<T>('jw', force)
export const ensureLeave = <T = any>(force = false): Promise<T> => ensureTicket<T>('leave', force)

/** 教务：凭据过期自动重换一次再重试 */
export const withJw = <R = any>(fn: (cred: any) => Promise<R>): Promise<R> =>
  withTicket('jw', fn)

/** 请假：opts.sessionOnly 为 true 时只对会话类报错重试（提交/撤销/销假必须开） */
export const withLeave = <R = any>(
  fn: (cred: any) => Promise<R>,
  opts: { sessionOnly?: boolean } = {}
): Promise<R> => withTicket('leave', fn, opts)

export interface CampusStatus {
  /** 认证中心票据在不在 */
  castgc: boolean
  jw: boolean
  leave: boolean
  jwError: string
  leaveError: string
}

function snapshot(): CampusStatus {
  return {
    castgc: !!campus.castgc,
    jw: jwReady(),
    leave: leaveReady(),
    jwError: campus.jwError,
    leaveError: campus.leaveError
  }
}

/**
 * 登录成功后立刻把各模块的票也换了（默认顺序：教务 → 请假）。
 *
 * 串行换票：教务和请假都要拿 CAS ticket，请假的 IAP 登录会刷新认证中心会话，
 * 同时发常常把先换到的那张判无效。串行多花一两秒但结果稳定；
 * 第一张失败而后面成功时，等 400ms 补换第一张一次。
 */
export async function loginCampus(waitMs = 8000): Promise<CampusStatus> {
  const assertCurrent = accountGuard()
  const castgc = await getCastgc()
  assertCurrent()
  if (castgc) saveCampus({ castgc, owner: owner() })

  const list = [...providers]
  const job = (async () => {
    let firstFailed = false
    for (let i = 0; i < list.length; i++) {
      assertCurrent()
      const p = list[i]
      let ok = false
      try {
        await ensureTicket(p.id, true)
        ok = true
      } catch {
        ok = false
      }
      if (i === 0 && !ok) firstFailed = true
      if (i > 0 && ok && firstFailed) {
        firstFailed = false
        await sleep(400)
        assertCurrent()
        await ensureTicket(list[0].id, true).catch(() => undefined)
      }
    }
  })()
  await Promise.race([job, sleep(waitMs)])
  assertCurrent()
  return snapshot()
}

/**
 * 二课会话自愈成功后，缺票（或认证中心换了新票据）时在后台补上。
 * 静默重登很频繁，票都还在就不重复换。
 */
onReloginSuccess(() => {
  if (!NATIVE) return
  const assertCurrent = accountGuard()
  void (async () => {
    try {
      const live = await readCastgc()
      assertCurrent()
      const renewed = !!live && live !== campus.castgc
      if (providers.some((p) => !p.ready()) || renewed) await loginCampus(0)
    } catch {
      /* 后台补票失败不影响二课，用时 with* 还会再试 */
    }
  })()
})

/** 退出登录：只清这个账号那份 */
export function forgetCampus() {
  clearCampus()
}
