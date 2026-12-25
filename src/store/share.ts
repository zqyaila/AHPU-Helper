/**
 * 签到码共享：扫到的码自动传到同学凑钱买的那台服务器，网页上集中展示、一键跳回 App 签到。
 *
 * 地址硬编码，App 里没有任何配置界面——每台手机都要配一遍口令的话，这个功能就没人用。
 * 分工是不对称的：
 *   - **上传开放**，谁扫到谁传，不需要口令
 *   - **查看要口令**，口令只在网页上输。真正的敏感物是二维码本身，
 *     看不到码就签不成，所以把口令放在「看」这一侧就够了
 *
 * 上传是「顺手」而不是「必须」：断网、服务器挂了、详情拉不到，都不影响扫码签到本身，
 * 全部静默失败——用户扫完码看到的是签到结果，不该被共享功能的报错打扰。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { reactive, watch } from 'vue'
import { currentAccount } from '@/store/account'
import { getDetail, signContentExpireAt } from '@/api'

/** 后端地址。网页版用同源（部署在同一台服务器上），App 必须写死绝对地址 */
const NATIVE_BASE = 'https://2.lsla.top'
/** 网页版记住「看码口令」，免得每次刷新都重输 */
const KEY = 'erke.share.view'

export const share = reactive({ key: readKey() })

function readKey() {
  try {
    return localStorage.getItem(KEY) || ''
  } catch {
    return ''
  }
}

watch(
  () => share.key,
  (v) => {
    try {
      if (v) localStorage.setItem(KEY, v)
      else localStorage.removeItem(KEY)
    } catch {
      /* 存不上就下次重输 */
    }
  }
)

export function setViewKey(k: string) {
  share.key = k.trim()
}

function urlOf(path: string) {
  const b = Capacitor.isNativePlatform() ? NATIVE_BASE : ''
  return b + path
}

/** 查看/删除要带口令；上传不带 */
function headers(withKey: boolean) {
  const h: Record<string, string> = { 'content-type': 'application/json' }
  if (withKey && share.key) h['x-share-key'] = share.key
  return h
}

async function request<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: any,
  withKey = true
): Promise<{ status: number; data: T | null }> {
  const url = urlOf(path)
  const h = headers(withKey)
  if (Capacitor.isNativePlatform()) {
    const r = await CapacitorHttp.request({ url, method, headers: h, data: body })
    let data: any = r.data
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data)
      } catch {
        data = null
      }
    }
    return { status: r.status, data }
  }

  const r = await fetch(url, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  let data: any = null
  try {
    data = await r.json()
  } catch {
    data = null
  }
  return { status: r.status, data }
}

export interface SharedCode {
  id: string
  acid: string
  content: string
  raw: string
  name: string
  timeText: string
  place: string
  uploader: string
  /** 上传来源，网页上给管理员核对用 */
  ip?: string
  ua?: string
  scannedAt: number
  expireAt: number
  updatedAt: number
  expired?: boolean
}

/** 校验口令：不传码、只问一句对不对。临时口令不留在配置里 */
export async function checkShareKey(key: string): Promise<boolean> {
  const old = share.key
  share.key = key.trim()
  try {
    const r = await request<{ ok: boolean }>('GET', '/share/key')
    return r.status === 200 && !!r.data?.ok
  } catch {
    return false
  } finally {
    share.key = old
  }
}

export async function fetchCodes(): Promise<SharedCode[]> {
  const r = await request<{ ok: boolean; codes: SharedCode[] }>('GET', '/share/codes')
  if (r.status !== 200 || !r.data?.ok) throw new Error('获取签到码失败，检查口令或网络')
  return Array.isArray(r.data.codes) ? r.data.codes : []
}

export async function deleteCode(id: string): Promise<boolean> {
  const r = await request<{ ok: boolean }>('DELETE', '/share/codes/' + encodeURIComponent(id))
  return r.status === 200 && !!r.data?.ok
}

export interface CodeUpload {
  acid: string
  content: string
  raw?: string
  name?: string
  timeText?: string
  place?: string
  scannedAt?: number
  expireAt?: number
}

export async function uploadCode(code: CodeUpload): Promise<boolean> {
  try {
    const r = await request<{ ok: boolean }>(
      'POST',
      '/share/codes',
      { ...code, uploader: currentAccount.value?.name || '' },
      false
    )
    return r.status === 200 && !!r.data?.ok
  } catch {
    return false
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

function fmt(s: any) {
  const t = Date.parse(String(s || '').replace(/-/g, '/'))
  if (Number.isNaN(t)) return String(s || '')
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 扫码后调用：先把码本身传上去（保证网页立刻能看到），
 * 再补一次活动名/时间/地点。补不到也不影响，网页上只是少一行信息。
 */
export async function shareScannedCode(acid: string, content: string, raw?: string) {
  if (!content) return
  const exp = signContentExpireAt(content)
  const base: CodeUpload = {
    acid,
    content,
    raw,
    scannedAt: Date.now(),
    expireAt: exp ? exp.getTime() : 0
  }
  if (!(await uploadCode(base))) return

  if (!acid) return
  try {
    const d = await getDetail(acid)
    const ac: Record<string, any> = (d as any)?.ac || {}
    if (!ac.NAME) return
    await uploadCode({
      ...base,
      name: String(ac.NAME || ''),
      timeText: `${fmt(ac.STARTDATETIME)} — ${fmt(ac.ENDDATETIME)}`,
      place: String(ac.LOCATION || '')
    })
  } catch {
    /* 详情拉不到就只留码 */
  }
}
