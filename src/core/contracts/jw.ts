/**
 * 教务模块对内核暴露的契约。
 *
 * 首页壳、登录页需要「按周拉课表」但属于内核页面，不能 import 教务模块；
 * 教务模块 setup 时把实现注册为 service 'jw'，这里只放类型与最小兜底。
 */
export interface CourseItem {
  name: string
  date: string
  startUnit: number
  endUnit: number
  startTime: string
  endTime: string
  room: string
  teacher: string
  /** 原始返回，排错用 */
  raw?: any
}

export interface WeekExam {
  name: string
  date?: string
  time?: string
  place?: string
  finished?: boolean
}

export interface WeekData {
  /** 周一，YYYY-MM-DD */
  startDate: string
  endDate: string
  semesterId: string
  semesterName: string
  weekNo: number
  courses: CourseItem[]
  exams: WeekExam[]
  at: number
  /** 这次是拿本地旧数据兜底的（拉取失败） */
  stale?: boolean
}

export interface JwHomeService {
  getWeek(weekOffset?: number, force?: boolean): Promise<WeekData>
  mondayOf(d?: Date): Date
}

/** 某天所在周的周一（不依赖教务模块的兜底实现） */
export function mondayOfDate(d = new Date()): Date {
  const m = new Date(d)
  m.setDate(m.getDate() - ((d.getDay() + 6) % 7))
  return m
}

/**
 * 节次作息（1 起）。
 * 教务课表只给节次不给时间；这里用选课数据里各教学班返回的真实起止时间反推：
 * 1 节 08:00、2 节 09:35 结束、3 节 09:55 开始、4 节 11:30 结束、5 节 12:20 结束、
 * 6 节 14:30 开始、7 节 16:05 结束 —— 每节 45 分钟、课间 5 分钟，两节后有 20 分钟大课间。
 */
export const UNIT_TIMES: [string, string][] = [
  ['08:00', '08:45'],
  ['08:50', '09:35'],
  ['09:55', '10:40'],
  ['10:45', '11:30'],
  ['11:35', '12:20'],
  ['14:30', '15:15'],
  ['15:20', '16:05'],
  ['16:10', '16:55'],
  ['17:00', '17:45'],
  ['19:00', '19:45'],
  ['19:50', '20:35'],
  ['20:40', '21:25']
]

export function unitTime(unit: number): [string, string] {
  const i = Math.max(0, Math.min(UNIT_TIMES.length - 1, (unit || 1) - 1))
  return UNIT_TIMES[i]
}

