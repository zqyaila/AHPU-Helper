<script setup lang="ts">
/**
 * 选课（新教务 xjwxt stdElectCourse）：多轮次入口、课程/教学班列表、余量与选课/退选、抢课。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { goBack } from '@/nav'
import { showConfirm } from '@/core/ui/dialog'
import { withJw, ensureJw } from '@/core/auth/tickets'
import {
  getElectNotice,
  getElectDefault,
  getElectLessons,
  getElectCounts,
  electLesson,
  electLessonRaw,
  electedIdSet,
  type ElectNotice,
  type ElectLesson
} from './api'
import { classifyElectMessage, type ElectProfile } from './elect'

const WD = ['一', '二', '三', '四', '五', '六', '日']
/** 抢课每轮间隔与最长持续时间 */
const GRAB_INTERVAL_MS = 600
const GRAB_MAX_MS = 15 * 60 * 1000

const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const notice = ref<ElectNotice | null>(null)
const profiles = ref<ElectProfile[]>([])
const activeId = ref('')
const lessons = ref<ElectLesson[]>([])
const keyword = ref('')
const busyId = ref(0)
const msg = ref('')
const msgOk = ref(true)
let msgTimer: number | undefined

interface GrabTask {
  profileId: string
  lessonId: number
  name: string
  attempts: number
  lastMsg: string
  running: boolean
}
const grab = ref<GrabTask | null>(null)
let grabToken = 0
let wakeLock: any = null
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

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
  if (grab.value?.running) {
    showMsg('抢课进行中，请先停止再切换轮次', false)
    return
  }
  if (activeId.value === p.id && lessons.value.length) return
  activeId.value = p.id
  keyword.value = ''
  err.value = ''
  msg.value = ''
  await loadProfile(p.id)
}

async function reloadAll() {
  if (reloading.value || grab.value?.running) return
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
  if (grab.value?.running) {
    showMsg('抢课进行中，请先停止再进行选课/退选', false)
    return
  }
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

/* ---------------- 抢课 ---------------- */

async function acquireWakeLock() {
  try {
    wakeLock = await (navigator as any)?.wakeLock?.request?.('screen')
  } catch {
    wakeLock = null
  }
}

function releaseWakeLock() {
  try {
    wakeLock?.release?.()
  } catch {
    /* 忽略 */
  }
  wakeLock = null
}

function vibrate(ms: number) {
  try {
    (navigator as any)?.vibrate?.(ms)
  } catch {
    /* 忽略 */
  }
}

function stopGrab() {
  grabToken++
  if (grab.value) grab.value.running = false
  releaseWakeLock()
}

async function confirmElected(profileId: string, lessonId: number): Promise<boolean> {
  try {
    const ok = await withJw(async (cred) => electedIdSet(await getElectDefault(cred, profileId)).has(lessonId))
    return ok === true
  } catch {
    return false
  }
}

async function startGrab(l: ElectLesson) {
  if (grab.value?.running) {
    showMsg('已有抢课任务进行中，请先停止', false)
    return
  }
  const profileId = activeId.value
  if (!profileId) return
  const label = l.sub ? `${l.name}（${l.sub}）` : l.name
  const sure = await showConfirm({
    title: '开始抢课',
    message: `${label} · ${l.no}\n\n会持续提交选课请求，直到成功、被明确拒绝或手动停止（最长 15 分钟）。抢课期间请保持 App 在前台。`,
    okText: '开始抢课'
  })
  if (!sure) return
  const token = ++grabToken
  const task: GrabTask = { profileId, lessonId: l.id, name: label, attempts: 0, lastMsg: '准备中…', running: true }
  grab.value = task
  void acquireWakeLock()
  const deadline = Date.now() + GRAB_MAX_MS
  const unknown = new Map<string, number>()
  let ok = false
  let finalMsg = '抢课已停止'
  while (task.running && token === grabToken && Date.now() < deadline) {
    task.attempts++
    let message = ''
    try {
      const r = await withJw((cred) => electLessonRaw(cred, profileId, l.id, true), { sessionOnly: true })
      message = r.message || ''
    } catch (e: any) {
      message = String(e?.message || e || '请求失败')
      if (/账号已切换|已切换账号/.test(message)) {
        finalMsg = '抢课已停止：账号已切换'
        break
      }
    }
    if (!task.running || token !== grabToken) break
    task.lastMsg = message || '已发送选课请求'
    const verdict = classifyElectMessage(message)
    if (verdict === 'success') {
      // 以已选列表为准，不只信提示文案
      if (await confirmElected(profileId, l.id)) {
        ok = true
        finalMsg = `抢课成功：${label}`
        break
      }
    } else if (verdict === 'fatal') {
      finalMsg = `抢课停止：${message}`
      break
    } else if (verdict === 'unknown') {
      const n = (unknown.get(message) || 0) + 1
      unknown.set(message, n)
      if (n >= 3) {
        finalMsg = `抢课停止：${message}`
        break
      }
    }
    await sleep(GRAB_INTERVAL_MS)
  }
  if (!ok) {
    if (Date.now() >= deadline) finalMsg = '抢课已停止：已超过 15 分钟'
    else if (!task.running) finalMsg = '已停止抢课'
  }
  task.running = false
  grabToken++
  releaseWakeLock()
  showMsg(finalMsg, ok)
  vibrate(ok ? 120 : 30)
  if (ok) {
    if (grab.value === task) grab.value = null
    if (activeId.value === profileId) await loadProfile(profileId)
  } else {
    const cur = task
    setTimeout(() => {
      if (grab.value === cur) grab.value = null
    }, 5000)
  }
}

onBeforeUnmount(() => {
  grabToken++
  releaseWakeLock()
})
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
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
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
          <span class="r-name">{{ p.name }}</span>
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
          <input v-model="keyword" type="search" placeholder="搜索课程名 / 教师 / 课程序号" />
          <span v-if="keyword" class="clr" @click="keyword = ''">×</span>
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
                v-if="!l.elected"
                class="act grab"
                :disabled="!!busyId || !!grab?.running"
                @click="startGrab(l)"
              >
                抢课
              </button>
              <button
                class="act"
                :class="{ off: l.elected }"
                :disabled="!!busyId || (!l.elected && quota(l).full) || !!grab?.running"
                @click="act(l, !l.elected)"
              >
                {{ busyId === l.id ? '处理中…' : l.elected ? (l.withdrawable ? '退选' : '已选') : quota(l).full ? '已满' : '选课' }}
              </button>
            </div>
          </article>
        </section>
      </template>
    </div>

    <!-- 抢课状态条 -->
    <div v-if="grab" class="grab-bar" :class="{ done: !grab.running }">
      <div class="g-info">
        <b>{{ grab.running ? '抢课中' : '抢课已结束' }} · {{ grab.name }}</b>
        <small>第 {{ grab.attempts }} 次 · {{ grab.lastMsg }}</small>
      </div>
      <button v-if="grab.running" type="button" class="g-stop" @click="stopGrab">停止</button>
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
.r-name {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
  word-break: break-word;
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
.grab-bar {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(12px + var(--safe-bottom));
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--md-inverse-surface, #2f3033);
  color: var(--md-inverse-on-surface, #f1f0f4);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.22);
}
.grab-bar.done {
  opacity: 0.92;
}
.g-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.g-info b {
  font-size: 12.5px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.g-info small {
  font-size: 11px;
  line-height: 1.45;
  opacity: 0.85;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.g-stop {
  flex: none;
  height: 30px;
  padding: 0 14px;
  border-radius: 6px;
  border: 0;
  background: var(--md-error);
  color: var(--md-on-error, #fff);
  font-size: 12.5px;
  font-weight: 700;
}
</style>