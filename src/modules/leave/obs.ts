/**
 * 请假附件（只支持图片）。
 *
 * 学校端走腾讯 COS 直传：
 *   ① getUploadPolicy({fileType:1}) → host / policy / formData
 *   ② multipart POST 到 host（原生 ObsUpload 插件，CapacitorHttp 发不了二进制分段）
 *   ③ previewAttachment({ossKey}) → 240 秒签名 URL（这个才是 applyAttach 里的 url）
 *
 * 只做图片：请假附件本来就是拍照证明，通用文件选择器在这里只会让用户传错东西。
 */
import { registerPlugin } from '@capacitor/core'
import { leaveCall, type LeaveCred } from './api'

const ObsUpload = registerPlugin<any>('ObsUpload')

/** 上传前压一下：原图 3-8MB，压到 1600px/0.82 一般 300KB 内，学校也更快收 */
export async function compressImage(file: File): Promise<{ base64: string; preview: string }> {
  const dataUrl = await readAsDataURL(file)
  const img = await loadImage(dataUrl)

  const maxSide = 1600
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))

  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return { base64: stripPrefix(dataUrl), preview: dataUrl }
  ctx.drawImage(img, 0, 0, w, h)

  const out = canvas.toDataURL('image/jpeg', 0.82)
  return { base64: stripPrefix(out), preview: out }
}

function stripPrefix(dataUrl: string): string {
  const i = dataUrl.indexOf(',')
  return i >= 0 ? dataUrl.slice(i + 1) : dataUrl
}

function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result || ''))
    r.onerror = () => reject(new Error('读不到这张图片'))
    r.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片打不开，换一张试试'))
    img.src = src
  })
}

/** 传一张图，返回可直接放进 applyAttach 的签名 URL */
export async function uploadLeaveImage(cred: LeaveCred, base64: string): Promise<string> {
  const policy: any = await leaveCall(cred, '/obs/getUploadPolicy', { fileType: 1 })
  if (!policy?.host) throw new Error('没有拿到上传地址（getUploadPolicy 返回异常）')

  const fields = typeof policy.formData === 'string' ? JSON.parse(policy.formData) : (policy.formData || {})
  if (!fields.key) throw new Error('上传策略里没有 key')

  const res = await ObsUpload.post({
    url: String(policy.host),
    fields,
    fileName: 'leave.jpg',
    mime: 'image/jpeg',
    base64
  })
  const status = Number(res?.status) || 0
  if (status < 200 || status >= 300) {
    throw new Error(`图片上传失败（HTTP ${status}）`)
  }

  // 只有 previewAttachment 换出来的地址才带签名，applyAttach 认的是它
  const url = await leaveCall<string>(cred, '/obs/previewAttachment', { ossKey: fields.key })
  if (typeof url !== 'string' || !url) throw new Error('没有拿到图片地址')
  return url
}
