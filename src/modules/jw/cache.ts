/**
 * 教务数据缓存（新系统 xjwxt）。
 *
 * 课表一次拉整学期（更省请求、也能看全学期），按账号缓存 6 小时；
 * 首页按周看课时从整学期课表按周次位图（weekState）还原出「这一周」的课。
 * 考试按 30 分钟缓存（页面可手动强制刷新）。
 */
import { withJw } from '@/core/auth/tickets'
import type { WeekData, CourseItem } from '@/core/contracts/jw'
import { currentUid } from '@/store/account'
import { getHomeInfo, getCourseTable, getExams, type HomeInfo, type XTable, type XCourse, type ExamItem, type TermCourse } from './api'

const TABLE_KEY = 'erke.jw.xjw.v1'
const EXAM_KEY = 'erke.jw.exams.v1'
const TTL = 6 * 60 * 60 * 1000
const EXAM_TTL = 30 * 60 * 1000

export type { WeekData } from '@/core/contracts/jw'
export type { HomeInfo, XTable, XCourse, ExamItem, TermCourse }

const pad = (n: number) => String(n).padStart(2, '0')
const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** 某天所在周的周一 */
export function mondayOf(d = new Date()): Date {
  const m = new Date(d)
  m.setDate(d.getDate() - ((d.getDay() + 6) % 7))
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

/* ---------------- 本地缓存 ---------------- */

interface TableCache {
  at: number
  home: HomeInfo
  table: XTable
  examAt?: number
  exams?: ExamItem[]
  courses?: TermCourse[]
}

function readAll<T>(key: string): Record<string, T> {
  try {
    const o = JSON.parse(localStorage.getItem(key) || '{}')
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

function readTable(): TableCache | null {
  const all = readAll<TableCache>(TABLE_KEY)
  const hit = all[currentUid.value]
  return hit && hit.table && Array.isArray(hit.table.courses) ? hit : null
}

function writeTable(v: TableCache) {
  try {
    const all = readAll<TableCache>(TABLE_KEY)
    all[currentUid.value] = v
    localStorage.setItem(TABLE_KEY, JSON.stringify(all))
  } catch {
    /* 存不下不影响显示 */
  }
}

/* ---------------- 对外取数 ---------------- */

export interface SemesterData {
  home: HomeInfo
  table: XTable
  /** 这次是拿本地旧缓存兜底的（刷新失败） */
  stale?: boolean
}

/** 当前学期 + 整学期课表（缓存 6 小时，force 强制重拉） */
export async function getSemesterTable(force = false): Promise<SemesterData> {
  const hit = readTable()
  if (!force && hit && Date.now() - hit.at < TTL) {
    return { home: hit.home, table: hit.table }
  }
  try {
    return await withJw(async (cred) => {
      const home = await getHomeInfo(cred)
      const table = await getCourseTable(cred, home.semesterId)
      const prev = readTable()
      writeTable({ ...(prev || {}), at: Date.now(), home, table })
      return { home, table }
    })
  } catch (e) {
    if (hit) return { home: hit.home, table: hit.table, stale: true }
    throw e
  }
}

/** 当前教学周（首页/课表用） */
export async function getHome(force = false): Promise<{ home: HomeInfo; stale?: boolean }> {
  const r = await getSemesterTable(force)
  return { home: r.home, stale: r.stale }
}

/** 某门课在某一周的格子合并成连续节次块 */
function blocksOfWeek(table: XTable, course: XTable['courses'][number], weekNo: number): { day: number; start: number; end: number }[] {
  const cells = course.byWeek[weekNo]
  if (!cells || !cells.length) return []
  const byDay = new Map<number, number[]>()
  for (const [d, u] of cells) {
    const arr = byDay.get(d) || []
    arr.push(u)
    byDay.set(d, arr)
  }
  const out: { day: number; start: number; end: number }[] = []
  for (const [day, units] of byDay) {
    units.sort((a, b) => a - b)
    let s = units[0]
    let p = units[0]
    for (let i = 1; i <= units.length; i++) {
      const u = units[i]
      if (u === p + 1) {
        p = u
        continue
      }
      out.push({ day, start: s, end: p })
      s = u
      p = u
    }
  }
  out.sort((a, b) => a.day - b.day || a.start - b.start)
  return out
}

/**
 * 某一周的课表和考试（首页日视图 / 周网格用）。
 * @param weekOffset 0 = 本周，1 = 下周，-1 = 上周
 */
export async function getWeek(weekOffset = 0, force = false): Promise<WeekData> {
  const { home, table, stale } = await getSemesterTable(force)
  const monday = mondayOf(new Date())
  monday.setDate(monday.getDate() + weekOffset * 7)
  const sunday = new Date(monday)
  sunday.setDate(monday.getDate() + 6)
  const weekNo = (home.weekNo || 0) + weekOffset

  const courses: CourseItem[] = []
  if (weekNo >= 1) {
    for (const c of table.courses) {
      for (const b of blocksOfWeek(table, c, weekNo)) {
        const d = new Date(monday)
        d.setDate(monday.getDate() + (b.day - 1))
        const [st, et] = [unitTime(b.start)[0], unitTime(b.end)[1]]
        courses.push({
          name: c.name,
          date: fmt(d),
          startUnit: b.start,
          endUnit: b.end,
          startTime: st,
          endTime: et,
          room: c.room,
          teacher: c.teacher,
          raw: { lessonNo: c.lessonNo, weeksText: c.weeksText, credits: c.credits }
        })
      }
    }
    courses.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.startUnit - b.startUnit))
  }

  let exams: any[] = []
  try {
    exams = await getExamListThin(false)
  } catch {
    exams = []
  }

  return {
    startDate: fmt(monday),
    endDate: fmt(sunday),
    semesterId: home.semesterId,
    semesterName: home.semesterName,
    weekNo,
    courses,
    exams,
    at: Date.now(),
    stale
  }
}

function examThin(list: ExamItem[]): any[] {
  return list.map((x) => ({
    name: x.name,
    date: x.date,
    time: x.time,
    place: x.place,
    type: x.type,
    remark: x.remark,
    finished: x.past
  }))
}

async function getExamListThin(force: boolean): Promise<any[]> {
  const hit = readTable()
  if (!force && hit?.exams && hit.examAt && Date.now() - hit.examAt < EXAM_TTL) return examThin(hit.exams)
  const { home, table } = await getSemesterTable(false)
  const r = await withJw((cred) => getExams(cred, home.semesterId))
  writeTable({ ...(readTable() || { at: Date.now(), home, table }), home, table, examAt: Date.now(), exams: r.exams, courses: r.courses })
  return examThin(r.exams)
}

/** 考试列表 + 本学期课程（考试页用） */
export async function getExamList(force = false): Promise<{ exams: ExamItem[]; courses: TermCourse[]; home: HomeInfo }> {
  const hit = readTable()
  if (!force && hit?.exams && hit.examAt && Date.now() - hit.examAt < EXAM_TTL) {
    return { exams: hit.exams, courses: hit.courses || [], home: hit.home }
  }
  const { home, table } = await getSemesterTable(false)
  const r = await withJw((cred) => getExams(cred, home.semesterId))
  writeTable({ ...(readTable() || { at: Date.now(), home, table }), home, table, examAt: Date.now(), exams: r.exams, courses: r.courses })
  return { exams: r.exams, courses: r.courses, home }
}
