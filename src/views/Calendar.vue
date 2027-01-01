<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useSlidingIndicator } from '@/core/motion/useSlidingIndicator'
import { prefersReducedMotion } from '@/core/motion'
import { useRouter } from 'vue-router'
import {
  getActivities,
  getMyActivities,
  getMyPendingEval,
  getMem,
  parseTime,
  fmtTime
} from '@/api'

const router = useRouter()

/** 日历条目：全部活动与我的活动统一成同一形状 */
interface CalItem {
  acid: string
  name: string
  start: string
  end: string
  location: string
  hdxs: number
  /** '' 未报名 / 0 审核中 / 1 通过 / 2 拒绝 */
  spzt: string
  org?: string
}

const cursor = ref(new Date())
const view = ref<'all' | 'mine'>('all')
const all = ref<CalItem[]>([])
const mine = ref<CalItem[]>([])
const mineLoaded = ref(false)
const mineLoading = ref(false)
const loading = ref(true)
const selected = ref<string>('')

const WEEK = ['日', '一', '二', '三', '四', '五', '六']

const y = computed(() => cursor.value.getFullYear())
const m = computed(() => cursor.value.getMonth())

const monthLabel = computed(() => `${y.value} 年 ${m.value + 1} 月`)

/** 当前视图的数据源 */
const items = computed<CalItem[]>(() => (view.value === 'mine' ? mine.value : all.value))

/** date(YYYY-MM-DD) -> activities */
const byDate = computed(() => {
  const map: Record<string, CalItem[]> = {}
  for (const a of items.value) {
    const d = parseTime(a.start)
    if (!d) continue
    const key = dkey(d)
    ;(map[key] ||= []).push(a)
  }
  return map
})

function dkey(d: Date) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const todayKey = dkey(new Date())

/** 6x7 网格 */
const cells = computed(() => {
  const first = new Date(y.value, m.value, 1)
  const startWeekday = first.getDay()
  const daysInMonth = new Date(y.value, m.value + 1, 0).getDate()
  const arr: { key: string; day: number; inMonth: boolean; count: number }[] = []

  const prevDays = new Date(y.value, m.value, 0).getDate()
  for (let i = startWeekday - 1; i >= 0; i--) {
    const day = prevDays - i
    const d = new Date(y.value, m.value - 1, day)
    arr.push({ key: dkey(d), day, inMonth: false, count: byDate.value[dkey(d)]?.length || 0 })
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(y.value, m.value, day)
    arr.push({ key: dkey(d), day, inMonth: true, count: byDate.value[dkey(d)]?.length || 0 })
  }
  while (arr.length % 7 !== 0) {
    const day = arr.length - startWeekday - daysInMonth + 1
    const d = new Date(y.value, m.value + 1, day)
    arr.push({ key: dkey(d), day, inMonth: false, count: byDate.value[dkey(d)]?.length || 0 })
  }
  return arr
})

const selectedList = computed(() => (selected.value ? byDate.value[selected.value] || [] : []))

function autoSelect() {
  const t = byDate.value[todayKey]
  if (t?.length) {
    selected.value = todayKey
    return
  }
  const firstWith = Object.keys(byDate.value)
    .sort()
    .find((k) => byDate.value[k].length)
  selected.value = firstWith || todayKey
}

async function load() {
  loading.value = true
  try {
    const [a, b] = await Promise.all([getActivities(3, 0, 50), getActivities(0, 0, 50)])
    const map = new Map<string, CalItem>()
    for (const it of [...a, ...b]) {
      if (!it.acid) continue
      map.set(it.acid, {
        acid: it.acid,
        name: it.name || '',
        start: it.startdatetime || '',
        end: it.enddatetime || '',
        location: it.location || '',
        hdxs: Number(it.hdxs || 0),
        spzt: '',
        org: it.zzmc || ''
      })
    }
    all.value = Array.from(map.values())
    if (!selected.value) autoSelect()
  } catch (e) {
    /* 静默 */
  } finally {
    loading.value = false
  }
}

/**
 * 我的活动：三处数据合并去重
 * 1) MyActivity（我的活动，个人报名）
 * 2) MyActivityByPj（待评价，也是已报名）
 * 3) getMem().hdrc（活动日程，带审核状态）
 * 任一处能拿到就展示，因为这三者对"我报过什么"的覆盖各有缺口。
 */
async function loadMine() {
  if (mineLoaded.value || mineLoading.value) return
  mineLoading.value = true
  try {
    const [acts, pjs, mem] = await Promise.all([
      getMyActivities(0, 0).catch(() => []),
      getMyPendingEval(0).catch(() => []),
      getMem().catch(() => null)
    ])

    const map = new Map<string, CalItem>()

    const push = (a: any) => {
      const acid = a.hdbh || a.acid || a.ACID
      if (!acid) return
      const item: CalItem = {
        acid,
        name: a.name || a.NAME || '',
        start: a.startdatetime || a.STARTDATETIME || '',
        end: a.enddatetime || a.ENDDATETIME || '',
        location: a.location || a.LOCATION || '',
        hdxs: Number(a.hdxs ?? a.HDXS ?? 0),
        spzt: String(a.spzt ?? a.SPZT ?? ''),
        org: a.zzmc || a.ZZMC || ''
      }
      const prev = map.get(acid)
      // 已有条目但缺开始时间时，用这条补上
      if (!prev || (!prev.start && item.start)) map.set(acid, item)
    }

    acts.forEach(push)
    pjs.forEach(push)
    ;((mem && mem.hdrc) || []).forEach(push)

    mine.value = Array.from(map.values())
    mineLoaded.value = true
    autoSelect()
  } catch (e) {
    /* 静默 */
  } finally {
    mineLoading.value = false
  }
}

function switchView(v: 'all' | 'mine') {
  if (view.value === v) return
  view.value = v
  selected.value = ''
  if (v === 'mine') loadMine()
  else autoSelect()
}

function stText(s: string): string {
  if (s === '1') return '已通过'
  if (s === '0') return '审核中'
  if (s === '2') return '未通过'
  return ''
}

function stCls(s: string): string {
  if (s === '1') return 'ok'
  if (s === '0') return 'wait'
  if (s === '2') return 'no'
  return ''
}

/* 视图切换：共享滑动指示器 */
const segEl = ref<HTMLElement | null>(null)
const { style: segStyle, ready: segReady } = useSlidingIndicator(
  segEl,
  () => segEl.value?.querySelector<HTMLElement>('.seg-item.on') || null,
  () => [view.value]
)

/* 翻月：网格按方向轻移淡入，快速连点只保留最后一次 */
const monthFx = ref('')
let monthFxRaf = 0
function shift(delta: number) {
  cursor.value = new Date(y.value, m.value + delta, 1)
  monthFx.value = ''
  cancelAnimationFrame(monthFxRaf)
  if (prefersReducedMotion()) return
  const cls = delta > 0 ? 'month-from-right' : 'month-from-left'
  monthFxRaf = requestAnimationFrame(() => {
    monthFx.value = cls
  })
}
onBeforeUnmount(() => cancelAnimationFrame(monthFxRaf))

function open(a: CalItem) {
  router.push(`/detail/${a.acid}`)
}

onMounted(load)
</script>

<template>
  <div class="page cal">
    <header class="hd">
      <h1>活动日历</h1>
      <p>{{ view === 'mine' ? `我参与 ${mine.length} 个` : `${all.length} 个活动` }}</p>
    </header>

    <div ref="segEl" class="seg">
      <span class="seg-ind" :class="{ ready: segReady }" :style="segStyle" aria-hidden="true" />
      <button class="seg-item" :class="{ on: view === 'all' }" @click="switchView('all')">全部活动</button>
      <button class="seg-item" :class="{ on: view === 'mine' }" @click="switchView('mine')">我的日历</button>
    </div>

    <div class="card cal-card">
      <div class="cal-hd">
        <button class="nav" @click="shift(-1)">‹</button>
        <span class="ml">{{ monthLabel }}</span>
        <button class="nav" @click="shift(1)">›</button>
      </div>

      <div class="week">
        <span v-for="w in WEEK" :key="w">{{ w }}</span>
      </div>

      <div class="grid" :class="monthFx">
        <button
          v-for="c in cells"
          :key="c.key"
          class="cell"
          :class="{ out: !c.inMonth, today: c.key === todayKey, sel: c.key === selected }"
          @click="selected = c.key"
        >
          <span class="day">{{ c.day }}</span>
          <span v-if="c.count" class="dot" />
        </button>
      </div>
    </div>

    <div class="day-list">
      <h2 v-if="selected">
        {{ selected.slice(5).replace('-', ' 月 ') }} 日 · {{ selectedList.length }} 个活动
      </h2>

      <div v-if="mineLoading" class="empty small"><p>加载中…</p></div>

      <div v-else-if="!selectedList.length" class="empty small">
        <span class="emoji">🌤️</span>
        <p>{{ view === 'mine' ? '这天你没有安排' : '这天没有活动' }}</p>
      </div>

      <div v-for="a in selectedList" :key="a.acid" class="row" @click="open(a)">
        <div class="time">{{ fmtTime(a.start).split(' ')[1] || '' }}</div>
        <div class="row-body">
          <span class="rname clamp-2">{{ a.name }}</span>
          <span class="rmeta">
            <template v-if="a.org">{{ a.org }} · </template>{{ a.location || '—' }}
          </span>
        </div>
        <span v-if="a.spzt" class="st" :class="stCls(a.spzt)">{{ stText(a.spzt) }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cal {
  /* 底栏是 fixed 的：这里必须自己留出「底栏 + 安全区」的高度，
     否则最后一条活动永远压在底栏下面、怎么滑都滑不出来 */
  padding: calc(var(--safe-top) + 14px) 14px calc(var(--tabbar-h) + var(--safe-bottom) + 20px);
}

.hd {
  margin-bottom: 12px;
}

.hd h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 800;
}

.hd p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-3);
}

/* 视图切换 */
.seg {
  position: relative;
  display: flex;
  gap: 6px;
  margin-bottom: 12px;
  padding: 4px;
  background: var(--md-surface-2);
  border-radius: var(--radius-full);
}
.seg-ind {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 0;
  border-radius: var(--radius-full);
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
  opacity: 0;
  transition: transform var(--m-tab-fast) var(--ease-natural);
  pointer-events: none;
}
.seg-ind.ready { opacity: 1; }

.seg-item {
  position: relative;
  z-index: 1;
  flex: 1;
  height: 34px;
  border-radius: var(--radius-full);
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface-2);
  background: transparent;
  transition:
    color var(--m-icon) var(--ease-standard),
    transform var(--m-press) var(--ease-standard);
}
.seg-item:active { transform: scale(0.97); }

.seg-item.on {
  color: var(--md-primary);
}
.month-from-right { animation: month-in-right var(--m-tab-fast) var(--ease-natural) both; }
.month-from-left { animation: month-in-left var(--m-tab-fast) var(--ease-natural) both; }
@keyframes month-in-right { from { opacity: 0; transform: translateX(8px); } to { opacity: 1; transform: none; } }
@keyframes month-in-left { from { opacity: 0; transform: translateX(-8px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .month-from-right, .month-from-left { animation: none; }
  .seg-item:active { transform: none; }
}

/* 报名状态角标 */
.st {
  flex: none;
  align-self: center;
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-3);
}

.st.ok {
  background: var(--md-success-container);
  color: var(--md-success);
}

.st.wait {
  background: var(--md-warning-container);
  color: var(--md-warning);
}

.st.no {
  background: var(--md-error-container);
  color: var(--md-error);
}

.cal-card {
  padding: 14px 10px 10px;
  margin-bottom: 14px;
}

.cal-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 6px 10px;
}

.ml {
  font-size: 15px;
  font-weight: 700;
}

.nav {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 18px;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}

.week {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  text-align: center;
  font-size: 11px;
  color: var(--md-on-surface-3);
  padding-bottom: 6px;
}

.grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}

.cell {
  position: relative;
  height: 44px;
  border-radius: var(--radius-sm);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 13px;
  color: var(--md-on-surface);
}

.cell.out {
  color: var(--md-on-surface-3);
  opacity: 0.45;
}

.cell.today {
  font-weight: 800;
  color: var(--md-primary);
}

.cell.sel {
  background: var(--md-primary);
  color: #fff;
}

.dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--md-primary);
}

.cell.sel .dot {
  background: #fff;
}

.day-list h2 {
  font-size: 13px;
  font-weight: 700;
  margin: 0 0 8px;
  color: var(--md-on-surface-2);
}

.row {
  display: flex;
  gap: 10px;
  padding: 11px 12px;
  background: var(--md-surface);
  border-radius: var(--radius-md);
  margin-bottom: 8px;
  box-shadow: var(--shadow-1);
}

.time {
  width: 44px;
  flex: none;
  font-size: 12px;
  font-weight: 700;
  color: var(--md-primary);
  padding-top: 1px;
}

.row-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rname {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.35;
}

.rmeta {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.empty.small {
  padding: 28px 0;
}
</style>
