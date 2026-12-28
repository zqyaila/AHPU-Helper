/**
 * 新活动推送：筛选范围内冒出新活动时发通知。
 *
 * 为什么主体在原生（`NewActPlugin` / `NewActReceiver`）：
 * 用户要的是"不用打开 App 也能收到"，而网页层的定时器在后台会被冻死。
 * 所以这里只负责**把判定所需的一切喂给原生**——当前账号的 cookie、筛选条件、
 * 检查间隔——真正拉列表、比对、发通知都在原生做。
 *
 * 好处是"上次的快照"只有一份（原生 SharedPreferences），不会出现前台和后台
 * 各记一套、互相把对方推过的又推一遍。
 *
 * 原生那一侧的判定口径（v3.20 起）：
 *   拉「可报名」+「最新发布」两路 → 合成候选集 → 和上次快照逐条 diff →
 *   新增的推；上次还是"即将报名"、这次变成"可报名"的，也推（等于开抢提醒）。
 */
import { reactive, watch } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { currentAccount, onAccountSwitch } from '@/store/account'
import { settings } from '@/store/settings'
import { ensurePermission } from '@/notify'
import { reloginFor } from '@/session'

const KEY = 'erke.newpush.v1'
const NATIVE = Capacitor.isNativePlatform()
const NewAct = registerPlugin<any>('NewAct')

interface PushConfig {
  on: boolean
  /** 后台检查间隔（分钟）。下限 5——Doze 对 allowWhileIdle 的配额大约就是 9 分钟 */
  minutes: number
}

function read(): PushConfig {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const o = JSON.parse(raw) || {}
      return {
        on: o.on !== false,
        minutes: Math.max(5, Number(o.minutes) || 30)
      }
    }
  } catch {
    /* 坏数据按默认来 */
  }
  return { on: true, minutes: 30 }
}

export const newPush = reactive<PushConfig>(read())

/** 间隔下限 5 分钟（与原生 MIN_MINUTES 一致），上限一天；非法输入回落到 30 */
function clampMinutes(v: unknown): number {
  const n = Math.round(Number(v))
  if (!Number.isFinite(n)) return 30
  return Math.min(1440, Math.max(5, n))
}

watch(
  () => newPush.minutes,
  (v) => {
    const c = clampMinutes(v)
    if (c !== newPush.minutes) newPush.minutes = c
  }
)

watch(
  newPush,
  (v) => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ on: v.on, minutes: v.minutes }))
    } catch {
      /* 存不上就回默认值 */
    }
    sync()
  },
  { deep: true }
)

/** 原生要的载荷：谁、用哪个会话、按什么条件筛、多久看一次 */
function payload() {
  const acc = currentAccount.value
  return {
    uid: acc?.uid || '',
    cookie: acc?.cookie || '',
    on: !!newPush.on && !!acc?.uid,
    minutes: clampMinutes(newPush.minutes),
    filterOn: !!settings.filterEnabled,
    // 新筛选：5 维度 × 校级/院级/班级 三套，整份 JSON 交给原生按同一口径判定
    filters: JSON.stringify(settings.filters || {})
  }
}

let syncing = false
let pending = false

/**
 * 把当前配置推给原生。没登录、非原生环境直接跳过。
 * 配置没变时原生侧也只是重写一遍 SP，开销可以忽略。
 */
export async function sync(): Promise<void> {
  if (!NATIVE) return
  if (syncing) {
    pending = true
    return
  }
  syncing = true
  try {
    await NewAct.configure(payload())
  } catch {
    /* 原生插件缺失（旧包）时静默跳过，不影响主流程 */
  } finally {
    syncing = false
    if (pending) {
      pending = false
      sync()
    }
  }
}

let lastCheckAt = 0

export type PushCheckStatus =
  | 'OK'
  | 'RENEWED'
  | 'RETRY_LATER'
  | 'FORBIDDEN'
  | 'NEED_LOGIN'
  | 'WRONG_ACCOUNT'
  | 'SIGNED_OUT'
  | 'IN_PROGRESS'
  | 'DISCARDED'
  | 'UNKNOWN'

export interface PushHistoryItem {
  at: number
  status: string
  found: number
  total: number
  msg: string
}

export interface PushStatus {
  on: boolean
  minutes: number
  lastAt: number
  lastStatus: string
  lastFound: number
  lastTotal: number
  lastMsg: string
  /** 后台最近一次检查确认需要重新登录/身份不一致（已暂停，等用户重新认证） */
  needLogin: boolean
  pausedStatus: string
  failCount: number
  lastSuccessAt: number
  lastRenewAt: number
  lastRenewMsg: string
  lastProbeAt: number
  lastProbeStatus: string
  lastProbeMsg: string
  /** 下一次已排好的后台检查时间（毫秒时间戳，0=未安排） */
  nextAt: number
  history: PushHistoryItem[]
}

/** 读原生侧保存的推送运行状态（上次检查、下次计划、历史），NATIVE 不可用返回 null */
export async function pushState(): Promise<PushStatus | null> {
  if (!NATIVE) return null
  try {
    const r = await NewAct.state()
    const rawHist = Array.isArray(r?.history) ? r.history : []
    const history: PushHistoryItem[] = rawHist.map((h: any) => ({
      at: Number(h?.at) || 0,
      status: String(h?.status || ''),
      found: Number(h?.found) || 0,
      total: Number(h?.total) || 0,
      msg: String(h?.msg || '')
    }))
    return {
      on: r?.on !== false,
      minutes: Number(r?.minutes) || 30,
      lastAt: Number(r?.lastAt) || 0,
      lastStatus: String(r?.lastStatus || ''),
      lastFound: Number(r?.lastFound) || 0,
      lastTotal: Number(r?.lastTotal) || 0,
      lastMsg: String(r?.lastMsg || ''),
      needLogin: !!r?.needLogin,
      pausedStatus: String(r?.pausedStatus || ''),
      failCount: Number(r?.failCount) || 0,
      lastSuccessAt: Number(r?.lastSuccessAt) || 0,
      lastRenewAt: Number(r?.lastRenewAt) || 0,
      lastRenewMsg: String(r?.lastRenewMsg || ''),
      lastProbeAt: Number(r?.lastProbeAt) || 0,
      lastProbeStatus: String(r?.lastProbeStatus || ''),
      lastProbeMsg: String(r?.lastProbeMsg || ''),
      nextAt: Number(r?.nextAt) || 0,
      history
    }
  } catch {
    return null
  }
}

export function statusMsg(status: string, msg?: string): string {
  if (msg) return msg
  switch (status) {
    case 'OK':
    case 'RENEWED':
      return '检查完成'
    case 'RETRY_LATER':
      return '网络暂时不可用，保留上次结果，稍后重试'
    case 'FORBIDDEN':
      return '当前账号无权访问活动列表'
    case 'NEED_LOGIN':
      return '活动提醒已暂停，请重新登录后恢复'
    case 'WRONG_ACCOUNT':
      return '续期后的账号不一致，已暂停；请重新登录后恢复'
    case 'SIGNED_OUT':
      return '尚未登录或推送未开启'
    case 'IN_PROGRESS':
      return '已有检查正在进行'
    case 'DISCARDED':
      return '账号已切换，已忽略旧结果'
    default:
      return '未能确认检查结果'
  }
}

async function runNativeCheck(): Promise<any> {
  try {
    return await NewAct.checkNow()
  } catch (e: any) {
    return { ok: false, found: 0, status: 'RETRY_LATER', msg: e?.message || '检查失败' }
  }
}

function normalizeStatus(r: any): PushCheckStatus {
  const s = String(r?.status || '')
  if (s) return s as PushCheckStatus
  // 兼容旧原生包：只有 ok / needLogin / msg
  if (r?.needLogin) return 'NEED_LOGIN'
  if (r?.ok === true) return 'OK'
  return 'RETRY_LATER'
}

export interface CheckResult {
  ok: boolean
  found: number
  msg: string
  /** 原生结构化结果：OK / RENEWED / RETRY_LATER / FORBIDDEN / NEED_LOGIN ... */
  status: PushCheckStatus
  needLogin?: boolean
}

/**
 * 检查一次。前后台都走原生同一个会话门（ActivitySession），这里不再自动启动 WebView 续登录：
 * 页面不可见时的无交互续期必须由学校正式授权接口提供；当前学校 CAS 未提供，
 * 明确失效时原生返回 NEED_LOGIN 并暂停，提示用户点「重新登录恢复」处理。
 * `force` 用于用户主动点"立即检查"；自动触发做 2 分钟节流。
 */
export async function checkNow(force = false): Promise<CheckResult> {
  if (!NATIVE) return { ok: false, found: 0, msg: '仅 App 内可用', status: 'SIGNED_OUT' }
  if (!force && Date.now() - lastCheckAt < 120_000) {
    return { ok: true, found: 0, msg: '刚刚检查过', status: 'OK' }
  }
  // 用户主动点：申请一次通知权限；即使拒绝也继续，让原生把「权限没开」和待通知的活动记下来
  if (force) await ensurePermission().catch(() => false)
  lastCheckAt = Date.now()
  await sync()
  const r = await runNativeCheck()
  const status = normalizeStatus(r)
  const found = Number(r?.found) || 0
  const ok = r?.ok !== false && !r?.needLogin && (status === 'OK' || status === 'RENEWED')
  const msg = statusMsg(status, String(r?.msg || ''))
  return {
    ok,
    found,
    msg,
    status,
    needLogin: status === 'NEED_LOGIN' || status === 'WRONG_ACCOUNT'
  }
}

/** 用户主动点「重新登录恢复」：走学校登录页（CAS 还有会话时自动通过），成功后解除暂停并重查一次 */
export async function repairPushSession(interactive = true): Promise<{ ok: boolean; msg: string; status?: PushCheckStatus }> {
  if (!NATIVE) return { ok: false, msg: '仅 App 内可用' }
  const uid = currentAccount.value?.uid || ''
  if (!uid) return { ok: false, msg: '还没有登录' }
  const rr = await reloginFor(uid, { force: true, interactive }).catch(() => null)
  if (!rr?.ok) return { ok: false, msg: rr?.reason || '重新登录失败' }
  await sync()
  // 即使 cookie 字符串恰好没变，也显式解除暂停并重建会话门
  try {
    await NewAct.resume()
  } catch {
    /* 旧原生包没有 resume 时退回 configure 的效果 */
  }
  const r = await runNativeCheck()
  const status = normalizeStatus(r)
  const ok = r?.ok !== false && !r?.needLogin && (status === 'OK' || status === 'RENEWED')
  const msg = statusMsg(status, String(r?.msg || ''))
  return { ok, status, msg: ok ? `已恢复登录 · ${msg}` : msg }
}

export interface ProbeResult {
  status: PushCheckStatus
  msg: string
  at: number
}

/** 登录健康中心：单页只读探测当前登录状态（不改快照、不发通知） */
export async function probePushSession(): Promise<ProbeResult | null> {
  if (!NATIVE) return null
  try {
    const r = await NewAct.probe()
    return {
      status: normalizeStatus(r),
      msg: String(r?.msg || ''),
      at: Number(r?.at) || Date.now()
    }
  } catch {
    return null
  }
}

/** 发送一条测试通知（设置页按钮用） */
export async function testNotification(): Promise<{ ok: boolean; msg: string }> {
  if (!NATIVE) return { ok: false, msg: '仅 App 内可用' }
  await ensurePermission().catch(() => false)
  try {
    const r = await NewAct.testNotify()
    return { ok: r?.ok !== false, msg: String(r?.msg || '') }
  } catch (e: any) {
    return { ok: false, msg: e?.message || '发送测试通知失败' }
  }
}

let fgTimer: ReturnType<typeof setInterval> | null = null

/**
 * App 在前台时每 2 分钟自己看一次。
 *
 * 后台闹钟最快也要 5 分钟（Doze 下更久），但用户盯着屏幕的时候没必要等那么久——
 * 前台轮询不花额外的电，也不受闹钟配额限制。切到后台就自动不跑了。
 */
export function startForegroundWatch() {
  if (!NATIVE || fgTimer) return
  fgTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && newPush.on) checkNow(false)
  }, 120_000)
}

/** 关掉推送时顺手取消原生闹钟 */
export async function stop(): Promise<void> {
  if (!NATIVE) return
  try {
    await NewAct.stop()
  } catch {
    /* 忽略 */
  }
}

export interface ChannelState {
  /** 系统里的总通知开关 */
  enabled: boolean
  /** 渠道重要性：4/5 = 会弹横幅；3 = 只进通知栏；2 以下 = 静默；-1 = 还没建出来 */
  importance: number
}

/**
 * 读通知渠道的真实状态。
 * 横幅（QQ 那种顶部弹出）不只看代码里的 IMPORTANCE_HIGH——渠道一旦创建，
 * 用户在系统里改过就按系统的来，代码再改 importance 也不生效，只能读出来告诉他。
 */
export async function channelState(): Promise<ChannelState | null> {
  if (!NATIVE) return null
  try {
    const r = await NewAct.channelState()
    return { enabled: r?.enabled !== false, importance: Number(r?.importance ?? -1) }
  } catch {
    return null
  }
}

/** 跳到系统里的本应用通知设置（开「悬浮通知 / 横幅」用） */
export async function openSystemNotificationSettings(): Promise<void> {
  if (!NATIVE) return
  try {
    await NewAct.openNotificationSettings()
  } catch {
    /* 忽略 */
  }
}

let installed = false

/**
 * 装好自动同步：
 * - 账号切换、筛选条件变化 → 重新下发配置
 * - App 回到前台 → 立即检查一次（后台闹钟可能被系统推迟，回前台是最好的补课时机）
 * 只在 main.ts 调一次。
 */
export function installNewPush() {
  if (installed) return
  installed = true

  let timer: any = 0
  const later = (ms = 1500) => {
    clearTimeout(timer)
    timer = setTimeout(() => sync(), ms)
  }

  watch(
    [
      () => settings.filterEnabled,
      () => JSON.stringify(settings.filters),
      () => currentAccount.value?.uid || '',
      // 静默重登会换 cookie，新 cookie 必须尽快下发，否则后台检查会一直判"登录失效"
      () => currentAccount.value?.cookie || ''
    ],
    () => later()
  )

  onAccountSwitch(() => later(300))

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && newPush.on) {
        // 回到前台是最好的补课时机（后台闹钟常被系统推迟）。checkNow 内部会先 sync
        checkNow().catch(() => {})
      }
    })
  }

  // 开关一打开就去要通知权限，别等第一次推送时才发现没授权
  watch(
    () => newPush.on,
    (on) => {
      if (on) ensurePermission().catch(() => {})
    }
  )

  // 推送是默认开启的，watch 不会因为初始值 true 而触发，所以这里补一次
  if (newPush.on) ensurePermission().catch(() => {})

  // 冷启动也来一次：登录态是从本地恢复的，原生那边可能还没配置
  later(2500)
  // 启动后补一次前台检查（已暂停时原生直接返回 NEED_LOGIN，不重复联网）
  setTimeout(() => {
    if (newPush.on && document.visibilityState === 'visible') checkNow().catch(() => {})
  }, 3500)
}
