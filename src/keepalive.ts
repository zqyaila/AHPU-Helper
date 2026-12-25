/**
 * 保活：把一个开关和四项系统授权集中管起来。
 *
 * 自动报名的两条路（前台轮询 / 后台闹钟）在国产 ROM 上会被同样三件事掐住：
 * 被电池优化限制、自启动被拦、进程被冻结。这些开关只能由用户在系统设置里打开，
 * App 能做的就是查状态 + 把用户送到对应页面，别让他在设置里瞎找。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ref } from 'vue'
import { ensurePermission as ensureNotifyPermission } from '@/notify'
import { openExactAlarmSettings } from '@/autoEnrol'

const KeepAlive = registerPlugin<any>('KeepAlive')

export const KEEPALIVE_NATIVE = Capacitor.isNativePlatform()

export interface KeepAliveStatus {
  overlay: boolean
  battery: boolean
  notif: boolean
  exact: boolean
  guard: boolean
  guardRunning: boolean
  /** 被划掉后台 / 被系统清掉之后要不要自己回来 */
  revive: boolean
  oem: string
}

/** 最近一次异常退出。crash 有 Java 栈，kill 只有时间（被系统或内存回收清掉，抓不到栈） */
export interface CrashInfo {
  at: number
  time: string
  kind: 'crash' | 'kill'
  msg: string
  stack: string
  device: string
}

/** 需要补齐的项，key 与 fixItem 对应 */
export type KeepAliveKey = 'overlay' | 'battery' | 'exact' | 'autostart'

export const ITEM_TEXT: Record<KeepAliveKey, { title: string; desc: string }> = {
  overlay: {
    title: '悬浮窗权限',
    desc: '部分机型把它当作「允许后台弹窗」，缺了会被限制后台运行'
  },
  battery: {
    title: '忽略电池优化',
    desc: '不加白名单，待机时闹钟会被系统推迟，可能错过开抢'
  },
  exact: {
    title: '精确闹钟',
    desc: '未授权时闹钟只能粗略触发，误差可能到几分钟'
  },
  autostart: {
    title: '自启动管理',
    desc: '被自启动管理拦住时，App 被杀掉之后闹钟不会再被唤起'
  }
}

export async function keepAliveStatus(): Promise<KeepAliveStatus | null> {
  if (!KEEPALIVE_NATIVE) return null
  try {
    const s = await KeepAlive.status()
    return {
      overlay: !!s.overlay,
      battery: !!s.battery,
      notif: !!s.notif,
      exact: !!s.exact,
      guard: !!s.guard,
      guardRunning: !!s.guardRunning,
      revive: s.revive !== false,
      oem: String(s.oem || '')
    }
  } catch {
    return null
  }
}

export async function lastCrash(): Promise<CrashInfo | null> {
  if (!KEEPALIVE_NATIVE) return null
  try {
    const r = await KeepAlive.crashInfo()
    if (!r || !r.has) return null
    return {
      at: Number(r.at || 0),
      time: String(r.time || ''),
      kind: r.kind === 'kill' ? 'kill' : 'crash',
      msg: String(r.msg || ''),
      stack: String(r.stack || ''),
      device: String(r.device || '')
    }
  } catch {
    return null
  }
}

export async function clearCrash(): Promise<void> {
  if (!KEEPALIVE_NATIVE) return
  try {
    await KeepAlive.clearCrash()
  } catch {
    /* 清不掉不影响使用 */
  }
}

export async function setRevive(on: boolean): Promise<boolean> {
  if (!KEEPALIVE_NATIVE) return false
  try {
    const r = await KeepAlive.setRevive({ on })
    return r?.revive !== false
  } catch {
    return !on
  }
}

/** 还差哪几项（自启动没法查状态，只能靠用户自己确认，不计入） */
export function missingOf(s: KeepAliveStatus | null): KeepAliveKey[] {
  if (!s) return []
  const out: KeepAliveKey[] = []
  if (!s.overlay) out.push('overlay')
  if (!s.battery) out.push('battery')
  if (!s.exact) out.push('exact')
  return out
}

export async function fixItem(key: KeepAliveKey): Promise<void> {
  if (!KEEPALIVE_NATIVE) return
  try {
    if (key === 'overlay') await KeepAlive.requestOverlay()
    else if (key === 'battery') await KeepAlive.requestBattery()
    else if (key === 'exact') await openExactAlarmSettings()
    else if (key === 'autostart') await KeepAlive.openAutoStart()
  } catch {
    /* 页面打不开就算了，用户还能自己去设置里找 */
  }
}

export async function openAppDetails(): Promise<void> {
  if (!KEEPALIVE_NATIVE) return
  try {
    await KeepAlive.openAppDetails()
  } catch {
    /* 忽略 */
  }
}

export async function setGuard(on: boolean): Promise<boolean> {
  if (!KEEPALIVE_NATIVE) return false
  try {
    if (on) {
      // 常驻通知本身也需要通知权限，顺手要一下
      await ensureNotifyPermission()
      await KeepAlive.startGuard()
    } else {
      await KeepAlive.stopGuard()
    }
    return on
  } catch {
    return !on
  }
}

/* ---------------- 首次开启自动报名的引导弹窗 ---------------- */

const PROMPT_KEY = 'erke.keepalive.prompted'

/** 弹窗是否打开（组件挂一次，全局共用一个） */
export const promptOpen = ref(false)
/** 弹窗里要展示的缺项 */
export const promptItems = ref<KeepAliveKey[]>([])

/**
 * 用户在开启自动报名时调用。
 * 只在"确实有缺项"且"没提示过"时弹一次——反复弹只会让人直接点掉。
 */
export async function maybePromptKeepAlive() {
  if (!KEEPALIVE_NATIVE) return
  if (localStorage.getItem(PROMPT_KEY) === '1') return
  const s = await keepAliveStatus()
  const miss = missingOf(s)
  if (!miss.length) return
  promptItems.value = miss
  promptOpen.value = true
}

export function dismissKeepAlivePrompt(remember = true) {
  promptOpen.value = false
  if (remember) localStorage.setItem(PROMPT_KEY, '1')
}
