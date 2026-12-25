/**
 * 筛选与提醒参数 —— 按账号各存一份。
 *
 * 帮朋友抢的时候，两个人的学院、学期、活动类型偏好通常不一样；
 * 共用一份设置会导致"帮 A 抢的按 B 的口味筛"。主题/外观是设备级偏好，归 core/theme。
 */
import { reactive, watch } from 'vue'
import type { AppSettings, FilterGroupKey } from '@/api/types'
import { emptyFilters, normalizeOpenMxdx } from '@/api/filter'
import { onAccountSwitch } from './account'
import { readScoped, writeScoped } from './ns'

const KEY = 'erke.settings.v1'

/** 全新一份默认设置（筛选：普通模式、所在班级为空、全部单位为空 = 不筛选，全部显示） */
export function freshSettings(): AppSettings {
  return {
    filters: emptyFilters(),
    refreshForeground: 300,
    refreshBackground: 60,
    notifyEnrolStart: true,
    notifyActStart: true,
    enrolLeadMinutes: 10,
    actLeadMinutes: 60,
    filterEnabled: true
  }
}

export const DEFAULT_SETTINGS: AppSettings = freshSettings()

const GROUPS: FilterGroupKey[] = ['school', 'college', 'cls']
const XQ_ALLOWED = ['本部', '国际工程师学院']

function cleanList(v: any): string[] {
  return Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []
}

/**
 * 载入并迁移旧数据：
 * - v4.0.5 及更早的 mxdx / hdjbmc / hdlx / 每组各自 xq 全部丢弃（规则已重做）；
 * - 保留三组已勾选的举办单位（校级排除名单 / 院级学院 / 班级名单），有单位就默认进高级模式；
 * - 新增「普通筛选」的所在班级与全局校区。
 */
function load(): AppSettings {
  const out = freshSettings()
  try {
    const raw = readScoped(KEY)
    if (!raw) return out
    const o = JSON.parse(raw) || {}
    for (const k of [
      'refreshForeground',
      'refreshBackground',
      'notifyEnrolStart',
      'notifyActStart',
      'enrolLeadMinutes',
      'actLeadMinutes',
      'filterEnabled'
    ] as const) {
      if (o[k] !== undefined) (out as any)[k] = o[k]
    }
    const f = o.filters
    if (f && typeof f === 'object') {
      for (const g of GROUPS) {
        if (f[g] && typeof f[g] === 'object') out.filters[g].units = cleanList(f[g].units)
      }
      if (f.simple && typeof f.simple === 'object') out.filters.simple.cls = cleanList(f.simple.cls)
      out.filters.openMxdx = normalizeOpenMxdx(f.openMxdx)
      out.filters.xq = cleanList(f.xq).filter((x) => XQ_ALLOWED.includes(x))
      if (f.mode === 'advanced' || f.mode === 'simple') {
        out.filters.mode = f.mode
      } else if (
        out.filters.school.units.length ||
        out.filters.college.units.length ||
        out.filters.cls.units.length
      ) {
        out.filters.mode = 'advanced'
      }
    }
  } catch {
    /* 坏数据按默认值来 */
  }
  return out
}

export const settings = reactive<AppSettings>(load())

watch(
  settings,
  () => {
    writeScoped(KEY, JSON.stringify(settings))
  },
  { deep: true }
)

/** 切账号：把这份设置直接换成新账号的 */
onAccountSwitch(() => {
  Object.assign(settings, load())
})

export function resetSettings() {
  Object.assign(settings, freshSettings())
}

/** 把"分钟"格式化成人类可读文本 */
export function humanMinutes(m: number): string {
  if (m <= 0) return '开始时'
  if (m < 60) return `${m} 分钟`
  if (m < 1440) {
    const h = m / 60
    return `${Number.isInteger(h) ? h : h.toFixed(1)} 小时`
  }
  const d = m / 1440
  return `${Number.isInteger(d) ? d : d.toFixed(1)} 天`
}
