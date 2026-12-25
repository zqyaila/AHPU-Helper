<script setup lang="ts">
/**
 * 我的成绩（新教务 xjwxt）：按学期看各门成绩与绩点，下方给历年学期汇总。
 */
import { computed, onMounted, ref } from 'vue'
import { goBack } from '@/nav'
import { withJw, ensureJw } from '@/core/auth/tickets'
import { getSemesters, getGrades, getGradeHistory, type GradeItem, type GradeSummary, type Semester } from './api'

const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const sems = ref<Semester[]>([])
const sel = ref('')
const grades = ref<GradeItem[]>([])
const history = ref<GradeSummary[]>([])

function num(s: string): number {
  const v = Number(String(s).replace(/[^\d.-]/g, ''))
  return isNaN(v) ? 0 : v
}

const summary = computed(() => {
  const list = grades.value
  let credits = 0
  let gp = 0
  let gpaCredits = 0
  for (const g of list) {
    const c = num(g.credit)
    credits += c
    const p = num(g.last || g.gpa)
    if (p > 0 && c > 0 && g.gpa !== '') {
      gp += p * c
      gpaCredits += c
    }
  }
  return {
    count: list.length,
    credits: Number(credits.toFixed(1)),
    gpa: gpaCredits > 0 ? (gp / gpaCredits).toFixed(2) : ''
  }
})

function scoreOf(g: GradeItem): string {
  return g.last || g.total || g.gpa || '—'
}

async function loadGrades(semId: string) {
  loading.value = true
  err.value = ''
  try {
    grades.value = await withJw((cred) => getGrades(cred, semId))
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
}

async function init() {
  loading.value = true
  err.value = ''
  try {
    const sem = await withJw((cred) => getSemesters(cred))
    sems.value = sem.list.slice(0, 12)
    sel.value = sem.current || sems.value[0]?.id || ''
    if (sel.value) await loadGrades(sel.value)
  } catch (e: any) {
    err.value = String(e?.message || e)
    loading.value = false
  }
  try {
    history.value = await withJw((cred) => getGradeHistory(cred))
  } catch {
    history.value = []
  }
}

function pick(id: string) {
  if (sel.value === id) return
  sel.value = id
  loadGrades(id)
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
  await init()
  reloading.value = false
}

onMounted(() => init())
</script>

<template>
  <div class="page-plain gr-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>我的成绩</h1>
      <button class="reload" :disabled="reloading" aria-label="刷新成绩" @click="reloadAll">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <!-- 学期选择 -->
      <div v-if="sems.length" class="sems">
        <button v-for="s in sems" :key="s.id" class="sem-chip" :class="{ on: sel === s.id }" @click="pick(s.id)">
          {{ s.name }}
        </button>
      </div>

      <p v-if="err" class="warn">{{ err }}</p>

      <!-- 汇总 -->
      <section v-if="grades.length" class="sum">
        <div class="sum-i">
          <b>{{ summary.count }}</b>
          <span>门课程</span>
        </div>
        <div class="sum-i">
          <b>{{ summary.credits }}</b>
          <span>总学分</span>
        </div>
        <div class="sum-i">
          <b>{{ summary.gpa || '—' }}</b>
          <span>平均绩点</span>
        </div>
      </section>

      <!-- 成绩列表 -->
      <template v-if="grades.length">
        <div v-for="g in grades" :key="g.no" class="g-row">
          <div class="c-main">
            <div class="c-name">{{ g.name || '课程' }}</div>
            <div class="c-meta">{{ [g.category, g.no].filter(Boolean).join(' · ') }}</div>
            <div class="c-detail">
              <span>学分 {{ g.credit || '—' }}</span>
              <span v-if="g.usual">平时 {{ g.usual }}</span>
              <span v-if="g.final">期末 {{ g.final }}</span>
              <span v-if="g.total">总评 {{ g.total }}</span>
            </div>
          </div>
          <div class="c-score">
            <b>{{ scoreOf(g) }}</b>
            <span v-if="g.gpa !== ''">绩点 {{ g.gpa }}</span>
          </div>
        </div>
      </template>
      <p v-else-if="!loading && !err" class="empty">该学期还没有成绩记录。</p>
      <p v-else-if="loading" class="empty">正在加载成绩…</p>

      <!-- 历年汇总 -->
      <section v-if="history.length" class="hist">
        <div class="sec-t">历年学期汇总</div>
        <div v-for="h in history" :key="h.year + h.term" class="h-row">
          <b>{{ h.year }} 第 {{ h.term }} 学期</b>
          <span>{{ h.count }} 门 · {{ h.credits }} 学分 · 绩点 {{ h.gpa }}</span>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.gr-page {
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
.sems {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 10px 0 6px;
  -webkit-overflow-scrolling: touch;
}
.sem-chip {
  flex: none;
  height: 28px;
  padding: 0 11px;
  border-radius: 6px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-2);
  font-size: 12px;
  white-space: nowrap;
}
.sem-chip.on {
  background: var(--md-on-surface);
  border-color: var(--md-on-surface);
  color: var(--md-surface-1);
  font-weight: 700;
}
.warn {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-error);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.sum {
  display: flex;
  margin: 8px 0 6px;
  border-top: 1.5px solid var(--md-on-surface);
  border-bottom: 1px solid var(--md-outline);
}
.sum-i {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 11px 0;
}
.sum-i + .sum-i {
  padding-left: 14px;
  border-left: 1px solid var(--md-outline);
}
.sum-i b {
  font-size: 20px;
  font-weight: 800;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.3px;
}
.sum-i span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.g-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 12px 0;
  border-bottom: 1px solid var(--md-outline);
  /* 行样式独立命名（g-row）：避开全局 .card 卡片框，也避开主题里的通用 .card 规则 */
  background: transparent;
  border-radius: 0;
  box-shadow: none;
}
.c-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.c-name {
  font-size: 14.5px;
  font-weight: 650;
  color: var(--md-on-surface);
  line-height: 1.35;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-meta {
  font-size: 11px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-detail {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  font-size: 11.5px;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-score {
  flex: none;
  text-align: right;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  padding-top: 1px;
}
.c-score b {
  font-size: 20px;
  font-weight: 800;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.3px;
}
.c-score span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.empty {
  margin: 16px 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.hist {
  margin-top: 18px;
}
.sec-t {
  padding-top: 10px;
  border-top: 1.5px solid var(--md-on-surface);
  margin-bottom: 2px;
  font-size: 13px;
  font-weight: 700;
  color: var(--md-on-surface);
}
.h-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 2px 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--md-outline);
}
.h-row b {
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
}
.h-row span {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--md-on-surface-2);
  text-align: right;
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>
