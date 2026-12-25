/**
 * 活动提醒 —— 按账号各存一份。
 * 提醒是"我要抢的活动"，帮朋友抢时提醒应该挂在他名下，切换过去才看得到。
 */
import { readScoped, writeScoped } from './ns'
import { accountState } from './account'

export interface Reminder {
  acid: string
  name: string
  enrolStart?: string
  actStart?: string
  /** 提前量（分钟） */
  enrolLead: number
  actLead: number
  enrolOn: boolean
  actOn: boolean
  createdAt: number
}

const KEY = 'erke.reminders.v1'

function readAll(uid?: string): Record<string, Reminder> {
  const id = uid ?? accountState.currentId
  try {
    return JSON.parse(readScoped(KEY, id) || '{}') || {}
  } catch {
    return {}
  }
}

function writeAll(map: Record<string, Reminder>, uid?: string) {
  writeScoped(KEY, JSON.stringify(map), uid)
}

export function getReminder(acid: string, uid?: string): Reminder | null {
  return readAll(uid)[acid] || null
}

export function saveReminder(acid: string, r: Omit<Reminder, 'createdAt'> | null, uid?: string) {
  const all = readAll(uid)
  if (!r) {
    delete all[acid]
  } else {
    all[acid] = { ...r, createdAt: Date.now() }
  }
  writeAll(all, uid)
}

export function allReminders(uid?: string): Reminder[] {
  return Object.values(readAll(uid)).sort((a, b) => b.createdAt - a.createdAt)
}

export function removeReminder(acid: string, uid?: string) {
  saveReminder(acid, null, uid)
}
