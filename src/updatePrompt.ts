/**
 * 应用更新提示的状态与流程。
 *
 * 启动静默检查（checkUpdate）与「我的 → 检查更新」共用：
 *  - 有新版本：打开 App 内更新弹窗（UpdateDialog），点「立即更新」后在应用内下载 APK；
 *  - 下载由原生层多线程分块 + 断点续传完成，可「后台下载」（关弹窗继续下）或「中断下载」（保留进度，之后继续）；
 *  - 下载完成自动打开系统安装器（后台时用通知栏提示点击安装）；
 *  - 没有新版本 / 检查失败：只有手动检查时才提示，启动检查保持安静。
 */
import { reactive } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { fetchLatestRelease, compareVersion, formatSize, type ReleaseInfo } from '@/api/update'
import { showAlert } from '@/core/ui/dialog'
import { IS_DEV_EDITION, IS_RELEASE_EDITION } from '@/edition'
import pkg from '../package.json'

const AppUpdate = registerPlugin<any>('AppUpdate')
const NATIVE = Capacitor.isNativePlatform()

export type UpdatePhase = 'ready' | 'downloading' | 'paused' | 'done' | 'error'

export interface UpdatePromptState {
  open: boolean
  version: string
  current: string
  size: string
  notes: string
  apkUrl: string
  pageUrl: string
  /** ready=待更新；downloading=下载中；paused=已中断（可继续）；done=已下载完成可安装；error=失败可重试 */
  phase: UpdatePhase
  stage: string
  error: string
  /** 下载进度 0-100；total 未知时为 0 */
  progress: number
  received: number
  total: number
  /** 清单里给出的安装包字节数（下载前即可用于校验） */
  expectedSize: number
  /** 清单里给出的安装包 SHA-256（下载完成后由原生校验） */
  sha256: string
  /** 实时下载速度（字节/秒） */
  speed: number
}

export const updatePrompt = reactive<UpdatePromptState>({
  open: false,
  version: '',
  current: '',
  size: '',
  notes: '',
  apkUrl: '',
  pageUrl: '',
  phase: 'ready',
  stage: '',
  error: '',
  progress: 0,
  received: 0,
  total: 0,
  expectedSize: 0,
  sha256: '',
  speed: 0
})

function apkName(version: string): string {
  const suffix = IS_DEV_EDITION ? '-dev' : IS_RELEASE_EDITION ? '-release' : ''
  return `erke-v${version}${suffix}.apk`
}

let listenersHooked = false
function hookNativeListeners(): void {
  if (!NATIVE || listenersHooked) return
  listenersHooked = true
  try {
    AppUpdate.addListener('downloadProgress', (d: any) => {
      if (!d) return
      const total = Number(d.total || 0)
      const received = Number(d.received || 0)
      const speed = Math.max(0, Number(d.speed || 0))
      if (updatePrompt.phase === 'ready' || updatePrompt.phase === 'done') {
        // 没走 startUpdate 却收到下载事件（如恢复任务）：回到下载中
        if (!updatePrompt.version) return
        updatePrompt.phase = 'downloading'
      }
      if (total > 0) {
        updatePrompt.total = total
        updatePrompt.received = received
        updatePrompt.progress = Math.max(0, Math.min(100, Math.round((received / total) * 100)))
        if (!updatePrompt.size) updatePrompt.size = formatSize(total)
      } else if (d.percent != null) {
        updatePrompt.progress = Math.max(0, Math.min(100, Math.round(Number(d.percent))))
      }
      updatePrompt.speed = speed
      if (updatePrompt.phase === 'downloading') {
        updatePrompt.stage = total > 0 ? `正在下载 ${updatePrompt.progress}%` : '正在连接更新服务器…'
      }
    })
    AppUpdate.addListener('downloadState', (s: any) => {
      if (!s) return
      applyNativeState(s)
    })
  } catch {
    /* 老版本没有这些事件也不影响其它功能 */
  }
}
hookNativeListeners()

function applyNativeState(s: any): void {
  const st = String(s?.state || '')
  if (!st || st === 'idle') return
  const ver = String(s.version || '')
  if (ver) updatePrompt.version = ver
  if (s.url) updatePrompt.apkUrl = String(s.url)
  updatePrompt.current = pkg.version
  const total = Number(s.total || 0)
  const received = Number(s.received || 0)
  if (total > 0) {
    updatePrompt.total = total
    updatePrompt.received = Math.min(total, Math.max(0, received))
    updatePrompt.progress = Math.max(0, Math.min(100, Math.round((updatePrompt.received / total) * 100)))
    updatePrompt.size = formatSize(total)
  } else if (s.percent != null) {
    updatePrompt.progress = Math.max(0, Math.min(100, Math.round(Number(s.percent))))
  }
  updatePrompt.speed = Math.max(0, Number(s.speed || 0))
  if (st === 'downloading') {
    updatePrompt.phase = 'downloading'
    updatePrompt.error = ''
    updatePrompt.stage = total > 0 ? `正在下载 ${updatePrompt.progress}%` : '正在连接更新服务器…'
  } else if (st === 'paused') {
    updatePrompt.phase = 'paused'
    updatePrompt.error = ''
    updatePrompt.stage = ''
    updatePrompt.speed = 0
  } else if (st === 'done' || s.downloaded) {
    updatePrompt.phase = 'done'
    updatePrompt.error = ''
    updatePrompt.stage = ''
    updatePrompt.speed = 0
    updatePrompt.progress = 100
    if (total > 0) updatePrompt.received = total
  } else if (st === 'error') {
    updatePrompt.phase = 'error'
    updatePrompt.error = String(s.error || '下载失败，请稍后再试')
    updatePrompt.stage = ''
    updatePrompt.speed = 0
  }
}

/**
 * 与原生层对齐一次状态（启动/回到前台/打开检查更新时调用）。
 *  - 已经下载的版本 ≤ 当前版本：清掉旧缓存；
 *  - 有进行中/已中断/已下载的新版本：同步到 updatePrompt；
 *  - 已下载完成且 openWhenDone：自动打开弹窗提示安装。
 */
export async function restoreUpdateTask(openWhenDone = true): Promise<void> {
  if (!NATIVE) return
  let s: any
  try {
    s = await AppUpdate.getState()
  } catch {
    return
  }
  const st = String(s?.state || 'idle')
  if (st === 'idle') return
  const ver = String(s?.version || '')
  if (ver && compareVersion(ver, pkg.version) <= 0) {
    if (st === 'done') {
      try {
        await AppUpdate.discardDownloaded()
      } catch {
        /* 忽略清理失败 */
      }
    }
    return
  }
  applyNativeState(s)
  if (st === 'done' && openWhenDone) {
    updatePrompt.open = true
  }
}

// 从后台回到前台时同步一次下载状态（后台下载完成/被系统暂停都能及时反映）
if (NATIVE && typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void restoreUpdateTask(true)
  })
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
    phase: 'ready',
    stage: '',
    error: '',
    progress: 0,
    received: 0,
    total: 0,
    expectedSize: Number(r.size || 0),
    sha256: String(r.sha256 || ''),
    speed: 0
  })
}

/** 关闭弹窗：下载中关闭 = 转后台继续下载；其它状态只是收起弹窗 */
export function closeUpdatePrompt(): void {
  updatePrompt.open = false
}

/** 开始 / 继续下载；已下载完成时改为打开安装器 */
export async function startUpdate(): Promise<void> {
  if (!updatePrompt.open && updatePrompt.phase !== 'ready') return
  if (updatePrompt.phase === 'downloading') return
  if (updatePrompt.phase === 'done') {
    await installUpdate()
    return
  }
  updatePrompt.error = ''
  if (!NATIVE) {
    if (updatePrompt.apkUrl) window.open(updatePrompt.apkUrl, '_blank')
    updatePrompt.open = false
    return
  }
  hookNativeListeners()
  const resuming = updatePrompt.phase === 'paused' || updatePrompt.phase === 'error'
  updatePrompt.phase = 'downloading'
  updatePrompt.speed = 0
  if (!resuming) {
    updatePrompt.progress = 0
    updatePrompt.received = 0
    updatePrompt.total = 0
  }
  updatePrompt.stage = updatePrompt.total > 0 ? `正在下载 ${updatePrompt.progress}%` : '正在连接更新服务器…'
  try {
    await AppUpdate.startDownload({
      url: updatePrompt.apkUrl,
      name: apkName(updatePrompt.version),
      version: updatePrompt.version,
      sha256: updatePrompt.sha256,
      size: updatePrompt.expectedSize
    })
  } catch (e: any) {
    updatePrompt.phase = updatePrompt.progress > 0 ? 'paused' : 'error'
    updatePrompt.speed = 0
    updatePrompt.stage = ''
    updatePrompt.error = e?.message || '无法开始下载，请稍后再试'
  }
}

/** 中断下载：原生保留已下载分块（断点），之后点「继续下载」接着下 */
export async function pauseUpdate(): Promise<void> {
  if (!NATIVE || updatePrompt.phase !== 'downloading') return
  try {
    await AppUpdate.pauseDownload()
  } catch {
    /* 事件会带状态回来 */
  }
  // 原生事件通常会立刻回来；这里兜底避免按钮看起来没反应
  setTimeout(() => {
    if (updatePrompt.phase === 'downloading') {
      updatePrompt.phase = 'paused'
      updatePrompt.speed = 0
      updatePrompt.stage = ''
    }
  }, 1600)
}

/** 安装已下载完成的更新包 */
export async function installUpdate(): Promise<void> {
  if (!NATIVE) return
  try {
    await AppUpdate.installDownloaded()
    updatePrompt.open = false
  } catch (e: any) {
    const msg = e?.message || '打开安装器失败，请重试'
    // 校验失败（损坏包已删）时回到可重试下载的状态；权限未开则保留 done 等用户授权回来再点安装
    if (/校验失败|还没有下载完成的更新包/.test(msg)) {
      updatePrompt.phase = 'error'
      updatePrompt.error = msg
      updatePrompt.progress = 0
      updatePrompt.received = 0
      updatePrompt.total = 0
      updatePrompt.speed = 0
    }
    await showAlert({ title: '安装更新', message: msg, icon: 'warning' })
  }
}

/**
 * 检查更新。
 * @param manual true = 用户主动点的（没有新版本/失败都要给提示）
 */
export async function checkUpdate(manual = false): Promise<'shown' | 'latest' | 'error'> {
  if (NATIVE) {
    await restoreUpdateTask(false)
    const phase = updatePrompt.phase
    const newer = compareVersion(updatePrompt.version || '0', pkg.version) > 0
    if (newer) {
      if (phase === 'downloading') {
        if (manual) updatePrompt.open = true
        return 'shown'
      }
      if (phase === 'paused') {
        if (manual) updatePrompt.open = true
        return 'shown'
      }
      if (phase === 'done') {
        updatePrompt.open = true
        return 'shown'
      }
      if (phase === 'error') {
        if (manual) updatePrompt.open = true
        return 'shown'
      }
    }
  }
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
