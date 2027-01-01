<script setup lang="ts">
/**
 * 我的课表（新教务 xjwxt）：一次拿整学期，按周切换查看。
 * 每个格子带节次，点课程/列表可看教师、教室、周次与全部上课时段。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { prefersReducedMotion } from '@/core/motion'
import { goBack } from '@/nav'
import BottomSheet from '@/components/BottomSheet.vue'
import { ensureJw } from '@/core/auth/tickets'
import { blocksOf, getSemesterTable, unitTime, type HomeInfo, type XTable, type XCourse } from './cache'

const WD = ['一', '二', '三', '四', '五', '六', '日']

const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const stale = ref(false)
const home = ref<HomeInfo | null>(null)
const table = ref<XTable | null>(null)
/** 'all' 或周次数字 */
const selWeek = ref<number | 'all'>('all')
const active = ref<XCourse | null>(null)

const maxWeek = computed(() => {
  let m = 20
  for (const c of table.value?.courses || []) {
    const w = Math.max(0, ...c.weeks)
    if (w > m) m = w
  }
  if (home.value?.weekNo && home.value.weekNo > m) m = home.value.weekNo
  return Math.min(m, 30)
})

const weekChips = computed(() => {
  const out: (number | 'all')[] = []
  const cur = home.value?.weekNo || 0
  if (cur >= 1 && cur <= maxWeek.value) out.push(cur)
  for (let w = 1; w <= maxWeek.value; w++) if (w !== cur) out.push(w)
  out.unshift('all')
  return out
})

const weekLabel = (w: number | 'all') => (w === 'all' ? '全部' : `${w}`)

/** 所选周对应的周一：以当前周为基准按周数差推算 */
function mondayOfWeek(week: number): Date {
  const m = new Date()
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7))
  m.setDate(m.getDate() + (week - (home.value?.weekNo || week)) * 7)
  return m
}

const selectedWeek = computed(() => (selWeek.value === 'all' ? 0 : selWeek.value))

const days = computed(() => {
  const base = selectedWeek.value ? mondayOfWeek(selectedWeek.value) : null
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`
  return WD.map((label, i) => {
    let sub = ''
    let isToday = false
    if (base) {
      const d = new Date(base)
      d.setDate(base.getDate() + i)
      sub = `${d.getMonth() + 1}/${d.getDate()}`
      isToday = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` === todayKey
    }
    return { label, sub, today: isToday, day: i + 1 }
  })
})

const units = computed(() => Array.from({ length: table.value?.unitCount || 12 }, (_, i) => i + 1))

interface CellBlock {
  key: string
  day: number
  start: number
  end: number
  course: XCourse
}

/** 当前所选周的格子块 */
const blocks = computed<CellBlock[]>(() => {
  const t = table.value
  if (!t) return []
  const out: CellBlock[] = []
  for (const c of t.courses) {
    const cells = selWeek.value === 'all' ? c.cells : c.byWeek[selWeek.value] || []
    for (const b of blocksOf(cells)) {
      out.push({ key: `${c.key}-${b.day}-${b.start}`, day: b.day, start: b.start, end: b.end, course: c })
    }
  }
  return out
})

/** 所选周上的课程列表 */
const weekCourses = computed<XCourse[]>(() => {
  const t = table.value
  if (!t) return []
  if (selWeek.value === 'all') return t.courses
  return t.courses.filter((c) => (c.byWeek[selWeek.value] || []).length > 0)
})

const blocksByDay = computed(() => {
  const m = new Map<number, CellBlock[]>()
  for (const b of blocks.value) {
    const arr = m.get(b.day) || []
    arr.push(b)
    m.set(b.day, arr)
  }
  return m
})

function color(name: string) {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
  return {
    bg: `hsl(${h} 62% 92%)`,
    fg: `hsl(${h} 48% 26%)`,
    bar: `hsl(${h} 58% 46%)`
  }
}

function compressWeeks(ws: number[]): string {
  const s = [...new Set(ws)].sort((a, b) => a - b)
  const parts: string[] = []
  let i = 0
  while (i < s.length) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++
    parts.push(i === j ? `${s[i]}` : `${s[i]}-${s[j]}`)
    i = j + 1
  }
  return parts.join(',')
}

/** 某门课的全部上课时段：周一 1-2节 · 3-6,9-17周 · 08:00-11:30 */
function slotsOf(c: XCourse): string[] {
  const out = new Map<string, number[]>()
  for (const w of c.weeks) {
    for (const b of blocksOf(c.byWeek[w] || [])) {
      const k = `${b.day}|${b.start}-${b.end}`
      const arr = out.get(k) || []
      arr.push(w)
      out.set(k, arr)
    }
  }
  const list: { day: number; start: number; end: number; txt: string }[] = []
  for (const [k, ws] of out) {
    const [d, range] = k.split('|')
    const [s, e] = range.split('-').map(Number)
    list.push({ day: Number(d), start: s, end: e, txt: `${compressWeeks(ws)}周` })
  }
  list.sort((a, b) => a.day - b.day || a.start - b.start)
  return list.map(
    (x) =>
      `周${WD[x.day - 1]} 第${x.start}${x.end > x.start ? `-${x.end}` : ''}节 · ${x.txt} · ${unitTime(x.start)[0]}-${unitTime(x.end)[1]}`
  )
}

const activeSlots = computed(() => (active.value ? slotsOf(active.value) : []))

async function load(force = false) {
  loading.value = true
  err.value = ''
  try {
    const r = await getSemesterTable(force)
    home.value = r.home
    table.value = r.table
    stale.value = !!r.stale
    const cur = r.home.weekNo
    if (selWeek.value === 'all' && cur >= 1) selWeek.value = cur
    else if (typeof selWeek.value === 'number' && (selWeek.value < 1 || selWeek.value > maxWeek.value)) selWeek.value = 'all'
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
}

async function reloadAll() {
  if (reloading.value) return
  reloading.value = true
  err.value = ''
  try {
    await ensureJw(true)
  } catch (e: any) {
    err.value = `重新登录教务失败：${String(e?.message || e)}`
    reloading.value = false
    return
  }
  await load(true)
  reloading.value = false
}

/* 周次切换：内容轻量方向过渡（切到更大周从右进，反方向从左进），快速连点只保留最后一次 */
const weekFx = ref('')
let weekFxRaf = 0
function selectWeek(w: number | 'all') {
  if (selWeek.value === w) return
  const prev = selWeek.value
  selWeek.value = w
  weekFx.value = ''
  cancelAnimationFrame(weekFxRaf)
  if (prefersReducedMotion()) return
  const p = prev === 'all' ? 0 : prev
  const n = w === 'all' ? 0 : w
  const cls = n >= p ? 'week-from-right' : 'week-from-left'
  weekFxRaf = requestAnimationFrame(() => {
    weekFx.value = cls
  })
}
onBeforeUnmount(() => cancelAnimationFrame(weekFxRaf))

function thisWeek() {
  if (home.value?.weekNo) selectWeek(home.value.weekNo)
}

onMounted(() => load())
</script>

<template>
  <div class="page-plain tt">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>我的课表</h1>
      <button class="today" :disabled="!home?.weekNo || selWeek === home?.weekNo" @click="thisWeek">本周</button>
      <button class="reload" :disabled="reloading" aria-label="刷新课表" @click="reloadAll">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="sub">
      <b>{{ home?.semesterName || '—' }}</b>
      <span v-if="home?.weekNo">第 {{ home.weekNo }} 周</span>
    </div>

    <p v-if="err" class="warn">{{ err }}</p>
    <p v-else-if="stale" class="stale">显示的是本地缓存（拉取失败），点右上角 ↻ 重新拉取</p>

    <!-- 周次选择 -->
    <div class="weeks">
      <button v-for="w in weekChips" :key="String(w)" class="wchip" :class="{ on: selWeek === w, cur: w === home?.weekNo }" @click="selectWeek(w)">
        {{ weekLabel(w) }}
      </button>
    </div>

    <!-- 课表网格 -->
    <div class="board" :class="weekFx">
      <div class="head">
        <div class="corner" />
        <div v-for="d in days" :key="d.label" class="dh" :class="{ today: d.today }">
          <span>周{{ d.label }}</span>
          <b>{{ d.sub || ' ' }}</b>
        </div>
      </div>
      <div class="body">
        <div class="units">
          <div v-for="u in units" :key="u" class="unit">{{ u }}</div>
        </div>
        <div class="cols">
          <div v-for="d in days" :key="d.label" class="col" :class="{ today: d.today }" :style="{ '--rows': units.length }">
            <div
              v-for="b in blocksByDay.get(d.day) || []"
              :key="b.key"
              class="blk"
              :style="{
                gridRow: `${b.start} / ${b.end + 1}`,
                background: color(b.course.name).bg,
                color: color(b.course.name).fg,
                borderLeftColor: color(b.course.name).bar
              }"
              @click="active = b.course"
            >
              <b>{{ b.course.name }}</b>
              <span v-if="b.course.room">@{{ b.course.room }}</span>
              <span v-else-if="b.course.teacher">{{ b.course.teacher }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <p v-if="loading && !table" class="none">正在加载课表…</p>
    <p v-else-if="!err && table && !weekCourses.length" class="none">这一周没有课。</p>

    <!-- 课程清单（当前所选周） -->
    <section v-if="weekCourses.length" class="clist" :class="weekFx">
      <div class="cl-h">
        <b>{{ selWeek === 'all' ? '本学期课程' : `第 ${selWeek} 周课程` }}</b>
        <span>{{ weekCourses.length }} 门</span>
      </div>
      <button v-for="c in weekCourses" :key="c.key" class="cl-row" @click="active = c">
        <span class="cl-bar" :style="{ background: color(c.name).bar }" />
        <span class="cl-t">
          <b>{{ c.name }}</b>
          <small>{{ [c.teacher, c.room].filter(Boolean).join(' · ') || '—' }}</small>
        </span>
        <span class="cl-w">
          <em v-if="c.credits">{{ c.credits }} 学分</em>
          <small>{{ c.weeksText || (c.weeks.length ? compressWeeks(c.weeks) + '周' : '') }}</small>
        </span>
      </button>
    </section>

    <!-- 课程详情浮层 -->
    <BottomSheet :open="!!active" label="课程详情" @close="active = null">
        <div class="sh-h">
          <b>{{ active.name }}</b>
          <button class="close" aria-label="关闭" @click="active = null">×</button>
        </div>
        <div class="sh-meta">
          <span v-if="active.teacher">教师 {{ active.teacher }}</span>
          <span v-if="active.room">{{ active.room }}</span>
          <span v-if="active.credits">{{ active.credits }} 学分</span>
          <span>{{ active.lessonNo }}</span>
        </div>
        <div class="sh-sec">上课时段</div>
        <div v-for="(s, i) in activeSlots" :key="i" class="slot">{{ s }}</div>
        <div class="sh-sec">上课周次</div>
        <div class="slot">{{ active.weeksText || compressWeeks(active.weeks) + '周' }}（共 {{ active.weeks.length }} 周）</div>
    </BottomSheet>
  </div>
</template>

<style scoped>
.tt {
  --row-h: 46px;
  background: var(--md-surface-1);
  min-height: 100vh;
}
.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 14px) 20px 12px;
  border-bottom: 1.5px solid var(--md-on-surface);
}
.hd h1 {
  flex: 1;
  margin: 0;
  font-size: 19px;
  font-weight: 700;
}
.back,
.reload {
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--md-on-surface-2);
  padding: 0;
}
.today {
  border: 1px solid var(--md-outline);
  background: transparent;
  border-radius: 4px;
  padding: 4px 10px;
  font-size: 12px;
  color: var(--md-on-surface-2);
}
.today:disabled {
  opacity: 0.45;
}
.reload:disabled {
  opacity: 0.5;
}
.sub {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 10px 20px 4px;
}
.sub b {
  font-size: 16px;
  font-weight: 700;
}
.sub span {
  font-size: 12px;
  color: var(--md-on-surface-2);
}
.warn {
  margin: 6px 20px 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--md-error);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.stale {
  margin: 6px 20px 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--md-on-warning-container);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.weeks {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 8px 20px 10px;
  -webkit-overflow-scrolling: touch;
}
.wchip {
  flex: none;
  min-width: 34px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  transition:
    background var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard),
    border-color var(--m-icon) var(--ease-standard),
    transform var(--m-press) var(--ease-standard);
}
.wchip:active { transform: scale(0.94); }
.week-from-right { animation: week-in-right var(--m-tab-fast) var(--ease-natural) both; }
.week-from-left { animation: week-in-left var(--m-tab-fast) var(--ease-natural) both; }
@keyframes week-in-right { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: none; } }
@keyframes week-in-left { from { opacity: 0; transform: translateX(-10px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .week-from-right, .week-from-left { animation: none; }
  .wchip:active { transform: none; }
}
.wchip.cur {
  border-color: var(--md-on-surface-3);
  color: var(--md-on-surface);
}
.wchip.on {
  background: var(--md-on-surface);
  border-color: var(--md-on-surface);
  color: var(--md-surface-1);
  font-weight: 700;
}
.board {
  margin: 0 14px;
}
.head {
  display: grid;
  grid-template-columns: 20px repeat(7, 1fr);
  border-bottom: 1px solid var(--md-outline);
  padding-bottom: 6px;
}
.dh {
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.dh span {
  font-size: 10px;
  color: var(--md-on-surface-3);
}
.dh b {
  font-size: 11px;
  font-weight: 600;
  color: var(--md-on-surface);
}
.dh.today b,
.dh.today span {
  color: var(--md-primary);
}
.body {
  display: flex;
}
.units {
  width: 20px;
  flex: none;
}
.unit {
  height: var(--row-h);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 3px;
  font-size: 9px;
  color: var(--md-on-surface-3);
}
.cols {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(7, 1fr);
}
.col {
  display: grid;
  grid-template-rows: repeat(var(--rows, 12), var(--row-h));
  border-left: 1px dotted var(--md-outline);
  position: relative;
}
.col.today {
  background: color-mix(in srgb, var(--md-primary) 4%, transparent);
}
.blk {
  margin: 1px;
  padding: 3px 3px 3px 4px;
  border-radius: 3px;
  border-left: 2px solid;
  font-size: 9px;
  line-height: 1.25;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 1px;
  z-index: 1;
  transition: transform var(--m-press) var(--ease-standard);
}
.blk:active { transform: scale(0.96); }
.blk b {
  font-size: 9.5px;
  font-weight: 600;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}
.blk span {
  font-size: 8.5px;
  opacity: 0.8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.none {
  margin: 12px 20px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.clist {
  margin: 16px 20px calc(28px + var(--safe-bottom));
}
.cl-h {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  border-top: 1.5px solid var(--md-on-surface);
  padding-top: 10px;
  margin-bottom: 4px;
}
.cl-h b {
  font-size: 14px;
  font-weight: 700;
  min-width: 0;
  overflow-wrap: anywhere;
}
.cl-h span {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.cl-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 0;
  border: 0;
  border-bottom: 1px solid var(--md-outline);
  background: transparent;
  text-align: left;
  color: inherit;
  transition: transform var(--m-press) var(--ease-standard), opacity var(--m-release) var(--ease-standard);
}
.cl-row:active { transform: scale(0.985); opacity: 0.9; }
.cl-bar {
  width: 3px;
  height: 28px;
  border-radius: 2px;
  flex: none;
}
.cl-t {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cl-t b {
  font-size: 14px;
  font-weight: 600;
  line-height: 1.38;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.cl-t small {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.cl-w {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
.cl-w em {
  font-style: normal;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-2);
  white-space: nowrap;
}
.cl-w small {
  font-size: 10.5px;
  color: var(--md-on-surface-3);
}
.sh-h {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.sh-h b {
  min-width: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.close {
  border: 0;
  background: transparent;
  font-size: 24px;
  line-height: 1;
  color: var(--md-on-surface-3);
  padding: 0 2px;
}
.sh-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin: 8px 0 2px;
  font-size: 12px;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.sh-sec {
  margin: 14px 0 4px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--md-on-surface-3);
  letter-spacing: 0.4px;
}
.slot {
  padding: 6px 0;
  border-bottom: 1px solid var(--md-outline);
  font-size: 13px;
  line-height: 1.5;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>
