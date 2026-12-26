/**
 * 教务系统（新）：xjwxt.ahpu.edu.cn/ahpu —— 课表、考试、成绩、计划完成情况、
 * 选课、量化评教。
 *
 * 与旧版（yd.xjwxt 的 app-ws + WebVPN）不同：这套是 Beangle 架构的网页系统，
 * 入口 `http://xjwxt.ahpu.edu.cn/ahpu/login.action` 直接走统一认证 CAS 的 service 参数，
 * 用 CASTGC 换 ticket 落一次 `JSESSIONID` 会话 Cookie 后，后续都是普通的 GET/POST，
 * 返回的是服务端渲染的 HTML 片段（表格 / 内嵌 JS 字面量），所以这里把解析也放在一起。
 */
import { CookieJar, request, BROWSER_UA, type Res } from '@/api/campus/http'
import { parseAfter, parseJsLiteral } from './jslit'

const CAS = 'http://ids.ahpu.edu.cn/authserver/login'
const CAS_TLS = 'https://ids.ahpu.edu.cn/authserver/login'
const ORIGIN = 'http://xjwxt.ahpu.edu.cn'
const BASE = ORIGIN + '/ahpu'
const LOGIN_URL = BASE + '/login.action'

/**
 * WebVPN（webvpn.ahpu.edu.cn:10443，wisedu enlink 网关）：校外不连校园网时，
 * xjwxt 只能经它反代访问。路径里的 webvpn<hash> 是网关给目标站点分配的加密前缀
 * （见 12-24 webvpn 抓包），同一站点是固定值。
 */
const WV_GATE = 'https://webvpn.ahpu.edu.cn'
const WV = 'https://webvpn.ahpu.edu.cn:10443'
const WV_XJW = WV + '/http/webvpnd0b10bdb350bb9543ce925f1f45f7a8d037396bf3b450ddbbfbddfc8f5414a4c'
const WV_CAS_BACK = 'https://webvpn.ahpu.edu.cn:443/enclient/api/users/auth/cas/callback'

/**
 * 新教务会话。
 * via='webvpn' 时 cookie 存的是 WebVPN 网关 Cookie（access_token / GUESTSESSIONID 等），
 * xjwxt 的 JSESSIONID 由网关在服务端代为维持；
 * via='direct'（或为空，兼容旧数据）时是 xjwxt 自己的会话 Cookie。
 */
export interface JwCred {
  cookie: string
  via?: 'webvpn' | 'direct'
}

const SESSION_ERR = '教务会话已失效，请重新登录'

/* ---------------- 基础工具 ---------------- */

function decodeEntities(s: string): string {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&mdash;/gi, '—')
    .replace(/&middot;/gi, '·')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
}

/** HTML 片段转纯文本（<sup> 内容用括号保留，如 “体育（1）<sup>空手道</sup>”） */
export function htmlText(s: string): string {
  const t = String(s || '')
    .replace(/<sup[^>]*>([\s\S]*?)<\/sup>/gi, '（$1）')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
  return decodeEntities(t)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 行/单元格拆解 */
function rowsOf(html: string): string[][] {
  const out: string[][] = []
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
  let m: RegExpExecArray | null
  while ((m = trRe.exec(html))) {
    const cells: string[] = []
    const tdRe = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi
    let c: RegExpExecArray | null
    while ((c = tdRe.exec(m[1]))) cells.push(c[1])
    if (cells.length) out.push(cells)
  }
  return out
}

/** 页面里每个 `<tbody>` 是一张网格 */
function tbodies(html: string): string[][][] {
  const out: string[][][] = []
  const re = /<tbody[^>]*>([\s\S]*?)<\/tbody>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const rows = rowsOf(m[1]).filter((r) => r.some((c) => htmlText(c)))
    if (rows.length) out.push(rows)
  }
  return out
}

/** 单元格清洗 */
function cell(s?: string): string {
  return htmlText(s || '')
}

/* ---------------- 登录 ---------------- */

/**
 * 用统一认证的 CASTGC 换 xjwxt 的会话：
 *   GET ids CAS login?service=…/ahpu/login.action（带 CASTGC）
 *     → 302 …/ahpu/login.action?ticket=ST-…
 *     → 302 …/login.action;jsessionid=…（下发 JSESSIONID / GSESSIONID / srv_id）
 *     → 302 loginExt → homeExt 200（会话建立）
 */
function netReason(e: any): string {
  return String(e?.message || e || '未知错误')
    .replace(/^[A-Za-z.]+Error:\s*/, '')
    .slice(0, 120)
}

/** 单跳请求：连不上时把站点名和原始原因写清楚，方便分辨是哪一段出的问题 */
async function hopOnce(url: string, jar: CookieJar, who: string, headers: Record<string, string> = {}): Promise<Res> {
  try {
    return await request({
      url,
      jar,
      follow: false,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...headers
      }
    })
  } catch (e: any) {
    throw new Error(`连不上${who}（${new URL(url).host}）：${netReason(e)}`)
  }
}

/**
 * 用统一认证的 CASTGC 换 xjwxt 的会话：
 *   GET ids CAS login?service=…/ahpu/login.action（带 CASTGC）
 *     → 302 …/ahpu/login.action?ticket=ST-…
 *     → 302 …/login.action;jsessionid=…（下发 JSESSIONID / GSESSIONID / srv_id）
 *     → 302 loginExt → homeExt 200（会话建立）
 *
 * 成功判定看「最后一跳正常 200 + 拿到了会话 Cookie」，不要拿 URL 里有没有 ticket：
 * 第 2 跳把 ticket 用掉后 Location 就只剩 /ahpu/login.action 了（早先按 ticket 判断，
 * 于是换票明明成功也被报成「CASTGC 可能已过期」）。
 */
async function xjwLoginDirect(castgc: string): Promise<JwCred> {
  const jar = new CookieJar()
  jar.seed('http://ids.ahpu.edu.cn', { CASTGC: castgc })
  jar.seed('https://ids.ahpu.edu.cn', { CASTGC: castgc })

  const service = encodeURIComponent(LOGIN_URL)
  // 第一跳优先 http：登录窗口（WebView）里的 CASTGC 就是 http://ids 下发的，协议保持一致；
  // 另外抓包代理开着时系统不信任其 HTTPS 证书，https 会握手失败而 http 不受影响。
  let casUrl = CAS + '?service=' + service
  let first: Res
  try {
    first = await hopOnce(casUrl, jar, '统一认证')
  } catch (e: any) {
    casUrl = CAS_TLS + '?service=' + service
    first = await hopOnce(casUrl, jar, '统一认证')
  }
  if (first.status >= 500) throw new Error(`统一认证/教务 HTTP ${first.status}`)
  const st = first.headers.location || ''
  if (!(first.status >= 300 && first.status < 400 && /ticket=ST-/.test(st))) {
    // CASTGC 失效时 CAS 直接 200 返回登录表单，不会再发 ticket
    if (first.status === 200) throw new Error('CASTGC 已失效（统一认证返回了登录页）')
    throw new Error(`统一认证没有返回 ticket（HTTP ${first.status}）`)
  }
  if (!/xjwxt\.ahpu\.edu\.cn/.test(st)) throw new Error('统一认证没有跳回教务系统：' + st.slice(0, 80))

  let url = new URL(st, casUrl).toString()
  let last: Res | null = null
  let landed = url
  for (let n = 0; n < 12; n++) {
    const r = await hopOnce(url, jar, '教务系统', { Referer: ORIGIN + '/' })
    if (r.status >= 500) throw new Error(`教务服务异常 HTTP ${r.status}`)
    landed = url
    // 会话 id 也可能走 URL 重写（;jsessionid=…），CapacitorHttp 不会把它变成 Cookie
    const sid = /;jsessionid=([0-9A-Za-z]+)/i.exec(url)
    if (sid && !/JSESSIONID=/.test(jar.header(BASE + '/'))) {
      jar.seed(BASE + '/', { JSESSIONID: sid[1], GSESSIONID: sid[1] })
    }
    const loc = r.headers.location || ''
    if (r.status >= 300 && r.status < 400 && loc) {
      url = new URL(loc, url).toString()
      continue
    }
    last = r
    break
  }

  const cookie = jar.header(BASE + '/')
  if (!/JSESSIONID=|GSESSIONID=/.test(cookie)) {
    throw new Error(`教务登录失败：没有拿到会话 Cookie（最后停在 ${landed.slice(0, 100)}）`)
  }
  if (!last || last.status >= 400) {
    throw new Error(`教务登录失败 HTTP ${last ? last.status : 0}（${landed.slice(0, 100)}）`)
  }
  const text = last.data || ''
  if (/name=["']pwd["']|id=["']pwd["']|统一身份认证平台/.test(text)) {
    throw new Error('教务登录被弹回统一认证登录页（CASTGC 可能已过期）')
  }
  return { cookie, via: 'direct' }
}

/* ---------------- WebVPN 通道（校外免校园网） ---------------- */

/**
 * 经 WebVPN 网关登教务（12-24 webvpn 抓包）：
 *   1. 访 webvpn 门户拿 GUESTSESSIONID；
 *   2. 拿 CASTGC 直接向 ids 要一张 service=webvpn CAS 回调的 ST 票据；
 *   3. 把 ST 交给 /enclient/api/users/auth/cas/callback → Set-Cookie access_token；
 *   4. 用 /webvpn/setcookie 把 CASTGC 同步进网关侧的 ids Cookie 罐（否则网关访问教务
 *      被弹到 CAS 登录页时没有票）；
 *   5. 打开网关下的 /ahpu/login.action：网关自动走 xjwxt → CAS → ticket → 会话，落地 homeExt。
 * 之后业务请求把 http://xjwxt.ahpu.edu.cn 换成网关反代地址、带上网关 Cookie 即可。
 */
async function xjwLoginViaWebvpn(castgc: string): Promise<JwCred> {
  const jar = new CookieJar()
  jar.seed(WV_GATE + '/', { UseMode: '0', BROWSER_LOGIN: '1' })
  // 1) 门户基础 Cookie（GUESTSESSIONID）；拿不到不致命
  try {
    await request({ url: WV_GATE + '/', jar, follow: false })
  } catch {
    /* 继续，回调时还会再下发 */
  }

  // 2) CASTGC → service=webvpn 回调的 ST
  const service = encodeURIComponent(WV_CAS_BACK)
  let ticket = ''
  let casErr: any = null
  for (const casBase of [CAS, CAS_TLS]) {
    jar.seed(casBase, { CASTGC: castgc })
    try {
      let url = casBase + '?service=' + service
      for (let n = 0; n < 8 && !ticket; n++) {
        const r = await hopOnce(url, jar, '统一认证')
        if (r.status >= 500) throw new Error(`统一认证 HTTP ${r.status}`)
        const loc = r.headers.location || ''
        if (r.status >= 300 && r.status < 400 && loc) {
          const m = /[?&]ticket=(ST-[^&#]+)/.exec(loc)
          if (m) {
            ticket = decodeURIComponent(m[1])
            break
          }
          const next = new URL(loc, url).toString()
          if (!/ids\.ahpu\.edu\.cn/.test(next)) throw new Error('统一认证没有返回 WebVPN 票据')
          url = next
          continue
        }
        if (r.status === 200) throw new Error('CASTGC 已失效（统一认证返回了登录页）')
        throw new Error(`统一认证没有返回 WebVPN 票据（HTTP ${r.status}）`)
      }
    } catch (e: any) {
      casErr = e
    }
    if (ticket) break
  }
  if (!ticket) throw casErr || new Error('没有拿到 WebVPN 票据（CASTGC 可能已过期）')

  // 3) 回调换 access_token
  let url = WV_CAS_BACK + '?ticket=' + encodeURIComponent(ticket)
  for (let n = 0; n < 8; n++) {
    const r = await hopOnce(url, jar, 'WebVPN')
    if (r.status >= 500) throw new Error(`WebVPN 登录 HTTP ${r.status}`)
    if (jar.get(WV_GATE + '/', 'access_token')) break
    const loc = r.headers.location || ''
    if (!loc) break
    url = new URL(loc, url).toString()
    if (!/webvpn\.ahpu\.edu\.cn/.test(url)) break
  }
  if (!jar.get(WV_GATE + '/', 'access_token')) throw new Error('WebVPN 登录失败：没有拿到 access_token')

  // 4) 把 CASTGC 塞进网关侧的 ids Cookie 罐
  try {
    const val = encodeURIComponent(`CASTGC=${castgc};path=/authserver`)
    await request({
      url: `${WV}/webvpn/setcookie?domain=ids.ahpu.edu.cn&value=${val}`,
      method: 'POST',
      jar,
      follow: false,
      headers: { 'User-Agent': BROWSER_UA, Accept: '*/*', Origin: WV, Referer: WV + '/' }
    })
  } catch {
    /* 同步失败时下面的登录页校验会给出明确报错 */
  }

  // 5) 网关下打开教务 login.action，由网关自己完成 xjwxt 的 CAS 换票
  let cur = WV_XJW + '/ahpu/login.action?enlink-vpn'
  let last: Res | null = null
  let landed = cur
  for (let n = 0; n < 16; n++) {
    const r = await hopOnce(cur, jar, 'WebVPN 教务', { Referer: WV + '/' })
    if (r.status >= 500) throw new Error(`教务服务异常 HTTP ${r.status}`)
    landed = cur
    const loc = r.headers.location || ''
    if (r.status >= 300 && r.status < 400 && loc) {
      let next = new URL(loc, cur).toString()
      // 正常情况下网关会把上游 Location 改写成反代地址；万一没改写就自己换回网关路径
      if (next.startsWith(ORIGIN)) next = WV_XJW + next.slice(ORIGIN.length)
      cur = next
      continue
    }
    last = r
    break
  }
  const text = last?.data || ''
  if (!last || last.status >= 400) {
    throw new Error(`WebVPN 教务登录失败 HTTP ${last ? last.status : 0}（最后停在 ${landed.slice(0, 100)}）`)
  }
  if (/name=["']pwd["']|id=["']pwd["']|统一身份认证平台/.test(text)) {
    throw new Error('WebVPN 教务登录被弹回统一认证登录页（CASTGC 可能已过期）')
  }
  if (!/homeExt|快捷入口|stdElectCourse|myPlan|courseTable/.test(cur + '\n' + text)) {
    throw new Error(`WebVPN 教务登录没有完成（最后停在 ${landed.slice(0, 100)}）`)
  }
  const cookies = jar.header(WV_XJW + '/')
  if (!/access_token=/.test(cookies)) throw new Error('WebVPN 网关 Cookie 丢失（没有 access_token）')
  return { cookie: cookies, via: 'webvpn' }
}

/**
 * 教务登录：优先走 WebVPN 网关（校外不连校园网也能进），失败再退回校园网直连。
 * 认证票据类错误（CASTGC 失效）原样抛出，方便上层触发静默续登。
 */
export async function xjwLogin(castgc: string): Promise<JwCred> {
  let wvErr: any = null
  try {
    return await xjwLoginViaWebvpn(castgc)
  } catch (e: any) {
    wvErr = e
  }
  try {
    return await xjwLoginDirect(castgc)
  } catch (e: any) {
    const wm = String(wvErr?.message || wvErr || '未知错误')
    const dm = String(e?.message || e || '未知错误')
    if (/CASTGC|ticket|统一认证/.test(wm)) throw wvErr
    if (/CASTGC|ticket|统一认证/.test(dm)) throw e
    throw new Error(`连不上教务：WebVPN 通道（${wm}）；校园网直连（${dm}）`)
  }
}

/* ---------------- 请求 ---------------- */

/** 直连路径映射到 WebVPN 反代路径，并追加网关要求的 enlink-vpn 标记 */
function wvUrlOf(u: string): string {
  const x = u.startsWith(ORIGIN) ? WV_XJW + u.slice(ORIGIN.length) : u
  return x + (x.includes('?') ? '&' : '?') + 'enlink-vpn'
}

async function xjwFetch(
  cred: JwCred,
  path: string,
  opts: { method?: string; form?: Record<string, string>; referer?: string; ajax?: boolean; allowRedirect?: boolean } = {}
): Promise<Res> {
  const wv = cred.via === 'webvpn'
  const raw = /^https?:/.test(path) ? path : BASE + path
  const url = wv ? wvUrlOf(raw) : raw
  const referer = opts.referer || BASE + '/homeExt.action'
  const headers: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    Accept:
      opts.ajax === false
        ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        : 'text/html, */*; q=0.01',
    Referer: wv && referer.startsWith(ORIGIN) ? (WV_XJW + referer.slice(ORIGIN.length)) : referer,
    Cookie: cred.cookie
  }
  if (opts.ajax !== false) headers['X-Requested-With'] = 'XMLHttpRequest'
  let body: string | undefined
  if (opts.form) {
    body = new URLSearchParams(opts.form).toString()
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    headers.Origin = wv ? WV : ORIGIN
  }
  const r = await request({
    url,
    method: opts.method || (opts.form ? 'POST' : 'GET'),
    headers,
    body,
    follow: false
  })
  if (r.status >= 500) throw new Error(`教务服务异常 HTTP ${r.status}`)
  // 401 才是会话失效；403 是权限问题，不能当会话失效去换票重试
  if (r.status === 401) throw new Error(SESSION_ERR)
  if (r.status === 403) throw new Error('教务没有权限执行该操作（403）')
  if (r.status >= 300 && r.status < 400) {
    const loc = r.headers.location || ''
    // 直连时跳 login.action/authserver 即会话失效；WebVPN 时网关会话过期还会跳回 enclient / sso
    if (/login\.action|authserver|\/loginExt|enclient|\/sso\/login/i.test(loc)) throw new Error(SESSION_ERR)
    if (opts.allowRedirect) return r
    throw new Error(`教务返回跳转 HTTP ${r.status}`)
  }
  if (r.status >= 400) throw new Error(`教务 HTTP ${r.status}`)
  const text = r.data || ''
  if (!text.trim()) throw new Error('教务返回了空内容，请稍后重试')
  if (/统一身份认证平台|name=["']pwd["']|id=["']pwd["']/.test(text)) {
    if (!/new TaskActivity|stdEvaluate|teach\/grade|myPlanCompl|lessonJSONs|gridtable|courseTable/.test(text)) {
      throw new Error(SESSION_ERR)
    }
  }
  // WebVPN 网关会话过期时有时 200 返回门户登录页/提示页；只认登录页本身或明确的失效文案，
  // 不能看到正常页面脚本里的 access_token 等字样就判失效（会误触发换票重试）
  if (wv && /请重新登录|登录已失效|会话已失效|统一身份认证平台|name=["']pwd["']|id=["']pwd["']/.test(text)
      && !/new TaskActivity|homeExt|stdEvaluate|courseTable|gridtable|lessonJSONs/i.test(text)) {
    throw new Error(SESSION_ERR)
  }
  return r
}

/* ---------------- 学期 / 首页信息 ---------------- */

export interface Semester {
  id: string
  year: string
  term: string
  /** 2026-2027 1 */
  name: string
}

/** POST dataQuery.action 取学年学期列表（含当前学期） */
export async function getSemesters(cred: JwCred): Promise<{ list: Semester[]; current: string }> {
  const r = await xjwFetch(cred, '/dataQuery.action', {
    form: { tagId: 'semesterBarJw', dataType: 'semesterCalendar', value: '201', empty: 'false' },
    referer: BASE + '/homeExt.action'
  })
  const text = r.data
  const list: Semester[] = []
  const re = /\{id:(\d+),schoolYear:"([^"]*)",name:"([^"]*)"\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const id = m[1]
    if (list.some((x) => x.id === id)) continue
    const year = m[2]
    const term = m[3]
    list.push({ id, year, term, name: `${year} ${term}` })
  }
  list.sort((a, b) => {
    if (a.year !== b.year) return a.year < b.year ? 1 : -1
    return a.term < b.term ? 1 : -1
  })
  const cur = /semesterId:"(\d+)"/.exec(text)?.[1] || list[0]?.id || ''
  return { list, current: cur }
}

export interface HomeInfo {
  semesterId: string
  /** 2026-2027 1 */
  semesterName: string
  schoolYear: string
  term: string
  weekNo: number
}

/** 首页主面板：当前学期与当前教学周（「2026-2027第1学期 17 教学周」） */
export async function getHomeInfo(cred: JwCred): Promise<HomeInfo> {
  const r = await xjwFetch(cred, '/homeExt!newMain.action', { ajax: false, referer: BASE + '/homeExt.action' })
  const html = r.data
  const seg = /id="teach-week"[^>]*>([\s\S]*?)<\/h6>/i.exec(html)?.[1] || ''
  const segText = htmlText(seg)
  const m = /(\d{4}-\d{4})\s*第\s*(\d+)\s*学期/.exec(segText)
  const weekNo = Number(/(\d+)\s*教学周/.exec(segText)?.[1] || 0)
  let semesterId = ''
  const semesterName = m ? `${m[1]} ${m[2]}` : ''
  try {
    const sem = await getSemesters(cred)
    const hit = m ? sem.list.find((s) => s.year === m[1] && s.term === m[2]) : null
    semesterId = hit?.id || sem.current || ''
  } catch {
    /* 学期列表拿不到时只给名称 */
  }
  return { semesterId, semesterName, schoolYear: m?.[1] || '', term: m?.[2] || '', weekNo }
}

/* ---------------- 课表（整学期） ---------------- */

export interface XCourse {
  key: string
  name: string
  /** 课程序号，如 08311111.72 */
  lessonNo: string
  teacher: string
  room: string
  credits: string
  /** 上课周次（1 起） */
  weeks: number[]
  /** 周次文字，如 "3-6,9-17" */
  weeksText: string
  /** 每周的格子：week → [[day(1-7), unit(1 起)]…] */
  byWeek: Record<number, [number, number][]>
  /** 全部周次合并的格子 */
  cells: [number, number][]
}

export interface XTable {
  semesterId: string
  unitCount: number
  courses: XCourse[]
  at: number
}

function cleanRoom(s: string): string {
  return htmlText(s)
    .replace(/\([^()]*校区\)\s*$/, '')
    .trim()
}

interface ActEntry {
  name: string
  room: string
  byWeek: Record<number, Set<string>>
}

/** 从课表页的 `new TaskActivity(...)` + `index = D*unitCount+U` 还原到周次×格子 */
function parseActivities(html: string, unitCount: number): Map<string, ActEntry> {
  const map = new Map<string, ActEntry>()
  const blocks = html.split('new TaskActivity(').slice(1)
  for (const b of blocks) {
    const mm = /^[\s\S]*?,"([^"]*)","([^"]*)","([^"]*)","([^"]*)","([01]+)"/.exec(b)
    if (!mm) continue
    const cname = mm[2]
    const rname = mm[4]
    const mask = mm[5]
    const nm = /^([\s\S]*?)\(([^()]+)\)\s*$/.exec(cname)
    const name = (nm ? nm[1] : cname).trim()
    const lessonNo = (nm ? nm[2] : '').trim()
    if (!lessonNo) continue
    let entry = map.get(lessonNo)
    if (!entry) {
      entry = { name, room: cleanRoom(rname), byWeek: {} }
      map.set(lessonNo, entry)
    }
    if (!entry.room) entry.room = cleanRoom(rname)
    const idxs: [number, number][] = []
    const iRe = /index\s*=\s*(\d+)\s*\*\s*unitCount\s*\+\s*(\d+)\s*;/g
    let im: RegExpExecArray | null
    while ((im = iRe.exec(b))) {
      const d = Number(im[1])
      const u = Number(im[2])
      if (d >= 0 && d < 7 && u >= 0 && u < unitCount) idxs.push([d + 1, u + 1])
    }
    if (!idxs.length) continue
    for (let w = 1; w < mask.length; w++) {
      if (mask[w] !== '1') continue
      const set = entry.byWeek[w] || (entry.byWeek[w] = new Set<string>())
      for (const [d, u] of idxs) set.add(`${d}:${u}`)
    }
  }
  return map
}

function parseCourseTable(html: string, semesterId: string): XTable {
  const unitCount = Number(/unitCount\s*=\s*(\d+)/.exec(html)?.[1] || 12) || 12
  const acts = parseActivities(html, unitCount)

  // 底部课程列表：序号 / 课程序号 / 名称 / 学分 / 教学班 / 周次 / 教师 / 教室 / 操作
  const tables = tbodies(html)
  const grid = tables.find((rows) => rows.some((r) => r.length >= 8 && /^[\w.]+$/.test(cell(r[4])))) || tables[0] || []
  const meta = new Map<string, { credits: string; weeksText: string; teacher: string; room: string; name: string }>()
  for (const r of grid) {
    if (r.length < 8) continue
    const lessonNo = cell(r[4])
    if (!lessonNo || !/\d/.test(lessonNo)) continue
    meta.set(lessonNo, {
      credits: cell(r[3]),
      weeksText: cell(r[5]),
      teacher: cell(r[6]),
      room: cleanRoom(cell(r[7])),
      name: cell(r[2])
    })
  }

  const courses: XCourse[] = []
  for (const [lessonNo, a] of acts) {
    const m = meta.get(lessonNo)
    const byWeek: Record<number, [number, number][]> = {}
    const all = new Set<string>()
    const weeks: number[] = []
    for (const w of Object.keys(a.byWeek)
      .map(Number)
      .sort((x, y) => x - y)) {
      const list: [number, number][] = []
      for (const s of a.byWeek[w]) {
        const [d, u] = s.split(':').map(Number)
        list.push([d, u])
        all.add(s)
      }
      list.sort((x, y) => x[0] - y[0] || x[1] - y[1])
      byWeek[w] = list
      weeks.push(w)
    }
    const cells: [number, number][] = [...all]
      .map((s) => s.split(':').map(Number) as [number, number])
      .sort((x, y) => x[0] - y[0] || x[1] - y[1])
    courses.push({
      key: lessonNo,
      name: m?.name || a.name,
      lessonNo,
      teacher: m?.teacher || '',
      room: a.room || m?.room || '',
      credits: m?.credits || '',
      weeks,
      weeksText: m?.weeksText || '',
      byWeek,
      cells
    })
  }
  courses.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  return { semesterId, unitCount, courses, at: Date.now() }
}

/** 我的课表（整学期一次拿全） */
export async function getCourseTable(cred: JwCred, semesterId: string): Promise<XTable> {
  const act = await xjwFetch(cred, '/courseTableForStd.action', { referer: BASE + '/homeExt.action' })
  const ids = /bg\.form\.addInput\(form,"ids","(\d+)"\)/.exec(act.data)?.[1] || ''
  if (!ids) throw new Error('教务课表页没有返回学生参数')
  const defSem = /semesterCalendar\(\{[^}]*value:"(\d+)"/.exec(act.data)?.[1] || ''
  const sid = semesterId || defSem
  const r = await xjwFetch(cred, '/courseTableForStd!courseTable.action', {
    method: 'POST',
    form: { ignoreHead: '1', 'setting.kind': 'std', startWeek: '', 'semester.id': sid, ids },
    referer: BASE + '/courseTableForStd.action'
  })
  return parseCourseTable(r.data, sid)
}

/* ---------------- 考试 ---------------- */

export interface ExamItem {
  no: string
  name: string
  type: string
  date: string
  /** 09:00~11:00 */
  time: string
  place: string
  seat: string
  status: string
  remark: string
  batch: string
  past: boolean
}

export interface TermCourse {
  no: string
  name: string
  category: string
  dept: string
  credits: string
}

export async function getExams(cred: JwCred, semesterId: string): Promise<{ exams: ExamItem[]; courses: TermCourse[] }> {
  const r = await xjwFetch(cred, `/stdExamTable!examTable.action?semester.id=${encodeURIComponent(semesterId)}`, {
    referer: BASE + '/stdExamTable.action'
  })
  const tables = tbodies(r.data)
  const examRows = tables.find((rows) => rows.some((x) => x.length >= 10)) || []
  const courseRows = tables.find((rows) => rows !== examRows && rows.some((x) => x.length === 5)) || []
  const exams: ExamItem[] = examRows
    .filter((x) => x.length >= 10 && cell(x[0]) && cell(x[3]) !== '')
    .map((x) => ({
      no: cell(x[0]),
      name: cell(x[1]),
      type: cell(x[2]),
      date: cell(x[3]),
      time: cell(x[4]),
      place: cell(x[5]),
      seat: cell(x[6]),
      status: cell(x[7]),
      remark: cell(x[8]),
      batch: cell(x[9]),
      past: /是/.test(cell(x[10]))
    }))
  const courses: TermCourse[] = courseRows
    .filter((x) => x.length === 5 && x.some((c) => cell(c)))
    .map((x) => ({ no: cell(x[0]), name: cell(x[1]), category: cell(x[2]), dept: cell(x[3]), credits: cell(x[4]) }))
  return { exams, courses }
}

/* ---------------- 成绩 ---------------- */

export interface GradeItem {
  term: string
  code: string
  no: string
  name: string
  category: string
  credit: string
  usual: string
  final: string
  total: string
  last: string
  gpa: string
}

export interface GradeSummary {
  year: string
  term: string
  count: string
  credits: string
  gpa: string
}

export async function getGrades(cred: JwCred, semesterId: string): Promise<GradeItem[]> {
  const r = await xjwFetch(
    cred,
    `/teach/grade/course/person!search.action?semesterId=${encodeURIComponent(semesterId)}&projectType=`,
    { referer: BASE + '/teach/grade/course/person.action' }
  )
  const rows = tbodies(r.data)[0] || []
  return rows
    .filter((x) => x.length >= 11 && cell(x[2]))
    .map((x) => ({
      term: cell(x[0]),
      code: cell(x[1]),
      no: cell(x[2]),
      name: cell(x[3]),
      category: cell(x[4]),
      credit: cell(x[5]),
      usual: cell(x[6]),
      final: cell(x[7]),
      total: cell(x[8]),
      last: cell(x[9]),
      gpa: cell(x[10])
    }))
}

export async function getGradeHistory(cred: JwCred): Promise<GradeSummary[]> {
  const r = await xjwFetch(cred, '/teach/grade/course/person!historyCourseGrade.action?projectType=MAJOR', {
    referer: BASE + '/teach/grade/course/person.action'
  })
  const rows = tbodies(r.data)[0] || []
  return rows
    .filter((x) => x.length === 5 && cell(x[0]))
    .map((x) => ({ year: cell(x[0]), term: cell(x[1]), count: cell(x[2]), credits: cell(x[3]), gpa: cell(x[4]) }))
}

/* ---------------- 计划完成情况 ---------------- */

export interface PlanItem {
  seq: string
  code: string
  name: string
  required: string
  earned: string
  score: string
  pass: string
  remark: string
}

export interface PlanCategory {
  name: string
  required: string
  earned: string
  status: string
  items: PlanItem[]
}

export interface PlanData {
  /** 学号 / 姓名 / 年级 / 学历层次 / 院系 / 专业 / 要求学分/实修学分 / GPA / 审核结果 … */
  info: Record<string, string>
  categories: PlanCategory[]
}

export async function getPlan(cred: JwCred): Promise<PlanData> {
  const r = await xjwFetch(cred, '/myPlanCompl!innerIndex.action', { referer: BASE + '/homeExt.action' })
  const html = r.data
  const info: Record<string, string> = {}
  const infoHtml = /<table[^>]*class="infoTable"[^>]*>([\s\S]*?)<\/table>/i.exec(html)?.[1] || ''
  for (const row of rowsOf(infoHtml)) {
    for (let i = 0; i + 1 < row.length; i += 2) {
      const k = cell(row[i]).replace(/[:：]\s*$/, '')
      const v = cell(row[i + 1])
      if (k && !(k in info)) info[k] = v
    }
  }
  const categories: PlanCategory[] = []
  const formHtml = /<table[^>]*class="formTable"[^>]*>([\s\S]*?)<\/table>/i.exec(html)?.[1] || html
  const trRe = /<tr([^>]*)>([\s\S]*?)<\/tr>/gi
  let tm: RegExpExecArray | null
  let cur: PlanCategory | null = null
  while ((tm = trRe.exec(formHtml))) {
    const cls = /class="([^"]*)"/.exec(tm[1])?.[1] || ''
    const cells: string[] = []
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi
    let c: RegExpExecArray | null
    while ((c = tdRe.exec(tm[2]))) cells.push(c[1])
    if (!cells.length) continue
    if (/darkColumn/.test(cls)) {
      cur = {
        name: cell(cells[0]).replace(/\s*\((所有子项均应满足要求)\)\s*$/, ''),
        required: cell(cells[1]),
        earned: cell(cells[2]),
        status: cell(cells[4]),
        items: []
      }
      categories.push(cur)
      continue
    }
    if (cur && cells.length >= 8 && /^\d+$/.test(cell(cells[0]))) {
      cur.items.push({
        seq: cell(cells[0]),
        code: cell(cells[1]),
        name: cell(cells[2]),
        required: cell(cells[3]),
        earned: cell(cells[4]),
        score: cell(cells[5]),
        pass: cell(cells[6]),
        remark: cell(cells[7])
      })
    }
  }
  return { info, categories }
}

/* ---------------- 选课 ---------------- */

export interface ElectNotice {
  profileId: string
  title: string
  rounds: string[]
  limits: string
  notice: string
  /** 没有选课入口时的说明文字 */
  text: string
}

export async function getElectNotice(cred: JwCred): Promise<ElectNotice> {
  const r = await xjwFetch(cred, '/stdElectCourse.action', { referer: BASE + '/homeExt.action' })
  const html = r.data
  const profileId = /electionProfile\.id=(\d+)/.exec(html)?.[1] || ''
  const title = htmlText(/<h2[^>]*>([\s\S]*?)<\/h2>/i.exec(html)?.[1] || '')
  const plainText = htmlText(html)
  const rounds: string[] = []
  const lines = plainText
    .split(/\s{2,}|(?=选课轮次|选课开放时间|退课开放时间|选课限制|注意事项)/)
    .map((s) => s.trim())
    .filter(Boolean)
  for (const line of lines) {
    if (/^(选课轮次|选课开放时间|退课开放时间)/.test(line) && !rounds.includes(line)) rounds.push(line)
  }
  const limits = (/(?:选课限制)\s*([\s\S]*?)(?=注意事项|进入选课|$)/.exec(plainText)?.[1] || '').trim()
  const notice = (/(?:注意事项)\s*([\s\S]*?)(?=进入选课|$)/.exec(plainText)?.[1] || '').trim()
  return { profileId, title, rounds: rounds.slice(0, 4), limits, notice, text: profileId ? '' : plainText }
}

export interface ElectArrange {
  day: number
  start: number
  end: number
  weeksText: string
  weeks: number[]
  startTime: string
  endTime: string
  room: string
}

export interface ElectLesson {
  id: number
  no: string
  /** 去掉 <sup> 的主名称 */
  name: string
  /** <sup> 里的方向名，如 乒乓球基础 */
  sub: string
  code: string
  credits: number
  courseType: string
  teachers: string
  campus: string
  remark: string
  withdrawable: boolean
  period: number
  weekHour: number
  arrange: ElectArrange[]
  /** 已选 */
  elected: boolean
  /** 已选人数 / 上限（查询接口返回） */
  sc: number
  lc: number
}

function hm(v: number): string {
  const n = Number(v) || 0
  const h = Math.floor(n / 100)
  const m = n % 100
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function normalizeElect(l: any, elected: boolean): ElectLesson {
  const rawName = String(l?.name || '')
  const sup = /<sup[^>]*>([\s\S]*?)<\/sup>/i.exec(rawName)?.[1] || ''
  const base = htmlText(rawName.replace(/<sup[^>]*>[\s\S]*?<\/sup>/gi, '')).trim()
  const arrange: ElectArrange[] = (Array.isArray(l?.arrangeInfo) ? l.arrangeInfo : []).map((a: any) => {
    const mask = String(a?.weekState || '')
    const weeks: number[] = []
    for (let w = 1; w < mask.length; w++) if (mask[w] === '1') weeks.push(w)
    return {
      day: Number(a?.weekDay) || 0,
      start: Number(a?.startUnit) || 0,
      end: Number(a?.endUnit) || 0,
      weeksText: String(a?.weekStateDigest || ''),
      weeks,
      startTime: hm(a?.startTime),
      endTime: hm(a?.endTime),
      room: cleanRoom(String(a?.rooms || ''))
    }
  })
  return {
    id: Number(l?.id) || 0,
    no: String(l?.no || ''),
    name: base,
    sub: htmlText(sup),
    code: String(l?.code || ''),
    credits: Number(l?.credits) || 0,
    courseType: String(l?.courseTypeName || ''),
    teachers: String(l?.teachers || ''),
    campus: String(l?.campusName || ''),
    remark: String(l?.remark || ''),
    withdrawable: l?.withdrawable === true,
    period: Number(l?.period) || 0,
    weekHour: Number(l?.weekHour) || 0,
    arrange,
    elected,
    sc: 0,
    lc: 0
  }
}

export interface ElectDefault {
  projectId: string
  /** 选课目标学期（如 202 是下学期） */
  semesterId: string
  /** 已选的课程（takedLessonsStr，页面里的“已选课程”列表） */
  taked: ElectLesson[]
  /** 已选课程 id（页面脚本里的 electedIds["l<id>"] = true） */
  electedIds: string[]
}

export async function getElectDefault(cred: JwCred, profileId: string): Promise<ElectDefault> {
  const r = await xjwFetch(
    cred,
    `/stdElectCourse!defaultPage.action?electionProfile.id=${encodeURIComponent(profileId)}`,
    { referer: BASE + '/stdElectCourse.action' }
  )
  const html = r.data
  const qr = /queryStdCount\.action\?projectId=(\d+)(?:&amp;|&)semesterId=(\d+)/.exec(html)
  let taked: ElectLesson[] = []
  try {
    const arr = parseAfter(html, 'takedLessonsStr')
    if (Array.isArray(arr)) taked = arr.map((x: any) => normalizeElect(x, true))
  } catch {
    taked = []
  }
  const electedIds: string[] = []
  const eRe = /electedIds\["l(\d+)"\]\s*=\s*true/g
  let em: RegExpExecArray | null
  while ((em = eRe.exec(html))) electedIds.push(em[1])
  return { projectId: qr?.[1] || '1', semesterId: qr?.[2] || '', taked, electedIds }
}

export async function getElectLessons(cred: JwCred, profileId: string, takedIds: Set<number>): Promise<ElectLesson[]> {
  const r = await xjwFetch(cred, `/stdElectCourse!data.action?profileId=${encodeURIComponent(profileId)}`, {
    referer: `${BASE}/stdElectCourse!defaultPage.action?electionProfile.id=${profileId}`
  })
  const arr = parseAfter(r.data, 'lessonJSONs')
  if (!Array.isArray(arr)) throw new Error('选课数据格式异常')
  return arr.map((x: any) => normalizeElect(x, takedIds.has(Number(x?.id))))
}

export async function getElectCounts(
  cred: JwCred,
  projectId: string,
  semesterId: string
): Promise<Record<string, { sc: number; lc: number }>> {
  const r = await xjwFetch(
    cred,
    `/stdElectCourse!queryStdCount.action?projectId=${encodeURIComponent(projectId)}&semesterId=${encodeURIComponent(semesterId)}`,
    { referer: `${BASE}/stdElectCourse.action` }
  )
  const t = r.data
  const i = t.indexOf('lessonId2Counts')
  if (i < 0) return {}
  const obj = parseAfter(t.slice(i), 'lessonId2Counts')
  const out: Record<string, { sc: number; lc: number }> = {}
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries<any>(obj)) out[k] = { sc: Number(v?.sc) || 0, lc: Number(v?.lc) || 0 }
  }
  return out
}

/** 选课 / 退课：POST batchOperator；返回服务端提示文本 */
export async function electLesson(
  cred: JwCred,
  profileId: string,
  lessonId: number,
  elect: boolean
): Promise<{ ok: boolean; message: string }> {
  const flag = elect ? 'true' : 'false'
  const r = await xjwFetch(cred, `/stdElectCourse!batchOperator.action?profileId=${encodeURIComponent(profileId)}`, {
    method: 'POST',
    form: {
      optype: flag,
      operator0: `${lessonId}:${flag}:0`,
      lesson0: String(lessonId),
      [`schLessonGroup_${lessonId}`]: 'undefined'
    },
    referer: `${BASE}/stdElectCourse!defaultPage.action?electionProfile.id=${profileId}`
  })
  const note = htmlText(r.data) || '教务没有返回提示'
  // 返回文案只作为提示：是否成功以重新拉取的已选课程状态为准（不能靠匹配“成功”二字，
  // 教务改一下提示文案就会误报；写操作也不能自动重试）
  let confirmed = false
  try {
    const def = await getElectDefault(cred, profileId)
    const ids = new Set<number>()
    for (const id of def.electedIds || []) {
      const n = Number(id)
      if (Number.isFinite(n)) ids.add(n)
    }
    for (const t of def.taked || []) {
      const n = Number(t.id)
      if (Number.isFinite(n)) ids.add(n)
    }
    confirmed = ids.has(Number(lessonId)) === elect
  } catch {
    return { ok: false, message: `${note}（没能确认结果，请点刷新查看已选课程）` }
  }
  if (!confirmed) {
    return {
      ok: false,
      message: `${note}（已选课程里未确认到本次${elect ? '选课' : '退选'}，请刷新后重试）`
    }
  }
  return { ok: true, message: note || (elect ? '选课成功' : '退选成功') }
}

/* ---------------- 量化评教 ---------------- */

export interface EvalLink {
  lessonId: string
  teacherId: string
  semesterId: string
  text: string
  /** 还能评（未评） */
  todo: boolean
}

export interface EvalItem {
  no: string
  name: string
  category: string
  teacher: string
  questionnaire: string
  links: EvalLink[]
}

export async function getEvaluateList(cred: JwCred): Promise<EvalItem[]> {
  const r = await xjwFetch(cred, '/quality/stdEvaluate.action', { referer: BASE + '/homeExt.action' })
  const rows = tbodies(r.data)[0] || []
  const out: EvalItem[] = []
  for (const x of rows) {
    if (x.length < 6) continue
    const links: EvalLink[] = []
    const aRe = /<a[^>]*href="([^"]*stdEvaluate!answer\.action[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi
    let am: RegExpExecArray | null
    while ((am = aRe.exec(x[5]))) {
      const href = decodeEntities(am[1])
      const q = new URLSearchParams(href.split('?')[1] || '')
      links.push({
        lessonId: q.get('evaluationLesson.id') || q.get('evaluationLessonId') || '',
        teacherId: q.get('teacher.id') || '',
        semesterId: q.get('semester.id') || q.get('semesterId') || '',
        text: htmlText(am[2]),
        todo: /class="eval"/i.test(am[2]) || /进行评教/.test(htmlText(am[2]))
      })
    }
    out.push({
      no: cell(x[0]),
      name: cell(x[1]),
      category: cell(x[2]),
      teacher: cell(x[3]),
      questionnaire: cell(x[4]),
      links
    })
  }
  return out
}

export interface EvalOption {
  index: number
  name: string
  proportion: number
}

export interface EvalQuestion {
  type: 'subtitle' | 'question' | string
  id: number | null
  name: string
  questionType: string
  required: boolean
  proportion: number
  options: EvalOption[]
  inputType?: string
}

export interface EvalPage {
  title: string
  course: string
  teacher: string
  evaluationType: string
  teacherId: string
  semesterId: string
  evaluationLessonId: string
  questions: EvalQuestion[]
}

export async function getEvaluatePage(cred: JwCred, link: EvalLink): Promise<EvalPage> {
  const url = `/quality/stdEvaluate!answer.action?evaluationLesson.id=${encodeURIComponent(link.lessonId)}&teacher.id=${encodeURIComponent(link.teacherId)}&semester.id=${encodeURIComponent(link.semesterId)}`
  const r = await xjwFetch(cred, url)
  const html = r.data
  const marker = 'new Questions(eval('
  const at = html.indexOf(marker)
  if (at < 0) throw new Error('评教问卷没有返回题目（可能已评完或不在评教时间内）')
  let qi = at + marker.length
  while (qi < html.length && html[qi] !== "'" && html[qi] !== '"') qi++
  const jsStr = parseJsLiteral(html, qi)
  let questions: EvalQuestion[] = []
  try {
    const raw = JSON.parse(String(jsStr))
    questions = (Array.isArray(raw) ? raw : []).map((q: any) => ({
      type: String(q?.type || 'question'),
      id: q?.id == null ? null : Number(q.id),
      name: String(q?.name || ''),
      questionType: String(q?.questionType || ''),
      required: q?.required !== false,
      proportion: Number(q?.proportion) || 0,
      options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({
        index: Number(o?.index) || 0,
        name: String(o?.name || ''),
        proportion: Number(o?.proportion) || 0
      })),
      inputType: q?.inputType
    }))
  } catch (e: any) {
    throw new Error(`评教问卷解析失败：${e?.message || e}`)
  }
  const title = htmlText(/<div id="base-info"[\s\S]*?<h3>([\s\S]*?)<\/h3>/i.exec(html)?.[1] || '')
  const baseRaw = /<div id="base-info"[\s\S]*?<\/p>\s*<\/div>/.exec(html)?.[0] || ''
  const baseText = htmlText(baseRaw)
  const cm = /评教任务\s*[：:]\s*(\S+)\s*(.*?)\s*被评人/.exec(baseText)
  const course = cm ? `${cm[1]} ${cm[2]}`.trim() : ''
  const teacher = /被评人\s*[：:]\s*(\S+)/.exec(baseText)?.[1] || ''
  const byName = (name: string): string => {
    const a = new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`, 'i').exec(html)
    const b = new RegExp(`<input[^>]*value="([^"]*)"[^>]*name="${name}"`, 'i').exec(html)
    return (a || b)?.[1] || ''
  }
  const byId = (id: string): string => {
    const a = new RegExp(`<input[^>]*id="${id}"[^>]*value="([^"]*)"`, 'i').exec(html)
    const b = new RegExp(`<input[^>]*value="([^"]*)"[^>]*id="${id}"`, 'i').exec(html)
    return (a || b)?.[1] || ''
  }
  return {
    title,
    course,
    teacher,
    evaluationType: byId('evaluationType') || byName('evaluationType') || '学生评教',
    teacherId: byName('teacher.id') || link.teacherId,
    semesterId: byName('semester.id') || link.semesterId,
    evaluationLessonId: byId('evaluationLessonId') || byName('evaluationLesson.id') || link.lessonId,
    questions
  }
}

export interface EvalSubmitResult {
  ok: boolean
  message: string
}

/**
 * 提交评教。
 * mode='finish' 走 finishAnswer（正式提交，成功后 302 回列表）；mode='storage' 走 storageAnswer（暂存）。
 * choices: 选择题选项下标（键为 question.id）；texts: 主观题作答。
 */
export async function submitEvaluate(
  cred: JwCred,
  page: EvalPage,
  choices: Record<number, number>,
  texts: Record<number, string>,
  mode: 'finish' | 'storage'
): Promise<EvalSubmitResult> {
  const form: Record<string, string> = {
    'teacher.id': page.teacherId,
    'semester.id': page.semesterId,
    'evaluationLesson.id': page.evaluationLessonId,
    evaluationType: page.evaluationType || '学生评教'
  }
  let n1 = 0
  let n2 = 0
  const missing: string[] = []
  const qs = page.questions.filter((q) => q.type !== 'subtitle')
  for (const q of qs) {
    const isChoice = q.options.length > 0
    if (isChoice) {
      const picked = q.id == null ? undefined : choices[Number(q.id)]
      const opt = picked == null ? undefined : q.options.find((o) => o.index === picked)
      // 没作答就绝不自动补第一个选项：必答题报错，非必答题不提交该项
      if (!opt) {
        if (q.required) missing.push(q.name || `第 ${n1 + n2 + 1} 题`)
        continue
      }
      form[`result1_${n1}.questionName`] = q.name
      form[`result1_${n1}.questionId`] = String(q.id ?? '')
      form[`result1_${n1}.content`] = opt.name
      form[`result1_${n1}.score`] = String(Math.round(q.proportion * 1000 * opt.proportion))
      n1++
    } else {
      form[`result2_${n2}.questionName`] = q.name
      form[`result2_${n2}.questionId`] = String(q.id ?? '')
      form[`result2_${n2}.content`] = texts[Number(q.id)] || ''
      n2++
    }
  }
  if (missing.length) {
    throw new Error(`还有 ${missing.length} 道必答题未作答：${missing.slice(0, 3).join('、')}${missing.length > 3 ? ' 等' : ''}`)
  }
  form.result1Num = String(n1)
  form.result2Num = String(n2)

  const path = mode === 'finish' ? '/quality/stdEvaluate!finishAnswer.action' : '/quality/stdEvaluate!storageAnswer.action'
  const r = await xjwFetch(cred, path, {
    method: 'POST',
    form,
    allowRedirect: mode === 'finish',
    referer: `${BASE}/quality/stdEvaluate!answer.action?evaluationLesson.id=${page.evaluationLessonId}&teacher.id=${page.teacherId}&semester.id=${page.semesterId}`
  })
  const msg = htmlText(r.data)
  if (mode === 'finish') {
    if (r.status >= 300 && r.status < 400) return { ok: true, message: '提交成功' }
    return { ok: !/错误|失败|不能|异常/.test(msg), message: msg || '提交成功' }
  }
  return { ok: !/错误|失败|异常/.test(msg), message: msg || '已暂存' }
}
