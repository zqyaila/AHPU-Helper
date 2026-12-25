/** 扫到的签到码，按活动归档。仅存本地，用于回详情页重新展示。 */
export interface SignCode {
  acid: string
  /** 提取出来的 content token，用于算过期时间、发签到请求 */
  content: string
  /**
   * 扫到的原始文本，一个字都不改。
   * 学校的签到码里编码的往往是完整 URL（带 content 与 acid 参数），
   * 只有原样编码回去，别人的微信/系统相机扫出来才会跳学校签到页。
   * 早期记录没存这个字段，退回用 content。
   */
  raw?: string
  scannedAt: number
}

const KEY = 'erke.signcodes.v1'
/** 只留最近 50 条，避免 localStorage 被历史签到码堆满 */
const KEEP = 50

type Map_ = Record<string, SignCode>

function readAll(): Map_ {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}') || {}
  } catch {
    return {}
  }
}

function writeAll(map: Map_) {
  const list = Object.values(map).sort((a, b) => b.scannedAt - a.scannedAt).slice(0, KEEP)
  const next: Map_ = {}
  for (const s of list) next[s.acid] = s
  localStorage.setItem(KEY, JSON.stringify(next))
}

export function getSignCode(acid: string): SignCode | null {
  return readAll()[acid] || null
}

export function saveSignCode(acid: string, content: string, raw?: string) {
  if (!acid || !content) return
  const all = readAll()
  const keepRaw = raw && raw.trim() && raw.trim() !== content ? raw.trim() : undefined
  all[acid] = { acid, content, raw: keepRaw, scannedAt: Date.now() }
  writeAll(all)
}

export function removeSignCode(acid: string) {
  const all = readAll()
  delete all[acid]
  writeAll(all)
}
