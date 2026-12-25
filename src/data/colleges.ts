/**
 * 学院名录。
 *
 * 说明：接口（userService/userDetail）只返回专业 zy 与年级 nj，**不返回学院**。
 * 因此学院靠"专业名 → 学院名"推断，推断不出来时由用户从下拉里选。
 * 这份列表是兜底名录，运行时还会用活动数据里出现的「XX学院」动态补充。
 */
export const COLLEGES: string[] = [
  '机械与汽车工程学院',
  '电气工程学院',
  '纺织服装学院',
  '生物与化学工程学院',
  '管理工程学院',
  '计算机与信息学院',
  '建筑工程学院',
  '智能建造与能源工程学院',
  '数理学院',
  '外国语学院',
  '人文学院',
  '体育学院',
  '艺术设计学院',
  '马克思主义学院',
  '国际工程师学院'
]

/** 常见专业 → 学院，用于更准的推断；匹配不到时退回子串匹配 */
const MAJOR_MAP: Record<string, string> = {
  智能建造: '智能建造与能源工程学院',
  土木工程: '建筑工程学院',
  建筑学: '建筑工程学院',
  工程管理: '建筑工程学院',
  给排水科学与工程: '建筑工程学院',
  机械设计制造及其自动化: '机械与汽车工程学院',
  车辆工程: '机械与汽车工程学院',
  材料成型及控制工程: '机械与汽车工程学院',
  电气工程及其自动化: '电气工程学院',
  自动化: '电气工程学院',
  电子信息工程: '电气工程学院',
  计算机科学与技术: '计算机与信息学院',
  软件工程: '计算机与信息学院',
  网络工程: '计算机与信息学院',
  物联网工程: '计算机与信息学院',
  纺织工程: '纺织服装学院',
  服装设计与工程: '纺织服装学院',
  化学工程与工艺: '生物与化学工程学院',
  生物工程: '生物与化学工程学院',
  食品科学与工程: '生物与化学工程学院',
  工商管理: '管理工程学院',
  会计学: '管理工程学院',
  物流管理: '管理工程学院',
  英语: '外国语学院',
  日语: '外国语学院',
  视觉传达设计: '艺术设计学院',
  环境设计: '艺术设计学院',
  产品设计: '艺术设计学院'
}

/**
 * 由专业名推断学院。
 * 1) 先查映射表；
 * 2) 再用"专业名包含于学院名"或反向包含做子串匹配；
 * 3) 都不中返回空串（交给用户选）。
 */
export function inferCollege(major?: string | null): string {
  const m = (major || '').trim()
  if (!m) return ''

  if (MAJOR_MAP[m]) return MAJOR_MAP[m]

  // 去掉"专业""系"等后缀再比
  const core = m.replace(/(专业|系|方向)$/, '')

  for (const c of COLLEGES) {
    if (c.includes(core) || core.includes(c.replace('学院', ''))) return c
  }
  // 逐字模糊：专业名前两字出现在学院名里（如"智能建造"→"智能建造与能源工程学院"）
  if (core.length >= 2) {
    const head = core.slice(0, 2)
    for (const c of COLLEGES) {
      if (c.startsWith(head)) return c
    }
  }
  return ''
}

/** 从活动主办方名称里提取学院（用于动态补充选项） */
export function extractColleges(names: string[]): string[] {
  const set = new Set<string>(COLLEGES)
  for (const n of names) {
    if (!n) continue
    const m = n.match(/[\u4e00-\u9fa5]{2,10}学院/)
    if (m) set.add(m[0])
  }
  return Array.from(set)
}

/* ---------- 运行时收集活动主办方，动态补全学院选项 ---------- */

const KEY = 'erke.orgnames.v1'

export function rememberOrgNames(list: { zzmc?: string }[]) {
  try {
    const prev: string[] = JSON.parse(localStorage.getItem(KEY) || '[]')
    const set = new Set(prev)
    for (const a of list) if (a.zzmc) set.add(a.zzmc)
    const arr = Array.from(set).slice(-300)
    localStorage.setItem(KEY, JSON.stringify(arr))
  } catch {
    /* 忽略 */
  }
}

export function knownOrgNames(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}
