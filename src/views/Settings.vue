<script setup lang="ts">
import { computed, ref, onMounted, watch, defineAsyncComponent } from 'vue'
import { useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import { settings, resetSettings, humanMinutes } from '@/store/settings'
import { currentAccount, accountState } from '@/store/account'
import CoEnrolPicker from '@/components/CoEnrolPicker.vue'
import { coSign, setCoSignAll, signTargets, otherAccountCount } from '@/store/coSign'
import {
  newPush,
  checkNow as checkNewNow,
  channelState,
  openSystemNotificationSettings,
  pushState,
  testNotification,
  repairPushSession,
  type PushStatus
} from '@/newPush'
import { tabState, tabMeta, moveTab, resetTabs } from '@/store/tabOrder'
import { multiUser } from '@/env'
import { collectSettings } from '@/core/module/registry'
import { themeState } from '@/core/theme/engine'
import ModuleManager from '@/core/ui/ModuleManager.vue'
import { goBack } from '@/nav'
import { extractColleges, knownOrgNames } from '@/data/colleges'
import { levelFilterCount } from '@/api/filter'
import type { FilterGroupKey } from '@/api/types'
import { filterMeta } from '@/store/filterMeta'
import { ensureChannel, ensurePermission, pendingList as fetchPending, type PendingItem } from '@/notify'
import { checkUpdate } from '@/updatePrompt'
import { showConfirm } from '@/core/ui/dialog'
import { credSupported, readCreds, setRememberCred, clearAllCreds, forgetCred } from '@/loginCreds'
import type { CredEntry } from '@/loginCreds'
import pkg from '../../package.json'
import { IS_DEV_EDITION } from '@/edition'

const router = useRouter()
const APP_VERSION = pkg.version

/** 设置首层分组：先给索引 + 当前值摘要，点进去再展开完整控件 */
type GroupId = 'look' | 'filter' | 'notify' | 'account' | 'data'
const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'look', label: '外观与导航' },
  { id: 'filter', label: '活动筛选' },
  { id: 'notify', label: '通知与提醒' },
  { id: 'account', label: '账号' },
  { id: 'data', label: '更新与还原' }
]
const GROUP_LABEL: Record<GroupId, string> = {
  look: '外观与导航',
  filter: '活动筛选',
  notify: '通知与提醒',
  account: '账号',
  data: '更新与还原'
}
const activeGroup = ref<GroupId | ''>('')
const themeModeText = computed(
  () => ({ light: '浅色', dark: '深色', auto: '跟随系统' } as Record<string, string>)[themeState.mode] || '浅色'
)
function groupSummary(id: GroupId): string {
  switch (id) {
    case 'look':
      return `${themeModeText.value} · 底栏 ${tabState.keys.length} 项`
    case 'filter':
      return settings.filterEnabled ? `已启用 · ${filterDesc.value || '未设置条件'}` : '未启用'
    case 'notify':
      return settings.notifyEnrolStart || settings.notifyActStart ? '报名 / 活动提醒已开' : '提醒未开启'
    case 'account':
      return `${accountState.accounts.length} 个账号${currentAccount.value?.name ? ' · ' + currentAccount.value.name : ''}`
    case 'data':
      return `v${APP_VERSION} · 检查更新 / 恢复默认`
  }
  return ''
}
function backFromGroup() {
  if (activeGroup.value) activeGroup.value = ''
  else goBack()
}

/** 各模块贡献给设置页的分区（外观、主题…），内核只负责排序渲染 */
const extraSections = computed(() =>
  collectSettings().map((s) => ({ id: s.id, view: defineAsyncComponent(s.component) }))
)

/* ---------- 新活动推送 ---------- */
const checkingNew = ref(false)
const newPushMsg = ref('')
/** 渠道重要性：4/5 才会在顶部弹横幅，3 只进通知栏，2 以下静默 */
const chImportance = ref(-1)
const chEnabled = ref(true)
const isNative = Capacitor.isNativePlatform()

/** 横幅有没有弹，取决于系统里这个渠道的等级和「悬浮通知」开关，读出来直说 */
const chState = computed(() => {
  if (!isNative) return { tone: '', text: '' }
  if (!chEnabled.value) return { tone: 'warn', text: '系统通知被关掉了，点右边去打开' }
  if (chImportance.value === 0)
    return { tone: 'warn', text: '「新活动」通知类别被关闭了，点右边去打开' }
  if (chImportance.value >= 4) return { tone: 'ok', text: '通知等级：高（会从顶部弹出）' }
  if (chImportance.value === 3)
    return { tone: 'warn', text: '通知等级被降成「默认」，只会进通知栏，不会弹横幅' }
  if (chImportance.value > 0) return { tone: 'warn', text: '通知被静音了，去系统里调回「高」' }
  return { tone: '', text: '' }
})

async function refreshChannel() {
  const s = await channelState()
  if (!s) return
  chEnabled.value = s.enabled
  chImportance.value = s.importance
}

/* 推送运行状态：上次检查、下次计划、历史记录（原生诊断） */
const pushStatus = ref<PushStatus | null>(null)
const testingPush = ref(false)
const testPushMsg = ref('')
const repairingPush = ref(false)

async function refreshPushStatus() {
  pushStatus.value = await pushState()
}

function fmtWhen(ts: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return `${sameDay ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${p(d.getHours())}:${p(d.getMinutes())}`
}

const pushLastText = computed(() => {
  const s = pushStatus.value
  if (!s || !s.lastAt) return '还没有检查记录'
  return `${fmtWhen(s.lastAt)}${s.lastTotal > 0 ? ` · 范围内 ${s.lastTotal} 个` : ''}`
})

const pushNextText = computed(() => {
  const s = pushStatus.value
  if (!s || !s.nextAt) return '未安排（开关未开）'
  return fmtWhen(s.nextAt)
})

const pushHistory = computed(() => (pushStatus.value?.history || []).slice(0, 6))

const pushLastIsBad = computed(() => {
  const m = pushStatus.value?.lastMsg || ''
  if (!m) return false
  return /失败|失效|权限|关闭|网络|异常|超时|未开|保留|暂停/.test(m)
})

async function doCheckNew() {
  if (checkingNew.value) return
  checkingNew.value = true
  newPushMsg.value = ''
  try {
    const r = await checkNewNow(true)
    newPushMsg.value = r.ok ? (r.found ? `新 ${r.found} 个` : r.msg || '暂无新的') : r.msg
  } finally {
    checkingNew.value = false
    refreshChannel()
    refreshPushStatus()
    setTimeout(() => (newPushMsg.value = ''), 7000)
  }
}

async function onPreRemindToggle(e: Event) {
  const on = (e.target as HTMLInputElement).checked
  if (on) {
    await ensurePermission().catch(() => false)
    refreshPerm()
  }
}

async function doTestPush() {
  if (testingPush.value) return
  testingPush.value = true
  testPushMsg.value = ''
  try {
    const r = await testNotification()
    testPushMsg.value = r.msg || (r.ok ? '已发送' : '发送失败')
    refreshChannel()
  } finally {
    testingPush.value = false
    setTimeout(() => (testPushMsg.value = ''), 6000)
  }
}

async function doRepairPush() {
  if (repairingPush.value) return
  repairingPush.value = true
  newPushMsg.value = ''
  try {
    const r = await repairPushSession(true)
    newPushMsg.value = r.msg
    await refreshChannel()
    await refreshPushStatus()
  } finally {
    repairingPush.value = false
    setTimeout(() => (newPushMsg.value = ''), 7000)
  }
}

watch(activeGroup, (g) => {
  if (g === 'notify') {
    refreshChannel()
    refreshPushStatus()
  }
})

/* ---------- 共同签到 ---------- */
/** 一共有几个其他账号可带 */
const otherCount = computed(() => otherAccountCount())
/** 按当前设置，实际会跟着签几个 */
const signWillCount = computed(() => signTargets.value.length)

/** 人数提示：明确说「除你之外」，避免把当前账号算漏或多算 */
const signNote = computed(() => {
  const total = otherCount.value
  if (!total) return ''
  const n = signWillCount.value
  if (n === total) return `除你之外，另外 ${total} 个账号都会一起签`
  if (n === 0) return '除你之外，不带任何账号'
  return `除你之外还会签 ${n} 个，另外 ${total - n} 个不带`
})

function toggleSignAll(e: Event) {
  setCoSignAll((e.target as HTMLInputElement).checked)
}

/* ---------- 检查更新 ---------- */
const checking = ref(false)

async function doCheckUpdate() {
  if (checking.value) return
  checking.value = true
  try {
    await checkUpdate(true)
  } finally {
    checking.value = false
  }
}

const XQ_OPTIONS = ['本部', '国际工程师学院']

/* ---------- 通知权限 ---------- */
type PermState = 'unknown' | 'granted' | 'denied' | 'prompt' | 'unsupported'
const perm = ref<PermState>('unknown')
const permBusy = ref(false)
const pendings = ref<PendingItem[]>([])
const pendingLoading = ref(false)

function fmtAt(d: Date | null): string {
  if (!d) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

async function refreshPending() {
  pendingLoading.value = true
  try {
    pendings.value = await fetchPending()
  } finally {
    pendingLoading.value = false
  }
}

const permText = computed(() => {
  switch (perm.value) {
    case 'granted':
      return '已开启，提醒可以正常送达'
    case 'denied':
      return '已被拒绝，请到系统设置中手动开启'
    case 'prompt':
      return '尚未授权，点右侧按钮申请'
    case 'unsupported':
      return '当前环境不支持（仅 App 内有效）'
    default:
      return '正在检查…'
  }
})

async function refreshPerm() {
  if (!Capacitor.isNativePlatform()) {
    perm.value = 'unsupported'
    return
  }
  try {
    const r = await LocalNotifications.checkPermissions()
    perm.value = (r.display as PermState) || 'prompt'
  } catch {
    perm.value = 'unknown'
  }
  if (perm.value === 'granted') refreshPending()
}

async function askPerm() {
  if (!Capacitor.isNativePlatform() || permBusy.value) return
  permBusy.value = true
  try {
    const r = await LocalNotifications.requestPermissions()
    perm.value = (r.display as PermState) || 'denied'
    if (r.display === 'granted') {
      await ensureChannel()
      await refreshPending()
    }
  } catch {
    /* 忽略 */
  } finally {
    permBusy.value = false
  }
}

onMounted(refreshPerm)
onMounted(refreshChannel)
onMounted(refreshPushStatus)

/* ---------- 记住学号密码 ---------- */
const rememberCred = ref(true)
const credItems = ref<CredEntry[]>([])
const credBusy = ref(false)

async function refreshCreds() {
  if (!credSupported) return
  const r = await readCreds()
  rememberCred.value = r.remember
  credItems.value = r.items
}

async function toggleRememberCred() {
  await setRememberCred(rememberCred.value)
}

async function clearCreds() {
  if (!credItems.value.length) return
  const ok = await showConfirm({
    title: '清除保存的密码',
    message: `清除本机保存的 ${credItems.value.length} 个学工号密码？\n清除后登录需要手动输入，下次登录会重新记住。`,
    icon: 'warning',
    danger: true,
    okText: '清除'
  })
  if (!ok) return
  credBusy.value = true
  try {
    await clearAllCreds()
    credItems.value = []
  } finally {
    credBusy.value = false
  }
}

/** 这条密码绑在哪个账号上（没绑定过、或账号已删就只显示学号） */
function credName(c: CredEntry): string {
  const acc = c.uid ? accountState.accounts.find((a) => a.uid === c.uid) : undefined
  if (acc?.name) return acc.name
  if (acc?.xh && acc.xh !== c.user) return `学号 ${acc.xh}`
  return '未绑定账号'
}

function credWhen(c: CredEntry): string {
  if (!c.at) return ''
  const d = new Date(c.at)
  const p = (n: number) => String(n).padStart(2, '0')
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return sameYear
    ? `${p(d.getMonth() + 1)}-${p(d.getDate())} 用过`
    : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 用过`
}

/**
 * 删掉一条密码。
 *
 * 只删密码，不动账号：账号的 cookie 还在，只是下次会话过期时不能再自动登录，
 * 需要手输一次密码（输完又会记回来）。这点要在确认框里说清楚，
 * 否则用户会以为「删密码 = 退出这个账号」。
 */
async function removeOneCred(c: CredEntry) {
  const who = credName(c)
  const tip =
    `删除「${c.user}」保存的密码？\n\n` +
    `只删密码，账号本身还在（${who}）。下次会话过期时需要你手动输入一次密码，` +
    `输完会重新记住。`
  const ok = await showConfirm({ title: '删除保存的密码', message: tip, icon: 'warning', danger: true, okText: '删除' })
  if (!ok) return
  credBusy.value = true
  try {
    await forgetCred(c.user)
    credItems.value = credItems.value.filter((x) => x.user !== c.user)
  } finally {
    credBusy.value = false
  }
}

onMounted(refreshCreds)

/* ---------- 活动筛选（普通：所在班级；高级：校级/院级/班级 + 全局校区） ---------- */
const activeLevel = ref<FilterGroupKey>('school')
const LEVEL_TABS: { key: FilterGroupKey; label: string }[] = [
  { key: 'school', label: '校级活动' },
  { key: 'college', label: '院级活动' },
  { key: 'cls', label: '班级活动' }
]

const filterIsSimple = computed(() => settings.filters.mode !== 'advanced')
function setMode(m: 'simple' | 'advanced') {
  settings.filters.mode = m
}

/** 范围外仍显示的面向对象：全体学生固定包含；自定义 / 空值 可勾（默认只有全体学生 + 空值） */
function openMxdxHas(v: string): boolean {
  return v === '全体学生' || settings.filters.openMxdx.includes(v)
}
function toggleOpenMxdx(v: string) {
  if (v === '全体学生') return
  const arr = settings.filters.openMxdx
  const i = arr.indexOf(v)
  if (i >= 0) arr.splice(i, 1)
  else arr.push(v)
  if (!arr.includes('全体学生')) arr.unshift('全体学生')
}
/** 规则说明里的面向对象文案（随勾选变化） */
const openText = computed(() => {
  const f = settings.filters
  const parts = ['全体学生']
  if (f.openMxdx.includes('自定义')) parts.push('自定义')
  if (f.openMxdx.includes('空值')) parts.push('空值')
  return parts.join(' / ')
})

const collegeOptions = computed(() => extractColleges(knownOrgNames()))

const filterTabCount = computed<Record<FilterGroupKey, number>>(() => ({
  school: levelFilterCount(settings.filters.school),
  college: levelFilterCount(settings.filters.college),
  cls: levelFilterCount(settings.filters.cls)
}))

function toggle(arr: string[], v: string) {
  const i = arr.indexOf(v)
  if (i >= 0) arr.splice(i, 1)
  else arr.push(v)
}

/** 校级单位（排除制）：搜索 + 动态收集的校级主办单位 */
const orgQuery = ref('')
const schoolOrgOptions = computed(() => {
  const sel = settings.filters.school.units
  const seen = new Set<string>()
  const all: string[] = []
  for (const x of [...sel, ...filterMeta.schoolOrgs]) {
    if (!x || seen.has(x)) continue
    seen.add(x)
    all.push(x)
  }
  const q = orgQuery.value.trim().toLowerCase()
  const list = q ? all.filter((x) => x.toLowerCase().includes(q)) : all
  return list.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
})

/** 院级学院选项：原来的学院列表 + 已勾选但列表里没有的兜底 */
const collegeFilterOptions = computed(() => {
  const sel = settings.filters.college.units
  const base = collegeOptions.value
  const extra = sel.filter((c) => !base.includes(c))
  return [...extra, ...base]
})

/** 普通筛选：所在班级（留空 = 不筛选） */
const simpleClassInput = ref('')
function addSimpleClass() {
  const v = simpleClassInput.value.trim().slice(0, 24)
  if (!v) return
  const arr = settings.filters.simple.cls
  if (!arr.includes(v)) arr.push(v)
  simpleClassInput.value = ''
}
function removeSimpleClass(v: string) {
  const arr = settings.filters.simple.cls
  const i = arr.indexOf(v)
  if (i >= 0) arr.splice(i, 1)
}
function clearSimple() {
  settings.filters.simple.cls.splice(0, settings.filters.simple.cls.length)
}

/** 高级筛选 · 班级名单：手动填写 */
const classInput = ref('')
function addClass() {
  const v = classInput.value.trim().slice(0, 24)
  if (!v) return
  const arr = settings.filters.cls.units
  if (!arr.includes(v)) arr.push(v)
  classInput.value = ''
}
function removeClass(v: string) {
  const arr = settings.filters.cls.units
  const i = arr.indexOf(v)
  if (i >= 0) arr.splice(i, 1)
}

function clearGroup(k: FilterGroupKey) {
  const arr = settings.filters[k].units
  arr.splice(0, arr.length)
}
function clearAllFilters() {
  clearGroup('school')
  clearGroup('college')
  clearGroup('cls')
  clearSimple()
  const mx = settings.filters.openMxdx
  mx.splice(0, mx.length, '全体学生', '空值')
  const xq = settings.filters.xq
  xq.splice(0, xq.length)
}

/* 折叠状态：默认收起，避免一屏塞满标签 */
const showFilter = ref(false)
const showPending = ref(false)

/** 活动筛选摘要 */
const filterDesc = computed(() => {
  if (!settings.filterEnabled) return '筛选已关闭，显示全部活动'
  const f = settings.filters
  const parts: string[] = []
  if (f.mode !== 'advanced') {
    if (f.simple.cls.length) parts.push(`所在班级 ${f.simple.cls.join('/')}`)
  } else {
    if (f.school.units.length) parts.push(`校级排除 ${f.school.units.length} 个`)
    if (f.college.units.length) parts.push(`院级 ${f.college.units.length} 个学院`)
    if (f.cls.units.length) parts.push(`班级 ${f.cls.units.join('/')}`)
    if (f.xq.length) parts.push(`校区 ${f.xq.join('/')}`)
  }
  return parts.length ? parts.join(' · ') : '未设置条件（显示全部活动）'
})

const filterFoldVal = computed(() => {
  const f = settings.filters
  const parts: string[] = []
  if (f.mode !== 'advanced') {
    parts.push(f.simple.cls.length ? `普通 · 班级 ${f.simple.cls.length} 个` : '普通 · 未填班级')
  } else {
    if (f.school.units.length) parts.push(`校级排除 ${f.school.units.length}`)
    if (f.college.units.length) parts.push(`院级 ${f.college.units.length}`)
    if (f.cls.units.length) parts.push(`班级 ${f.cls.units.length}`)
    if (f.xq.length) parts.push(`校区 ${f.xq.length}`)
    if (!parts.length) parts.push('高级 · 未设置')
  }
  return parts.join(' · ')
})

async function doReset() {
  const ok = await showConfirm({
    title: '恢复默认设置',
    message: '筛选条件会被清空，确定恢复吗？',
    icon: 'warning',
    danger: true,
    okText: '恢复'
  })
  if (ok) resetSettings()
}
</script>

<template>
  <div class="page-plain settings">
    <header class="hd">
      <button class="back" @click="backFromGroup()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>{{ activeGroup ? GROUP_LABEL[activeGroup] : '设置' }}</h1>
    </header>

    <div class="wrap">
      <!-- 首层：分组索引 + 当前值摘要；点进分组后再展开完整控件 -->
      <template v-if="!activeGroup">
        <div class="set-groups">
          <button v-for="g in GROUPS" :key="g.id" class="set-group" @click="activeGroup = g.id">
            <span class="sg-main">
              <b>{{ g.label }}</b>
              <span>{{ groupSummary(g.id) }}</span>
            </span>
            <span class="sg-arrow">›</span>
          </button>
        </div>
        <p class="set-note">改完即时生效；主题、模块管理、底栏顺序都在「外观与导航」里。</p>
      </template>

      <template v-if="activeGroup === 'filter'">
      <!-- 活动筛选：普通（所在班级）/ 高级（校级、院级、班级三组 + 全局校区） -->
      <section class="card sec">
        <div class="sec-hd">
          <h2>活动筛选</h2>
          <label class="switch">
            <input v-model="settings.filterEnabled" type="checkbox" />
            <span class="slider" />
          </label>
        </div>
        <p class="sec-desc">{{ filterDesc }}</p>

        <button class="fold-row" @click="showFilter = !showFilter">
          <span class="fold-text">筛选设置（普通 / 高级）</span>
          <span class="fold-val">{{ filterFoldVal }}</span>
          <svg class="fold-chev" :class="{ open: showFilter }" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>
        </button>

        <div class="fold-collapse" :class="{ open: showFilter }" :inert="!showFilter || undefined">
          <div class="fold-body">
          <div class="chips lvl-tabs">
            <button class="chip-opt" :class="{ on: filterIsSimple }" @click="setMode('simple')">普通筛选</button>
            <button class="chip-opt" :class="{ on: !filterIsSimple }" @click="setMode('advanced')">高级筛选</button>
          </div>

          <!-- 普通筛选：只填所在班级 -->
          <template v-if="filterIsSimple">
            <p class="hint lvl-hint">
              填「所在班级」即可：你的班级活动全部显示；其他班级只隐藏范围外的内部活动，
              面向 {{ openText }} 的照常显示。校级、院级活动全部显示。留空 = 不筛选。
            </p>
            <div class="field">
              <label>所在班级<span class="hint-inline">留空 = 不筛选</span></label>
              <div class="cls-add-row">
                <input v-model="simpleClassInput" type="text" maxlength="24" placeholder="输入班级名，如 车辆261" @keyup.enter="addSimpleClass" />
                <button class="cls-add-btn" :disabled="!simpleClassInput.trim()" @click="addSimpleClass">添加</button>
              </div>
              <div v-if="settings.filters.simple.cls.length" class="chips">
                <button
                  v-for="c in settings.filters.simple.cls"
                  :key="c"
                  class="chip-opt on"
                  @click="removeSimpleClass(c)"
                >
                  {{ c }} ×
                </button>
              </div>
              <span class="hint">只筛「班级」级别的活动；可填多个自己的班级。</span>
            </div>
          </template>

          <!-- 高级筛选：三组举办单位 + 校区 -->
          <template v-else>
            <div class="chips lvl-tabs sub">
              <button
                v-for="t in LEVEL_TABS"
                :key="t.key"
                class="chip-opt"
                :class="{ on: activeLevel === t.key }"
                @click="activeLevel = t.key"
              >
                {{ t.label }}<template v-if="filterTabCount[t.key]"> · {{ filterTabCount[t.key] }}</template>
              </button>
            </div>
            <p class="hint lvl-hint">
              三组各自配置，不勾 / 不填 = 该级别不筛选（全部显示）。勾了或填了之后：
              范围内的活动全部显示；范围外的活动只显示面向 {{ openText }} 的，其余（含内部成员）隐藏。
            </p>

            <!-- 校级：排除名单 -->
            <div v-if="activeLevel === 'school'" class="field">
              <label>举办单位（排除名单）<span class="hint-inline">勾选的单位只在公开时显示</span></label>
              <input v-model="orgQuery" type="search" placeholder="搜索校级单位" />
              <div class="chips chips-scroll org-scroll">
                <button
                  v-for="o in schoolOrgOptions"
                  :key="o"
                  class="chip-opt"
                  :class="{ on: settings.filters.school.units.includes(o) }"
                  @click="toggle(settings.filters.school.units, o)"
                >
                  {{ o }}
                </button>
              </div>
              <span v-if="!filterMeta.schoolOrgs.length" class="hint">还没收集到校级单位：到二课页加载活动后会自动出现在这里。</span>
              <span v-else class="hint">已排除 {{ settings.filters.school.units.length }} 个；勾选的单位只显示面向 {{ openText }} 的活动，其余不显示；不勾 = 不排除任何单位。</span>
            </div>

            <!-- 院级：我的学院 -->
            <div v-else-if="activeLevel === 'college'" class="field">
              <label>我的学院<span class="hint-inline">勾选的学院全部显示</span></label>
              <div class="chips chips-scroll">
                <button
                  v-for="c in collegeFilterOptions"
                  :key="c"
                  class="chip-opt"
                  :class="{ on: settings.filters.college.units.includes(c) }"
                  @click="toggle(settings.filters.college.units, c)"
                >
                  {{ c.replace('学院', '') }}
                </button>
              </div>
              <span class="hint">勾选的学院办的活动全部显示；其他学院只隐藏范围外的内部活动（面向 {{ openText }} 照常显示）；不勾任何学院 = 不限。</span>
            </div>

            <!-- 班级：手动填写 -->
            <div v-else class="field">
              <label>班级名单<span class="hint-inline">填写的班级全部显示</span></label>
              <div class="cls-add-row">
                <input v-model="classInput" type="text" maxlength="24" placeholder="输入班级名，如 车辆261" @keyup.enter="addClass" />
                <button class="cls-add-btn" :disabled="!classInput.trim()" @click="addClass">添加</button>
              </div>
              <div v-if="settings.filters.cls.units.length" class="chips">
                <button
                  v-for="c in settings.filters.cls.units"
                  :key="c"
                  class="chip-opt on"
                  @click="removeClass(c)"
                >
                  {{ c }} ×
                </button>
              </div>
              <span class="hint">填写的班级办的活动全部显示；其他班级只隐藏范围外的内部活动（面向 {{ openText }} 照常显示）；不填 = 不限。</span>
            </div>
          </template>

          <!-- 范围外仍显示的面向对象：普通 / 高级共用 -->
          <div class="field">
            <label>范围外仍显示<span class="hint-inline">按面向对象</span></label>
            <div class="chips">
              <button class="chip-opt on" disabled>全体学生</button>
              <button
                v-for="o in ['自定义', '空值']"
                :key="o"
                class="chip-opt"
                :class="{ on: openMxdxHas(o) }"
                @click="toggleOpenMxdx(o)"
              >
                {{ o }}
              </button>
            </div>
            <span class="hint">范围外的活动：面向对象在勾选列表内的照常显示，其余（含内部成员）隐藏。全体学生固定包含；默认 全体学生 + 空值（不含自定义）。</span>
          </div>

          <template v-if="!filterIsSimple">
            <!-- 校区：高级筛选内三级共用 -->
            <div class="field">
              <label>校区<span class="hint-inline">三级别共用，留空 = 不限</span></label>
              <div class="chips">
                <button
                  v-for="o in XQ_OPTIONS"
                  :key="o"
                  class="chip-opt"
                  :class="{ on: settings.filters.xq.includes(o) }"
                  @click="toggle(settings.filters.xq, o)"
                >
                  {{ o }}
                </button>
              </div>
              <span class="hint">勾选后只显示所选校区；活动校区为「全部」时始终显示</span>
            </div>
          </template>

          <div class="filter-ops">
            <button v-if="filterIsSimple" class="link-row" @click="clearSimple">
              <span>清空普通筛选（所在班级）</span>
              <span class="arrow">›</span>
            </button>
            <button v-else class="link-row" @click="clearGroup(activeLevel)">
              <span>清空本级别（{{ LEVEL_TABS.find((t) => t.key === activeLevel)?.label }}）单位</span>
              <span class="arrow">›</span>
            </button>
            <button class="link-row" @click="clearAllFilters">
              <span>清空全部筛选条件</span>
              <span class="arrow">›</span>
            </button>
          </div>
        </div>
        </div>
      </section>
      </template>

      <template v-if="activeGroup === 'notify'">
      <!-- 通知 -->
      <section class="card sec">
        <div class="sec-hd">
          <h2>通知提醒</h2>
        </div>

        <div class="perm" :class="perm">
          <div class="perm-l">
            <span class="perm-t">
              通知权限
              <span class="perm-badge" :class="perm">
                {{ perm === 'granted' ? '已开启' : perm === 'denied' ? '已拒绝' : perm === 'unsupported' ? '不适用' : '未授权' }}
              </span>
            </span>
            <span class="perm-d">{{ permText }}</span>
          </div>
          <button
            v-if="perm !== 'granted' && perm !== 'unsupported'"
            class="btn btn-tonal btn-sm"
            :disabled="permBusy || perm === 'unknown'"
            @click="askPerm"
          >
            {{ permBusy ? '申请中…' : '去授权' }}
          </button>
        </div>

        <div v-if="perm === 'granted'">
          <button class="fold-row" @click="showPending = !showPending">
            <span class="fold-text">待触发提醒</span>
            <span class="fold-val">{{ pendings.length }} 条</span>
            <svg class="fold-chev" :class="{ open: showPending }" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>
          </button>

          <div class="fold-collapse" :class="{ open: showPending }" :inert="!showPending || undefined">
          <div class="fold-body">
            <div class="pending-box">
              <div class="pending-hd">
                <span>已排期</span>
                <button class="mini" :disabled="pendingLoading" @click="refreshPending">
                  {{ pendingLoading ? '…' : '刷新' }}
                </button>
              </div>
              <p v-if="!pendings.length" class="pending-empty">
                暂无排期。到活动详情页点右上角铃铛设置提醒。
              </p>
              <div v-else class="pending-items">
                <div v-for="p in pendings.slice(0, 6)" :key="p.id" class="pending-item">
                  <span class="pi-t ellipsis">{{ p.title }}</span>
                  <span class="pi-time">{{ fmtAt(p.at) }}</span>
                </div>
                <p v-if="pendings.length > 6" class="pending-empty">
                  还有 {{ pendings.length - 6 }} 条…
                </p>
              </div>
            </div>
          </div>
        </div>
        </div>

        <div class="row">
          <div class="row-l">
            <span class="row-t">报名开始提醒</span>
            <span class="row-d">活动开放报名前通知</span>
          </div>
          <label class="switch">
            <input v-model="settings.notifyEnrolStart" type="checkbox" />
            <span class="slider" />
          </label>
        </div>

        <div class="row">
          <div class="row-l">
            <span class="row-t">活动开始提醒</span>
            <span class="row-d">活动开始前通知</span>
          </div>
          <label class="switch">
            <input v-model="settings.notifyActStart" type="checkbox" />
            <span class="slider" />
          </label>
        </div>

        <div class="row">
          <div class="row-l">
            <span class="row-t">默认提前量</span>
            <span class="row-d">单个活动可在详情页单独覆盖</span>
          </div>
        </div>

        <div class="num-row">
          <span>报名前</span>
          <input v-model.number="settings.enrolLeadMinutes" type="number" min="0" />
          <span class="unit">分钟（{{ humanMinutes(settings.enrolLeadMinutes) }}）</span>
        </div>
        <div class="num-row">
          <span>活动前</span>
          <input v-model.number="settings.actLeadMinutes" type="number" min="0" />
          <span class="unit">分钟（{{ humanMinutes(settings.actLeadMinutes) }}）</span>
        </div>
      </section>

      <!-- 新活动推送 -->
      <section class="card sec">
        <div class="sec-hd">
          <h2>新活动推送</h2>
          <label class="switch">
            <input v-model="newPush.on" type="checkbox" />
            <span class="slider" />
          </label>
        </div>
        <p class="sec-desc">
          筛选范围内出现「可报名」或「即将可报名」的新活动时推一条通知，带活动名称、级别、时间和学时。
          后台约每 {{ newPush.minutes }} 分钟拿一次最新列表跟上次对比，差异才推。
          深度睡眠（Doze）下系统会把间隔压到 9 分钟以上，这是系统限制；想更快只能靠前台服务常驻。
        </p>

        <div class="num-row">
          <span>检查间隔</span>
          <input v-model.number="newPush.minutes" type="number" min="5" step="5" />
          <span class="unit">分钟</span>
        </div>

        <button class="link-row" :disabled="checkingNew || !newPush.on" @click="doCheckNew">
          <span>{{ checkingNew ? '检查中…' : '立即检查一次' }}</span>
          <span class="arrow">{{ newPushMsg || '›' }}</span>
        </button>

        <button v-if="isNative" class="link-row" :disabled="testingPush || !newPush.on" @click="doTestPush">
          <span>{{ testingPush ? '发送中…' : '发送测试通知' }}</span>
          <span class="arrow">{{ testPushMsg || '›' }}</span>
        </button>

        <button
          v-if="isNative && chState.text"
          class="link-row"
          @click="openSystemNotificationSettings"
        >
          <span :class="{ 'ch-warn': chState.tone === 'warn' }">{{ chState.text }}</span>
          <span class="arrow">去设置 ›</span>
        </button>

        <div v-if="isNative" class="push-diag">
          <div class="pd-row">
            <span>上次检查</span>
            <b>{{ pushLastText }}</b>
          </div>
          <div class="pd-row">
            <span>上次结果</span>
            <b :class="{ 'pd-bad': pushLastIsBad }">{{ pushStatus?.lastMsg || '—' }}</b>
          </div>
          <div class="pd-row">
            <span>下次后台检查</span>
            <b>{{ pushNextText }}</b>
          </div>
          <div v-if="pushStatus?.needLogin" class="pd-warn">
            <span>后台登录已失效，推送已暂停</span>
            <button class="pd-btn" :disabled="repairingPush" @click="doRepairPush">
              {{ repairingPush ? '恢复中…' : '重新登录恢复' }}
            </button>
          </div>
          <div v-if="pushHistory.length" class="pd-hist">
            <div class="pd-hist-t">最近记录</div>
            <div v-for="(h, i) in pushHistory" :key="i" class="pd-hist-row">
              <span>{{ fmtWhen(h.at) }}</span>
              <span class="pd-hist-msg">{{ h.msg || (h.found ? `新 ${h.found} 个` : '无新增') }}</span>
            </div>
          </div>
        </div>

        <p class="sec-desc">
          两类都会盯：已经能报名的、以及报名还没开始但已发布的（会告诉你什么时候开抢）。
          第一次开启或改了筛选条件，只把当前活动记成已知，不会一下子推几十条；
          之后只在出现新面孔、或某个活动刚开放报名时才推。
        </p>
        <p class="sec-desc">
          想让它像聊天软件那样从顶部弹出，还需要在系统里把「新活动」这个通知类别设成
          「高」或打开「悬浮通知 / 横幅」。系统里改过的渠道，App 这边没法替你改回去，
          上面那行会如实告诉你当前是什么状态。
        </p>
      </section>

      <!-- 活动开放本地预提醒 -->
      <section class="card sec">
        <div class="sec-hd">
          <h2>活动开放本地预提醒</h2>
          <label class="switch">
            <input v-model="settings.preRemind" type="checkbox" @change="onPreRemindToggle" />
            <span class="slider" />
          </label>
        </div>
        <p class="sec-desc">
          正常同步到带明确「报名开始时间」的活动后，在预计开放报名前 5 分钟本地提醒一次（最多同时保留 20 条、7 天内）。
          这些提醒已经写入系统，即使之后二课登录过期、后台拉不到新列表也照样会响。
        </p>
        <p class="sec-desc">
          提醒文案会标明「按上次同步信息，预计开放」，不代表实时余位或临时取消；断线期间新发布的活动仍需重新同步后才能纳入。
        </p>
      </section>

      </template>

      <template v-if="activeGroup === 'account'">
      <!-- 共同报名：只有 dev 包保留 -->
      <section v-if="multiUser()" class="card sec">
        <CoEnrolPicker
          title="共同报名"
          desc="勾上的账号会在你点「报名」时和你同时提交；换活动想临时改，在活动详情页也能直接勾。扫码签到要不要带他们，见下面的「共同签到」。"
          empty-text="还没有别的账号。在首页点右上角头像 →「＋ 添加」，登录第二个账号后就能一起报名了。"
        />
      </section>

      <!-- 共同签到：只有 dev 包保留 -->
      <section v-if="multiUser()" class="card sec">
        <div class="sec-hd">
          <h2>共同签到</h2>
          <label class="switch">
            <input type="checkbox" :checked="coSign.all" :disabled="!otherCount" @change="toggleSignAll" />
            <span class="slider" />
          </label>
        </div>
        <p class="sec-desc">
          扫码一次，用自己的登录态替别的账号也各签一遍。
          <strong>打开</strong>：你当前用的账号 ＋ 这台手机上登录的<strong>其他全部账号</strong>；
          <strong>关闭</strong>：你当前用的账号 ＋ 共同报名里勾上的那几个。
          你正在用的这个账号，两种情况都会签。
        </p>
        <p v-if="otherCount" class="sec-note">{{ signNote }}</p>
        <p v-else class="sec-note">还没有别的账号，加上第二个账号后这里才有作用。</p>
      </section>

      <!-- 登录与密码 -->
      <section v-if="credSupported" class="card sec">
        <div class="sec-hd">
          <h2>记住学号密码</h2>
          <label class="switch">
            <input v-model="rememberCred" type="checkbox" @change="toggleRememberCred" />
            <span class="slider" />
          </label>
        </div>
        <p class="sec-desc">
          登录过一次后，把学工号和密码记在本机：下次在登录页点一下账号，
          认证页里的两个框会自动填好；会话过期时也会用它们自动重新登录。
          密码只存在应用私有目录，不进网页、不上传。
        </p>

        <div v-if="credItems.length" class="cred-list">
          <div v-for="c in credItems" :key="c.user" class="cred-row">
            <div class="cred-main">
              <span class="cred-user">{{ c.user }}</span>
              <span class="cred-sub">
                {{ credName(c) }}<template v-if="credWhen(c)"> · {{ credWhen(c) }}</template>
              </span>
            </div>
            <button class="cred-del" :disabled="credBusy" @click="removeOneCred(c)">删除</button>
          </div>
        </div>
        <p v-else class="sec-note">还没有保存过密码。手动登录一次后会自动记住。</p>

        <button
          class="link-row danger"
          :disabled="credBusy || !credItems.length"
          @click="clearCreds"
        >
          <span>全部清除</span>
          <span class="arrow">{{ credItems.length ? `${credItems.length} 个 ›` : '暂无' }}</span>
        </button>
      </section>

        <section v-if="multiUser()" class="card sec">
          <button class="link-row" @click="router.push('/accounts')">
            <span>账号管理</span>
            <span class="arrow">{{ accountState.accounts.length }} 个账号 ›</span>
          </button>
        </section>
      </template>

      <template v-if="activeGroup === 'look'">
      <!-- 模块贡献的设置分区：外观（主题模块）… -->
      <component v-for="sec in extraSections" :key="sec.id" :is="sec.view" />

      <!-- 模块/底栏栏目开关 -->
      <ModuleManager />

      <!-- 底栏顺序：用户自己的习惯优先 -->
      <section class="card sec">
        <div class="sec-hd">
          <h2>底栏顺序</h2>
        </div>
        <p class="sec-desc">底栏栏目可以换位置，改完立刻生效，只影响这台设备。</p>
        <div v-for="(k, i) in tabState.keys" :key="k" class="row">
          <div class="row-l">
            <span class="row-t">{{ tabMeta(k)?.label || k }}</span>
          </div>
          <span class="order-btns">
            <button class="btn btn-tonal btn-sm" :disabled="i === 0" @click="moveTab(i, -1)">上移</button>
            <button class="btn btn-tonal btn-sm" :disabled="i === tabState.keys.length - 1" @click="moveTab(i, 1)">下移</button>
          </span>
        </div>
        <button class="link-row" @click="resetTabs()">
          <span>恢复默认顺序</span>
          <span class="arrow">›</span>
        </button>
      </section>

      </template>

      <template v-if="activeGroup === 'data'">
      <section v-if="IS_DEV_EDITION" class="card sec">
        <div class="sec-hd">
          <h2>登录健康中心</h2>
        </div>
        <p class="sec-desc">仅 dev 版：查看二课登录 / 统一认证 / 后台检查 / 续期状态，并可手动探测与恢复登录。</p>
        <button class="link-row" @click="router.push('/session-health')">
          <span>打开登录健康中心</span>
          <span class="arrow">›</span>
        </button>
      </section>
      <section class="card sec">
        <button class="link-row" :disabled="checking" @click="doCheckUpdate">
          <span>检查更新</span>
          <span class="arrow">{{ checking ? '检查中…' : `v${APP_VERSION}` }}</span>
        </button>
        <button class="link-row danger" @click="doReset">
          <span>恢复默认设置</span>
          <span class="arrow">›</span>
        </button>
      </section>
      </template>

      <p class="about">
        徽程小助手 v{{ APP_VERSION }}<br />
        非官方客户端，数据来自安徽工程大学第二课堂系统<br />
        登录信息仅存储在本机
      </p>
    </div>
  </div>
</template>

<style scoped>
.me-card {
  padding: 12px 14px;
}
.me {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.me-l {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.me-l b {
  font-size: 15px;
}
.me-l span {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.order-btns {
  display: flex;
  gap: 6px;
  flex: none;
}

.settings {
  padding-bottom: 30px;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 12px) 14px 10px;
}

.back {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--md-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-1);
  color: var(--md-on-surface);
}

.hd h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 800;
}

.wrap {
  padding: 0 14px calc(var(--tabbar-h) + var(--safe-bottom) + 18px);
}

.sec {
  padding: 16px;
  margin-bottom: 12px;
}

.sec-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.sec-hd h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}

.sec-desc {
  margin: 4px 0 12px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

/* 说明里需要强调「打开 / 关闭」的区别，否则两个开关容易看混 */
.sec-desc strong {
  font-weight: 700;
  color: var(--md-on-surface-2);
}

/* 当前实际生效的人数，比说明文字再淡一档 */
.sec-note {
  margin: -8px 0 0;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

/* 折叠行：默认收起，减少一屏的信息量 */
.fold-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 0 5px;
  font-size: 12.5px;
  color: var(--md-on-surface-2);
  text-align: left;
}

.fold-text {
  flex: none;
  font-weight: 600;
}

.fold-val {
  flex: 1;
  min-width: 0;
  text-align: right;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fold-chev {
  flex: none;
  color: var(--md-on-surface-3);
  transition: transform var(--m-icon) var(--ease-spring);
}

.fold-chev.open {
  transform: rotate(180deg);
}

/* 真正的展开/收起双向动画：grid 0fr↔1fr 自适应内容高度，快速连点可打断反向 */
.fold-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--m-collapse) var(--ease-standard),
    opacity var(--m-icon) var(--ease-standard);
}
.fold-collapse.open {
  grid-template-rows: 1fr;
  opacity: 1;
}
.fold-body {
  min-height: 0;
  overflow: hidden;
  padding-top: 6px;
}
@media (prefers-reduced-motion: reduce) {
  .fold-collapse { transition: none; }
}

/* 学院标签较多时在内部滚动，不把页面撑长 */
.chips-scroll {
  max-height: 128px;
  overflow-y: auto;
  padding-right: 2px;
}

.field {
  margin-bottom: 14px;
}

.field label {
  display: block;
  font-size: 12.5px;
  color: var(--md-on-surface-2);
  margin-bottom: 7px;
  font-weight: 600;
}

.hint-inline {
  margin-left: 6px;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--md-on-surface-3);
}

.field input {
  width: 100%;
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  font-size: 13.5px;
  outline: none;
}

.field input:focus {
  border-color: var(--md-primary);
}

.select-wrap {
  position: relative;
}

.select-wrap select {
  width: 100%;
  height: 42px;
  padding: 0 34px 0 12px;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  font-size: 13.5px;
  color: var(--md-on-surface);
  outline: none;
  appearance: none;
  -webkit-appearance: none;
}

.select-wrap select:focus {
  border-color: var(--md-primary);
}

.select-wrap svg {
  position: absolute;
  right: 11px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--md-on-surface-3);
  pointer-events: none;
}

.hint {
  display: block;
  font-size: 11px;
  color: var(--md-on-surface-3);
  margin-top: 5px;
}

.chips {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.chip-opt {
  height: 34px;
  padding: 0 15px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  font-weight: 600;
  border: 1px solid transparent;
  transition:
    background-color var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard),
    border-color var(--m-icon) var(--ease-standard),
    transform var(--m-press) var(--ease-standard);
}
.chip-opt:active { transform: scale(0.96); }
@media (prefers-reduced-motion: reduce) { .chip-opt:active { transform: none; } }

.chip-opt.on {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: var(--md-primary);
}

/* 活动筛选：级别页签 / 班级输入 / 单位搜索 */
.lvl-tabs {
  margin-bottom: 8px;
}
.lvl-tabs.sub {
  margin-top: 4px;
}
.lvl-hint {
  margin: 0 0 12px;
  line-height: 1.6;
}
.org-scroll {
  margin-top: 8px;
}
.cls-add-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 8px;
}
.cls-add-row input {
  flex: 1;
  min-width: 0;
  height: 40px;
}
.cls-add-btn {
  flex: none;
  height: 40px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--md-primary);
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 13px;
  font-weight: 600;
}
.cls-add-btn:disabled {
  opacity: 0.45;
}
.filter-ops {
  margin-top: 6px;
  border-top: 1px solid var(--md-outline);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 0;
  border-bottom: 1px solid var(--md-outline);
}

/* 通知权限卡片 */
.perm {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 12px;
  margin-bottom: 6px;
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
}

.perm.denied {
  background: var(--md-error-container);
}

.perm.granted {
  background: var(--md-success-container);
}

.perm-l {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.perm-t {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 650;
}

.perm-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--md-surface-3);
  color: var(--md-on-surface-2);
}

.perm-badge.granted {
  background: var(--md-success);
  color: #fff;
}

.perm-badge.denied {
  background: var(--md-error);
  color: #fff;
}

.perm-d {
  font-size: 11px;
  color: var(--md-on-surface-3);
  line-height: 1.5;
}

/* 待触发提醒 */
.pending-box {
  margin: 4px 0 10px;
  padding: 11px 12px;
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
}

.pending-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 650;
  color: var(--md-on-surface-2);
  margin-bottom: 8px;
}

.mini {
  font-size: 11px;
  font-weight: 600;
  color: var(--md-primary);
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
}

.pending-empty {
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  margin: 0;
}

.pending-items {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pending-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.pi-t {
  flex: 1;
  min-width: 0;
  color: var(--md-on-surface-2);
}

.pi-time {
  flex: none;
  font-weight: 700;
  color: var(--md-primary);
  font-variant-numeric: tabular-nums;
}

.row-l {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.row-t {
  font-size: 13.5px;
  font-weight: 600;
}

.row-d {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.num-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 0;
  font-size: 13px;
  color: var(--md-on-surface-2);
}

.num-row input {
  width: 74px;
  height: 36px;
  text-align: center;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  font-weight: 700;
  outline: none;
}

.unit {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

/* 开关 */
.switch {
  position: relative;
  width: 46px;
  height: 27px;
  flex: none;
}

.switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.slider {
  position: absolute;
  inset: 0;
  background: var(--md-surface-3);
  border-radius: var(--radius-full);
  transition: background-color var(--m-icon) var(--ease-standard);
  cursor: pointer;
}

.slider::before {
  content: '';
  position: absolute;
  width: 21px;
  height: 21px;
  left: 3px;
  top: 3px;
  background: #fff;
  border-radius: 50%;
  transition: transform var(--m-icon) var(--ease-spring);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}

.switch input:checked + .slider {
  background: var(--md-primary);
}

.switch input:checked + .slider::before {
  transform: translateX(19px);
}

.dorm-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 6px 0 4px;
  font-size: 12.5px;
  color: var(--md-on-surface);
}
.dorm-time {
  font-size: 10.5px;
  color: var(--md-on-surface-3);
}
.dorm-warn {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.dorm-msg {
  margin: 6px 0 0;
  font-size: 11.5px;
  color: var(--md-error);
}
.danger {
  color: var(--md-error);
}
.link-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 0;
  font-size: 14px;
  border-bottom: 1px solid var(--md-outline);
}

.link-row:last-child {
  border-bottom: none;
}

.link-row.danger {
  color: var(--md-error);
}

/* 已保存的学号密码：一行一条，能单独删 */
.cred-list {
  margin: 2px 0 4px;
  border-top: 1px solid var(--md-outline);
}

.cred-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--md-outline);
}

.cred-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cred-user {
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.cred-sub {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.cred-del {
  flex: none;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-full);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--md-error);
  background: var(--md-error-container);
}

.cred-del:disabled {
  opacity: 0.5;
}

/* 渠道被系统降级时的提示：比普通说明更显眼，但不至于像报错 */
.ch-warn {
  color: var(--md-error);
}

.arrow {
  color: var(--md-on-surface-3);
}

.about {
  text-align: center;
  font-size: 11px;
  line-height: 1.7;
  color: var(--md-on-surface-3);
  margin: 18px 0 0;
}

/* ===== 方向 A 瑞士日程：设置首层分组索引 + 纸面行 ===== */
.settings {
  background: var(--md-surface-1);
}
.settings .hd {
  padding: calc(var(--safe-top) + 14px) 20px 12px;
  border-bottom: 1.5px solid var(--md-on-surface);
}
.settings .hd h1 {
  font-size: 19px;
  font-weight: 700;
}
.settings .wrap {
  padding: 0 20px calc(28px + var(--safe-bottom));
}
.set-groups {
  margin: 4px 0 12px;
}
.set-group {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 0;
  border: 0;
  border-bottom: 1px solid var(--md-outline);
  background: transparent;
  text-align: left;
}
.sg-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.sg-main b {
  font-size: 15.5px;
  font-weight: 650;
  color: var(--md-on-surface);
}
.sg-main span {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 300px;
}
.sg-arrow {
  flex: none;
  font-size: 20px;
  line-height: 1;
  color: var(--md-on-surface-3);
}
.set-note {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.settings .card.sec {
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  padding: 14px 0;
  margin: 0;
  border-bottom: 1px solid var(--md-outline);
}
.settings .sec-hd h2 {
  font-size: 15px;
  font-weight: 700;
}
.settings .sec-desc {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.settings .about {
  margin-top: 22px;
  text-align: center;
  font-size: 11px;
  line-height: 1.8;
  color: var(--md-on-surface-3);
}

/* 新活动推送诊断信息 */
.push-diag {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--md-surface-1);
  font-size: 12px;
  line-height: 1.5;
  color: var(--md-on-surface-2);
}
.pd-row {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 2px 0;
}
.pd-row span {
  flex: none;
  color: var(--md-on-surface-3);
}
.pd-row b {
  font-weight: 600;
  text-align: right;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.pd-row b.pd-bad {
  color: var(--md-warning);
}
.pd-warn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-weight: 600;
}
.pd-btn {
  flex: none;
  padding: 5px 10px;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--md-error);
  color: var(--md-on-error);
  font-size: 11.5px;
  font-weight: 700;
}
.pd-hist {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--md-outline);
}
.pd-hist-t {
  margin-bottom: 4px;
  color: var(--md-on-surface-3);
  font-size: 11px;
}
.pd-hist-row {
  display: flex;
  gap: 8px;
  padding: 1px 0;
  font-variant-numeric: tabular-nums;
}
.pd-hist-row > span:first-child {
  flex: none;
  color: var(--md-on-surface-3);
}
.pd-hist-msg {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>
