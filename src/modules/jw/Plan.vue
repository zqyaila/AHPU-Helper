<script setup lang="ts">
/**
 * 计划完成情况（新教务 xjwxt myPlanCompl）：培养方案各模块要求学分/实修学分与课程明细。
 */
import { computed, onMounted, ref } from 'vue'
import { goBack } from '@/nav'
import { withJw, ensureJw } from '@/core/auth/tickets'
import { getPlan, type PlanData } from './api'

const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const data = ref<PlanData | null>(null)
const open = ref<Record<number, boolean>>({})

function num(s: string): number {
  const v = Number(String(s).replace(/[^\d.-]/g, ''))
  return isNaN(v) ? 0 : v
}

const total = computed(() => {
  const raw = data.value?.info['要求学分/实修学分'] || data.value?.info['要求学分'] || ''
  const m = /([\d.]+)\s*[\/／]\s*([\d.]+)/.exec(raw)
  if (m) return { required: num(m[1]), earned: num(m[2]) }
  return { required: 0, earned: 0 }
})

const gpa = computed(() => data.value?.info['平均学分绩点（GPA）'] || data.value?.info['平均学分绩点(GPA)'] || '')
const percent = computed(() => {
  if (!total.value.required) return 0
  return Math.max(0, Math.min(100, Math.round((total.value.earned / total.value.required) * 100)))
})

const profileLine = computed(() => {
  const i = data.value?.info || {}
  return [i['专业/专业方向'] || i['专业'] || '', i['院系'] || ''].filter(Boolean).join(' · ')
})

const gradeLine = computed(() => {
  const i = data.value?.info || {}
  return [i['年级'] ? `${i['年级']} 级` : '', i['学历层次'] || '', i['学生类别'] || ''].filter(Boolean).join(' · ')
})

const audit = computed(() => data.value?.info['审核结果'] || '')
const remark = computed(() => data.value?.info['备注'] || '')

function toggle(i: number) {
  open.value = { ...open.value, [i]: !open.value[i] }
}

async function load(force = true) {
  if (force) loading.value = true
  err.value = ''
  try {
    data.value = await withJw((cred) => getPlan(cred))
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
  <div class="page-plain pl-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>计划完成情况</h1>
      <button class="reload" :disabled="reloading" aria-label="刷新" @click="reloadAll">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <p v-if="err" class="warn">{{ err }}</p>
      <p v-if="loading && !data" class="empty">正在加载计划完成情况…</p>

      <template v-if="data">
        <!-- 概要 -->
        <section class="head-card">
          <div class="who">
            <b>{{ data.info['姓名'] || '—' }}</b>
            <span>{{ data.info['学号'] || '' }}<template v-if="gradeLine"> · {{ gradeLine }}</template></span>
          </div>
          <p v-if="profileLine" class="prof">{{ profileLine }}</p>

          <div class="credit">
            <div class="cr-num">
              <b>{{ total.earned }}</b><span>/ {{ total.required }} 学分</span>
            </div>
            <div class="bar"><i :style="{ width: percent + '%' }" /></div>
            <div class="cr-foot">
              <span>已修 {{ total.earned }} 学分（{{ percent }}%）</span>
              <span v-if="total.required">还差 {{ Math.max(0, Number((total.required - total.earned).toFixed(1))) }} 学分</span>
            </div>
          </div>

          <div class="mini">
            <div class="mi">
              <span>平均学分绩点</span>
              <b>{{ gpa || '—' }}</b>
            </div>
            <div class="mi">
              <span>审核结果</span>
              <b class="audit">{{ audit || '—' }}</b>
            </div>
          </div>
          <p v-if="remark" class="rm">{{ remark }}</p>
        </section>

        <!-- 模块列表 -->
        <section class="cats">
          <div class="sec-t">培养方案模块（{{ data.categories.length }}）</div>
          <div v-for="(c, i) in data.categories" :key="i" class="cat">
            <button class="cat-h" @click="toggle(i)">
              <span class="cat-t">
                <b>{{ c.name }}</b>
                <small>{{ c.earned || 0 }} / {{ c.required || 0 }} 学分</small>
              </span>
              <span class="cat-s" :class="{ bad: /缺/.test(c.status) }">{{ c.status || '—' }}</span>
              <span class="arrow" :class="{ open: open[i] }">›</span>
            </button>
            <div v-if="open[i]" class="items">
              <div v-for="it in c.items" :key="it.code + it.seq" class="item">
                <span class="it-n">
                  <b>{{ it.name }}</b>
                  <small>{{ it.code }} · 要求 {{ it.required }} / 实修 {{ it.earned }} 学分</small>
                </span>
                <span class="it-r">
                  <b>{{ it.score || (it.remark || (it.pass === '是' ? '是' : '—')) }}</b>
                  <small :class="{ bad: it.pass === '否' }">{{ it.remark || it.pass }}</small>
                </span>
              </div>
              <p v-if="!c.items.length" class="no-item">该模块暂无课程明细。</p>
            </div>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.pl-page {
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
.warn {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-error);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.empty {
  margin: 16px 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.head-card {
  padding: 14px 0 12px;
  border-bottom: 1px solid var(--md-outline);
}
.who {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
}
.who b {
  flex: none;
  font-size: 19px;
  font-weight: 700;
  color: var(--md-on-surface);
}
.who span {
  min-width: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.prof {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.credit {
  margin-top: 12px;
}
.cr-num {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 4px;
}
.cr-num b {
  font-size: 36px;
  font-weight: 800;
  letter-spacing: -1px;
  color: var(--md-on-surface);
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.cr-num span {
  font-size: 12px;
  color: var(--md-on-surface-2);
}
.bar {
  margin: 8px 0 5px;
  height: 6px;
  border-radius: 3px;
  background: var(--md-surface-2);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  background: var(--md-primary);
  border-radius: 3px;
}
.cr-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 10px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.mini {
  display: flex;
  gap: 0;
  margin-top: 14px;
  border-top: 1px solid var(--md-outline);
}
.mi {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 0 0;
}
.mi + .mi {
  padding-left: 14px;
  border-left: 1px solid var(--md-outline);
}
.mi span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.mi b {
  font-size: 15px;
  font-weight: 700;
  color: var(--md-on-surface);
  line-height: 1.35;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.mi b.audit {
  font-size: 13px;
  font-weight: 600;
}
.rm {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-warning-container);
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
.cat {
  border-bottom: 1px solid var(--md-outline);
}
.cat-h {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 0;
  border: 0;
  background: transparent;
  text-align: left;
  color: inherit;
}
.cat-t {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.cat-t b {
  font-size: 14px;
  font-weight: 650;
  color: var(--md-on-surface);
  line-height: 1.35;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.cat-t small {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
}
.cat-s {
  flex: none;
  max-width: 46%;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--md-success);
  text-align: right;
  line-height: 1.4;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.cat-s.bad {
  color: var(--md-primary);
}
.arrow {
  flex: none;
  font-size: 18px;
  line-height: 1;
  color: var(--md-on-surface-3);
  transition: transform 0.15s;
}
.arrow.open {
  transform: rotate(90deg);
}
.items {
  padding: 0 0 8px 10px;
  border-left: 2px solid var(--md-outline);
  margin: 0 0 10px 2px;
}
.item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 0;
  border-bottom: 1px dashed color-mix(in srgb, var(--md-outline) 70%, transparent);
}
.item:last-child {
  border-bottom: 0;
}
.it-n {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.it-n b {
  font-size: 13px;
  font-weight: 500;
  color: var(--md-on-surface);
  line-height: 1.4;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.it-n small {
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.it-r {
  flex: none;
  text-align: right;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.it-r b {
  font-size: 13px;
  font-weight: 700;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.it-r small {
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  text-align: right;
  overflow-wrap: anywhere;
}
.it-r small.bad {
  color: var(--md-primary);
}
.no-item {
  margin: 8px 0;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
</style>
