import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import type { Reminder } from '@/store/reminder'
import { parseTime } from '@/api'

const CHANNEL = 'erke-remind'

export async function ensureChannel() {
  if (!Capacitor.isNativePlatform()) return
  try {
    await LocalNotifications.createChannel({
      id: CHANNEL,
      name: '活动提醒',
      description: '报名开始与活动开始提醒',
      importance: 5,
      visibility: 1,
      vibration: true
    })
  } catch {
    /* 渠道已存在或无权限，忽略 */
  }
}

export async function ensurePermission(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const cur = await LocalNotifications.checkPermissions()
    if (cur.display === 'granted') return true
    const req = await LocalNotifications.requestPermissions()
    return req.display === 'granted'
  } catch {
    return false
  }
}

/** 由 acid 稳定生成通知 id，报名/活动各占一个 */
function idOf(acid: string, salt: number): number {
  let h = 0
  for (let i = 0; i < acid.length; i++) h = (h * 31 + acid.charCodeAt(i)) | 0
  return Math.abs((h % 100000) * 10 + salt)
}

interface Plan {
  id: number
  kind: 'enrol' | 'act'
  at: Date
  title: string
  body: string
}

function buildPlans(r: Reminder): Plan[] {
  const out: Plan[] = []
  const now = Date.now()

  if (r.enrolOn) {
    const t = parseTime(r.enrolStart)
    if (t) {
      const at = new Date(t.getTime() - (r.enrolLead || 0) * 60000)
      if (at.getTime() > now) {
        out.push({
          id: idOf(r.acid, 1),
          kind: 'enrol',
          at,
          title: '报名即将开始',
          body: `${r.name} 将在 ${r.enrolLead > 0 ? r.enrolLead + ' 分钟后' : '现在'}开放报名`
        })
      }
    }
  }

  if (r.actOn) {
    const t = parseTime(r.actStart)
    if (t) {
      const at = new Date(t.getTime() - (r.actLead || 0) * 60000)
      if (at.getTime() > now) {
        out.push({
          id: idOf(r.acid, 2),
          kind: 'act',
          at,
          title: '活动即将开始',
          body: `${r.name} 将在 ${r.actLead > 0 ? r.actLead + ' 分钟后' : '现在'}开始`
        })
      }
    }
  }

  return out
}

export interface PlannedNotice {
  id: number
  kind: 'enrol' | 'act'
  at: Date
  title: string
  body: string
}

/** 排期结果：把每个通知的触发时间回给调用方，页面上能看见 */
export interface ScheduleOutcome {
  /** 实际排入的通知（时间已过的会被剔除） */
  scheduled: PlannedNotice[]
  /** 因时间已过被跳过的条数 */
  skipped: number
  /** 是否有通知权限 */
  granted: boolean
  /** 是否原生环境 */
  native: boolean
}

/** 返回实际排入的通知条数（兼容旧调用） */
export async function scheduleReminder(r: Reminder): Promise<number> {
  const out = await scheduleReminderDetailed(r)
  return out.scheduled.length
}

export async function scheduleReminderDetailed(r: Reminder): Promise<ScheduleOutcome> {
  const native = Capacitor.isNativePlatform()
  if (!native) return { scheduled: [], skipped: 0, granted: false, native: false }

  await ensureChannel()
  const granted = await ensurePermission()
  if (!granted) return { scheduled: [], skipped: 0, granted: false, native: true }

  const plans = buildPlans(r)
  const total = (r.enrolOn ? 1 : 0) + (r.actOn ? 1 : 0)
  const skipped = Math.max(0, total - plans.length)

  // 先清旧的两个 id，避免重复
  await cancelReminder(r.acid)
  if (!plans.length) return { scheduled: [], skipped, granted: true, native: true }

  await LocalNotifications.schedule({
    notifications: plans.map((p) => ({
      id: p.id,
      title: p.title,
      body: p.body,
      channelId: CHANNEL,
      smallIcon: 'ic_stat_erke',
      iconColor: '#2563EB',
      schedule: { at: p.at, allowWhileIdle: true },
      extra: { acid: r.acid, kind: p.kind }
    }))
  })

  return { scheduled: plans, skipped, granted: true, native: true }
}

export async function cancelReminder(acid: string) {
  if (!Capacitor.isNativePlatform()) return
  try {
    await LocalNotifications.cancel({
      notifications: [{ id: idOf(acid, 1) }, { id: idOf(acid, 2) }]
    })
  } catch {
    /* 忽略未排期的 id */
  }
}

export async function pendingCount(): Promise<number> {
  if (!Capacitor.isNativePlatform()) return 0
  try {
    const res = await LocalNotifications.getPending()
    return res.notifications?.length || 0
  } catch {
    return 0
  }
}

export interface PendingItem {
  id: number
  title: string
  at: Date | null
}

/** 列出系统里已排期但还没触发的通知，用于自查"到底有没有排上" */
export async function pendingList(): Promise<PendingItem[]> {
  if (!Capacitor.isNativePlatform()) return []
  try {
    const res = await LocalNotifications.getPending()
    return (res.notifications || [])
      .map((n: any) => ({
        id: n.id,
        title: n.title || '',
        at: n.schedule?.at ? new Date(n.schedule.at) : null
      }))
      .sort((a, b) => (a.at?.getTime() || 0) - (b.at?.getTime() || 0))
  } catch {
    return []
  }
}
