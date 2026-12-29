import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { reloginFor } from '@/session'
import { accountGuard, accountOf, currentCookie, currentUid, normalizeCookie } from '@/store/account'

export const HOST = 'http://2ndc.ahpu.edu.cn'
/** 运行在原生壳里：走原生 HTTP 绕开 CORS；网页版：走同源 /api 反代 */
export const NATIVE = Capacitor.isNativePlatform()

const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

export class SessionExpiredError extends Error {
  /**
   * 这次失效是不是**当前账号**的。
   *
   * 多账号场景下，替别的账号发的请求（共同报名 / 共同签到 / 后台同步）
   * 也会因为会话过期而失败，但它跟用户正在看的这个账号没关系。
   * 页面拿到 `self === false` 就只提示、不跳登录页——否则替别人签到失败一次，
   * 界面就蹦到「选账号登录」那一页，用户完全不知道自己点错了什么。
   */
  self = true

  constructor(msg?: string, self = true) {
    super(msg || '登录已失效，请重新登录')
    this.name = 'SessionExpiredError'
    this.self = self
  }
}

export interface ReqOptions {
  method?: 'GET' | 'POST'
  params?: Record<string, string | number | undefined | null>
  form?: Record<string, string | number | undefined | null>
  cookie?: string | null
  /**
   * 这次请求代表哪个账号。
   * 多账号场景下自动报名会替别的账号发请求，会话失效时不能拿「当前账号」的
   * 静默重登结果去重放——认证中心里那个会话未必是他本人。
   */
  uid?: string
  /** 内部标记：这个请求已经因为会话失效重放过一次，不要再循环 */
  retried?: boolean
}

function qs(obj?: Record<string, any> | null): string {
  if (!obj) return ''
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')
}

function looksLikeHtml(s: unknown): boolean {
  if (typeof s !== 'string') return false
  const t = s.trim().slice(0, 400).toLowerCase()
  return (
    t.startsWith('<!doctype') ||
    t.startsWith('<html') ||
    t.startsWith('<script') ||
    t.includes('login_ahpu') ||
    t.includes('用户登录')
  )
}

/** 返回的是本站 SPA 外壳（说明 /api 被静态托管兜底了，代理没生效） */
function isSpaShell(s: string): boolean {
  return s.length < 4000 && s.includes('id="app"') && s.includes('<script')
}

/**
 * 会话失效的文案。
 *
 * 学校各接口自己写提示，没有统一错误码：实测常见的是「操作受限，请联系管理员」，
 * 也有只写「请联系管理员」「登录超时」的。文案认窄了就会出现
 * "明明掉登录了，界面却只弹一句请联系管理员、也不自动重登"——所以宁可认宽：
 * 误判的代价只是一次静默重登（拿不到新会话就退化成普通错误，不掩盖真实问题）。
 */
const SESSION_MSG =
  /操作受限|联系管理员|重新登录|账号异常|登录已过期|未登录|请登录|会话(?:已|未)?(?:失效|过期|超时)|登录超时|重新登陆|invalid\s*session|unauthorized/i

function normalize(data: any, status: number): any {
  if (typeof data === 'string') {
    // 网页版：/api 被静态托管兜底时会回本站外壳，这跟登录无关，要单独说清楚
    if (!NATIVE && isSpaShell(data)) {
      throw new Error(
        '接口未被代理：当前页面是纯静态托管，访问不到学校内网接口。请用 start.bat 启动本地服务器后再打开。'
      )
    }
    // 原生端拿到 HTML 基本只有一种原因：请求被重定向到了登录页 / SPA 外壳，即会话没了
    if (looksLikeHtml(data) || isSpaShell(data)) throw new SessionExpiredError()
    // 有些接口失效时**直接回纯文本**，不是 JSON。以前会走到下面的「响应解析失败」，
    // 既不重登也不提示原因，用户只看到一句莫名的报错 —— 「操作受限」老是绕不过去
    // 就有这一份。纯文本里认到失效文案，同样按会话失效处理。
    const head = data.slice(0, 300)
    if (SESSION_MSG.test(head)) {
      throw new SessionExpiredError(head.trim().slice(0, 60) || '登录状态已失效')
    }
    try {
      return JSON.parse(data)
    } catch {
      throw new Error(`响应解析失败 (HTTP ${status})`)
    }
  }
  if (data == null) throw new Error(`空响应 (HTTP ${status})`)

  if (typeof data === 'object') {
    const msg = String((data as any).msg || '')
    if ((data as any).code === 401 || (msg && SESSION_MSG.test(msg))) {
      throw new SessionExpiredError(msg || '登录状态已失效')
    }
  }

  return data
}

/**
 * 统一请求入口。
 * - 原生：CapacitorHttp + 手动 Cookie 头（业务站点无 CORS 头，普通 fetch 会被拦）
 * - 网页：fetch('/api' + path)，Cookie 由浏览器与反代负责
 *
 * 会话失效时先试一次静默重新登录（CASTGC 还在的话用户完全无感），
 * 成功了用新的 cookie 重放这次请求；不行才把 SessionExpiredError 抛给页面。
 */
export async function req<T = any>(path: string, o: ReqOptions = {}): Promise<T> {
  const assertCurrent = accountGuard()
  const guardedSend = async (options: ReqOptions) => {
    const result = await send<T>(path, options)
    assertCurrent()
    return result
  }
  try {
    return await guardedSend(o)
  } catch (e) {
    if (!(e instanceof SessionExpiredError) || !NATIVE || o.retried) throw e
    assertCurrent()
    // 切号后旧请求不得再重放，或把结果交给新页面。
    const target = o.uid || currentUid.value
    // 这次请求代表谁：不是当前账号时，失败也不该把界面跳到登录页
    const isSelf = !o.uid || o.uid === currentUid.value
    const cookieBefore = accountOf(target)?.cookie || ''
    // 不加 force：失败后短时间内不再重复（一屏十几个请求同时失效时，
    // 只有第一个去救，其余直接失败，避免连续弹登录窗口）
    const r = await reloginFor(target, { force: false, interactive: true })
    assertCurrent()
    if (!r.ok) {
      // 别的请求可能刚好把会话续上了（我们只是被判了冷却/抢不到窗口）：
      // 只要这个账号的 cookie 已经换过，就直接用新的重放一次，不要惊动用户。
      const fresh = accountOf(target)?.cookie || ''
      if (fresh && fresh !== cookieBefore) {
        return await guardedSend({ ...o, cookie: fresh, uid: target, retried: true })
      }
      // ① 只是「抢不到窗口 / 刚失败还在冷却」：另一个请求正在走重登流程。
      //    这时候把用户踢到登录页是最糟的——他正看着重登窗口，界面却在背后换了页。
      //    抛普通错误，页面只显示一句提示，下一次请求会自然重试。
      if (r.busy) throw new Error(r.reason || '正在重新登录，稍后再试')
      // ② 替别人发的请求失败了：跟当前账号无关，不跳登录页
      if (!isSelf) throw new Error(r.reason || '这个账号需要单独登录一次')
      // ③ 真正的会话失效
      // 别把服务端那句「操作受限，请联系管理员」原样丢给用户：
      // 那是会话失效的通用说法，不是学校限制了账号，照搬只会让人以为是封号。
      throw new SessionExpiredError(
        `登录状态已失效，${r.reason || '需要重新登录一次'}`,
        isSelf
      )
    }
    // 重登后必须换成那次登录真正写回 store 的最新 cookie（不是调用方传的旧快照）。
    //
    // 用 r.uid 而不是 o.uid：同一个人换了 yb_uid 时账号会被迁到新 uid 上，
    // 按旧 o.uid 找不到记录就会落到 `currentCookie` —— 那是**当前账号**的身份，
    // 替别人发的请求会被换成另一个人，比失败严重得多。取不到就不重放。
    const replayUid = r.uid || target
    const cookie = accountOf(replayUid)?.cookie || ''
    if (!cookie) throw e
    return await guardedSend({ ...o, cookie, uid: replayUid, retried: true })
  }
}

async function send<T = any>(path: string, o: ReqOptions): Promise<T> {
  const method = o.method ?? 'GET'
  const query = qs(o.params)
  const full = query ? `${path}?${query}` : path

  if (NATIVE) {
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Accept: '*/*',
      Referer: `${HOST}/yb/`,
      Origin: HOST
    }
    // 只带最后一条 JSESSIONID：带多条时服务端按第一条取，很容易取到废票
    if (o.cookie) headers.Cookie = normalizeCookie(o.cookie)
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8'

    const res = await CapacitorHttp.request({
      url: HOST + full,
      method,
      headers,
      data: method === 'POST' ? qs(o.form) : undefined,
      connectTimeout: 15000,
      readTimeout: 25000
    })
    return normalize(res.data, res.status) as T
  }

  const init: RequestInit = {
    method,
    credentials: 'include',
    headers: {} as Record<string, string>
  }
  if (method === 'POST') {
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8'
    init.body = qs(o.form)
  }
  const r = await fetch('/api' + full, init)
  const text = await r.text()
  return normalize(text, r.status) as T
}

/** 直接取原始文本（用于登录后校验等场景） */
export async function reqText(path: string, cookie?: string | null): Promise<string> {
  if (NATIVE) {
    const res = await CapacitorHttp.request({
      url: HOST + path,
      method: 'GET',
      headers: { 'User-Agent': UA, Referer: `${HOST}/yb/`, Cookie: cookie || '' },
      connectTimeout: 15000,
      readTimeout: 20000
    })
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
  }
  const r = await fetch('/api' + path, { credentials: 'include' })
  return r.text()
}
