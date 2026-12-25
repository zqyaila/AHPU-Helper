<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getUserDetail, getMem, getGradeList, getMyPendingEval } from '@/api'
import { currentAccount } from '@/store/account'
import { allReminders } from '@/store/reminder'
import { settings } from '@/store/settings'
import { showConfirm } from '@/core/ui/dialog'
import { checkUpdate } from '@/updatePrompt'

import pkg from '../../package.json'

const router = useRouter()
const APP_VERSION = pkg.version
const info = ref<any>(null)
const mem = ref<any>(null)
const grades = ref<any[]>([])
const pendingNum = ref(0)
const remindCount = computed(() => allReminders().length)
const totalXs = computed(() => {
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
const totalCount = computed(() => mem.value?.hdnum ?? grades.value.length)
const recentActs = computed<any[]>(() => mem.value?.hdrc || [])

const acc = computed(() => currentAccount.value)
const avatar = computed(() => info.value?.avatar || acc.value?.avatar || '')
const name = computed(() => info.value?.xm || acc.value?.name || '同学')
const xh = computed(() => info.value?.xh || acc.value?.xh || '')
/** 学号默认脱敏，只露前 2 后 2 */
const maskedXh = computed(() => (xh.value.length > 5 ? xh.value.slice(0, 2) + '****' + xh.value.slice(-2) : xh.value))
const major = computed(() => info.value?.zy || '')
const grade = computed(() => info.value?.nj || '')

onMounted(async () => {
  try {
    info.value = await getUserDetail()
  } catch {
    /* 忽略 */
  }
  try {
    mem.value = await getMem()
  } catch {
    /* 忽略 */
  }
  try {
    grades.value = await getGradeList(0)
  } catch {
    /* 忽略 */
  }
  try {
    pendingNum.value = (await getMyPendingEval(0)).length
  } catch {
    /* 忽略 */
  }
})

function go(p: string) {
  router.push(p)
}

/** 手动检查更新：结果提示与更新弹窗沿用设置页那一套 */
const checkingUpd = ref(false)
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
  localStorage.removeItem('erke.current.v1')
  location.reload()
}
</script>

<template>
  <div class="page mine">
    <header class="hd">
      <h1>我的</h1>
      <button class="icon-btn" @click="go('/settings')">
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>
      </button>
    </header>

    <div class="profile card">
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
          <span class="st-v">{{ totalCount }}</span>
          <span class="st-k">活动</span>
        </button>
        <button class="st" @click="go('/my?tab=grade')">
          <span class="st-v">{{ totalXs }}</span>
          <span class="st-k">学时</span>
        </button>
        <button class="st" @click="go('/my?tab=pj')">
          <span class="st-v" :class="{ warn: pendingNum > 0 }">{{ pendingNum }}</span>
          <span class="st-k">待评价</span>
        </button>
      </div>
    </div>

    <section class="card board">
      <div class="board-hd">
        <h3>最近参与</h3>
        <button class="sub link" @click="go('/my')">全部 ›</button>
      </div>
      <div v-if="!recentActs.length" class="board-empty">
        暂无参与记录，去报名活动吧
      </div>
      <div v-else class="recent">
        <div v-for="(a, i) in recentActs.slice(0, 3)" :key="i" class="rc-row">
          <span class="rc-dot" :class="String(a.SPZT) === '1' ? 'ok' : 'wait'" />
          <div class="rc-body">
            <span class="rc-name clamp-2">{{ a.NAME }}</span>
            <span class="rc-meta">{{ a.LOCATION }} · {{ a.HDXS }} 学时</span>
          </div>
          <span class="rc-st" :class="String(a.SPZT) === '1' ? 'ok' : 'wait'">
            {{ String(a.SPZT) === '1' ? '已通过' : '审核中' }}
          </span>
        </div>
      </div>
    </section>

    <div class="menu card">
      <button class="mi" @click="go('/orgs')">
        <span class="mi-ic">01</span>
        <span class="mi-t">我的组织</span>
        <span class="mi-x">班级 · 部门</span>
        <span class="arrow">›</span>
      </button>
      <button class="mi" @click="go('/settings')">
        <span class="mi-ic">02</span>
        <span class="mi-t">设置与筛选</span>
        <span class="mi-x">{{ settings.filterEnabled ? '筛选已启用' : '未启用' }}</span>
        <span class="arrow">›</span>
      </button>
      <button class="mi" :disabled="checkingUpd" @click="doCheckUpdate">
        <span class="mi-ic">03</span>
        <span class="mi-t">检查更新</span>
        <span class="mi-x">{{ checkingUpd ? '检查中…' : `当前 v${APP_VERSION}` }}</span>
        <span class="arrow">›</span>
      </button>
      <button class="mi" @click="go('/feedback')">
        <span class="mi-ic">04</span>
        <span class="mi-t">问题反馈</span>
        <span class="mi-x">bug / 建议</span>
        <span class="arrow">›</span>
      </button>
    </div>

    <button class="logout" @click="logout">退出当前账号</button>
    <p class="ver">二课助手 v{{ APP_VERSION }} · 数据来自学校系统，仅供个人查询</p>
  </div>
</template>

<style scoped>
.mine {
  /* 同日历：底栏 fixed，底部内边距自己留，别让最后一项被压在底栏下面 */
  padding: calc(var(--safe-top) + 14px) 14px calc(var(--tabbar-h) + var(--safe-bottom) + 20px);
}

.hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.hd h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 800;
}

.icon-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  background: var(--md-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--md-on-surface-2);
  box-shadow: var(--shadow-1);
}

.profile {
  padding: 16px;
  margin-bottom: 12px;
}

.pf-top {
  display: flex;
  align-items: center;
  gap: 12px;
}

.ava {
  width: 54px;
  height: 54px;
  border-radius: 18px;
  overflow: hidden;
  flex: none;
  background: linear-gradient(135deg, var(--md-primary), var(--md-tertiary));
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 20px;
  font-weight: 800;
}

.ava img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.pf-info {
  flex: 1;
  min-width: 0;
}

.pf-info h2 {
  margin: 0 0 2px;
  font-size: 17px;
  font-weight: 750;
}

.pf-info p {
  margin: 0 0 4px;
  font-size: 12px;
  color: var(--md-on-surface-3);
}

.tags {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.switch {
  padding: 5px 12px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 600;
}

.pf-stats {
  display: flex;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--md-outline);
}

.st {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px 0;
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  transition: transform 0.12s, background 0.15s;
}

.st:active {
  transform: scale(0.95);
  background: var(--md-surface-2);
}

.st-v {
  font-size: 18px;
  font-weight: 800;
  color: var(--md-primary);
}

.st-k {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.board {
  padding: 16px;
  margin-bottom: 12px;
}

.board-hd {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 12px;
}

.board-hd h3 {
  margin: 0;
  font-size: 14.5px;
  font-weight: 700;
}

.sub {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.board-empty {
  font-size: 12.5px;
  color: var(--md-on-surface-3);
  padding: 6px 0;
}

.bars {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bar-l {
  width: 16px;
  font-size: 13px;
  font-weight: 800;
  flex: none;
}

.bar-track {
  flex: 1;
  height: 8px;
  background: var(--md-surface-2);
  border-radius: var(--radius-full);
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: var(--radius-full);
  transition: width 0.4s ease;
}

.bar-v {
  font-size: 11px;
  color: var(--md-on-surface-3);
  flex: none;
  min-width: 88px;
  text-align: right;
}

.menu {
  overflow: hidden;
  margin-bottom: 16px;
}

.mi {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--md-outline);
  text-align: left;
}

.mi:last-child {
  border-bottom: none;
}

.mi-ic {
  font-size: 16px;
}

.mi-t {
  font-size: 14px;
  font-weight: 600;
}

.mi-x {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.arrow {
  color: var(--md-on-surface-3);
  font-size: 16px;
}

.logout {
  width: 100%;
  height: 46px;
  border-radius: var(--radius-full);
  background: var(--md-surface);
  color: var(--md-error);
  font-size: 14px;
  font-weight: 600;
  box-shadow: var(--shadow-1);
}

.ver {
  text-align: center;
  font-size: 11px;
  color: var(--md-on-surface-3);
  margin: 14px 0 0;
}
.st-v.warn {
  color: var(--md-warning);
}

.sub.link {
  color: var(--md-primary);
  font-weight: 600;
}

.recent {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rc-row {
  display: flex;
  align-items: center;
  gap: 9px;
}

.rc-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--md-on-surface-3);
}

.rc-dot.ok {
  background: var(--md-success);
}

.rc-dot.wait {
  background: var(--md-warning);
}

.rc-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rc-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
}

.rc-meta {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.rc-st {
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  flex: none;
}

.rc-st.ok {
  background: var(--md-success-container);
  color: var(--md-success);
}

.rc-st.wait {
  background: var(--md-warning-container);
  color: var(--md-warning);
}

/* ===== 方向 A 瑞士日程覆盖 ===== */
.mine {
  padding: calc(var(--safe-top) + 18px) 20px calc(var(--tabbar-h) + var(--safe-bottom) + 24px);
  background: var(--md-surface-1);
}
.mine .hd {
  margin-bottom: 8px;
}
.mine .hd h1 {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.4px;
}
.mine .icon-btn {
  width: 34px;
  height: 34px;
  background: transparent;
  box-shadow: none;
  color: var(--md-on-surface-2);
}
.mine .profile {
  padding: 12px 0 14px;
  margin-bottom: 0;
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  border-bottom: 1px solid var(--md-outline);
}
.mine .ava {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--md-surface-2);
  border: 1px solid var(--md-outline);
  color: var(--md-on-surface);
  font-size: 16px;
  font-weight: 700;
}
.mine .pf-info h2 {
  font-size: 18px;
  font-weight: 700;
}
.mine .switch {
  border-radius: 4px;
  background: transparent;
  border: 1px solid var(--md-outline);
  color: var(--md-on-surface-2);
}
.mine .pf-stats {
  margin-top: 12px;
  padding-top: 12px;
}
.mine .st-v {
  font-size: 22px;
  font-weight: 700;
  color: var(--md-on-surface);
  font-variant-numeric: tabular-nums;
}
.mine .st-v.warn {
  color: var(--md-primary);
}
.mine .board,
.mine .menu {
  padding: 14px 0;
  margin-bottom: 0;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--md-outline);
  border-radius: 0;
  box-shadow: none;
}
.mine .board-hd h3 {
  font-size: 15px;
  font-weight: 700;
}
.mine .mi-ic {
  width: 24px;
  height: 22px;
  border: 1px solid var(--md-outline);
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.mine .mi {
  padding: 12px 0;
}
.mine .logout {
  margin-top: 18px;
  height: 44px;
  border-radius: 8px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-error);
  font-size: 13.5px;
  font-weight: 600;
}
.mine .ver {
  margin-top: 14px;
}
</style>
