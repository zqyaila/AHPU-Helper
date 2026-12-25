/**
 * 「我的活动」本地记录 —— 按账号各存一份。
 * 记录的这个人参加过什么，切到别人名下当然是别人的记录。
 */
import { readScoped, writeScoped } from './ns'
import { accountState } from './account'

export interface MyAct {
  acid: string
  name: string
  xs: number
  hd: string
  start: string
  status: string
  at: number
}

const KEY = 'erke.myacts.v1'

function key(uid?: string) {
  return uid ?? accountState.currentId
}

export function allMyActivities(uid?: string): MyAct[] {
  try {
    const arr = JSON.parse(readScoped(KEY, key(uid)) || '[]')
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

function save(arr: MyAct[], uid?: string) {
  writeScoped(KEY, JSON.stringify(arr), key(uid))
}

export function recordMyActivity(a: Omit<MyAct, 'at'>, uid?: string) {
  const arr = allMyActivities(uid).filter((x) => x.acid !== a.acid)
  arr.unshift({ ...a, at: Date.now() })
  save(arr.slice(0, 300), uid)
}

export function removeMyActivity(acid: string, uid?: string) {
  save(allMyActivities(uid).filter((x) => x.acid !== acid), uid)
}

/** 五育归类：正德 / 学智 / 壮体 / 乐美 / 勤劳 / 和其他 */
export function wuyuOf(ekey?: string, hdlx?: string): string {
  const s = `${ekey || ''}${hdlx || ''}`
  if (s.includes('正') || s.includes('德')) return '德'
  if (s.includes('学') || s.includes('智')) return '智'
  if (s.includes('壮') || s.includes('体')) return '体'
  if (s.includes('乐') || s.includes('美')) return '美'
  if (s.includes('勤') || s.includes('劳')) return '劳'
  return '和'
}

export interface HdStat {
  hd: string
  count: number
  xs: number
}

export function statsByHd(uid?: string): HdStat[] {
  const map: Record<string, HdStat> = {}
  for (const a of allMyActivities(uid)) {
    const k = a.hd || '和'
    if (!map[k]) map[k] = { hd: k, count: 0, xs: 0 }
    map[k].count += 1
    map[k].xs += a.xs || 0
  }
  const order = ['德', '智', '体', '美', '劳', '和']
  return order.filter((k) => map[k]).map((k) => map[k])
}
