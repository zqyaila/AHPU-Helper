/**
 * 全局确认 / 提示弹窗（替代系统原生 confirm/alert）。
 *
 * 用法：
 *   if (await showConfirm({ title: '退出登录', message: '需要重新登录，确定吗？', danger: true })) ...
 *   await showAlert({ title: '已是最新版本', icon: 'success' })
 *
 * 界面由 <AppDialog /> 统一渲染（挂在 App.vue），样式走主题变量 --md-*，
 * 四套内置主题和导入主题都能自动适配。多次调用按顺序排队，不会互相覆盖。
 */
import { ref } from 'vue'

export type DialogIcon = 'info' | 'success' | 'warning' | 'error' | 'question'

export interface DialogOptions {
  /** 标题；只传字符串时默认「请确认」 */
  title?: string
  /** 正文，支持 \n 换行 */
  message?: string
  /** 左上图标类型，默认 confirm 为 question、alert 为 info */
  icon?: DialogIcon
  /** 确定按钮文字，默认「确定」 */
  okText?: string
  /** 取消按钮文字（仅 confirm 有效），默认「取消」 */
  cancelText?: string
  /** 危险操作：确定按钮用错误色 */
  danger?: boolean
}

export interface DialogState {
  id: number
  kind: 'confirm' | 'alert'
  title: string
  message: string
  icon: DialogIcon
  okText: string
  cancelText: string
  danger: boolean
}

interface Pending {
  state: DialogState
  resolve: (ok: boolean) => void
}

const current = ref<DialogState | null>(null)
let active: Pending | null = null
const queue: Pending[] = []
let seq = 0

export const dialogState = current

function next() {
  active = queue.shift() || null
  current.value = active ? active.state : null
}

function open(kind: DialogState['kind'], input: string | DialogOptions, icon: DialogIcon): Promise<boolean> {
  const o: DialogOptions = typeof input === 'string' ? { message: input } : input || {}
  const state: DialogState = {
    id: ++seq,
    kind,
    title: o.title || (kind === 'confirm' ? '请确认' : '提示'),
    message: o.message || '',
    icon: o.icon || icon,
    okText: o.okText || '确定',
    cancelText: o.cancelText || '取消',
    danger: !!o.danger
  }
  return new Promise((resolve) => {
    queue.push({ state, resolve })
    if (!active) next()
  })
}

/** 确认框：确定返回 true，取消/点遮罩返回 false */
export function showConfirm(input: string | DialogOptions): Promise<boolean> {
  return open('confirm', input, 'question')
}

/** 提示框：只有一个「知道了」按钮 */
export function showAlert(input: string | DialogOptions): Promise<void> {
  return open('alert', input, 'info').then(() => undefined)
}

/** 由 AppDialog 调用：结算当前弹窗并切到下一个 */
export function settleDialog(ok: boolean) {
  if (!active) return
  const done = active
  active = null
  current.value = null
  done.resolve(ok)
  next()
}
