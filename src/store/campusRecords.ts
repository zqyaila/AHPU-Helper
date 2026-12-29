import type { CampusCred } from './campus'

// 账号初始化早于界面和路由。只读有核验记录的版本，不能从旧版 UID 猜测身份。
const KEY = 'erke.campus.v3'
export const LEAVE_CACHE_KEY = 'erke.leave.cache.v1'
export const CAMPUS_CACHE_KEYS = [LEAVE_CACHE_KEY, 'erke.jw.xjw.v1', 'erke.dorm.v1', 'erke.campus.v2']

function records(key: string): Record<string, any> {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '{}')
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch { /* 无法读取时不信任旧记录 */ }
  return {}
}

export const bucket: Record<string, CampusCred> = records(KEY)

export function persistCampus() {
  try { localStorage.setItem(KEY, JSON.stringify(bucket)) } catch { /* 仅保留内存状态 */ }
}

export function verifiedRecord(a?: { id: string; uid: string; xh?: string }): boolean {
  const xh = typeof a?.xh === 'string' ? a.xh.trim() : ''
  if (!a?.uid || a.uid !== a.id || !xh) return false
  const hit = bucket[a.uid]
  return hit?.owner === a.uid && hit.ownerXh === xh
}

// 删非当前账号没有切换事件，必须在删除路径直接清理，且只移除对应的条目。
export function dropCampusRecord(uid: string) {
  delete bucket[uid]
  persistCampus()
  for (const key of CAMPUS_CACHE_KEYS) {
    const all = records(key)
    if (!Object.prototype.hasOwnProperty.call(all, uid)) continue
    delete all[uid]
    try { localStorage.setItem(key, JSON.stringify(all)) } catch { /* 不影响删除其它条目 */ }
  }
}
