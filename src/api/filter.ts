/**
 * 二课活动本地筛选（v2）。
 *
 * 规则（与原生 NewActReceiver.matched() 同一口径，改这里记得一起改 Java）：
 * 1) 只有「校级 / 院级 / 班级」三种级别的活动参与筛选；其他/未知级别始终显示。
 * 2) 举办单位范围：
 *    - 校级（排除制）：勾选的单位 = 范围外；未勾选 = 范围内
 *    - 院级：勾选的学院 = 范围内；其他学院 = 范围外
 *    - 班级：填写的班级 = 范围内；其他班级 = 范围外
 *    某个级别一个都没勾/没填 = 该级别不筛选（全部显示）。
 *    范围外的活动：面向对象命中 openMxdx（默认 全体学生 + 空值）才显示；
 *    面向「内部成员」的始终隐藏；自定义 / 空值 是否算公开可在设置里勾选（全体学生固定包含）。
 * 3) 校区（仅高级模式，全局一份）：勾选后只显示所选校区；活动校区为空或「全部」始终显示。
 * 4) 普通筛选（mode='simple'）：只按「所在班级」套用班级规则，校级/院级/校区都不参与。
 */
import type { Activity, ActivityFilters, AppSettings, FilterGroupKey, LevelFilter } from './types'

export const LEVEL_LABELS: Record<FilterGroupKey, string> = {
  school: '校级',
  college: '院级',
  cls: '班级'
}

/** 活动 hdjbmc → 哪一组配置；不认识返回 '' */
export function groupOfLevel(level?: string | null): FilterGroupKey | '' {
  const v = String(level || '').trim()
  if (v === '校级') return 'school'
  if (v === '院级') return 'college'
  if (v === '班级') return 'cls'
  return ''
}

export function emptyLevelFilter(): LevelFilter {
  return { units: [] }
}

/** 范围外仍显示的可选面向对象（全体学生固定包含） */
export const OPEN_MXDX_OPTIONS = ['自定义', '空值'] as const
export const OPEN_MXDX_DEFAULT = ['全体学生', '空值']

/** 规整 openMxdx：只留合法值、去重，并强制包含「全体学生」；缺失/坏数据按默认 */
export function normalizeOpenMxdx(v: any): string[] {
  if (!Array.isArray(v)) return [...OPEN_MXDX_DEFAULT]
  const out = v
    .map((x) => String(x ?? '').trim())
    .filter((x) => x === '全体学生' || x === '自定义' || x === '空值')
  if (!out.includes('全体学生')) out.unshift('全体学生')
  return Array.from(new Set(out))
}

export function emptyFilters(): ActivityFilters {
  return {
    mode: 'simple',
    simple: { cls: [] },
    openMxdx: [...OPEN_MXDX_DEFAULT],
    xq: [],
    school: emptyLevelFilter(),
    college: emptyLevelFilter(),
    cls: emptyLevelFilter()
  }
}

/** 校区展示值统一：抓包里 新校区 归到选项「国际工程师学院」，其余原样 */
export function normalizeXq(v?: string | null): string {
  const s = String(v || '').trim()
  if (!s) return ''
  if (s === '新校区') return '国际工程师学院'
  return s
}

/** 单位/班级匹配：完全相等或一方包含另一方（去掉空白后比较） */
export function orgMatches(org: string, unit: string): boolean {
  const o = String(org || '').replace(/\s+/g, '').trim()
  const u = String(unit || '').replace(/\s+/g, '').trim()
  if (!o || !u) return false
  return o === u || o.includes(u) || u.includes(o)
}

/** 学院匹配：主办方里出现的「XX学院」或主办方名称是否包含勾选的学院（都去掉「学院」后缀比） */
export function collegeMatches(org: string, college: string): boolean {
  const o = String(org || '').trim()
  const core = String(college || '').replace(/学院$/, '').trim()
  if (!o || !core) return false
  const m = o.match(/[\u4e00-\u9fa5]{2,10}学院/)
  if (m && m[0].includes(core)) return true
  return o.includes(core)
}

/** 面向对象归一：空值记为 '空值'，其余原样 */
export function mxKeyOf(a: Pick<Activity, 'mxdx'> | Record<string, any>): string {
  const mx = String((a as any)?.mxdx || '').trim()
  return mx || '空值'
}

/**
 * 活动在「范围外」是否仍然显示：面向对象命中 openMxdx 才算公开；
 * 全体学生固定包含；面向「内部成员」的始终隐藏。
 */
export function isOpenActivity(
  a: Pick<Activity, 'mxdx'> | Record<string, any>,
  openMxdx: string[] = OPEN_MXDX_DEFAULT
): boolean {
  const key = mxKeyOf(a)
  if (key === '全体学生') return true
  return openMxdx.includes(key)
}

function arr(v: any): string[] {
  return Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : []
}

/** 该级别生效的举办单位名单：普通模式只有班级组；高级模式按三组各自配置 */
export function unitsOfLevel(f: ActivityFilters, group: FilterGroupKey): string[] {
  if (f.mode !== 'advanced') return group === 'cls' ? arr(f.simple?.cls) : []
  return arr((f as any)[group]?.units)
}

/** 单条活动是否显示（level 非校级/院级/班级时由调用方直接放行） */
export function matchActivity(
  a: Activity,
  level: string,
  units: string[],
  xq: string[],
  openMxdx: string[] = OPEN_MXDX_DEFAULT
): boolean {
  const org = String(a.zzmc || '').trim()
  const open = isOpenActivity(a, openMxdx)

  // 1) 举办单位范围（空 = 该级别不筛选）
  if (units.length) {
    let inScope: boolean
    if (level === '校级') {
      // 排除制：勾选的单位 = 范围外；未勾选 = 范围内
      inScope = !units.some((u) => orgMatches(org, u))
    } else if (level === '院级') {
      inScope = units.some((c) => collegeMatches(org, c))
    } else {
      inScope = units.some((c) => orgMatches(org, c))
    }
    // 范围外：命中 openMxdx 的照常显示（默认全体学生 + 空值）；内部成员 / 未选中的自定义隐藏
    if (!inScope && !open) return false
  }

  // 2) 校区：空 / 「全部」一律显示
  if (xq.length) {
    const x = normalizeXq(a.xq)
    if (x && x !== '全部' && !xq.includes(x)) return false
  }
  return true
}

export function filterActivities(list: Activity[], s: AppSettings): Activity[] {
  if (!s.filterEnabled) return list
  const f = s.filters
  if (!f) return list
  const advanced = f.mode === 'advanced'
  const xq = advanced ? arr(f.xq) : []
  const openMxdx = normalizeOpenMxdx(f.openMxdx)
  return list.filter((a) => {
    const level = String(a.hdjbmc || '').trim()
    const group = groupOfLevel(level)
    // 不是校级/院级/班级的活动：不参与筛选，直接显示
    if (!group) return true
    return matchActivity(a, level, unitsOfLevel(f, group), xq, openMxdx)
  })
}

/** 本组已设置的单位数（给设置页/摘要用） */
export function levelFilterCount(g?: LevelFilter | null): number {
  if (!g) return 0
  return arr(g.units).length
}
