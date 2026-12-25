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
    minutes: Math.max(15, Number(newPush.minutes) || 30),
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

/**
 * 检查一次。
 * `force` 用于用户主动点"立即检查"；回前台自动触发时做 2 分钟节流，
 * 免得用户在几个页面间来回切就把接口刷爆。
 */
export async function checkNow(force = false): Promise<{ ok: boolean; found: number; msg: string }> {
  if (!NATIVE) return { ok: false, found: 0, msg: '仅 App 内可用' }
  if (!force && Date.now() - lastCheckAt < 120_000) {
    return { ok: true, found: 0, msg: '刚刚检查过' }
  }
  const granted = await ensurePermission()
  if (!granted) return { ok: false, found: 0, msg: '没有通知权限，去系统设置里打开' }
  lastCheckAt = Date.now()
  await sync()
  try {
    const r = await NewAct.checkNow()
    return { ok: true, found: Number(r?.found) || 0, msg: String(r?.msg || '') }
  } catch (e: any) {
    return { ok: false, found: 0, msg: e?.message || '检查失败' }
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
}
