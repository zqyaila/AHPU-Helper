/**
 * 定位：销假要带经纬度。
 *
 * 两件事：
 *   ① 取当前坐标（原生 GeoFix 插件）
 *   ② 坐标换地址文本（学校请假页用的是百度地图，这里复用它的 ak 做逆地理）
 *
 * 为什么地址也要：销假体里 `reportLocation` 是地址字符串，经纬度只是附带；
 * 后端/前端校验读的就是这段文本。只给坐标不给地址会被判"销假位置信息为空"。
 */
import { registerPlugin } from '@capacitor/core'
import { request } from '@/api/campus/http'

const GeoFix = registerPlugin<any>('GeoFix')

/** 学校请假页用的百度地图 ak（前端硬编码） */
const BAIDU_AK = 'ZxQ1WQz82jvbZPlrPr0KIRaATq6CEQU0'

export interface Fix {
  lat: number
  lng: number
  accuracy: number
  at: number
}

function parseFix(r: any): Fix {
  const lat = Number(r?.lat)
  const lng = Number(r?.lng)
  if (r?.lat == null || r?.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) ||
      Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    throw new Error('没有取到有效坐标')
  }
  return { lat, lng, accuracy: Number(r?.accuracy) || -1, at: Number(r?.at) || Date.now() }
}

/** 取一次当前位置；拿不到会抛错，调用方负责提示 */
export async function currentFix(): Promise<Fix> {
  return parseFix(await GeoFix.get())
}

function coordinateText(fix: Fix) {
  return `当前位置（${fix.lat.toFixed(5)}, ${fix.lng.toFixed(5)}）`
}

export type ApplyLocation = Awaited<ReturnType<typeof currentApplyLocation>>

/** 仅在学校开启 uploadlocation 且用户点提交后调用。不使用宿舍缓存，也不额外向地图服务发送坐标。 */
export async function currentApplyLocation() {
  const raw = await GeoFix.get({ forApply: true })
  const fix = parseFix(raw)
  // 原生插件定位超时时可能回退到很久以前的最后一次位置。
  if (!Number(raw.at) || Date.now() - fix.at > 120_000) throw new Error('定位已过时，请检查定位服务后重试')
  return {
    latitude: fix.lat,
    longitude: fix.lng,
    address: coordinateText(fix),
    systemName: 'Android',
    systemVersion: String(raw.systemVersion || ''),
    model: String(raw.model || '')
  }
}

/**
 * 坐标 → 地址文本。
 *
 * 百度要求 `wgs84ll` 传 GPS 原始坐标；精度不够时它给的是大概位置，
 * 但销假只需要"说得清在哪"，够用。
 */
export async function reverseAddress(fix: Fix): Promise<string> {
  const url =
    `https://api.map.baidu.com/reverse_geocoding/v3/?ak=${BAIDU_AK}` +
    `&output=json&coordtype=wgs84ll&location=${fix.lat},${fix.lng}`
  try {
    const r = await request({ url, follow: true })
    const j = JSON.parse(r.data)
    const a = j?.result?.addressComponent
    const full = j?.result?.formatted_address || ''
    const short = [a?.province, a?.city, a?.district, a?.street].filter(Boolean).join('')
    const addr = String(short || full || '').trim()
    if (addr) return addr
  } catch {
    /* 逆地理失败就退回坐标描述，至少不是空 */
  }
  return coordinateText(fix)
}
