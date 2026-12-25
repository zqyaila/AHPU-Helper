<script setup lang="ts">
/**
 * 首页 · 瑞士日程（方向 A）
 *
 * 设计要点：
 *   1. 课程与本人报名的二课合并成一条按时间排序的个人日程，重叠且起止时间都明确时才标「时间冲突」；
 *   2. 今天已结束时保留今天，显示「今天的安排已结束」+ 第一条可确认的明日安排（不再自动翻到明天）；
 *   3. 周网格里的二课标记只取个人报名（myActs），全校发现活动单独成区，不与个人安排混用。
 *
 * 三路数据各自加载、各自报错重试：课表（教务）、我的二课、发现活动互不阻塞。
 */
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { getService } from '@/core/services'
import { mondayOfDate, type CourseItem, type JwHomeService, type WeekData } from '@/core/contracts/jw'
import { courseColor } from '@/core/theme/engine'
import { getActivities, getMyActivities, filterActivities, parseTime } from '@/api'
import { settings } from '@/store/settings'

const router = useRouter()
/** 教务模块注册的服务；模块被禁用/初始化失败时为 undefined，首页自然收起课表 */
const jwSvc = getService<JwHomeService>('jw')
const mondayOf = (d: Date) => jwSvc?.mondayOf(d) || mondayOfDate(d)

const week = ref<WeekData | null>(null)
const weekLoading = ref(true)
const jwErr = ref('')

const acts = ref<any[]>([])
const myActs = ref<any[]>([])
const actsLoading = ref(true)
const myLoading = ref(true)
const actsErr = ref('')
const myErr = ref('')

const dayOffset = ref(0)
const view = ref<'day' | 'week'>('day')
/** 每分钟刷新一次，用来更新「进行中 / 下一节 / 今天已结束」状态 */
const nowTick = ref(Date.now())
let tickTimer: number | undefined

const WD = ['日', '一', '二', '三', '四', '五', '六']
const pad2 = (n: number) => String(n).padStart(2, '0')
const fmtKey = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`

const selDay = computed(() => {
  void nowTick.value
  const d = new Date()
  d.setDate(d.getDate() + dayOffset.value)
  return d
})
const tomorrowDate = computed(() => {
  void nowTick.value
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return d
})
const dayKey = computed(() => fmtKey(selDay.value))
const isToday = computed(() => dayOffset.value === 0)
const dayLabel = computed(() => `周${WD[selDay.value.getDay()]}`)
const dayDate = computed(() => `${selDay.value.getMonth() + 1}/${selDay.value.getDate()}`)
const bigMonth = computed(() => String(selDay.value.getMonth() + 1))
const bigDay = computed(() => pad2(selDay.value.getDate()))

/** 选中的那天属于第几周（相对本周），翻到别的周就拉那一周的数据 */
const weekOffset = computed(() =>
  Math.round((mondayOf(selDay.value).getTime() - mondayOf(new Date()).getTime()) / (7 * 86400000))
)
const backLabel = computed(() => (view.value === 'week' && weekOffset.value !== 0 ? '回到本周' : '回到今天'))
const showBack = computed(() => (view.value === 'week' ? weekOffset.value !== 0 : dayOffset.value !== 0))

const actsFiltered = computed(() => {
  const raw = acts.value as any[]
  return settings.filterEnabled ? filterActivities(raw, settings) : raw
})

/** 按月日给活动分桶（统一用开始时间） */
function actDayOf(a: any): string {
  const t = parseTime(a.startdatetime || a.actStart)
  return t instanceof Date && !isNaN(t.getTime()) ? fmtKey(t) : ''
}

function parseHM(s?: string): number | null {
  if (!s) return null
  const m = /(\d{1,2}):(\d{2})/.exec(String(s))
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}
const minutesText = (min: number) => `${pad2(Math.floor(min / 60) % 24)}:${pad2(min % 60)}`

/** 常见作息：1-2 节 08:00，3-4 节 10:05，5-6 节 14:00……教务不给 startTime 时按节次推 */
const UNIT_START = [480, 535, 605, 660, 840, 895, 965, 1020, 1140, 1195, 1250, 1305]
const UNIT_LEN = 45
function unitStartMin(u: number): number {
  return UNIT_START[Math.max(0, Math.min(UNIT_START.length - 1, (u || 1) - 1))]
}

interface DayRow {
  key: string
  kind: 'course' | 'act'
  /** 排序用分钟数；全天活动为 -1 */
  start: number
  end: number | null
  startText: string
  endText: string
  title: string
  place: string
  sub: string
  /** 起止时间都明确（才能判断冲突 / 确定已结束） */
  exactTime: boolean
  conflict: boolean
  /** 跨日二课活动（开始与结束不在同一天，或跨过当天）：今日安排里折叠到「查看更多」 */
  crossDay: boolean
  raw: any
}

function courseRows(list: CourseItem[], key: string): DayRow[] {
  return list
    .filter((c) => String(c.date).slice(0, 10) === key)
    .map((c, i) => {
      const s = parseHM(c.startTime)
      const e = parseHM(c.endTime)
      const fallbackStart = unitStartMin(c.startUnit)
      const fallbackEnd = unitStartMin(c.endUnit || c.startUnit) + UNIT_LEN
      const start = s ?? fallbackStart
      const end = e ?? fallbackEnd
      return {
        key: `c${i}-${c.name}-${c.startUnit}`,
        kind: 'course' as const,
        start,
        end,
        startText: s !== null ? minutesText(s) : `第${c.startUnit}节`,
        endText: e !== null ? minutesText(e) : `约 ${minutesText(end)} 下课`,
        title: c.name || '未命名课程',
        // 教师不是地点：没有教室就写「地点待定」
        place: (c.room || '').trim() || '地点待定',
        sub: c.teacher ? `教师 ${c.teacher}` : '',
        exactTime: s !== null && e !== null,
        conflict: false,
        crossDay: false,
        raw: c
      }
    })
}

function actRows(list: any[], key: string): DayRow[] {
  const out: DayRow[] = []
  list.forEach((a, i) => {
    const st = parseTime(a.startdatetime || a.actStart) as Date | null
    const et = parseTime(a.enddatetime || a.actEnd) as Date | null
    const sOk = st instanceof Date && !isNaN(st.getTime())
    const eOk = et instanceof Date && !isNaN(et.getTime())
    const startKey = sOk ? fmtKey(st!) : ''
    const endKey = eOk ? fmtKey(et!) : startKey
    // 当天开始的，或跨过当天的（开始早于当天、结束不早于当天）都算这一天的安排
    const spansDay = startKey === key || (!!startKey && startKey < key && endKey >= key)
    if (!spansDay) return
    const start = sOk ? st!.getHours() * 60 + st!.getMinutes() : -1
    const end = eOk ? et!.getHours() * 60 + et!.getMinutes() : null
    const crossDay = sOk && eOk && endKey !== startKey
    out.push({
      key: `a${i}-${a.acid || a.hdbh || a.name}`,
      kind: 'act' as const,
      start,
      end,
      startText: sOk ? minutesText(start) : '全天',
      endText: eOk ? minutesText(end!) : '',
      title: a.name || '未命名活动',
      place: (a.location || a.place || '').trim() || '地点待定',
      sub: a.zzmc || a.orgName || '',
      exactTime: sOk && eOk,
      conflict: false,
      crossDay,
      raw: a
    })
  })
  return out
}

/** 个人日程：课程 + 本人报名二课，合并后在界面上统一按时间排 */
const dayRows = computed<DayRow[]>(() => {
  const key = dayKey.value
  const rows = [...courseRows((week.value?.courses || []) as CourseItem[], key), ...actRows(myActs.value, key)]
  // 冲突只在两边起止时间都明确时判断；前一项结束 == 后一项开始不算冲突
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i]
      const b = rows[j]
      if (!a.exactTime || !b.exactTime || a.start < 0 || b.start < 0 || a.end == null || b.end == null) continue
      if (a.start < b.end && b.start < a.end) {
        a.conflict = true
        b.conflict = true
      }
    }
  }
  rows.sort((a, b) => {
    const sa = a.start < 0 ? -1 : a.start
    const sb = b.start < 0 ? -1 : b.start
    return sa - sb || a.title.localeCompare(b.title)
  })
  return rows
})

const nowMin = computed(() => {
  const d = new Date(nowTick.value)
  return d.getHours() * 60 + d.getMinutes()
})

type RowState = 'past' | 'ongoing' | 'upcoming'
function rowState(r: DayRow): RowState {
  if (!isToday.value) return 'upcoming'
  if (r.start < 0) return 'upcoming'
  if (r.start > nowMin.value) return 'upcoming'
  if (r.end != null && r.end <= nowMin.value) return 'past'
  return 'ongoing'
}

const firstUpcomingKey = computed(() => {
  if (!isToday.value) return ''
  const r = dayRows.value.find((x) => rowState(x) === 'upcoming')
  return r?.key || ''
})

/** 跨日二课默认折叠：今日安排只显示当天起止的二课，点「查看更多」才展开跨日安排 */
const showCrossDay = ref(false)
const dayRowsMain = computed(() => dayRows.value.filter((r) => !r.crossDay))
const dayRowsCross = computed(() => dayRows.value.filter((r) => r.crossDay))
watch(dayKey, () => {
  showCrossDay.value = false
})

/** 今天已经没有剩余安排（含全天无课无活动）：保留今天，下方预告明天 */
const todaySettled = computed(() => {
  if (!isToday.value) return false
  if (weekLoading.value || myLoading.value) return false
  // 任一数据源失败都不能下「已结束 / 没安排」的结论（方案 3：不把加载失败写成明天没课）
  if (jwErr.value || myErr.value) return false
  return !dayRows.value.some((r) => {
    const st = rowState(r)
    if (st !== 'past') return true
    return false
  })
})
const settledTitle = computed(() => (dayRows.value.length ? '今天的安排已结束' : '今天没有安排'))

function rowStatusText(r: DayRow): string {
  if (r.start < 0) return '全天'
  if (rowState(r) === 'ongoing') {
    if (r.kind === 'course') return `进行中 · ${r.endText}`
    return `进行中${r.endText ? ` · ${r.endText} 结束` : ''}`
  }
  if (isToday.value && r.key === firstUpcomingKey.value) {
    return r.kind === 'course' ? '下一节课' : '下一项活动'
  }
  return ''
}

/* ---------------- 明日预告 ---------------- */
const tomorrowKey = computed(() => fmtKey(tomorrowDate.value))
const tomorrowWeek = ref<WeekData | null>(null)
const tomorrowLoading = ref(false)
const tomorrowErr = ref('')
let tomorrowLoadedFor = ''

const tomorrowRows = computed<DayRow[]>(() => {
  const key = tomorrowKey.value
  const rows = [...courseRows((tomorrowWeek.value?.courses || []) as CourseItem[], key), ...actRows(myActs.value, key)]
  rows.sort((a, b) => {
    const sa = a.start < 0 ? -1 : a.start
    const sb = b.start < 0 ? -1 : b.start
    return sa - sb || a.title.localeCompare(b.title)
  })
  return rows
})
const tomorrowFirst = computed<DayRow | null>(() => tomorrowRows.value[0] || null)
const tomorrowLabel = computed(() => `明天 · 周${WD[tomorrowDate.value.getDay()]} ${tomorrowDate.value.getMonth() + 1}/${tomorrowDate.value.getDate()}`)

async function loadTomorrow(force = false) {
  if (!jwSvc) return
  const key = tomorrowKey.value
  if (!force && tomorrowLoadedFor === key && tomorrowWeek.value) return
  const off = Math.round(
    (mondayOfDate(tomorrowDate.value).getTime() - mondayOfDate(new Date()).getTime()) / (7 * 86400000)
  )
  tomorrowLoading.value = true
  tomorrowErr.value = ''
  try {
    tomorrowWeek.value = await jwSvc.getWeek(off, force)
    tomorrowLoadedFor = key
  } catch (e: any) {
    tomorrowErr.value = String(e?.message || e)
  } finally {
    tomorrowLoading.value = false
  }
}

/* ---------------- 数据加载（三路互相独立） ---------------- */
async function loadWeek(force = false) {
  weekLoading.value = true
  jwErr.value = ''
  if (!jwSvc) {
    week.value = null
    weekLoading.value = false
    return
  }
  try {
    week.value = await jwSvc.getWeek(weekOffset.value, force)
  } catch (e: any) {
    jwErr.value = String(e?.message || e)
  } finally {
    weekLoading.value = false
  }
}

async function loadDiscover() {
  actsLoading.value = true
  actsErr.value = ''
  try {
    acts.value = (await getActivities(0, 0, 30)) || []
  } catch (e: any) {
    actsErr.value = String(e?.message || e)
  } finally {
    actsLoading.value = false
  }
}

async function loadMine() {
  myLoading.value = true
  myErr.value = ''
  try {
    myActs.value = (await getMyActivities(0, 0)) || []
  } catch (e: any) {
    myErr.value = String(e?.message || e)
  } finally {
    myLoading.value = false
  }
}

async function loadActs() {
  await Promise.all([loadDiscover(), loadMine()])
}

// 翻到别的周就重新拉那一周的课（缓存命中不发请求）
watch(weekOffset, () => loadWeek())

onMounted(async () => {
  await Promise.all([loadWeek(), loadActs()])
  loadTomorrow()
  tickTimer = window.setInterval(() => {
    nowTick.value = Date.now()
  }, 60000)
})
onUnmounted(() => {
  if (tickTimer) window.clearInterval(tickTimer)
})

/* ---------------- 周视图 ---------------- */
const weekDays = computed(() => {
  if (!week.value) return []
  const start = new Date(String(week.value.startDate).replace(/-/g, '/'))
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    const key = fmtKey(d)
    return {
      key,
      label: WD[d.getDay()],
      date: `${d.getMonth() + 1}/${d.getDate()}`,
      today: key === fmtKey(new Date()),
      selected: key === dayKey.value,
      courses: ((week.value!.courses || []) as CourseItem[]).filter((c) => String(c.date).slice(0, 10) === key),
      /** 只用个人报名的二课做标记，和日视图口径一致 */
      actCount: myActs.value.filter((a: any) => actDayOf(a) === key).length
    }
  })
})

const units = computed(() => {
  const max = Math.max(10, ...((week.value?.courses || []) as CourseItem[]).map((c) => c.endUnit || 0))
  return Array.from({ length: Math.min(max, 13) }, (_, i) => i + 1)
})

/* ---------------- 考试 & 发现活动 ---------------- */
const exams = computed(() => (week.value?.exams || []) as any[])

function examDays(x: any): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(x?.date || ''))
  if (!m) return null
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.round((target - today) / 86400000)
}

const examPreview = computed(() => {
  const pending = exams.value.filter((x) => x && !x.finished).map((x) => ({ ...x, _days: examDays(x) }))
  const dated = pending
    .filter((x) => x._days !== null && x._days! >= 0)
    .sort((a, b) => a._days! - b._days!)
  // 日期缺失的待考放在有日期的后面，显示「时间待定」，不生成负数倒计时
  const noDate = pending.filter((x) => x._days === null)
  return [...dated, ...noDate].slice(0, 3)
})
/** 最近一场待考（首页倒计时卡片） */
const examNext = computed(() => examPreview.value[0] || null)
function examDayText(days: number): string {
  if (days === 0) return '今天'
  if (days === 1) return '明天'
  return pad2(days)
}

const newActs = computed(() =>
  actsFiltered.value.slice(0, 4).map((a: any) => ({
    acid: a.acid || a.hdbh,
    name: a.name || '未命名活动',
    org: a.zzmc || a.orgName || ''
  }))
)

/* ---------------- 交互 ---------------- */
function shiftDay(n: number) {
  dayOffset.value += n
}
function shiftWeek(n: number) {
  dayOffset.value += n * 7
}
function step(n: number) {
  if (view.value === 'day') shiftDay(n)
  else shiftWeek(n)
}
function backToday() {
  dayOffset.value = 0
}
function openTomorrow() {
  dayOffset.value = 1
  view.value = 'day'
}
function openDay(key: string) {
  const target = new Date(key.replace(/-/g, '/')).getTime()
  const cur = new Date(dayKey.value.replace(/-/g, '/')).getTime()
  dayOffset.value += Math.round((target - cur) / 86400000)
  view.value = 'day'
}
function openRow(r: DayRow) {
  if (r.kind === 'act') {
    const id = r.raw?.hdbh || r.raw?.acid
    if (id) router.push('/detail/' + id)
  } else {
    router.push('/timetable')
  }
}

/* 左右滑动：日视图按天翻，周视图按周翻 */
let touchX = 0
let touchY = 0
function onTouchStart(e: TouchEvent) {
  touchX = e.touches[0].clientX
  touchY = e.touches[0].clientY
}
function onTouchEnd(e: TouchEvent) {
  const dx = e.changedTouches[0].clientX - touchX
  const dy = e.changedTouches[0].clientY - touchY
  // 纵向滚动的意图更强就不处理，避免和页面滚动打架
  if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy)) return
  if (view.value === 'day') shiftDay(dx < 0 ? 1 : -1)
  else shiftWeek(dx < 0 ? 1 : -1)
}
</script>

<template>
  <div class="page-plain idx">
    <div class="a-app">二课助手</div>

    <!-- 日期区：大号日期 + 右侧周次，下方一条细线 -->
    <header class="a-top">
      <div class="a-big">{{ bigMonth }}<span class="a-slash">/</span>{{ bigDay }}</div>
      <div class="a-right">
        <b>{{ dayLabel }}</b>
        <span>{{ week?.weekNo ? `第 ${week.weekNo} 周` : '—' }}</span>
      </div>
    </header>

    <div class="a-bar">
      <button class="a-switch" :class="{ on: view === 'day' }" @click="view = 'day'">今日</button>
      <button class="a-switch" :class="{ on: view === 'week' }" @click="view = 'week'">本周</button>
      <span class="grow" />
      <button v-if="showBack" class="a-back" @click="backToday">{{ backLabel }}</button>
      <button class="a-arrow" aria-label="向前" @click="step(-1)">‹</button>
      <button class="a-arrow" aria-label="向后" @click="step(1)">›</button>
    </div>

    <!-- ============ 日视图 ============ -->
    <template v-if="view === 'day'">
      <div class="a-day" @touchstart.passive="onTouchStart" @touchend.passive="onTouchEnd">
        <p v-if="jwErr" class="a-err">
          课表没拉到：{{ jwErr }}
          <button class="a-link" @click="loadWeek(true)">重试</button>
        </p>
        <p v-if="myErr" class="a-err">
          我的二课加载失败 · <button class="a-link" @click="loadMine">重试</button>
        </p>

        <!-- 今天已结束 / 今天没有安排 → 保留今天，下方预告明天 -->
        <template v-if="todaySettled">
          <div class="a-ended">
            <div class="a-ended-t">{{ settledTitle }}</div>
            <div class="a-ended-s">{{ tomorrowLoading ? '正在读取明天安排…' : tomorrowErr ? '明日安排读取失败' : '下方是已确认的明日第一项安排' }}</div>
          </div>
          <div class="a-tmr">
            <div class="a-tmr-l">
              <span class="a-tmr-k">{{ tomorrowLabel }}</span>
              <template v-if="tomorrowLoading && !tomorrowFirst">
                <div class="a-sk" style="width: 170px; height: 18px; margin-top: 6px" />
              </template>
              <template v-else-if="tomorrowErr && !tomorrowFirst">
                <p class="a-tmr-err">明天安排暂时没读到 <button class="a-link" @click="loadTomorrow(true)">重试</button></p>
              </template>
              <template v-else-if="tomorrowFirst">
                <h3>{{ tomorrowFirst.title }}</h3>
                <p>{{ tomorrowFirst.startText }}<template v-if="tomorrowFirst.kind === 'act' && tomorrowFirst.place"> · {{ tomorrowFirst.place }}</template></p>
                <button class="a-tmr-go" @click="openTomorrow">查看明天 →</button>
              </template>
              <p v-else class="a-tmr-err">明天暂时没有安排</p>
            </div>
          </div>
        </template>

        <!-- 正常日列表：合并后的个人日程 -->
        <template v-else>
          <template v-if="weekLoading && !week && !dayRows.length">
            <div class="a-sk" style="height: 64px; margin-top: 10px" />
            <div class="a-sk" style="height: 64px; margin-top: 12px" />
            <div class="a-sk" style="height: 64px; margin-top: 12px" />
          </template>
          <template v-else>
            <div v-for="r in dayRowsMain" :key="r.key" class="a-row" :class="{ past: rowState(r) === 'past', live: rowState(r) === 'ongoing' || (isToday && r.key === firstUpcomingKey) }" @click="openRow(r)">
              <div class="a-time">{{ r.startText }}</div>
              <div class="a-axis"><i /></div>
              <div class="a-body">
                <div v-if="rowStatusText(r)" class="a-tagline">{{ rowStatusText(r) }}</div>
                <div class="a-flags">
                  <span v-if="r.kind === 'act'" class="a-kind">二课</span>
                  <span v-if="r.conflict" class="a-flag conflict">时间冲突</span>
                  <span v-if="!r.exactTime && r.start >= 0" class="a-flag">时间信息不完整</span>
                </div>
                <h3>{{ r.title }}</h3>
                <p>{{ r.place }}<template v-if="r.sub"> · {{ r.sub }}</template></p>
              </div>
            </div>
            <!-- 跨日二课活动：默认折叠，查看更多才展开 -->
            <div v-if="dayRowsCross.length" class="a-cross">
              <button class="a-cross-btn" @click="showCrossDay = !showCrossDay">
                {{ showCrossDay ? '收起跨日二课安排' : `查看更多 · 跨日二课安排 ${dayRowsCross.length} 项` }}
              </button>
              <template v-if="showCrossDay">
                <div v-for="r in dayRowsCross" :key="r.key" class="a-row" :class="{ past: rowState(r) === 'past', live: rowState(r) === 'ongoing' || (isToday && r.key === firstUpcomingKey) }" @click="openRow(r)">
                  <div class="a-time">{{ r.startText }}</div>
                  <div class="a-axis"><i /></div>
                  <div class="a-body">
                    <div v-if="rowStatusText(r)" class="a-tagline">{{ rowStatusText(r) }}</div>
                    <div class="a-flags">
                      <span class="a-kind">二课</span>
                      <span class="a-flag">跨日</span>
                      <span v-if="r.conflict" class="a-flag conflict">时间冲突</span>
                      <span v-if="!r.exactTime && r.start >= 0" class="a-flag">时间信息不完整</span>
                    </div>
                    <h3>{{ r.title }}</h3>
                    <p>{{ r.place }}<template v-if="r.sub"> · {{ r.sub }}</template></p>
                  </div>
                </div>
              </template>
            </div>
            <p v-if="!dayRows.length && !jwErr && !myErr" class="a-empty">
              这天没有安排
              <button v-if="!isToday" class="a-link" @click="backToday">回到今天</button>
            </p>
          </template>
        </template>
      </div>
    </template>

    <!-- ============ 周视图 ============ -->
    <template v-else>
      <div class="a-weekhead">
        <button class="a-link" v-if="weekOffset !== 0" @click="backToday">回到本周</button>
        <span v-else>第 {{ week?.weekNo || '—' }} 周</span>
        <span class="a-legend"><i class="lg-blk" />课程 <i class="lg-dot" />我的二课</span>
      </div>
      <p v-if="jwErr" class="a-err">
        课表没拉到：{{ jwErr }}
        <button class="a-link" @click="loadWeek(true)">重试</button>
      </p>
      <p v-if="myErr" class="a-err">
        我的二课加载失败 · <button class="a-link" @click="loadMine">重试</button>
      </p>

      <div class="weekbox">
        <div class="whead">
          <div class="corner" />
          <div v-for="d in weekDays" :key="d.key" class="wh" :class="{ today: d.today, sel: d.selected }" @click="openDay(d.key)">
            <span>{{ d.label }}</span>
            <b>{{ d.date.split('/')[1] }}</b>
          </div>
        </div>
        <div class="wbody">
          <div class="wunits">
            <div v-for="u in units" :key="u" class="wu">{{ u }}</div>
          </div>
          <div class="wcols">
            <div
              v-for="d in weekDays"
              :key="d.key"
              class="wcol"
              :class="{ today: d.today, sel: d.selected }"
              :style="{ '--wcol-rows': units.length }"
              @click="openDay(d.key)"
            >
              <div
                v-for="c in d.courses"
                :key="c.name + c.startUnit"
                class="wblk"
                :style="{
                  gridRow: `${Math.max(1, c.startUnit)} / ${Math.max(2, (c.endUnit || c.startUnit) + 1)}`,
                  background: courseColor(c.name).bg,
                  color: courseColor(c.name).fg,
                  borderLeftColor: courseColor(c.name).bar
                }"
              >
                {{ c.name }}
              </div>
              <div v-if="d.actCount" class="dots" :title="`当天 ${d.actCount} 个二课`">
                <i v-for="n in Math.min(d.actCount, 3)" :key="n" class="dot" />
              </div>
            </div>
          </div>
        </div>
      </div>
      <p class="a-wnote">周网格只标个人报名的二课；全校活动见下方「发现活动」。</p>
    </template>

    <!-- ============ 考试倒计时 ============ -->
    <section v-if="exams.length || weekLoading" class="a-sec">
      <div v-if="examNext" class="a-count" @click="router.push('/exams')">
        <div class="a-count-l">
          <span class="a-count-k">考试倒计时</span>
          <b class="a-count-name">{{ examNext.name || '考试' }}</b>
        </div>
        <div class="a-count-r">
          <template v-if="examNext._days === null">
            <span class="a-count-k">时间待定</span>
          </template>
          <template v-else>
            <span class="a-count-k">还剩</span>
            <div class="a-count-d">
              <strong :class="{ word: examNext._days <= 1 }">{{ examDayText(examNext._days) }}</strong><em v-if="examNext._days > 1">天</em>
            </div>
          </template>
        </div>
      </div>
      <div v-else-if="weekLoading" class="a-sk" style="height: 78px; margin-top: 6px" />
      <p v-else class="a-empty">暂无待考安排</p>
      <button v-if="exams.length > 1" class="a-count-more" @click="router.push('/exams')">
        全部 {{ exams.length }} 场考试 ›
      </button>
    </section>

    <!-- ============ 发现活动（全校，独立于个人日程） ============ -->
    <section class="a-sec">
      <div class="a-sec-h">
        <h2>发现活动 <small>全校 · 已按筛选</small></h2>
        <button class="a-more" @click="router.push('/home')">查看全部 ›</button>
      </div>
      <p v-if="actsErr" class="a-err">
        活动加载失败：{{ actsErr }}
        <button class="a-link" @click="loadDiscover">重试</button>
      </p>
      <template v-else>
        <div v-for="a in newActs" :key="a.acid" class="a-act-row" @click="a.acid && router.push('/detail/' + a.acid)">
          <div class="a-act-main">
            <b>{{ a.name }}</b>
            <span>{{ a.org || '组织未填写' }}</span>
          </div>
          <span class="a-chev">›</span>
        </div>
        <p v-if="actsLoading && !newActs.length" class="a-empty">正在读取活动…</p>
        <p v-else-if="!newActs.length" class="a-empty">当前筛选条件下没有活动</p>
      </template>
    </section>
  </div>
</template>

<style scoped>
/* 方向 A 瑞士日程：暖白纸面 / 近黑 / 朱红只给下一项与关键状态 */
.idx {
  padding: calc(var(--safe-top) + 18px) 20px calc(var(--tabbar-h) + var(--safe-bottom) + 24px);
  background: var(--md-surface-1);
  color: var(--md-on-surface);
}
.a-app {
  margin: 0 0 12px;
  font-size: 21px;
  font-weight: 700;
  letter-spacing: 0.2px;
  color: var(--md-on-surface);
}
.a-top {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  padding-bottom: 12px;
  border-bottom: 1.5px solid var(--md-on-surface);
}
.a-big {
  font-size: 64px;
  line-height: 0.88;
  font-weight: 700;
  letter-spacing: -3.5px;
  font-variant-numeric: tabular-nums;
}
.a-slash {
  color: var(--md-primary);
  font-weight: 500;
  margin: 0 2px;
}
.a-right {
  text-align: right;
  padding-bottom: 4px;
}
.a-right b {
  display: block;
  font-size: 15px;
  font-weight: 700;
}
.a-right span {
  font-size: 12px;
  color: var(--md-on-surface-3);
  letter-spacing: 0.4px;
}
.a-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 0 6px;
}
.a-switch {
  border: 0;
  background: none;
  padding: 0 0 4px;
  font-size: 14px;
  color: var(--md-on-surface-3);
  border-bottom: 2px solid transparent;
}
.a-switch.on {
  color: var(--md-primary);
  font-weight: 700;
  border-bottom-color: var(--md-primary);
}
.grow {
  flex: 1;
}
.a-back {
  border: 0;
  background: none;
  padding: 0;
  font-size: 12px;
  color: var(--md-primary);
  font-weight: 600;
}
.a-arrow {
  border: 0;
  background: none;
  width: 26px;
  height: 26px;
  font-size: 21px;
  line-height: 1;
  color: var(--md-on-surface-2);
  display: flex;
  align-items: center;
  justify-content: center;
}
.a-err {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--md-error);
  line-height: 1.6;
}
.a-link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--md-primary);
  font-size: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.a-empty {
  margin: 12px 0 4px;
  font-size: 12.5px;
  color: var(--md-on-surface-3);
}
.a-empty .a-link {
  margin-left: 6px;
}
.a-cross {
  margin: 6px 0 2px;
}
.a-cross-btn {
  width: 100%;
  height: 38px;
  border-radius: 12px;
  border: 1px dashed var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-2);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.a-cross-btn:active {
  background: var(--md-surface-2);
}
.a-cross .a-row:first-of-type {
  margin-top: 8px;
}

/* 日列表 */
.a-day {
  min-height: 180px;
}
.a-row {
  display: grid;
  grid-template-columns: 58px 12px 1fr;
  min-height: 68px;
  cursor: pointer;
}
.a-row.past {
  opacity: 0.52;
}
.a-time {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--md-on-surface);
  padding-top: 15px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.1px;
}
.a-row.live .a-time {
  color: var(--md-primary);
  font-weight: 700;
}
.a-axis {
  position: relative;
  width: 1px;
  border-left: 1px solid var(--md-outline);
  margin: 0 auto;
}
.a-axis i {
  position: absolute;
  left: -4px;
  top: 21px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--md-on-surface);
  border: 1.5px solid var(--md-on-surface);
}
.a-row.live .a-axis i {
  background: var(--md-primary);
  border-color: var(--md-primary);
}
.a-body {
  padding: 9px 0 10px 12px;
  min-width: 0;
}
.a-tagline {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.6px;
  color: var(--md-primary);
  margin-bottom: 1px;
}
.a-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 2px;
}
.a-flags:empty {
  display: none;
}
.a-kind,
.a-flag {
  display: inline-block;
  font-size: 10px;
  line-height: 1.5;
  padding: 0 5px;
  border-radius: 3px;
  border: 1px solid var(--md-outline);
  color: var(--md-on-surface-2);
  letter-spacing: 0.2px;
}
.a-kind {
  border-color: var(--md-on-surface-3);
  color: var(--md-on-surface-2);
}
.a-flag.conflict {
  border-color: transparent;
  background: var(--md-warning-container);
  color: var(--md-on-warning-container);
  font-weight: 700;
}
.a-body h3 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  line-height: 1.3;
  letter-spacing: -0.2px;
  word-break: break-word;
}
.a-body p {
  margin: 3px 0 0;
  font-size: 13.5px;
  color: var(--md-on-surface-2);
  line-height: 1.45;
}

/* 今天已结束 + 明日预告 */
.a-ended {
  padding: 18px 0 14px;
  border-top: 1px solid var(--md-outline);
  margin-top: 12px;
}
.a-ended-t {
  font-size: 16px;
  font-weight: 650;
}
.a-ended-s {
  margin-top: 3px;
  font-size: 12px;
  color: var(--md-on-surface-3);
}
.a-tmr {
  border-top: 1px solid var(--md-on-surface);
  padding-top: 12px;
}
.a-tmr-k {
  display: block;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.6px;
  color: var(--md-primary);
  margin-bottom: 5px;
}
.a-tmr h3 {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  line-height: 1.3;
}
.a-tmr p {
  margin: 3px 0 0;
  font-size: 13px;
  color: var(--md-on-surface-2);
}
.a-tmr-err {
  color: var(--md-on-surface-3) !important;
  font-size: 12.5px;
}
.a-tmr-go {
  margin-top: 8px;
  border: 0;
  background: none;
  padding: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-primary);
}
.a-sk {
  background: var(--md-surface-2);
  border-radius: 4px;
  margin-bottom: 10px;
}

/* 周视图 */
.a-weekhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0 4px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.a-legend {
  display: flex;
  align-items: center;
  gap: 4px;
}
.lg-blk {
  display: inline-block;
  width: 8px;
  height: 8px;
  background: var(--md-on-surface-3);
  margin-left: 6px;
}
.lg-dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--md-primary);
  margin-left: 6px;
}
.weekbox {
  margin-top: 4px;
}
.whead {
  display: grid;
  grid-template-columns: 22px repeat(7, 1fr);
  font-size: 9.5px;
  color: var(--md-on-surface-3);
  text-align: center;
}
.wh {
  padding: 3px 0 5px;
  cursor: pointer;
}
.wh b {
  display: block;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--md-on-surface);
}
.wh.today b {
  color: var(--md-primary);
}
.wh.sel {
  border-bottom: 1.5px solid var(--md-primary);
}
.wbody {
  display: flex;
  max-height: 44vh;
  overflow-y: auto;
  margin-top: 4px;
}
.wunits {
  width: 22px;
  flex: none;
}
.wu {
  height: var(--wcol-h, 34px);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding-top: 2px;
  font-size: 8.5px;
  color: var(--md-on-surface-3);
}
.wcols {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(7, 1fr);
}
.wcol {
  display: grid;
  grid-template-rows: repeat(var(--wcol-rows, 10), var(--wcol-h, 34px));
  border-left: 1px dotted var(--md-outline);
  position: relative;
  cursor: pointer;
}
.wcol.today {
  background: color-mix(in srgb, var(--md-primary) 4%, transparent);
}
.wblk {
  margin: 1px;
  border-left: 2px solid;
  border-radius: 3px;
  font-size: 8.5px;
  line-height: 1.2;
  padding: 2px;
  overflow: hidden;
}
.dots {
  position: absolute;
  right: 2px;
  bottom: 2px;
  display: flex;
  gap: 2px;
}
.dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--md-primary);
}
.a-wnote {
  margin: 8px 0 0;
  font-size: 11px;
  color: var(--md-on-surface-3);
  line-height: 1.5;
}

/* 考试 / 发现活动 */
.a-sec {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--md-on-surface);
}
.a-sec-h {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 2px;
}
.a-sec-h h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.1px;
}
.a-sec-h h2 small {
  font-size: 11px;
  font-weight: 500;
  color: var(--md-on-surface-3);
  margin-left: 5px;
}
.a-more {
  border: 0;
  background: none;
  padding: 0;
  font-size: 12px;
  color: var(--md-on-surface-2);
}
.a-count {
  display: flex;
  align-items: center;
  gap: 0;
  padding: 13px 0 4px;
  cursor: pointer;
}
.a-count-l {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.a-count-k {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.3px;
  color: var(--md-on-surface-2);
}
.a-count-name {
  font-size: 23px;
  font-weight: 700;
  letter-spacing: -0.3px;
  line-height: 1.2;
  color: var(--md-on-surface);
  word-break: break-word;
}
.a-count-r {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding-left: 18px;
  margin-left: 14px;
  border-left: 1px solid var(--md-outline);
  min-width: 112px;
}
.a-count-d {
  display: flex;
  align-items: baseline;
  color: var(--md-primary);
}
.a-count-d strong {
  font-size: 52px;
  line-height: 0.95;
  font-weight: 800;
  letter-spacing: -1px;
  font-variant-numeric: tabular-nums;
}
.a-count-d strong.word {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: 0;
  line-height: 1.7;
}
.a-count-d em {
  font-style: normal;
  font-size: 13px;
  font-weight: 600;
  margin-left: 3px;
}
.a-count-more {
  display: block;
  margin: 8px 0 0 auto;
  border: 0;
  background: none;
  padding: 0;
  font-size: 12px;
  color: var(--md-on-surface-2);
}
.a-count-more:active {
  opacity: 0.6;
}
.a-act-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 0;
  border-bottom: 1px solid var(--md-outline);
  cursor: pointer;
}
.a-act-main {
  min-width: 0;
}
.a-act-main b {
  display: block;
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.a-act-main span {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--md-on-surface-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.a-chev {
  flex: none;
  color: var(--md-on-surface-3);
  font-size: 18px;
  line-height: 1;
}

/* 深色下纸面仍保持足够的纸感，不额外加装饰 */
html[data-theme='dark'] .idx {
  background: var(--md-surface-1);
}
</style>
