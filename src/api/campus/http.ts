/**
 * 带 Cookie 罐的 HTTP 请求器。
 *
 * 为什么不用普通 fetch：教务和请假的鉴权全靠 302 + Set-Cookie 链，
 * 而 CapacitorHttp 一旦自动跟随重定向，中间那几跳的 Cookie 就拿不到了
 * （教务的 JSESSIONID 正是在第 2 跳下发的）。所以这里关掉自动跳转，逐跳自己走。
 *
 * 只在原生端可用：网页版域名对不上，也会被 CORS 拦。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core'

/** 普通移动浏览器 UA。今日校园的 UA 会走它自己的 OAuth 分支，拿不到 CAS 页面 */
export const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

/** 今日校园客户端 UA：请假/WebVPN 代理下的业务接口与 12-23 抓包保持一致 */
export const CPDAILY_UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 cpdaily/9.9.28 wisedu/9.9.28'

export class CookieJar {
  /** host → { name: value } */
  private hosts = new Map<string, Map<string, string>>()

  private bucket(url: string): Map<string, string> {
    // Cookie 不区分端口：webvpn.ahpu.edu.cn（443）下发的 access_token 必须能带到 :10443
    const host = new URL(url).hostname
    let m = this.hosts.get(host)
    if (!m) {
      m = new Map()
      this.hosts.set(host, m)
    }
    return m
  }

  /** 手动塞一个 Cookie（比如从原生拿到的 CASTGC） */
  seed(url: string, cookies: Record<string, string>) {
    const m = this.bucket(url)
    for (const [k, v] of Object.entries(cookies)) if (v) m.set(k, v)
  }

  get(url: string, name: string): string {
    return this.bucket(url).get(name) || ''
  }

  /** 解析 Set-Cookie（可能是多条被合并成逗号分隔） */
  store(url: string, raw?: string | string[]) {
    if (!raw) return
    const list = Array.isArray(raw) ? raw : [raw]
    const m = this.bucket(url)
    for (const line of list) {
      // Android 以逗号拼接多行；Expires 内也有逗号，只有下一个 name= 才是新条目。
      for (const part of line.split(/,\s*(?=[^=;,\s]+=)|\r?\n/)) {
        const pair = /^\s*([^=;,\s]+)=([^;]*)/.exec(part)
        if (!pair) continue
        const name = pair[1]
        const value = pair[2].trim()
        const age = /;\s*max-age=(-?\d+)\s*(?:;|$)/i.exec(part)
        const expires = /;\s*expires=([^;]+)/i.exec(part)
        const expired = age ? Number(age[1]) <= 0 : expires && Date.parse(expires[1]) <= Date.now()
        if (!value || value === '""' || value === 'deleted' || expired) m.delete(name)
        else m.set(name, value)
      }
    }
  }

  /** 该 host 应带的 Cookie 头（按 hostname 取，不区分端口） */
  header(url: string): string {
    const m = this.hosts.get(new URL(url).hostname)
    if (!m || !m.size) return ''
    return [...m.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  dump(): string {
    const out: string[] = []
    for (const [host, m] of this.hosts) {
      for (const [k, v] of m) out.push(`${host} ${k}=${v}`)
    }
    return out.join('\n')
  }
}

export interface Res {
  status: number
  headers: Record<string, string>
  data: string
  url: string
}

export interface ReqOpts {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  jar?: CookieJar
  /** 默认不跟随，由调用方逐跳处理 */
  follow?: boolean
  maxHops?: number
  timeoutMs?: number
}

function lower(h: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h || {})) {
    const key = k.toLowerCase()
    const value = Array.isArray(v) ? v.join(', ') : String(v ?? '')
    // 桥接层可能保留了不同大小写的同名字段，不能用后一条覆盖前一条。
    out[key] = key === 'set-cookie' && out[key] ? out[key] + ', ' + value : value
  }
  return out
}

async function once(o: ReqOpts, url: string, method: string, body?: string): Promise<Res> {
  if (!Capacitor.isNativePlatform()) throw new Error('仅 App 内可用')

  const headers: Record<string, string> = {
    'User-Agent': BROWSER_UA,
    ...(o.headers || {})
  }
  if (o.jar) {
    const c = o.jar.header(url)
    if (c) headers.Cookie = c
  }

  const res = await CapacitorHttp.request({
    url,
    method,
    headers,
    data: body,
    // 关键：不让它自己跳，否则中间那几跳的 Set-Cookie 全丢
    disableRedirects: true,
    connectTimeout: o.timeoutMs ?? 15000,
    readTimeout: o.timeoutMs ?? 15000
  } as any)

  const h = lower(res.headers as any)
  o.jar?.store(url, h['set-cookie'])
  const data = typeof res.data === 'string' ? res.data : res.data == null ? '' : JSON.stringify(res.data)
  return { status: res.status, headers: h, data, url }
}

/**
 * 发一次请求。
 *
 * follow=false 时**只发一次就把响应原样返回**，哪怕它是 302 —— 调用方要自己读 Location。
 * （早先这里是「maxHops=1 但还是 continue」，于是任何 302 都会掉进"重定向次数过多"，
 * 把"没跟随"和"跟随失败"混成了同一个报错。）
 */
export async function request(o: ReqOpts): Promise<Res> {
  let url = o.url
  let method = o.method || 'GET'
  let body = o.body

  if (o.follow === false) {
    return once(o, url, method, body)
  }

  const maxHops = o.maxHops ?? 10
  const trail: Res[] = []

  for (let hop = 0; hop < maxHops; hop++) {
    const r = await once(o, url, method, body)
    trail.push(r)

    const loc = r.headers.location
    if (r.status >= 300 && r.status < 400 && loc) {
      url = new URL(loc, url).toString()
      // 302/303 之后一律转 GET，且不再带表单体
      if (r.status === 303 || method === 'POST') {
        method = 'GET'
        body = undefined
      }
      continue
    }
    ;(r as any).trail = trail
    return r
  }
  throw new Error('重定向次数过多：' + url)
}

/** 从一串重定向的 Location 里捞字段（教务的 secretKey 在 # 片段里，URL 解析拿不到） */
export function pickFromTrail(trail: Res[], key: string): string {
  for (const r of trail) {
    const loc = r.headers.location || ''
    const m = new RegExp(`${key}=([^&#/]+)`).exec(loc)
    if (m) return decodeURIComponent(m[1])
  }
  return ''
}
