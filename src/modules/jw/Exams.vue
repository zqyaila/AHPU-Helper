<script setup lang="ts">
/**
 * 我的考试（新教务 xjwxt stdExamTable）：日期、时间、地点、座位号、批次与备注。
 */
import { computed, onMounted, ref } from 'vue'
import { goBack } from '@/nav'
import { ensureJw } from '@/core/auth/tickets'
import { getExamList, type ExamItem } from './cache'

const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const exams = ref<ExamItem[]>([])
const semesterName = ref('')

function daysTo(date: string): number | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(date || '')
  if (!m) return null
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((target.getTime() - today.getTime()) / 86400000)
}

function isPast(x: ExamItem): boolean {
  if (x.past) return true
  const d = daysTo(x.date)
  return d !== null && d < 0
}

function countdown(x: ExamItem): string {
  const d = daysTo(x.date)
  if (d === null) return '时间待定'
  if (d === 0) return '今天'
  if (d === 1) return '明天'
  if (d > 1) return `还有 ${d} 天`
  return `${-d} 天前`
}

function when(x: ExamItem): string {
  const d = daysTo(x.date)
  if (d === 1) return '明天'
  if (d === 0) return '今天'
  return d === null ? '' : x.date
}

const upcoming = computed(() =>
  exams.value
    .filter((x) => !isPast(x))
    .sort((a, b) => {
      const da = daysTo(a.date)
      const db = daysTo(b.date)
      if (da === null && db === null) return 0
      if (da === null) return 1
      if (db === null) return -1
      return da - db
    })
)
const past = computed(() => exams.value.filter((x) => isPast(x)))

async function load(force = false) {
  loading.value = true
  err.value = ''
  try {
    const r = await getExamList(force)
    exams.value = r.exams
    semesterName.value = r.home.semesterName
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

onMounted(() => load())
</script>

<template>
  <div class="page-plain ex-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>我的考试</h1>
      <button class="reload" :disabled="reloading" aria-label="刷新考试" @click="reloadAll">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <p v-if="semesterName" class="sem">{{ semesterName }}</p>
      <p v-if="err" class="warn">{{ err }}</p>

      <template v-if="upcoming.length">
        <div class="sec-t">待考</div>
        <div v-for="x in upcoming" :key="x.no + x.date + x.time" class="x-row">
          <div class="date-badge">
            <b>{{ x.date ? x.date.slice(5).replace('-', '/') : '—' }}</b>
            <span>{{ when(x) }}</span>
          </div>
          <div class="main">
            <div class="name">
              {{ x.name || '考试' }}
              <span v-if="x.type" class="tag">{{ x.type }}</span>
            </div>
            <div class="line">
              <span>{{ x.time || '时间待定' }}</span>
              <template v-if="x.place || x.seat">
                <span class="sep">·</span>
                <span v-if="x.place" class="place">{{ x.place }}</span>
                <template v-if="x.place && x.seat"><span class="sep">·</span></template>
                <span v-if="x.seat" class="seat">座位 {{ x.seat }} 号</span>
              </template>
            </div>
            <div v-if="x.remark || x.batch" class="remark">{{ [x.batch, x.remark].filter(Boolean).join(' · ') }}</div>
            <div class="foot">
              <span class="cd" :class="{ soon: daysTo(x.date) !== null && (daysTo(x.date) as number) >= 0 && (daysTo(x.date) as number) <= 3 }">{{ countdown(x) }}</span>
              <span v-if="x.status && x.status !== '正常'" class="st">{{ x.status }}</span>
            </div>
          </div>
        </div>
      </template>
      <p v-else-if="!loading && !err" class="empty">暂无待考安排。</p>

      <template v-if="past.length">
        <div class="sec-t">已结束</div>
        <div v-for="x in past" :key="x.no + x.date + x.time" class="x-row done">
          <div class="date-badge">
            <b>{{ x.date ? x.date.slice(5).replace('-', '/') : '—' }}</b>
            <span>{{ countdown(x) }}</span>
          </div>
          <div class="main">
            <div class="name">{{ x.name || '考试' }}</div>
            <div class="line">
              <span>{{ x.date || '' }} {{ x.time || '' }}</span>
              <template v-if="x.place || x.seat">
                <span class="sep">·</span>
                <span v-if="x.place" class="place">{{ x.place }}</span>
                <template v-if="x.place && x.seat"><span class="sep">·</span></template>
                <span v-if="x.seat" class="seat">座位 {{ x.seat }} 号</span>
              </template>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ex-page {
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
.reload:disabled {
  opacity: 0.5;
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.wrap {
  padding: 0 20px calc(28px + var(--safe-bottom));
}
.sem {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-3);
}
.warn {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-error);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.sec-t {
  margin: 16px 0 2px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--md-on-surface-2);
}
.x-row {
  display: flex;
  gap: 14px;
  padding: 13px 0;
  border-bottom: 1px solid var(--md-outline);
  /* 行样式独立命名（x-row）：避开全局 .card 卡片框；主题包单独给 .ex-page .x-row 卡片样式 */
  background: transparent;
  border-radius: 0;
  box-shadow: none;
}
.x-row.done {
  opacity: 0.55;
}
.date-badge {
  flex: none;
  width: 52px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding-top: 2px;
}
.date-badge b {
  font-size: 17px;
  font-weight: 800;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.3px;
}
.date-badge span {
  font-size: 10.5px;
  color: var(--md-on-surface-3);
}
.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.name {
  font-size: 15px;
  font-weight: 650;
  color: var(--md-on-surface);
  line-height: 1.35;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.tag {
  display: inline-block;
  margin-left: 4px;
  padding: 1px 5px;
  border: 1px solid var(--md-outline);
  border-radius: 3px;
  font-size: 10px;
  font-weight: 500;
  color: var(--md-on-surface-3);
  vertical-align: 1px;
}
.line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: 5px;
  row-gap: 1px;
  font-size: 12.5px;
  color: var(--md-on-surface-2);
  line-height: 1.5;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.line .sep {
  opacity: 0.55;
}
.place {
  min-width: 0;
}
.seat {
  font-weight: 600;
  color: var(--md-on-surface);
  white-space: nowrap;
}
.remark {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  line-height: 1.5;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}
.cd {
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-2);
}
.cd.soon {
  color: var(--md-primary);
}
.st {
  font-size: 11px;
  color: var(--md-on-warning-container);
}
.empty {
  margin: 18px 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>
