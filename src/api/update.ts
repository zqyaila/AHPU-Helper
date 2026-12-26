/**
 * 应用内更新检查。
 *
 * 更新源：Cloudflare R2 桶 app-releases。
 *   - 首选自定义域名 https://release.lsla.top（绑定同一个 R2 桶，比 r2.dev 公共域更快、更稳）；
 *   - 自定义域不可用时回退到 r2.dev 公开域；
 *   - dev 包读 latest-dev.json（只更新到 erke-vX-dev.apk）
 *   - 正常包读 latest.json（erke-vX.apk）
 *   - release 精简包读 latest-release.json（erke-vX-release.apk）
 * 清单字段：{ version, notes, file, apkUrl?, size, publishedAt }
 * 下载由原生 AppUpdatePlugin.startDownload 在应用内完成并调起安装器，不再跳浏览器。
 */
import { UPDATE_MANIFEST } from '@/edition'

/** R2 桶 app-releases 的自定义访问域名（首选） */
export const R2_PUBLIC = 'https://release.lsla.top'
/** r2.dev 公开访问域名（兜底） */
export const R2_FALLBACK = 'https://pub-fda265d7c7ad469f8c42e7fc2505d59b.r2.dev'
const MANIFEST = UPDATE_MANIFEST

export interface ReleaseInfo {
  /** 去掉 v 前缀的版本号，如 4.1.0 */
  version: string
  /** 更新说明 */
  notes: string
  /** APK 直链 */
  apkUrl: string
  /** 详情页（R2 源没有） */
  pageUrl: string
  publishedAt: string
  /** 字节数 */
  size: number
  /** 安装包 SHA-256（下载后原生校验，防篡改/损坏） */
  sha256: string
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<any | null> {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, { cache: 'no-store', signal: ac.signal })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** 把清单里的下载地址统一到本次实际拉取清单的域名（自定义域优先，失败时回退 r2.dev） */
function alignApkHost(apkUrl: string, manifestHost: string): string {
  if (manifestHost === R2_PUBLIC && apkUrl.startsWith(R2_FALLBACK)) {
    return R2_PUBLIC + apkUrl.slice(R2_FALLBACK.length)
  }
  if (manifestHost === R2_FALLBACK && apkUrl.startsWith(R2_PUBLIC)) {
    return R2_FALLBACK + apkUrl.slice(R2_PUBLIC.length)
  }
  return apkUrl
}

export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  for (const host of [R2_PUBLIC, R2_FALLBACK]) {
    const d = await fetchJson(`${host}/${MANIFEST}?t=${Date.now()}`)
    if (!d || !d.version) continue
    const file = String(d.file || '')
    let apkUrl = String(d.apkUrl || '')
    if (!apkUrl && /^erke-v[0-9A-Za-z._-]+\.apk$/.test(file)) {
      apkUrl = `${host}/${encodeURIComponent(file)}`
    }
    if (!apkUrl) continue
    apkUrl = alignApkHost(apkUrl, host)
    return {
      version: String(d.version).replace(/^v/i, ''),
      notes: String(d.notes || '').trim(),
      apkUrl,
      pageUrl: '',
      publishedAt: String(d.publishedAt || ''),
      size: Number(d.size || 0),
      sha256: String(d.sha256 || '').trim().toLowerCase()
    }
  }
  return null
}

/** 语义化版本比较：a > b 返回正数 */
export function compareVersion(a: string, b: string): number {
  const pa = String(a)
    .split('.')
    .map((x) => parseInt(x, 10) || 0)
  const pb = String(b)
    .split('.')
    .map((x) => parseInt(x, 10) || 0)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x - y
  }
  return 0
}

export function formatSize(bytes: number): string {
  if (!bytes) return ''
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}
