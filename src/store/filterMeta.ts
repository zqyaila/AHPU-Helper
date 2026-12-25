/**
 * 活动筛选选项的动态元数据（设备级，不随账号切换）。
 *
 * - schoolOrgs：校级活动出现过的主办单位。校级组织太多，不可能写死；
 *   设置页「高级 → 校级 → 举办单位」用排除制，选项就靠这里动态积累。
 *
 * 每次拉到活动列表（二课页、首页发现活动、即将报名扫描）都会调用 rememberFilterMeta。
 */
import { reactive } from 'vue'

const KEY = 'erke.filter.meta.v1'
const MAX_ORGS = 500

interface Meta {
  schoolOrgs: string[]
}

function read(): Meta {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const o = JSON.parse(raw) || {}
      return {
        schoolOrgs: Array.isArray(o.schoolOrgs) ? o.schoolOrgs.map(String).filter(Boolean) : []
      }
    }
  } catch {
    /* 坏数据按空来 */
  }
  return { schoolOrgs: [] }
}

export const filterMeta = reactive<Meta>(read())

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ schoolOrgs: filterMeta.schoolOrgs }))
  } catch {
    /* 存不下只影响这次会话 */
  }
}

/** 把一批活动里出现过的校级单位记下来（供设置页当选项） */
export function rememberFilterMeta(list: any[]): void {
  if (!Array.isArray(list) || !list.length) return
  let changed = false
  for (const a of list) {
    if (!a) continue
    const lv = String(a.hdjbmc || '').trim()
    if (lv === '校级') {
      const org = String(a.zzmc || '').trim()
      if (org && !filterMeta.schoolOrgs.includes(org)) {
        if (filterMeta.schoolOrgs.length < MAX_ORGS) filterMeta.schoolOrgs.push(org)
        changed = true
      }
    }
  }
  if (changed) persist()
}
