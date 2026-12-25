/** 日历中的日期按本地民用时间计算；跨日按日历差而非经过的 24 小时数。 */
export const pad = (n: number) => String(n).padStart(2, '0')
export const dateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const clockText = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
export const minuteOf = (d: Date) => d.getHours() * 60 + d.getMinutes()
export const weekdays = ['日', '一', '二', '三', '四', '五', '六']

export function shiftDate(d: Date, days: number) {
  const result = new Date(d)
  result.setDate(result.getDate() + days)
  return result
}

function ordinal(d: Date) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000
}

export const daysBetween = (from: Date, to: Date) => ordinal(to) - ordinal(from)

/** 学校返回的无时区日期按本地时间读；带时区的 ISO 字符串保留其时区。 */
export function parseTime(input?: string | null): Date | null {
  if (!input) return null
  const value = String(input).trim()
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/.exec(value)
  if (!match) {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const [, year, month, day, h = '0', m = '0', s = '0', ms = ''] = match
  if (+h > 23 || +m > 59 || +s > 59) return null
  const result = new Date(+year, +month - 1, +day, +h, +m, +s, +ms.padEnd(3, '0').slice(0, 3))
  if (result.getMonth() !== +month - 1 || result.getDate() !== +day) return null
  return result
}
