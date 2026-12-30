<script setup lang="ts">
/**
 * 抢课设置（仅 dev 版）。
 *
 * 从浏览器扩展「许明思选课助手」移植的能力：
 *   - 选轮次 / 按教师筛教学班，勾选多个目标班并调整优先级（备选班自动轮流尝试）；
 *   - 定时开抢（按轮次开放时间自动填，或手动改）、提前预热、截止时间；
 *   - 请求间隔 / 满员继续捡漏 / 同课程其他班已选自动停止；
 *   - 服务器校时（读取教务响应 Date）、限流退避、异常回查、日志与进度。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { goBack } from '@/nav'
import { textEvents } from '@/core/ui/textInput'
import { withJw, ensureJw } from '@/core/auth/tickets'
import { currentUid } from '@/store/account'
import {
  getElectNotice,
  getElectDefault,
  getElectLessons,
  getElectCounts,
  electLessonRaw,
  electedIdSet,
  jwServerNow,
  jwServerOffsetMs
} from './api'
import { parseLocalTimeMs, type ElectProfile, type GrabTarget, type GrabSelection } from './elect'
import { GrabRunner, type GrabFinish, type GrabLog, type GrabTick, type GrabDeps, type GrabRunConfig } from './electGrab'

const WD = ['一', '二', '三', '四', '五', '六', '日']
const route = useRoute()

const loading = ref(true)
const err = ref('')
const profiles = ref<ElectProfile[]>([])
const profileId = ref('')
const lessons = ref<Awaited<ReturnType<typeof getElectLessons>>>([])
const teacherName = ref('')
const keyword = ref('')
const manualInput = ref('')
/** 这些输入框不用 v-model：WebView 输入法组合态下 v-model 会漏事件，且页面定时刷新会把手输内容重置掉 */
const teacherEvents = textEvents(teacherName)
const keywordEvents = textEvents(keyword)
const manualEvents = textEvents(manualInput)
/** 聚焦时兜底轮询控件值：个别输入法既不派发 input 也漏 compositionend */
let pollTimer: number | undefined
let pollEl: HTMLInputElement | null = null
let pollModel: Ref<string> | null = null
function startPoll(e: FocusEvent, model: Ref<string>) {
  stopPoll()
  pollEl = e.target as HTMLInputElement
  pollModel = model
  pollTimer = window.setInterval(() => {
    if (pollEl && pollModel && pollEl.value !== pollModel.value) pollModel.value = pollEl.value
  }, 120)
}
function startTeacherPoll(e: FocusEvent) {
  startPoll(e, teacherName)
}
function startManualPoll(e: FocusEvent) {
  startPoll(e, manualInput)
}
function startKeywordPoll(e: FocusEvent) {
  startPoll(e, keyword)
}
function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
  pollEl = null
  pollModel = null
}

// 抢课参数
const intervalMs = ref(300)
const preStartMs = ref(800)
const retryFull = ref(true)
const stopOnOther = ref(true)
const scheduled = ref(true)
const startAt = ref('')
const deadline = ref('')

// 目标班（有序，全部启用）
const targets = ref<GrabTarget[]>([])

// 运行状态
const runner = new GrabRunner()
const running = ref(false)
const tick = ref<GrabTick | null>(null)
const logs = ref<GrabLog[]>([])
const finishInfo = ref<GrabFinish | null>(null)
const clockEl = ref<HTMLElement | null>(null)
let clockTimer: number | undefined
let wakeLock: any = null

const storageKey = computed(() => `erke.elect.grab.v1.${currentUid.value || 'local'}`)

const activeProfile = computed(() => profiles.value.find((p) => p.id === profileId.value))

/** 教师筛选命中（以及关键词过滤）的候选教学班 */
const matchedLessons = computed(() => {
  const t = teacherName.value.trim()
  const k = keyword.value.trim().toLowerCase()
  return lessons.value.filter((l) => {
    if (t && !String(l.teachers || '').includes(t)) return false
    if (k && ![l.name, l.sub, l.teachers, l.no, l.code].join(' ').toLowerCase().includes(k)) return false
    return true
  })
})

const isTarget = (id: number) => targets.value.some((x) => x.id === id)

function fmtClock(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function refreshClock() {
  // 直接改 DOM 文本，不走响应式：每 250ms 重渲染会把正在输入（输入法组合态）的输入框重置回旧值
  const off = jwServerOffsetMs()
  if (clockEl.value) clockEl.value.textContent = `${fmtClock(jwServerNow())}（校时偏移 ${off >= 0 ? '+' : ''}${Math.round(off)}ms）`
}

function arrangeText(l: { arrange: { day: number; start: number; end: number; weeksText: string; room: string }[] }): string {
  if (!l.arrange.length) return '时间未排'
  return l.arrange
    .map((a) => {
      const day = a.day >= 1 && a.day <= 7 ? `周${WD[a.day - 1]}` : ''
      const w = a.weeksText ? `${a.weeksText}周 ` : ''
      return `${w}${day} ${a.start}-${a.end}节${a.room ? ' ' + a.room : ''}`
    })
    .join('；')
}

function quotaText(l: { sc: number; lc: number }): string {
  if (!l.lc && !l.sc) return '名额待查'
  if (l.lc >= 1000) return `已选 ${l.sc}`
  if (l.sc >= l.lc) return `已满 ${l.sc}/${l.lc}`
  return `已选 ${l.sc}/${l.lc}`
}

function saveConfig() {
  try {
    const data = {
      profileId: profileId.value,
      teacherName: teacherName.value,
      targets: targets.value,
      intervalMs: intervalMs.value,
      preStartMs: preStartMs.value,
      retryFull: retryFull.value,
      stopOnOther: stopOnOther.value,
      scheduled: scheduled.value,
      startAt: startAt.value,
      deadline: deadline.value
    }
    localStorage.setItem(storageKey.value, JSON.stringify(data))
  } catch {
    /* 忽略存储失败 */
  }
}

function loadConfig() {
  try {
    const raw = localStorage.getItem(storageKey.value)
    if (!raw) return
    const d = JSON.parse(raw)
    if (d.profileId) profileId.value = String(d.profileId)
    if (typeof d.teacherName === 'string') teacherName.value = d.teacherName
    if (Array.isArray(d.targets)) targets.value = d.targets.filter((t: any) => t && Number(t.id) > 0)
    if (Number(d.intervalMs) >= 120) intervalMs.value = Number(d.intervalMs)
    if (Number(d.preStartMs) >= 0) preStartMs.value = Number(d.preStartMs)
    if (typeof d.retryFull === 'boolean') retryFull.value = d.retryFull
    if (typeof d.stopOnOther === 'boolean') stopOnOther.value = d.stopOnOther
    if (typeof d.scheduled === 'boolean') scheduled.value = d.scheduled
    if (typeof d.startAt === 'string') startAt.value = d.startAt
    if (typeof d.deadline === 'string') deadline.value = d.deadline
  } catch {
    /* 忽略损坏配置 */
  }
}

function fillTimesFromProfile(p: ElectProfile | undefined) {
  if (!p) return
  if (!startAt.value && p.beginText) startAt.value = p.beginText.replace(' ', 'T')
  if (!deadline.value && p.endText) deadline.value = p.endText.replace(' ', 'T')
}

async function loadLessons() {
  if (!profileId.value) {
    lessons.value = []
    return
  }
  const pid = profileId.value
  const list = await withJw(async (cred) => {
    const def = await getElectDefault(cred, pid)
    const [raw, counts] = await Promise.all([
      getElectLessons(cred, pid, new Set([...(def.electedIds || []).map(Number), ...def.taked.map((x) => x.id)])),
      getElectCounts(cred, def.projectId, def.semesterId).catch(() => ({} as Record<string, { sc: number; lc: number }>))
    ])
    for (const l of raw) {
      const c = counts[String(l.id)]
      if (c) {
        l.sc = c.sc
        l.lc = c.lc
      }
    }
    return raw
  })
  if (profileId.value === pid) lessons.value = list as any
}

async function init() {
  loading.value = true
  err.value = ''
  loadConfig()
  try {
    const n = await withJw(async (cred) => {
      await ensureJw(true)
      return getElectNotice(cred)
    })
    profiles.value = n.profiles || []
    if (!profiles.value.some((p) => p.id === profileId.value)) {
      const q = String(route.query.profile || '')
      profileId.value = (q && profiles.value.some((p) => p.id === q) ? q : profiles.value[0]?.id) || ''
    }
    fillTimesFromProfile(activeProfile.value)
    if (profileId.value) await loadLessons()
    // 从选课页「抢课」按钮带 lesson 进来时，直接加入目标
    const lid = Number(route.query.lesson || 0)
    if (lid) addTargetById(lid)
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
  refreshClock()
}

function addTarget(l: { id: number; no: string; name: string; sub?: string; teachers: string; code: string }) {
  if (isTarget(l.id)) return
  targets.value.push({ id: l.id, no: l.no, name: l.sub ? `${l.name}（${l.sub}）` : l.name, teacher: l.teachers || '', code: l.code || '' })
  saveConfig()
}

function addTargetById(id: number) {
  const hit = lessons.value.find((l) => Number(l.id) === Number(id))
  if (hit) addTarget(hit as any)
}

function addTargetByInput() {
  const tokens = manualInput.value.split(/[\s,，;；]+/).map((s) => s.trim()).filter(Boolean)
  if (!tokens.length) return
  for (const tok of tokens) {
    const hit =
      lessons.value.find((l) => String(l.id) === tok) ||
      lessons.value.find((l) => String(l.no).toLowerCase() === tok.toLowerCase())
    if (!hit) {
      err.value = `没找到教学班：${tok}（可填教学班 id 或课程序号）`
      continue
    }
    addTarget(hit as any)
  }
  manualInput.value = ''
  err.value = ''
}

function removeTarget(id: number) {
  targets.value = targets.value.filter((t) => t.id !== id)
  saveConfig()
}

function moveTarget(index: number, delta: number) {
  const j = index + delta
  if (j < 0 || j >= targets.value.length) return
  const arr = [...targets.value]
  ;[arr[index], arr[j]] = [arr[j], arr[index]]
  targets.value = arr
  saveConfig()
}

function pickProfile(id: string) {
  if (running.value) return
  profileId.value = id
  startAt.value = ''
  deadline.value = ''
  fillTimesFromProfile(activeProfile.value)
  saveConfig()
  loadLessons().catch((e: any) => (err.value = String(e?.message || e)))
}

/* ---------------- 运行 ---------------- */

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

function pushLog(entry: GrabLog) {
  logs.value.push(entry)
  if (logs.value.length > 120) logs.value.splice(0, logs.value.length - 120)
}

async function start() {
  if (running.value) return
  err.value = ''
  finishInfo.value = null
  if (!profileId.value) {
    err.value = '请先选择选课轮次'
    return
  }
  if (!targets.value.length) {
    err.value = '请先勾选至少一个目标教学班'
    return
  }
  const interval = Math.max(120, Number(intervalMs.value) || 300)
  intervalMs.value = interval
  let startAtMs = 0
  let deadlineAtMs = 0
  if (scheduled.value) {
    startAtMs = parseLocalTimeMs(startAt.value)
    if (!startAtMs) {
      err.value = '请填写开抢时间（或关闭「定时开抢」改为立即开始）'
      return
    }
  }
  if (deadline.value) {
    deadlineAtMs = parseLocalTimeMs(deadline.value)
    if (deadlineAtMs && startAtMs && deadlineAtMs <= startAtMs) {
      err.value = '截止时间必须晚于开抢时间'
      return
    }
  }
  saveConfig()
  logs.value = []
  tick.value = null
  running.value = true
  void acquireWakeLock()

  let projectId = '1'
  let semesterId = ''
  const pid = profileId.value
  const deps: GrabDeps = {
    now: () => jwServerNow(),
    init: async (profile) => {
      const def = await withJw((cred) => getElectDefault(cred, profile))
      projectId = def.projectId
      semesterId = def.semesterId
    },
    electOne: (target, profile) => withJw((cred) => electLessonRaw(cred, profile, target.id, true)),
    verify: async (profile): Promise<GrabSelection> => {
      const def = await withJw((cred) => getElectDefault(cred, profile))
      return {
        ids: electedIdSet(def),
        nos: new Set(def.taked.map((t) => t.no).filter(Boolean)),
        codes: new Set(def.taked.map((t) => t.code).filter(Boolean))
      }
    },
    keepalive: async (profile) => {
      if (!semesterId) {
        const def = await withJw((cred) => getElectDefault(cred, profile))
        projectId = def.projectId
        semesterId = def.semesterId
      }
      await withJw((cred) => getElectCounts(cred, projectId, semesterId))
    },
    emit: (ev) => {
      if (ev.type === 'log') pushLog(ev.log)
      else if (ev.type === 'tick') tick.value = ev.tick
      else if (ev.type === 'finish') {
        finishInfo.value = ev.finish
        running.value = false
        releaseWakeLock()
        pushLog({
          at: jwServerNow(),
          level: ev.finish.status === 'success' ? 'success' : ev.finish.status === 'stopped' || ev.finish.status === 'deadline' ? 'warn' : 'error',
          msg: `${ev.finish.title}${ev.finish.detail ? '：' + ev.finish.detail : ''}`
        })
        vibrate(ev.finish.status === 'success' ? 140 : 40)
        if (ev.finish.status === 'success') loadLessons().catch(() => undefined)
      }
    }
  }
  const cfg: GrabRunConfig = {
    profileId: pid,
    profileName: activeProfile.value?.name,
    targets: [...targets.value],
    intervalMs: interval,
    retryFull: retryFull.value,
    stopOnOtherClassSameCourse: stopOnOther.value,
    scheduled: scheduled.value,
    startAtMs,
    deadlineAtMs,
    preStartMs: Math.max(0, Number(preStartMs.value) || 0),
    preHeatMs: 45000
  }
  runner.start(cfg, deps).catch((e: any) => {
    running.value = false
    releaseWakeLock()
    err.value = String(e?.message || e)
  })
}

function stop() {
  runner.stop('手动停止')
}

const remainText = computed(() => {
  const t = tick.value
  if (!t) return ''
  if (t.phase === 'waiting' || t.phase === 'preheat') {
    const s = Math.max(0, Math.ceil(t.remainMs / 1000))
    const m = Math.floor(s / 60)
    return `${m} 分 ${String(s % 60).padStart(2, '0')} 秒后开抢`
  }
  return t.phase === 'verifying' ? '回查已选列表…' : '提交中'
})

watch([profileId, teacherName, targets, intervalMs, preStartMs, retryFull, stopOnOther, scheduled, startAt, deadline], saveConfig, { deep: true })

onMounted(() => {
  init()
  clockTimer = window.setInterval(refreshClock, 250)
})

onBeforeUnmount(() => {
  stopPoll()
  if (clockTimer) clearInterval(clockTimer)
  if (runner.running) runner.stop('离开页面')
  releaseWakeLock()
})
</script>

<template>
  <div class="page-plain eg-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/elect')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>抢课设置 <small>dev</small></h1>
      <button class="reload" :disabled="running || loading" aria-label="刷新课程" @click="init">刷新</button>
    </header>

    <div class="wrap">
      <p v-if="err" class="warn">{{ err }}</p>

      <section class="card-sec">
        <div class="sec-t">服务器时间</div>
        <p ref="clockEl" class="mono"></p>
        <p class="hint">定时开抢按服务器校时后的时间计算；等待期间会保持会话存活。</p>
      </section>

      <!-- 轮次 -->
      <section class="card-sec">
        <div class="sec-t">选课轮次</div>
        <p v-if="loading" class="hint">正在加载…</p>
        <button
          v-for="p in profiles"
          :key="p.id"
          type="button"
          class="round"
          :class="{ on: p.id === profileId }"
          :disabled="running"
          @click="pickProfile(p.id)"
        >
          <span class="r-text">
            <span class="r-name">{{ p.name }}</span>
            <small v-if="p.beginText" class="r-time">选课开放：{{ p.beginText }} - {{ p.endText }}</small>
          </span>
          <span class="r-arrow">{{ p.id === profileId ? '当前' : '选择' }}</span>
        </button>
      </section>

      <!-- 目标教学班 -->
      <section class="card-sec">
        <div class="sec-t">目标教学班（按优先级，可加备选）</div>
        <div class="row">
          <input :value="teacherName" v-on="teacherEvents" class="ipt" placeholder="教师姓名（筛选同老师教学班）" :disabled="running" @focus="startTeacherPoll" @blur="stopPoll" />
          <button type="button" class="btn2" :disabled="running || !profileId" @click="loadLessons">查找</button>
        </div>
        <div class="row">
          <input :value="manualInput" v-on="manualEvents" class="ipt" placeholder="手动添加：教学班 id 或课程序号，多个用空格分隔" :disabled="running" @focus="startManualPoll" @blur="stopPoll" />
          <button type="button" class="btn2" :disabled="running" @click="addTargetByInput">添加</button>
        </div>
        <div class="row">
          <input :value="keyword" v-on="keywordEvents" class="ipt" placeholder="在候选里再筛选（课程名/序号）" :disabled="running" @focus="startKeywordPoll" @blur="stopPoll" />
        </div>

        <div v-if="targets.length" class="targets">
          <div class="sub-t">已选目标（{{ targets.length }}）</div>
          <div v-for="(t, i) in targets" :key="t.id" class="t-row">
            <span class="pri">{{ i + 1 }}</span>
            <span class="t-info">
              <b>{{ t.name }}</b>
              <small>{{ t.no }} · {{ t.teacher || '—' }}</small>
            </span>
            <button type="button" class="mini" :disabled="running || i === 0" @click="moveTarget(i, -1)">上移</button>
            <button type="button" class="mini" :disabled="running || i === targets.length - 1" @click="moveTarget(i, 1)">下移</button>
            <button type="button" class="mini danger" :disabled="running" @click="removeTarget(t.id)">移除</button>
          </div>
        </div>
        <p v-else class="hint">还没有目标。按教师姓名筛选后勾选，或手动输入教学班 id / 课程序号。</p>

        <div class="sub-t">候选教学班（{{ matchedLessons.length }}）</div>
        <div v-for="l in matchedLessons" :key="l.id" class="c-row" :class="{ added: isTarget(l.id) }">
          <div class="c-main">
            <b>{{ l.name }}<em v-if="l.sub"> · {{ l.sub }}</em></b>
            <small>{{ l.no }} · {{ l.teachers || '—' }} · {{ l.code }}</small>
            <small>{{ arrangeText(l as any) }}</small>
          </div>
          <span class="q" :class="{ full: l.lc > 0 && l.sc >= l.lc }">{{ quotaText(l) }}</span>
          <button
            type="button"
            class="mini"
            :class="{ danger: isTarget(l.id) }"
            :disabled="running"
            @click="isTarget(l.id) ? removeTarget(l.id) : addTarget(l as any)"
          >
            {{ isTarget(l.id) ? '取消' : '加入' }}
          </button>
        </div>
        <p v-if="!loading && !matchedLessons.length" class="hint">没有匹配的教学班，换个教师姓名或清空筛选看看。</p>
      </section>

      <!-- 时间与策略 -->
      <section class="card-sec">
        <div class="sec-t">开抢方式</div>
        <label class="chk"><input v-model="scheduled" type="checkbox" :disabled="running" /> 定时开抢（取消勾选则立即开始）</label>
        <template v-if="scheduled">
          <label class="fld">
            <span>开抢时间（本机时间）</span>
            <input v-model="startAt" type="datetime-local" step="1" :disabled="running" />
          </label>
          <p v-if="activeProfile?.beginText || activeProfile?.endText" class="hint">
            轮次开放时间：{{ activeProfile?.beginText || '—' }} ~ {{ activeProfile?.endText || '—' }}
            <button v-if="!running" type="button" class="link" @click="startAt = (activeProfile?.beginText || '').replace(' ', 'T'); deadline = (activeProfile?.endText || '').replace(' ', 'T')">用轮次时间填入</button>
          </p>
        </template>
        <label class="fld">
          <span>截止时间（留空则手动停止）</span>
          <input v-model="deadline" type="datetime-local" step="1" :disabled="running" />
        </label>

        <div class="grid2">
          <label class="fld">
            <span>请求间隔（毫秒，≥120）</span>
            <input v-model.number="intervalMs" type="number" min="120" step="50" :disabled="running" />
          </label>
          <label class="fld">
            <span>提前开始（毫秒）</span>
            <input v-model.number="preStartMs" type="number" min="0" step="100" :disabled="running" />
          </label>
        </div>
        <label class="chk"><input v-model="retryFull" type="checkbox" :disabled="running" /> 人数已满继续捡漏</label>
        <label class="chk"><input v-model="stopOnOther" type="checkbox" :disabled="running" /> 同一课程其他班已选时自动停止</label>
      </section>

      <!-- 运行状态 -->
      <section class="card-sec">
        <div class="sec-t">运行</div>
        <div class="run-row">
          <button v-if="!running" type="button" class="cta" @click="start">开始抢课</button>
          <button v-else type="button" class="cta stop" @click="stop">停止</button>
          <div v-if="running && tick" class="run-info">
            <b>{{ remainText }}</b>
            <small>已尝试 {{ tick.attempts }} 次<span v-if="tick.target"> · {{ tick.target }}</span></small>
          </div>
        </div>
        <div v-if="finishInfo" class="finish" :class="finishInfo.status">
          <b>{{ finishInfo.title }}</b>
          <small>{{ finishInfo.detail }}（共 {{ finishInfo.attempts }} 次）</small>
        </div>
        <div v-if="logs.length" class="logs">
          <div v-for="(l, i) in logs.slice(-40)" :key="i" class="log" :class="l.level">
            <span class="t">{{ fmtClock(l.at).slice(11) }}</span> {{ l.msg }}
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.eg-page {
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
.hd h1 small {
  margin-left: 4px;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  background: var(--md-primary);
  color: var(--md-on-primary);
  vertical-align: 2px;
}
.back,
.reload {
  min-width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--md-on-surface-2);
  padding: 0 4px;
  font-size: 13px;
}
.reload:disabled {
  opacity: 0.45;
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
}
.card-sec {
  margin-top: 14px;
  padding: 12px 12px 12px;
  border: 1px solid var(--md-outline);
  border-radius: 10px;
  background: var(--md-surface);
}
.sec-t {
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.4px;
  color: var(--md-on-surface-2);
}
.sub-t {
  margin: 10px 0 4px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--md-on-surface-3);
}
.mono {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
}
.hint {
  margin: 4px 0 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
}
.link {
  margin-left: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--md-primary);
  font-size: 11.5px;
  text-decoration: underline;
}
.round {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  margin-top: 6px;
  border: 1px solid var(--md-outline);
  border-radius: 8px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  text-align: left;
  font-size: 13px;
  line-height: 1.45;
}
.round.on {
  border-color: var(--md-primary);
  background: color-mix(in srgb, var(--md-primary) 10%, var(--md-surface));
}
.round:disabled {
  opacity: 0.6;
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
}
.r-time {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.r-arrow {
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-primary);
}
.row {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}
.ipt {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--md-outline);
  border-radius: 7px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: 13px;
  outline: none;
}
.ipt:focus {
  border-color: var(--md-primary);
}
.btn2 {
  flex: none;
  height: 36px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid var(--md-primary);
  background: transparent;
  color: var(--md-primary);
  font-size: 12.5px;
  font-weight: 700;
}
.btn2:disabled {
  opacity: 0.45;
}
.targets {
  margin-top: 4px;
}
.t-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 0;
  border-bottom: 1px solid var(--md-outline);
}
.pri {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  background: var(--md-primary);
  color: var(--md-on-primary);
}
.t-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.t-info b {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.t-info small {
  font-size: 11px;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
}
.mini {
  flex: none;
  height: 26px;
  padding: 0 8px;
  border-radius: 5px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-2);
  font-size: 11.5px;
}
.mini.danger {
  color: var(--md-error);
  border-color: color-mix(in srgb, var(--md-error) 45%, transparent);
}
.mini:disabled {
  opacity: 0.4;
}
.c-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--md-outline);
}
.c-row.added {
  background: color-mix(in srgb, var(--md-primary) 6%, transparent);
}
.c-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.c-main b {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.c-main b em {
  font-style: normal;
  color: var(--md-on-surface-2);
}
.c-main small {
  font-size: 11px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
}
.q {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  color: var(--md-success);
  font-variant-numeric: tabular-nums;
}
.q.full {
  color: var(--md-on-surface-3);
}
.fld {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--md-on-surface-2);
}
.fld input {
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--md-outline);
  border-radius: 7px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: 13px;
}
.grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.chk {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 9px;
  font-size: 12.5px;
  color: var(--md-on-surface);
  line-height: 1.45;
}
.run-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.cta {
  flex: none;
  height: 38px;
  padding: 0 20px;
  border-radius: 8px;
  border: 1px solid var(--md-primary);
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 13.5px;
  font-weight: 700;
}
.cta.stop {
  background: var(--md-error);
  border-color: var(--md-error);
  color: #fff;
}
.run-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.run-info b {
  font-size: 12.5px;
  color: var(--md-on-surface);
}
.run-info small {
  font-size: 11px;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
}
.finish {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--md-surface-2);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.finish b {
  font-size: 12.5px;
}
.finish small {
  font-size: 11.5px;
  color: var(--md-on-surface-2);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.finish.success {
  background: var(--md-success-container);
  color: var(--md-on-success-container);
}
.finish.success small {
  color: inherit;
}
.finish.error,
.finish.auth_error,
.finish.all_paused {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}
.finish.error small,
.finish.auth_error small,
.finish.all_paused small {
  color: inherit;
}
.logs {
  margin-top: 10px;
  max-height: 220px;
  overflow-y: auto;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--md-surface-2);
  font-size: 11px;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}
.log {
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
}
.log .t {
  color: var(--md-on-surface-3);
  margin-right: 4px;
}
.log.success {
  color: var(--md-success);
}
.log.warn {
  color: var(--md-on-warning-container, var(--md-on-surface-2));
}
.log.error {
  color: var(--md-error);
}
</style>
