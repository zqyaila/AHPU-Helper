import { clockText, dateKey, daysBetween, minuteOf, parseTime } from '@/core/calendar'
import { unitTime, type CourseItem, type WeekExam } from '@/core/contracts/jw'
import type { Activity } from '@/api/types'

export interface PersonalActivity extends Partial<Activity> {
  hdbh?: string
  hdmc?: string
  actStart?: string
  actEnd?: string
  place?: string
  orgName?: string
  ACID?: string
  NAME?: string
  STARTDATETIME?: string
  ENDDATETIME?: string
  LOCATION?: string
}

export interface Entry {
  key: string
  kind: 'course' | 'act'
  title: string
  place: string
  sub: string
  to: string
  start: number
  end: number | null
  startText: string
  endText: string
  exact: boolean
  conflict: boolean
  /** 长期活动：总时长超过一天（24 小时），不参与时间冲突判定 */
  long: boolean
  /** 跨日二课活动：开始与结束不在同一天（含跨过当天的后续天） */
  crossDay: boolean
}

function timeMinutes(text: string) {
  const m = /^(\d{1,2}):([0-5]\d)(?::\d{2})?$/.exec(text)
  return m && +m[1] < 24 ? +m[1] * 60 + +m[2] : null
}

function courseEntry(c: CourseItem, i: number): Entry {
  const start = timeMinutes(c.startTime)
  const end = timeMinutes(c.endTime)
  const fallback = unitTime(c.endUnit || c.startUnit)[1]
  const from = start ?? timeMinutes(unitTime(c.startUnit)[0])!
  const until = end ?? timeMinutes(fallback)!
  return {
    key: `c-${i}-${c.date}`, kind: 'course', to: '/timetable',
    title: c.name || '未命名课程', place: c.room?.trim() || '地点待定', sub: c.teacher,
    start: from, end: until > from ? until : null,
    startText: start == null ? `第${c.startUnit}节` : c.startTime.slice(0, 5),
    endText: until <= from ? '' : end == null ? `约 ${fallback}` : c.endTime.slice(0, 5),
    exact: start != null && end != null && end > start, conflict: false, long: false, crossDay: false
  }
}

/** 分割跨日区间时，结束时刻不占用下一分钟；零点结束不生成次日空行。 */
function activityEntry(a: PersonalActivity, day: Date, i: number): Entry | null {
  const from = a.startdatetime || a.actStart || a.STARTDATETIME
  const until = a.enddatetime || a.actEnd || a.ENDDATETIME
  const startDate = parseTime(from)
  if (!startDate) return null
  const endDate = parseTime(until)
  const offset = daysBetween(startDate, day)
  const timed = /\d:\d{2}/.test(from)
  const exact = !!(timed && endDate && endDate > startDate && /\d:\d{2}/.test(until))
  const end = exact ? daysBetween(day, endDate) * 1440 + minuteOf(endDate) : null
  if (offset < 0 || (offset > 0 && (end == null || end <= 0))) return null
  const crossDay = !!(endDate && dateKey(endDate) !== dateKey(startDate))
  // 活动总时长超过一天（24 小时）：长期活动不参与时间冲突判定
  const long = exact && !!endDate && endDate.getTime() - startDate.getTime() > 86400000
  const id = a.hdbh || a.acid || a.ACID
  return {
    key: `a-${id || i}`, kind: 'act', to: id ? `/detail/${encodeURIComponent(id)}` : '',
    title: a.name || a.hdmc || a.NAME || '未命名活动',
    place: (a.location || a.place || a.LOCATION)?.trim() || '地点待定', sub: a.zzmc || a.orgName || '',
    start: offset ? 0 : timed ? minuteOf(startDate) : -1,
    startText: offset ? '跨日' : timed ? clockText(startDate) : '全天',
    end: end == null ? null : Math.min(end, 1440),
    endText: exact ? end >= 1440 ? '24:00' : clockText(endDate) : '',
    exact, conflict: false, long, crossDay
  }
}

export function agendaFor(day: Date, courses: CourseItem[], mine: PersonalActivity[]): Entry[] {
  const key = dateKey(day)
  const rows = courses.filter(c => c.date?.slice(0, 10) === key).map(courseEntry)
  const seen = new Set<string>()
  mine.forEach((activity, i) => {
    const row = activityEntry(activity, day, i)
    if (!row || seen.has(row.key)) return
    seen.add(row.key)
    rows.push(row)
  })
  rows.sort((a, b) => a.start - b.start || a.title.localeCompare(b.title))
  // 排序后，仅需和之前结束最晚的精确区间比较；相邻不算冲突。
  let longest: Entry | undefined
  for (const row of rows) {
    if (!row.exact || row.long) continue
    if (longest && row.start < longest.end!) row.conflict = longest.conflict = true
    if (!longest || row.end! > longest.end!) longest = row
  }
  return rows
}

export function status(row: Entry, offset: number, minute: number) {
  if (offset < 0) return 'past'
  if (offset > 0) return 'future'
  if (row.start < 0 || (!row.exact && row.start <= minute)) return 'unknown'
  if (row.start > minute) return 'upcoming'
  return minute < row.end! ? 'ongoing' : 'past'
}

export function pendingExams(exams: WeekExam[], today: Date) {
  return exams.filter(x => x && !x.finished).map(x => {
    const target = parseTime(x.date)
    return { ...x, days: target ? daysBetween(today, target) : null }
  }).filter(x => x.days == null || x.days >= 0)
    .sort((a, b) => (a.days ?? Infinity) - (b.days ?? Infinity) || (a.time || '~').localeCompare(b.time || '~'))
}
