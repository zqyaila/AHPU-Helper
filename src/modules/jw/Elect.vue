<script setup lang="ts">
/**
 * 选课（新教务 xjwxt stdElectCourse）：多轮次点选进入、课程/教学班列表、余量与选课/退选。
 * 抢课为 dev 版专属功能，入口在右上角设置图标，或课程行「抢课」按钮跳到配置页。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { goBack } from '@/nav'
import { useRouter } from 'vue-router'
import { showConfirm } from '@/core/ui/dialog'
import { withJw, ensureJw } from '@/core/auth/tickets'
import { textEvents } from '@/core/ui/textInput'
import { IS_DEV_EDITION } from '@/edition'
import {
  getElectNotice,
  getElectDefault,
  getElectLessons,
  getElectCounts,
  electLesson,
  type ElectNotice,
  type ElectLesson
} from './api'
import type { ElectProfile } from './elect'

const WD = ['一', '二', '三', '四', '五', '六', '日']

const router = useRouter()
const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const notice = ref<ElectNotice | null>(null)
const profiles = ref<ElectProfile[]>([])
const activeId = ref('')
const lessons = ref<ElectLesson[]>([])
const keyword = ref('')
/** 搜索框不用 v-model：部分 WebView 输入法组合态下 v-model 会漏掉后续输入 */
const searchEvents = textEvents(keyword)
const searchEl = ref<HTMLInputElement | null>(null)
let searchPoll: number | undefined
/** 聚焦期间定时从控件读值兜底：个别输入法既不派发 input 也漏 compositionend，靠轮询保证输入即过滤 */
function startSearchPoll() {
  stopSearchPoll()
  searchPoll = window.setInterval(() => {
    const el = searchEl.value
    if (el && el.value !== keyword.value) keyword.value = el.value
  }, 120)
}
function stopSearchPoll() {
  if (searchPoll) {
    clearInterval(searchPoll)
    searchPoll = undefined
  }
}
function clearSearch() {
  keyword.value = ''
  if (searchEl.value) searchEl.value.value = ''
}
onBeforeUnmount(stopSearchPoll)
const busyId = ref(0)
const msg = ref('')
const msgOk = ref(true)
let msgTimer: number | undefined

const elected = computed(() => lessons.value.filter((l) => l.elected))

const filtered = computed(() => {
  const k = keyword.value.trim().toLowerCase()
  if (!k) return lessons.value
  return lessons.value.filter((l) =>
    [l.name, l.sub, l.teachers, l.code, l.no, l.courseType].join(' ').toLowerCase().includes(k)
  )
})

function showMsg(text: string, ok: boolean) {
  msg.value = text
  msgOk.value = ok
  if (msgTimer) clearTimeout(msgTimer)
  msgTimer = window.setTimeout(() => {
    if (msg.value === text) msg.value = ''
  }, 5000)
}

function arrangeText(l: ElectLesson): string[] {
  if (!l.arrange.length) return ['时间未排（以教务通知为准）']
  return l.arrange.map((a) => {
    const day = a.day >= 1 && a.day <= 7 ? `周${WD[a.day - 1]}` : '时间'
    const units = a.end > a.start ? `${a.start}-${a.end}节` : `${a.start}节`
    const w = a.weeksText ? `${a.weeksText}周` : ''
    return [day, units, w, a.startTime ? `${a.startTime}-${a.endTime}` : '', a.room].filter(Boolean).join(' ')
  })
}

function quota(l: ElectLesson): { text: string; full: boolean } {
  if (!l.lc && !l.sc) return { text: '名额待查', full: false }
  if (l.lc >= 1000) return { text: `已选 ${l.sc} · 名额充足`, full: false }
  if (l.lc > 0 && l.sc >= l.lc) return { text: `已满 ${l.sc}/${l.lc}`, full: true }
  return { text: `已选 ${l.sc}/${l.lc} · 余 ${Math.max(0, l.lc - l.sc)}`, full: false }
}

async function fetchNotice(force = false) {
  await withJw(async (cred) => {
    if (force) await ensureJw(true)
    const n = await getElectNotice(cred)
    notice.value = n
    profiles.value = n.profiles || []
    // 只有一个轮次时直接进入；有多个轮次时先让用户点选要进哪一个
    if (profiles.value.length === 1) activeId.value = profiles.value[0].id
    else if (activeId.value && !profiles.value.some((p) => p.id === activeId.value)) activeId.value = ''
  })
}

async function loadProfile(id = activeId.value, force = false) {
  if (!id) {
    lessons.value = []
    loading.value = false
    return
  }
  loading.value = true
  err.value = ''
  try {
    await withJw(async (cred) => {
      if (force) await ensureJw(true)
      const def = await getElectDefault(cred, id)
      const [raw, counts] = await Promise.all([
        getElectLessons(cred, id, new Set([...(def.electedIds || []).map(Number), ...def.taked.map((x) => x.id)])),
        getElectCounts(cred, def.projectId, def.semesterId).catch(() => ({} as Record<string, { sc: number; lc: number }>))
      ])
      if (activeId.value !== id) return
      const seen = new Set(raw.map((x) => x.id))
      const list = [...raw]
      // 已选但不在候选列表里的也带上（避免"选了却看不到"）
      for (const t of def.taked) if (!seen.has(t.id)) list.push(t)
      for (const l of list) {
        const c = counts[String(l.id)]
        if (c) {
          l.sc = c.sc
          l.lc = c.lc
        }
      }
      list.sort((a, b) => a.name.localeCompare(b.name, 'zh') || (a.sub || '').localeCompare(b.sub || '', 'zh') || a.no.localeCompare(b.no))
      lessons.value = list
    })
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
}

async function load(force = false) {
  loading.value = true
  err.value = ''
  try {
    await fetchNotice(force)
    if (activeId.value) await loadProfile(activeId.value, force)
    else loading.value = false
  } catch (e: any) {
    err.value = String(e?.message || e)
    loading.value = false
  }
}

async function chooseProfile(p: ElectProfile) {
  if (activeId.value === p.id && lessons.value.length) return
  activeId.value = p.id
  keyword.value = ''
  err.value = ''
  msg.value = ''
  await loadProfile(p.id)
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

async function act(l: ElectLesson, elect: boolean) {
  if (busyId.value) return
  const label = l.sub ? `${l.name}（${l.sub}）` : l.name
  const sure = await showConfirm({
    title: elect ? '确认选课' : '确认退选',
    message: `${label} · ${l.no}\n\n${elect ? '选上后可在选课时间内退选。' : '退选后名额会释放。'}`,
    danger: !elect,
    okText: elect ? '选这门课' : '退选'
  })
  if (!sure) return
  busyId.value = l.id
  msg.value = ''
  try {
    const r = await withJw((cred) => electLesson(cred, activeId.value, l.id, elect), { sessionOnly: true })
    showMsg(r.message, r.ok)
    if (r.ok) await loadProfile(activeId.value)
  } catch (e: any) {
    showMsg(String(e?.message || e), false)
  }
  busyId.value = 0
}

/* 以下入口仅 dev 版提供 */
function openGrab() {
  if (!IS_DEV_EDITION) return
  router.push({ path: '/elect/grab', query: activeId.value ? { profile: activeId.value } : {} })
}

function grabLesson(l: ElectLesson) {
  if (!IS_DEV_EDITION) return
  router.push({ path: '/elect/grab', query: { profile: activeId.value, lesson: String(l.id) } })
}

onMounted(() => load())
</script>

<template>
  <div class="page-plain el-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>选课</h1>
      <button class="reload" :disabled="reloading" aria-label="刷新选课" @click="reloadAll">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0 -2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
      <button v-if="IS_DEV_EDITION" class="reload" aria-label="抢课设置" @click="openGrab">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <p v-if="err" class="warn">{{ err }}</p>
      <p v-if="msg" class="msg" :class="{ bad: !msgOk }">{{ msg }}</p>

      <!-- 轮次说明 -->
      <section v-if="notice" class="notice">
        <b v-if="notice.title" class="n-title">{{ notice.title }}</b>
        <div v-for="(r, i) in notice.rounds" :key="i" class="n-line">{{ r }}</div>
        <p v-if="notice.limits" class="n-small">限制：{{ notice.limits }}</p>
        <p v-if="notice.notice" class="n-small">注意：{{ notice.notice }}</p>
      </section>

      <!-- 选课轮次：页面同时有多个轮次时逐个列出，点哪个进哪个 -->
      <section v-if="profiles.length" class="rounds">
        <div class="sec-t">选课轮次（{{ profiles.length }}）<span v-if="profiles.length > 1 && !activeId" class="r-hint">点击进入</span></div>
        <button
          v-for="p in profiles"
          :key="p.id"
          type="button"
          class="round"
          :class="{ on: p.id === activeId }"
          @click="chooseProfile(p)"
        >
          <span class="r-text">
            <span class="r-name">{{ p.name }}</span>
            <small v-if="p.beginText" class="r-time">选课开放：{{ p.beginText }} - {{ p.endText }}</small>
          </span>
          <span class="r-arrow">{{ p.id === activeId ? '当前' : '进入 ›' }}</span>
        </button>
        <p v-if="profiles.length > 1 && !activeId && !loading" class="empty r-tip">有多个选课轮次，请先点选要进入的轮次。</p>
      </section>

      <p v-if="loading && !lessons.length" class="empty">正在加载选课数据…</p>
      <p v-else-if="notice && !profiles.length" class="empty">{{ notice.text || '当前没有开放的选课轮次。' }}</p>

      <template v-if="activeId">
        <!-- 已选 -->
        <section v-if="elected.length" class="taken">
          <div class="sec-t">已选（{{ elected.length }}）</div>
          <div v-for="l in elected" :key="'t' + l.id" class="t-row">
            <span class="t-n">
              <b>{{ l.name }}<em v-if="l.sub"> · {{ l.sub }}</em></b>
              <small>{{ l.no }} · {{ l.teachers || '—' }}</small>
            </span>
            <button class="t-btn" :disabled="!!busyId || !l.withdrawable" @click="act(l, false)">
              {{ !l.withdrawable ? '不可退' : busyId === l.id ? '处理中…' : '退选' }}
            </button>
          </div>
        </section>

        <!-- 搜索 -->
        <div class="search">
          <input
            ref="searchEl"
            :value="keyword"
            v-on="searchEvents"
            type="search"
            placeholder="搜索课程名 / 教师 / 课程序号"
            @focus="startSearchPoll"
            @blur="stopSearchPoll"
          />
          <span v-if="keyword" class="clr" @click="clearSearch">×</span>
        </div>

        <!-- 课程列表 -->
        <section class="list">
          <div class="sec-t">可选课程（{{ filtered.length }}）</div>
          <p v-if="!filtered.length && !loading" class="empty">没有匹配的课程。</p>
          <article v-for="l in filtered" :key="l.id" class="l-row" :class="{ elected: l.elected }">
            <div class="c-head">
              <div class="c-name">
                <b>{{ l.name }}</b>
                <em v-if="l.sub"> · {{ l.sub }}</em>
                <span v-if="l.elected" class="badge">已选</span>
              </div>
              <div class="c-sub">
                <span>{{ l.credits }} 学分</span>
                <span v-if="l.teachers">{{ l.teachers }}</span>
                <span v-if="l.campus">{{ l.campus }}</span>
                <span>{{ l.no }}</span>
              </div>
            </div>
            <div class="c-times">
              <div v-for="(t, i) in arrangeText(l)" :key="i" class="c-time">{{ t }}</div>
            </div>
            <p v-if="l.remark" class="c-remark">备注：{{ l.remark }}</p>
            <div class="c-foot">
              <span class="quota" :class="{ full: quota(l).full }">{{ quota(l).text }}</span>
              <button
                v-if="IS_DEV_EDITION && !l.elected"
                class="act grab"
                :disabled="!!busyId"
                @click="grabLesson(l)"
              >
                抢课
              </button>
              <button
                class="act"
                :class="{ off: l.elected }"
                :disabled="!!busyId || (!l.elected && quota(l).full)"
                @click="act(l, !l.elected)"
              >
                {{ busyId === l.id ? '处理中…' : l.elected ? (l.withdrawable ? '退选' : '已选') : quota(l).full ? '已满' : '选课' }}
              </button>
            </div>
          </article>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.el-page {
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
.msg {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.6;
  background: var(--md-success-container);
  color: var(--md-on-success-container);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.msg.bad {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}
.notice {
  margin-top: 12px;
  padding: 12px 14px;
  border-left: 3px solid var(--md-on-surface);
  background: var(--md-surface-2);
  border-radius: 0 6px 6px 0;
}
.n-title {
  display: block;
  font-size: 14px;
  font-weight: 700;
  color: var(--md-on-surface);
  line-height: 1.4;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.n-line {
  margin-top: 4px;
  font-size: 12px;
  color: var(--md-on-surface-2);
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.n-small {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.empty {
  margin: 16px 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  white-space: pre-line;
}
.sec-t {
  margin: 16px 0 2px;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.5px;
  color: var(--md-on-surface-2);
}
.t-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 0;
  border-bottom: 1px solid var(--md-outline);
}
.t-n {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.t-n b {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.t-n b em {
  font-style: normal;
  color: var(--md-on-surface-2);
}
.t-n small {
  font-size: 11px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.t-btn {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: 5px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-2);
  font-size: 12px;
}
.t-btn:disabled {
  opacity: 0.5;
}
.search {
  position: relative;
  margin-top: 14px;
}
.search input {
  width: 100%;
  height: 40px;
  padding: 0 32px 0 12px;
  border: 1px solid var(--md-outline);
  border-radius: 8px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: 13px;
  outline: none;
}
.search input:focus {
  border-color: var(--md-primary);
}
.clr {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  font-size: 18px;
  color: var(--md-on-surface-3);
  padding: 2px 4px;
}
.l-row {
  padding: 12px 0 12px;
  border-bottom: 1px solid var(--md-outline);
  /* 行样式独立命名（l-row）：避开全局 .card 卡片框与主题的通用 .card 规则 */
  background: transparent;
  border-radius: 0;
  box-shadow: none;
}
.l-row.elected {
  border-left: 2px solid var(--md-primary);
  padding-left: 10px;
}
.c-name {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px;
  font-size: 14.5px;
  color: var(--md-on-surface);
  line-height: 1.4;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-name b {
  font-weight: 650;
}
.c-name em {
  font-style: normal;
  font-weight: 600;
  color: var(--md-on-surface-2);
}
.badge {
  margin-left: 4px;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
  font-weight: 700;
  background: var(--md-primary);
  color: var(--md-on-primary);
  vertical-align: 1px;
}
.c-sub {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-times {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.c-time {
  font-size: 12px;
  line-height: 1.55;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-remark {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--md-on-warning-container);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 9px;
}
.quota {
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--md-success);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.quota.full {
  color: var(--md-on-surface-3);
}
.act {
  flex: none;
  height: 32px;
  padding: 0 16px;
  border-radius: 6px;
  border: 1px solid var(--md-primary);
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 12.5px;
  font-weight: 700;
}
.act.off {
  background: transparent;
  border-color: var(--md-outline);
  color: var(--md-on-surface-2);
  font-weight: 500;
}
.act:disabled {
  opacity: 0.5;
}

.rounds {
  margin-top: 12px;
}
.r-hint {
  margin-left: 6px;
  font-weight: 500;
  color: var(--md-on-surface-3);
}
.round {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 12px;
  margin-top: 6px;
  border: 1px solid var(--md-outline);
  border-radius: 8px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  text-align: left;
  font-size: 13.5px;
  line-height: 1.45;
}
.round.on {
  border-color: var(--md-primary);
  background: color-mix(in srgb, var(--md-primary) 10%, var(--md-surface));
}
.r-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.r-name {
  font-weight: 600;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.r-time {
  font-size: 11px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}
.r-arrow {
  flex: none;
  font-size: 12px;
  color: var(--md-primary);
  font-weight: 600;
}
.r-tip {
  margin: 8px 0 0;
}
.act.grab {
  background: transparent;
  border-color: var(--md-primary);
  color: var(--md-primary);
  margin-right: 6px;
}
</style>