/**
 * 坐标换算与销假范围判断（纯函数，便于离线测试）。
 *
 * 学校销假范围（detailOther.reportPlaces）与销假接口的经纬度使用百度 BD-09 坐标系，
 * 而 Android 系统定位返回 WGS-84 原始坐标。直接把 WGS-84 提交过去会偏差近 1 公里，
 * 落不进 370~480 米的销假范围，服务端会判定位置异常。
 */

export interface ReportPlace {
  address: string
  longitude: number
  latitude: number
  radius: number
}

export interface ScopeResult {
  /** 是否位于任一销假范围内（没有配置范围时视为不限） */
  inScope: boolean
  /** 用于提交的百度 BD-09 坐标 */
  latitude: number
  longitude: number
  /** 最近的销假地点与距离（米） */
  place: ReportPlace | null
  distance: number
  /** 是否经过坐标系换算 */
  converted: boolean
}

const PI = Math.PI
const A = 6378245.0
const EE = 0.00669342162296594323
const X_PI = (PI * 3000.0) / 180.0

function outOfChina(lat: number, lng: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0
  return ret
}

function transformLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0
  return ret
}

/** WGS-84 → GCJ-02（火星坐标） */
export function wgs84ToGcj02(lat: number, lng: number): { lat: number; lng: number } {
  if (outOfChina(lat, lng)) return { lat, lng }
  let dLat = transformLat(lng - 105.0, lat - 35.0)
  let dLng = transformLng(lng - 105.0, lat - 35.0)
  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI)
  return { lat: lat + dLat, lng: lng + dLng }
}

/** GCJ-02 → BD-09（百度坐标） */
export function gcj02ToBd09(lat: number, lng: number): { lat: number; lng: number } {
  const z = Math.sqrt(lng * lng + lat * lat) + 0.00002 * Math.sin(lat * X_PI)
  const theta = Math.atan2(lat, lng) + 0.000003 * Math.cos(lng * X_PI)
  return { lat: z * Math.sin(theta) + 0.006, lng: z * Math.cos(theta) + 0.0065 }
}

/** WGS-84 → BD-09 */
export function wgs84ToBd09(lat: number, lng: number): { lat: number; lng: number } {
  const g = wgs84ToGcj02(lat, lng)
  return gcj02ToBd09(g.lat, g.lng)
}

/** 两点球面距离（米，Haversine） */
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371008.8
  const rad = (d: number) => (d * PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s))
}

/**
 * 把原始定位换算成百度坐标并判断是否在销假范围内。
 * 依次尝试：WGS-84→BD-09（标准）、原始值当作 BD-09、GCJ-02→BD-09；
 * 优先选能落入某个范围的换算结果；都不在范围内时返回最近的候选供提示。
 * 没有配置销假范围时不做范围限制，仍按标准换算提交 BD-09。
 */
export function locateInReportPlaces(
  fix: { lat: number; lng: number },
  places: ReportPlace[]
): ScopeResult {
  const validPlaces = (places || [])
    .map((p) => ({
      address: String(p.address || ''),
      longitude: Number(p.longitude),
      latitude: Number(p.latitude),
      radius: Number(p.radius)
    }))
    .filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && p.latitude !== 0 && p.longitude !== 0)

  const bd = wgs84ToBd09(fix.lat, fix.lng)
  const candidates = [
    { lat: bd.lat, lng: bd.lng, converted: true },
    { lat: fix.lat, lng: fix.lng, converted: false },
    { lat: gcj02ToBd09(fix.lat, fix.lng).lat, lng: gcj02ToBd09(fix.lat, fix.lng).lng, converted: true }
  ]

  if (!validPlaces.length) {
    return { inScope: true, latitude: bd.lat, longitude: bd.lng, place: null, distance: 0, converted: true }
  }

  let best: ScopeResult | null = null
  for (const c of candidates) {
    let near: ReportPlace | null = null
    let nearest = Infinity
    for (const p of validPlaces) {
      const d = distanceMeters(c, { lat: p.latitude, lng: p.longitude })
      if (d < nearest) {
        nearest = d
        near = p
      }
    }
    const inScope = !!near && Number.isFinite(near.radius) && nearest <= Math.max(0, near.radius)
    const res: ScopeResult = {
      inScope,
      latitude: c.lat,
      longitude: c.lng,
      place: near,
      distance: nearest,
      converted: c.converted
    }
    if (inScope) return res
    if (!best || nearest < best.distance) best = res
  }
  return best!
}
