/**
 * 应用更新提示的状态与流程。
 *
 * 启动静默检查（checkUpdate）与「我的 → 检查更新」共用：
 *  - 有新版本：打开 App 内更新弹窗（UpdateDialog），点「立即更新」后在应用内下载 APK 并调起系统安装器（不跳浏览器）；
 *  - 没有新版本 / 检查失败：只有手动检查时才提示，启动检查保持安静。
 */
import { reactive } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { fetchLatestRelease, compareVersion, formatSize, type ReleaseInfo } from '@/api/update'
import { showAlert } from '@/core/ui/dialog'
import { IS_RELEASE_EDITION } from '@/edition'
import pkg from '../package.json'

const AppUpdate = registerPlugin<any>('AppUpdate')

export interface UpdatePromptState {
  open: boolean
  version: string
  current: string
  size: string
  notes: string
  apkUrl: string
  pageUrl: string
  /** 正在下载 / 打开安装器：按钮转圈、禁止关闭 */
  busy: boolean
  stage: string
  error: string
  /** 下载进度 0-100；-1 表示还没收到进度（准备中 / 无法统计总大小） */
  progress: number
  received: number
  total: number
}

export const updatePrompt = reactive<UpdatePromptState>({
  open: false,
  version: '',
  current: '',
  size: '',
  notes: '',
  apkUrl: '',
  pageUrl: '',
  busy: false,
  stage: '',
  error: '',
  progress: -1,
  received: 0,
  total: 0
})

let progressHooked = false
function hookProgress(): void {
  if (progressHooked) return
  progressHooked = true
  try {
    AppUpdate.addListener('downloadProgress', (d: any) => {
      if (!updatePrompt.busy) return
      const total = Number(d?.total || 0)
      const received = Number(d?.received || 0)
      if (total > 0) {
        updatePrompt.total = total
        updatePrompt.received = received
        updatePrompt.progress = Math.max(0, Math.min(100, Math.round((received / total) * 100)))
      } else if (d?.percent != null) {
        updatePrompt.progress = Math.max(0, Math.min(100, Math.round(Number(d.percent))))
      }
      if (updatePrompt.progress >= 0) {
        updatePrompt.stage = `正在应用内下载新版本 ${updatePrompt.progress}%`
      }
    })
  } catch {
    /* 老版本没有进度事件也不影响下载 */
  }
}

export function openUpdatePrompt(r: ReleaseInfo): void {
  Object.assign(updatePrompt, {
    open: true,
    version: r.version,
    current: pkg.version,
    size: formatSize(r.size),
    notes: r.notes || '',
    apkUrl: r.apkUrl,
    pageUrl: r.pageUrl,
    busy: false,
    stage: '',
    error: '',
    progress: -1,
    received: 0,
    total: 0
  })
}

export function closeUpdatePrompt(): void {
  if (updatePrompt.busy) return
  updatePrompt.open = false
}

/** 点「立即更新」：应用内下载新 APK 并调起系统安装器；浏览器环境才退回新窗口下载 */
export async function startUpdate(): Promise<void> {
  if (updatePrompt.busy || !updatePrompt.open) return
  updatePrompt.busy = true
  updatePrompt.error = ''
  updatePrompt.progress = -1
  updatePrompt.received = 0
  updatePrompt.total = 0
  updatePrompt.stage = '准备下载新版本…'
  try {
    if (Capacitor.isNativePlatform()) {
      hookProgress()
      const name = `erke-v${updatePrompt.version}${IS_RELEASE_EDITION ? '-release' : ''}.apk`
      await AppUpdate.downloadAndInstall({ url: updatePrompt.apkUrl, name })
      updatePrompt.busy = false
      updatePrompt.stage = ''
      updatePrompt.progress = -1
      updatePrompt.open = false
    } else {
      window.open(updatePrompt.apkUrl, '_blank')
      updatePrompt.busy = false
      updatePrompt.stage = ''
      updatePrompt.open = false
    }
  } catch (e: any) {
    updatePrompt.busy = false
    updatePrompt.stage = ''
    updatePrompt.error = e?.message || '下载失败，请稍后再试'
  }
}

/**
 * 检查更新。
 * @param manual true = 用户主动点的（没有新版本/失败都要给提示）
 */
export async function checkUpdate(manual = false): Promise<'shown' | 'latest' | 'error'> {
  try {
    const r = await fetchLatestRelease()
    if (!r) {
      if (manual) await showAlert({ title: '检查更新失败', message: '请确认网络可用后重试', icon: 'warning' })
      return 'error'
    }
    if (compareVersion(r.version, pkg.version) <= 0) {
      if (manual) await showAlert({ title: '已是最新版本', message: `当前版本 v${pkg.version}`, icon: 'success' })
      return 'latest'
    }
    openUpdatePrompt(r)
    return 'shown'
  } catch (e: any) {
    if (manual) {
      await showAlert({ title: '检查更新失败', message: e?.message || '请确认网络可用后重试', icon: 'warning' })
    }
    return 'error'
  }
}
