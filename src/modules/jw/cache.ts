/**
 * 教务数据缓存（新系统 xjwxt）。
 *
 * 课表一次拉整学期（更省请求、也能看全学期），按账号缓存 6 小时；
 * 首页按周看课时从整学期课表按周次位图（weekState）还原出「这一周」的课。
 * 考试按 30 分钟缓存（页面可手动强制刷新）。
 */
import { withJw } from '@/core/auth/tickets'
import { dateKey as fmt } from '@/core/calendar'
import { mondayOfDate as mondayOf, unitTime } from '@/core/contracts/jw'
import type { WeekData, CourseItem } from '@/core/contracts/jw'
import { accountGuard, currentUid, onAccountSwitch } from '@/store/account'
import { campus, ownsCampus } from '@/store/campus'
import { IdentityError } from '@/identity'
import { getHomeInfo, getCourseTable, getExams, type HomeInfo, type XTable, type XCourse, type ExamItem, type TermCourse } from './api'

const TABLE_KEY = 'erke.jw.xjw.v1'
const TTL = 6 * 60 * 60 * 1000
const EXAM_TTL = 30 * 60 * 1000

export type { WeekData } from '@/core/contracts/jw'
export type { HomeInfo, XTable, XCourse, ExamItem, TermCourse }

export { mondayOf, unitTime }
export { UNIT_TIMES } from '@/core/contracts/jw'

/* ---------------- 本地缓存 ---------------- */

interface TableCache {
  xh: string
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
  // 旧版本只按 UID 存，可能已经写错目录。无已验证学号的记录一律不复用。
  if (!ownsCampus() || !hit?.xh || hit.xh !== campus.jwXh || hit.xh !== campus.ownerXh) return null
  return hit?.home?.semesterId && Number.isFinite(hit.at) && Array.isArray(hit.table?.courses) ? hit : null
}

function writeTable(owner: string, v: TableCache) {
  if (!owner || owner !== currentUid.value || !ownsCampus() || v.xh !== campus.ownerXh || v.xh !== campus.jwXh) return
  try {
    const all = readAll<TableCache>(TABLE_KEY)
    all[owner] = v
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

// 登录预热、首页和完整课表可能同时打开，只共享本账号正在进行的网络请求。
let pendingTable: Promise<SemesterData> | null = null
onAccountSwitch(() => { pendingTable = null })

/** 当前学期 + 整学期课表（缓存 6 小时，force 强制重拉） */
export async function getSemesterTable(force = false): Promise<SemesterData> {
  // force=true 时不能复用还没返回的旧请求（否则用户点刷新拿到的还是旧请求）
  if (pendingTable && !force) return pendingTable
  const owner = currentUid.value
  const hit = readTable()
  // 周日晚拿到的教学周号在周一零点即失效，不能直接复用到次日早上。
  const sameWeek = hit && fmt(mondayOf(new Date(hit.at))) === fmt(mondayOf())
  if (!force && sameWeek && hit.at <= Date.now() && Date.now() - hit.at < TTL) {
    return { home: hit.home, table: hit.table }
  }
  const assertCurrent = accountGuard()
  const request = withJw(async (cred) => {
    const home = await getHomeInfo(cred)
    assertCurrent()
    const table = await getCourseTable(cred, home.semesterId)
    assertCurrent()
    const prev = readTable()
    const sameSemester = prev?.home.semesterId === home.semesterId
    writeTable(owner, { ...(sameSemester ? prev : {}), xh: cred.xh, at: Date.now(), home, table })
    return { home, table }
  }).catch(e => {
    assertCurrent()
    if (!(e instanceof IdentityError) && sameWeek && readTable()?.xh === hit.xh) {
      return { home: hit.home, table: hit.table, stale: true }
    }
    throw e
  })
  pendingTable = request
  try {
    return await request
  } finally {
    if (pendingTable === request) pendingTable = null
  }
}

/** 当前教学周（首页/课表用） */
export async function getHome(force = false): Promise<{ home: HomeInfo; stale?: boolean }> {
  const r = await getSemesterTable(force)
  return { home: r.home, stale: r.stale }
}

/** 某门课在某一周的格子合并成连续节次块 */
export function blocksOf(cells: [number, number][]): { day: number; start: number; end: number }[] {
  if (!cells || !cells.length) return []
  const byDay = new Map<number, number[]>()
  for (const [d, u] of cells) {
    const arr = byDay.get(d) || []
    if (!arr.includes(u)) arr.push(u)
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
  const assertCurrent = accountGuard()
  const { home, table, stale } = await getSemesterTable(force)
  assertCurrent()
  const monday = mondayOf(new Date())
  monday.setDate(monday.getDate() + weekOffset * 7)
  const sunday = new Date(monday)
  sunday.setDate(monday.getDate() + 6)
  const weekNo = (home.weekNo || 0) + weekOffset

  const courses: CourseItem[] = []
  if (weekNo >= 1) {
    for (const c of table.courses) {
      for (const b of blocksOf(c.byWeek?.[weekNo])) {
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
    exams = examThin((await examsForSemester(home, force)).exams)
  } catch (e) {
    if (e instanceof IdentityError) throw e
    exams = []
  }

  assertCurrent()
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

/** 考试列表 + 本学期课程（考试页用） */
export async function getExamList(force = false): Promise<{ exams: ExamItem[]; courses: TermCourse[]; home: HomeInfo }> {
  const assertCurrent = accountGuard()
  const { home } = await getSemesterTable(false)
  assertCurrent()
  return examsForSemester(home, force)
}

async function examsForSemester(home: HomeInfo, force: boolean) {
  const owner = currentUid.value
  const hit = readTable()
  if (!force && hit?.home.semesterId === home.semesterId && Array.isArray(hit.exams) &&
      hit.examAt && hit.examAt <= Date.now() && Date.now() - hit.examAt < EXAM_TTL &&
      fmt(new Date(hit.examAt)) === fmt(new Date()) && fmt(mondayOf(new Date(hit.at))) === fmt(mondayOf())) {
    return { exams: hit.exams, courses: hit.courses || [], home: hit.home }
  }
  const r = await withJw((cred) => getExams(cred, home.semesterId))
  if (owner !== currentUid.value) throw new Error('账号已切换')
  const latest = readTable()
  if (latest && latest.home.semesterId === home.semesterId) {
    writeTable(owner, { ...latest, examAt: Date.now(), exams: r.exams, courses: r.courses })
  }
  return { exams: r.exams, courses: r.courses, home }
}
