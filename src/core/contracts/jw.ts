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

export interface WeekData {
  /** 周一，YYYY-MM-DD */
  startDate: string
  endDate: string
  semesterId: string
  semesterName: string
  weekNo: number
  courses: CourseItem[]
  exams: any[]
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
