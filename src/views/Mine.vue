<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useResource } from '@/core/useResource'
import Glyph from '@/components/Glyph.vue'
import { useRouter } from 'vue-router'
import { getUserDetail, getMem, getGradeList, getMyPendingEval } from '@/api'
import { currentAccount, currentUid } from '@/store/account'
import { allFavorites } from '@/store/favorite'
import { cancelNativeSchedule } from '@/autoEnrol'
import { settings } from '@/store/settings'
import { showConfirm } from '@/core/ui/dialog'
import { checkUpdate, updatePrompt } from '@/updatePrompt'

import pkg from '../../package.json'
import { clearAllCampus } from '@/store/campus'
import { cancelAllPreReminders } from '@/core/preReminder'

const router = useRouter()
const APP_VERSION = pkg.version
const profile = useResource<Record<string, string> | null>(null)
const summary = useResource<{ hdnum?: number; hdrc?: Record<string,string>[] } | null>(null)
const credit = useResource<Record<string, string>[] | null>(null)
const pending = useResource<number | null>(null)
const info = profile.data
const mem = summary.data
const grades = credit.data
const pendingNum = pending.data
const sources = [profile, summary, credit, pending]
const failed = computed(() => sources.some(s => s.error.value))

function load(retry = false) {
  if (!retry || profile.error.value) profile.load(() => getUserDetail(), !retry)
  if (!retry || summary.error.value) summary.load(() => getMem(), !retry)
  if (!retry || credit.error.value) credit.load(() => getGradeList(0), !retry)
  if (!retry || pending.error.value) pending.load(async () => (await getMyPendingEval(0)).length, !retry)
}
watch(currentUid, () => load(), { immediate: true })
const totalXs = computed(() => {
  if (!grades.value) return null
  // 按 id 去重，避免重复记录让学时虚高
  const seen = new Set<string>()
  let sum = 0
  for (const g of grades.value) {
    const key = g.id || `${g.hdmc}|${g.xnxq}|${g.xs}|${g.fzxs}`
    if (seen.has(key)) continue
    seen.add(key)
    sum += (Number(g.xs) || 0) + (Number(g.fzxs) || 0)
  }
  return Number(sum.toFixed(2))
})
const totalCount = computed(() => mem.value?.hdnum)
const recentActs = computed(() => mem.value?.hdrc || [])

const acc = computed(() => currentAccount.value)
const avatar = computed(() => info.value?.avatar || acc.value?.avatar || '')
const name = computed(() => info.value?.xm || acc.value?.name || '同学')
const xh = computed(() => String(info.value?.xh || acc.value?.xh || ''))
/** 学号默认脱敏，只露前 2 后 2 */
const maskedXh = computed(() => (xh.value.length > 5 ? xh.value.slice(0, 2) + '****' + xh.value.slice(-2) : xh.value))
const major = computed(() => info.value?.zy || '')
const grade = computed(() => info.value?.nj || '')

function go(p: string) {
  router.push(p)
}

/** 手动检查更新：结果提示与更新弹窗沿用设置页那一套 */
const checkingUpd = ref(false)
/** 检查更新入口的副标题：反映后台下载/已下载/已中断状态，点一下都能回到更新弹窗 */
const updText = computed(() => {
  if (checkingUpd.value) return '检查中…'
  const p = updatePrompt
  if (p.phase === 'downloading') return p.total > 0 ? `正在下载 ${p.progress}%` : '正在连接更新…'
  if (p.phase === 'paused') return p.progress > 0 ? `已中断 ${p.progress}% · 点击继续` : '下载已中断 · 点击继续'
  if (p.phase === 'done') return '已下载 · 点击安装'
  if (p.phase === 'error') return '下载失败 · 点击重试'
  return `当前 v${APP_VERSION}`
})
async function doCheckUpdate() {
  if (checkingUpd.value) return
  checkingUpd.value = true
  try {
    await checkUpdate(true)
  } finally {
    checkingUpd.value = false
  }
}

async function logout() {
  const ok = await showConfirm({
    title: '退出登录',
    message: '退出后需要重新登录，确定吗？',
    danger: true,
    okText: '退出'
  })
  if (!ok) return
  const acc = currentAccount.value
  // 账号本身留着（收藏、设置都不动），只把登录态和它排着的后台报名停掉
  if (acc) {
    for (const f of allFavorites(acc.id)) cancelNativeSchedule(f.acid, acc.id)
  }
  // 清掉所有账号的教务/请假凭据与课表、宿舍定位等缓存，避免退出后仍留在本机
  clearAllCampus()
  void cancelAllPreReminders()
  localStorage.removeItem('erke.current.v1')
  location.reload()
}
</script>

<template>
  <div class="page mine campus-page">
    <header class="hd campus-head">
      <h1>我的</h1>
      <button class="icon-btn" aria-label="设置" @click="go('/settings')">
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>
      </button>
    </header>

    <div class="profile card" :key="currentUid">
      <div class="pf-top">
        <div class="ava">
          <img v-if="avatar" :src="avatar" alt="" />
          <span v-else>{{ name.slice(-1) }}</span>
        </div>
        <div class="pf-info">
          <h2>{{ name }}</h2>
          <p v-if="xh">{{ maskedXh }}</p>
          <div class="tags">
            <span v-if="grade" class="chip">{{ grade }} 级</span>
            <span v-if="major" class="chip">{{ major }}</span>
          </div>
        </div>
      </div>

      <div class="pf-stats">
        <button class="st" @click="go('/my?tab=mine')">
          <span class="st-v" :key="'c' + (totalCount ?? 'x')">{{ totalCount ?? '—' }}</span>
          <span class="st-k">活动</span>
        </button>
        <button class="st" @click="go('/my?tab=grade')">
          <span class="st-v" :key="'x' + (totalXs ?? 'x')">{{ totalXs ?? '—' }}</span>
          <span class="st-k">学时</span>
        </button>
        <button class="st" @click="go('/my?tab=pj')">
          <span class="st-v" :class="{ warn: pendingNum > 0 }" :key="'p' + (pendingNum ?? 'x')">{{ pendingNum ?? '—' }}</span>
          <span class="st-k">待评价</span>
        </button>
      </div>
    </div>

    <div v-if="failed" class="problem" role="status">部分资料加载失败 <button @click="load(true)">重新加载</button></div>
    <section class="card board">
      <div class="board-hd">
        <h3>最近参与</h3>
        <button class="sub link" @click="go('/my?tab=mine')">全部 ›</button>
      </div>
      <div v-if="!recentActs.length" class="board-empty">
        {{ summary.loading.value ? '正在加载…' : summary.error.value ? '暂时无法读取活动' : '暂无参与记录' }}
      </div>
      <div v-else class="recent">
        <div v-for="(a, i) in recentActs.slice(0, 3)" :key="a.ACID || i" class="rc-row">
          <span class="rc-dot" :class="String(a.SPZT) === '1' ? 'ok' : 'wait'" />
          <div class="rc-body">
            <span class="rc-name clamp-2">{{ a.NAME }}</span>
            <span class="rc-meta">{{ a.LOCATION || '地点待定' }} · {{ a.HDXS ?? '—' }} 学时</span>
          </div>
          <span class="rc-st" :class="String(a.SPZT) === '1' ? 'ok' : 'wait'">
            {{ String(a.SPZT) === '1' ? '已通过' : String(a.SPZT) === '2' ? '未通过' : '审核中' }}
          </span>
        </div>
      </div>
    </section>

    <div class="menu card">
      <button class="mi" @click="go('/orgs')">
        <span class="mi-ic"><Glyph name="group" /></span>
        <span class="mi-t">我的组织</span>
        <span class="mi-x">班级 · 部门</span>
        <Glyph name="arrow" :size="15" />
      </button>
      <button class="mi" @click="go('/settings')">
        <span class="mi-ic"><Glyph name="tune" /></span>
        <span class="mi-t">设置与筛选</span>
        <span class="mi-x">{{ settings.filterEnabled ? '筛选已启用' : '未启用' }}</span>
        <Glyph name="arrow" :size="15" />
      </button>
      <button class="mi" :disabled="checkingUpd" @click="doCheckUpdate">
        <span class="mi-ic"><Glyph name="refresh" /></span>
        <span class="mi-t">检查更新</span>
        <span class="mi-x">{{ updText }}</span>
        <Glyph name="arrow" :size="15" />
      </button>
      <button class="mi" @click="go('/feedback')">
        <span class="mi-ic"><Glyph name="chat" /></span>
        <span class="mi-t">问题反馈</span>
        <span class="mi-x">意见与建议</span>
        <Glyph name="arrow" :size="15" />
      </button>
    </div>

    <button class="logout" @click="logout">退出当前账号</button>
    <p class="ver">徽程小助手 v{{ APP_VERSION }} · 数据来自学校系统，仅供个人查询</p>
  </div>
</template>

<style scoped>
.card {padding:16px;margin-bottom:15px}
.profile {background:linear-gradient(120deg,var(--md-primary-container),var(--md-surface));padding:20px 18px 14px;animation:pf-in var(--m-list) var(--ease-natural) both}
.st-v {animation:num-in var(--m-release) var(--ease-natural) both}
.mi {transition:background var(--m-icon) var(--ease-standard),transform var(--m-press) var(--ease-standard)}
.mi:active {background:var(--md-surface-2);transform:scale(.985)}
@keyframes pf-in {from {opacity:0;transform:translateY(6px)} to {opacity:1;transform:none}}
@keyframes num-in {from {opacity:.35;transform:translateY(2px)} to {opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce) {
  .profile,.st-v {animation:none}
  .mi:active {transform:none}
}
.pf-top,.board-hd,.mi,.rc-row,.problem {display:flex;align-items:center;gap:12px}
.ava {flex:none;width:60px;height:60px;border-radius:50%;display:grid;place-items:center;font-size:24px;font-weight:600;overflow:hidden;color:var(--md-on-primary);background:var(--md-primary)}
.ava img {width:100%;height:100%;object-fit:cover}
.pf-info,.rc-body {min-width:0;overflow-wrap:anywhere}
h2,h3,p {margin:0}
h2 {font-size:20px}
h3 {font-size:17px}
.pf-info p,.mi-x,.rc-meta,.st-k,.ver,.board-empty {font-size:12px;color:var(--md-on-surface-2)}
.tags {display:flex;gap:5px;flex-wrap:wrap;margin-top:6px}
.tags .chip {background:var(--md-surface);height:auto;white-space:normal;padding:3px 8px}
.pf-stats {display:grid;grid-template-columns:repeat(3,1fr);margin-top:17px}
.st {display:grid;gap:3px}
.st + .st {border-left:1px solid var(--md-outline)}
.st-v {font-size:24px;font-weight:700;font-variant-numeric:tabular-nums}
.warn,.problem {color:var(--md-accent)}
.board-hd,.problem {justify-content:space-between}
.link,.problem button {color:var(--md-primary);min-height:36px}
.problem {font-size:13px;margin-bottom:10px}
.board-empty {padding:14px 0}
.rc-row {padding:12px 0}
.rc-row:last-child {padding-bottom:2px}
.rc-dot {width:7px;height:7px;border-radius:50%;flex:none;background:currentColor}
.ok {color:var(--md-success)}
.wait {color:var(--md-warning)}
.rc-body {flex:1;display:grid;gap:3px}
.rc-name {font-size:14px;font-weight:600}
.rc-st {font-size:12px}
.menu {padding-block:3px}
.mi {width:100%;min-height:58px;padding:0;color:var(--md-on-surface-3)}
.mi + .mi,.rc-row + .rc-row {border-top:1px solid var(--md-outline)}
.mi-ic {color:var(--md-primary);display:flex}
.mi-t {font-weight:600;font-size:14px;margin-right:auto;color:var(--md-on-surface)}
.logout {width:100%;min-height:46px;background:var(--md-surface);border-radius:var(--radius-lg);color:var(--md-error);font-size:14px}
.ver {text-align:center;margin:14px 0;font-size:11px}
</style>
