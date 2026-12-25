/**
 * 应用内更新检查。
 *
 * 更新源：Cloudflare R2 桶 app-releases（公开读取域名）。
 *   - 正常 / dev 包读 latest.json（erke-vX.apk）
 *   - release 精简包读 latest-release.json（erke-vX-release.apk）
 * 清单字段：{ version, notes, file, apkUrl?, size, publishedAt }
 * 下载由原生 AppUpdatePlugin.downloadAndInstall 在应用内完成并调起安装器，不再跳浏览器。
 */
import { IS_RELEASE_EDITION } from '@/edition'

/** R2 桶 app-releases 的公开访问域名（r2.dev 托管域） */
export const R2_PUBLIC = 'https://pub-fda265d7c7ad469f8c42e7fc2505d59b.r2.dev'
const MANIFEST = IS_RELEASE_EDITION ? 'latest-release.json' : 'latest.json'

export interface ReleaseInfo {
  /** 去掉 v 前缀的版本号，如 4.1.0 */
  version: string
  /** 更新说明 */
  notes: string
  /** APK 直链（R2 公开地址） */
  apkUrl: string
  /** 详情页（R2 源没有） */
  pageUrl: string
  publishedAt: string
  /** 字节数 */
  size: number
}

export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 8000)
    let d: any
    try {
      const r = await fetch(`${R2_PUBLIC}/${MANIFEST}?t=${Date.now()}`, {
        cache: 'no-store',
        signal: ac.signal
      })
      if (!r.ok) return null
      d = await r.json()
    } finally {
      clearTimeout(timer)
    }
    if (!d || !d.version) return null
    const file = String(d.file || '')
    let apkUrl = String(d.apkUrl || '')
    if (!apkUrl && /^erke-v[0-9A-Za-z._-]+\.apk$/.test(file)) {
      apkUrl = `${R2_PUBLIC}/${encodeURIComponent(file)}`
    }
    if (!apkUrl) return null
    return {
      version: String(d.version).replace(/^v/i, ''),
      notes: String(d.notes || '').trim(),
      apkUrl,
      pageUrl: '',
      publishedAt: String(d.publishedAt || ''),
      size: Number(d.size || 0)
    }
  } catch {
    return null
  }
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
