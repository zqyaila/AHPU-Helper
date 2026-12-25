import { computed, onScopeDispose, ref, watch } from 'vue'
import { filterActivities, getActivities, getMyActivities } from '@/api'
import type { Activity } from '@/api/types'
import { dateKey, daysBetween, minuteOf, shiftDate, weekdays } from '@/core/calendar'
import { mondayOfDate, type JwHomeService, type WeekData } from '@/core/contracts/jw'
import { getService } from '@/core/services'
import { useResource } from '@/core/useResource'
import { currentUid } from '@/store/account'
import { settings } from '@/store/settings'
import { agendaFor, pendingExams, status, type PersonalActivity } from './model'

export function useAgenda() {
  const jw = getService<JwHomeService>('jw')
  const schedule = useResource<WeekData | null>(null)
  const following = useResource<WeekData | null>(null)
  const mine = useResource<PersonalActivity[]>([])
  const discover = useResource<Activity[]>([])
  const now = ref(new Date())
  const offset = ref(0)
  const today = computed(() => dateKey(now.value))
  const selected = computed(() => shiftDate(now.value, offset.value))
  const monday = computed(() => mondayOfDate(selected.value))
  const weekStart = computed(() => dateKey(monday.value))
  const weekOffset = computed(() => daysBetween(mondayOfDate(now.value), monday.value) / 7)
  const tomorrow = computed(() => shiftDate(now.value, 1))
  const week = schedule.data
  const loadWeek = (force = false) => jw && schedule.load(() => jw.getWeek(weekOffset.value, force), !force)
  const loadMine = () => mine.load(() => getMyActivities(0, 0))
  const loadDiscover = () => discover.load(() => getActivities(0, 0, 30))
  const loadTomorrow = (force = false) => jw && following.load(() => jw.getWeek(1, force), true)
  const refreshClock = () => { now.value = new Date() }
  const timer = window.setInterval(refreshClock, 15000)
  document.addEventListener('visibilitychange', refreshClock)
  onScopeDispose(() => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', refreshClock)
  })

  watch([currentUid, weekStart, weekOffset], () => loadWeek(), { immediate: true })
  watch([currentUid, today], () => {
    mine.clear()
    discover.clear()
    loadMine()
    loadDiscover()
  }, { immediate: true })

  // 即使教务未启用或请求失败，也能浏览按周排列的个人二课。
  const days = computed(() => Array.from({ length: 7 }, (_, i) => {
    const day = shiftDate(monday.value, i)
    const key = dateKey(day)
    const courses = (week.value?.courses || []).filter(c => c.date.slice(0, 10) === key)
    const rows = agendaFor(day, courses, mine.data.value)
    return {
      key, day, courses, rows, label: weekdays[day.getDay()],
      offset: daysBetween(now.value, day), today: key === today.value,
      selected: key === dateKey(selected.value),
      actCount: rows.filter(r => r.kind === 'act').length
    }
  }))
  const rows = computed(() => {
    const list = days.value.find(day => day.selected)!.rows.map(row => ({
      ...row, state: status(row, offset.value, minuteOf(now.value))
    }))
    const next = list.find(r => r.state === 'upcoming')
    return list.map(r => ({ ...r, next: r === next }))
  })
  const busy = computed(() => schedule.loading.value || mine.loading.value)
  const settled = computed(() => !offset.value && !busy.value && !schedule.error.value &&
    !mine.error.value && !week.value?.stale && rows.value.every(r => r.state === 'past'))
  // 周一到周六直接复用本周；只有周日确实需要明日预告才取下一周。
  watch([settled, today, currentUid], ([show]) => {
    following.clear()
    if (show && now.value.getDay() === 0) loadTomorrow()
  }, { immediate: true })
  const tomorrowFirst = computed(() => {
    const source = now.value.getDay() === 0 ? following.data.value : week.value
    return agendaFor(tomorrow.value, source?.courses || [], mine.data.value)[0]
  })
  const exams = computed(() => pendingExams(week.value?.exams || [], now.value))
  const activities = computed(() => {
    const all = discover.data.value
    return (settings.filterEnabled ? filterActivities(all, settings) : all).slice(0, 4)
  })
  return {
    selected, offset, weekOffset, week, days, rows, busy, settled, exams, activities, tomorrow, tomorrowFirst,
    loadWeek, loadTomorrow, loadMine, loadDiscover,
    weekError: schedule.error, mineError: mine.error, discoverError: discover.error,
    discoverLoading: discover.loading, tomorrowError: following.error,
    tomorrowLoading: following.loading, tomorrowWeek: following.data
  }
}
