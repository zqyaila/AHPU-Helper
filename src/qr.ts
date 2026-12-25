import { Capacitor, registerPlugin } from '@capacitor/core'

const QrScan = registerPlugin<any>('QrScan')

/**
 * 把签到码 content 画成二维码图片（data URL）。
 * 编码放在原生侧做：zxing core 本来就是扫码依赖，前端不必再引一个 QR 库。
 */
export async function renderQr(text: string, size = 720): Promise<string> {
  if (!Capacitor.isNativePlatform()) throw new Error('二维码展示仅在 App 内可用')
  const r = await QrScan.encode({ text, size })
  const url = String(r?.dataUrl || '')
  if (!url) throw new Error('生成二维码失败')
  return url
}
