/**
 * 活动开放本地预提醒（独立于登录状态的「本地预报」）。
 *
 * 正常同步到带明确报名开始时间的活动后，若用户开启开关，就在预计开放报名前 5 分钟
 * 排一条本地通知；即使之后二课登录过期、后台无法再拉列表，已经排好的提醒仍会响。
 * 提醒文案明确写「按上次同步信息，预计开放」，不代表实时余位/临时取消；断线期间新发布的活动仍需重新同步。
 */
import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { watch } from 'vue'
import type { Activity } from '@/api/types'
import { filterActivities } from '@/api/filter'
import { settings } from '@/store/settings'
import { currentAccount, onAccountSwitch } from '@/store/account'

const KEY = 'erke.preremind.v1'
const CHANNEL = 'erke-remind'
const LEAD_MS = 5 * 60_000
const WINDOW_MS = 7 * 24 * 3600_000
const MAX_ITEMS = 20

interface PreItem {
  acid: string
  name: string
  start: string
  /** 本地通知触发时间（毫秒） */
  at: number
  id: number
}

interface PreStore {
  owner: string
  items: Record<string, PreItem>
}

function read(): PreStore {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { owner: '', items: {} }
    const o = JSON.parse(raw) || {}
    return {
      owner: String(o.owner || ''),
      items: o.items && typeof o.items === 'object' ? o.items : {}
    }
  } catch {
    return { owner: '', items: {} }
  }
}

function write(st: PreStore) {
  try {
    localStorage.setItem(KEY, JSON.stringify(st))
  } catch {
    /* 存不下就只影响下次补排 */
  }
}

function parseLocal(v?: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(v || '').trim())
  if (!m) return 0
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime()
}

function idFor(acid: string): number {
  let h = 0
  for (let i = 0; i < acid.length; i++) h = (h * 31 + acid.charCodeAt(i)) | 0
  // 与收藏提醒（0~1,000,009）分开的 id 区间
  return 2_000_000 + Math.abs(h % 100_000) * 10
}

function fmtStart(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function cancelIds(ids: number[]) {
  if (!Capacitor.isNativePlatform() || !ids.length) return
  try {
    await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) })
  } catch {
    /* 未排期的 id 忽略 */
  }
}

/** 所有本地预提醒一起取消（退出登录 / 切号 / 关闭开关时） */
export async function cancelAllPreReminders(): Promise<void> {
  const st = read()
  const ids = Object.values(st.items).map((i) => i.id)
  if (ids.length) await cancelIds(ids)
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* 忽略 */
  }
}

async function runIngest(list: Activity[]): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  if (!settings.preRemind) return
  const uid = currentAccount.value?.uid || ''
  if (!uid) return

  const st = read()
  if (st.owner && st.owner !== uid) {
    // 账号已切换：先把旧账号排的本地提醒全部取消
    const oldIds = Object.values(st.items).map((i) => i.id)
    if (oldIds.length) await cancelIds(oldIds)
    st.owner = uid
    st.items = {}
  } else if (!st.owner) {
    st.owner = uid
  }

  const perm = await LocalNotifications.checkPermissions().catch(() => null)
  const granted = !!perm && perm.display === 'granted'
  const now = Date.now()
  const matched = settings.filterEnabled ? filterActivities(list, settings) : list
  const matchedSet = new Set(matched.map((a) => a.acid))

  // 先处理已经看到变化的旧条目（时间改了 / 已开放或取消 / 被筛选掉）
  for (const a of list) {
    const acid = String(a.acid || '')
    if (!acid) continue
    const prev = st.items[acid]
    if (!prev) continue
    const startMs = parseLocal(a.enrolstartdatetime)
    const endMs = parseLocal(a.enrolenddatetime)
    const stillEligible =
      matchedSet.has(acid) && startMs > now && startMs <= now + WINDOW_MS && !(endMs > 0 && endMs < now)
    const sameStart = (a.enrolstartdatetime || '') === prev.start
    if (!stillEligible || !sameStart) {
      await cancelIds([prev.id])
      delete st.items[acid]
    }
  }

  // 清理已经过期/触发过的条目
  for (const [acid, it] of Object.entries(st.items)) {
    if (!it || !(it.at > now)) delete st.items[acid]
  }

  // 再补充/更新本轮看到的未来活动
  const candidates: { acid: string; name: string; start: string; startMs: number }[] = []
  for (const a of matched) {
    const acid = String(a.acid || '')
    const startRaw = String(a.enrolstartdatetime || '').trim()
    const startMs = parseLocal(startRaw)
    if (!acid || !startMs) continue
    if (startMs <= now || startMs > now + WINDOW_MS) continue
    const endMs = parseLocal(a.enrolenddatetime)
    if (endMs > 0 && endMs < now) continue
    if (st.items[acid]) continue
    candidates.push({ acid, name: String(a.name || '活动'), start: startRaw, startMs })
  }
  candidates.sort((x, y) => x.startMs - y.startMs)
  const room = Math.max(0, MAX_ITEMS - Object.keys(st.items).length)
  if (!granted) {
    write(st)
    return
  }

  for (const c of candidates.slice(0, room)) {
    const notifAt = Math.max(c.startMs - LEAD_MS, now + 3000)
    if (notifAt >= c.startMs) continue
    const id = idFor(c.acid)
    try {
      await LocalNotifications.schedule({
        notifications: [
          {
            id,
            title: '活动即将开放报名',
            body: `《${c.name}》按上次同步信息预计 ${fmtStart(c.startMs)} 开放报名，请以学校实际通知为准`,
            channelId: CHANNEL,
            smallIcon: 'ic_stat_erke',
            iconColor: '#2563EB',
            schedule: { at: new Date(notifAt), allowWhileIdle: true },
            extra: { acid: c.acid, kind: 'pre' }
          }
        ]
      })
      st.items[c.acid] = { acid: c.acid, name: c.name, start: c.start, at: notifAt, id }
    } catch {
      /* 单条排不上不影响其他 */
    }
  }
  write(st)
}

let chain: Promise<void> = Promise.resolve()

/** 每次拿到活动列表后调用：只做本地排期/修订，不联网、不申请权限 */
export function ingestActivitiesForPreRemind(list: Activity[]): void {
  if (!list || !list.length) return
  if (!Capacitor.isNativePlatform()) return
  if (!settings.preRemind) return
  const snapshot = list.slice()
  chain = chain.then(() => runIngest(snapshot)).catch(() => {
    /* 预提醒失败不影响主流程 */
  })
}

let installed = false

/** 安装账号切换 / 开关监听（启动时调用一次） */
export function installPreReminders(): void {
  if (installed) return
  installed = true
  onAccountSwitch((uid) => {
    const st = read()
    if (st.owner && st.owner !== uid) void cancelAllPreReminders()
  })
  watch(
    () => settings.preRemind,
    (on) => {
      if (!on) void cancelAllPreReminders()
    }
  )
}
