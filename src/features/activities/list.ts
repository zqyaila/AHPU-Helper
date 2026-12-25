import type { Activity } from '@/api/types'
import { parseTime } from '@/core/calendar'

/** 翻页期间可能插入新活动；相同 ID 更新内容、保留位置。 */
export function mergePage(previous: Activity[], page: Activity[]) {
  const byId = new Map(previous.map(a => [a.acid, a]))
  for (const a of page) if (a?.acid) byId.set(a.acid, a)
  return Array.from(byId.values())
}

export function newestFirst(list: Activity[]) {
  return list.map(a => ({ a, time: parseTime(a.pubdatetime)?.getTime() || 0 }))
    .sort((a, b) => b.time - a.time).map(item => item.a)
}

export function seatNumber(value: unknown) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim()))) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 ? n : null
}

export function quota(a: Activity) {
  const max = seatNumber(a.bmrs)
  const count = seatNumber(a.bmcount)
  if (max === 0) return { text: '名额不限' }
  if (max == null) return { text: count == null ? '名额待定' : `已报 ${count} 人`, muted: true }
  if (count == null) return { text: `限 ${max} 人` }
  if (count >= max) return { text: '名额已满', muted: true }
  return { text: `余 ${max - count} 名` }
}
