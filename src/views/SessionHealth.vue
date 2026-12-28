<script setup lang="ts">
/**
 * 登录健康中心（仅 dev 版可见）。
 *
 * 把「二课登录状态 / 统一认证状态 / 后台活动检查 / 官方后台续期」四件事分开显示，
 * 并提供只读探测与手动恢复入口；日志只记时间、状态与说明，不保存 Cookie 或票据。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { Capacitor } from '@capacitor/core'
import { IS_DEV_EDITION } from '@/edition'
import { currentAccount } from '@/store/account'
import { readCastgc } from '@/core/auth/tickets'
import {
  pushState,
  probePushSession,
  repairPushSession,
  type PushStatus,
  type ProbeResult
} from '@/newPush'

const router = useRouter()
const isNative = Capacitor.isNativePlatform()
const st = ref<PushStatus | null>(null)
const loading = ref(true)
const castgc = ref<'' | 'ok' | 'none'>('')
const probing = ref(false)
const repairing = ref(false)
const probe = ref<ProbeResult | null>(null)
const msg = ref('')
const showLogs = ref(true)

const LABELS: Record<string, string> = {
  OK: '正常',
  RENEWED: '已续期并恢复',
  RETRY_LATER: '暂时失败（稍后重试）',
  FORBIDDEN: '当前账号无访问权限',
  NEED_LOGIN: '需要重新登录',
  WRONG_ACCOUNT: '续期后账号不一致，已暂停',
  SIGNED_OUT: '未登录 / 推送未开启',
  IN_PROGRESS: '已有检查正在进行',
  DISCARDED: '账号已切换，旧结果已丢弃'
}

function labelOf(s?: string): string {
  if (!s) return '未知'
  return LABELS[s] || s
}

function toneOf(s?: string): 'ok' | 'warn' | 'bad' | '' {
  if (!s) return ''
  if (s === 'OK' || s === 'RENEWED') return 'ok'
  if (s === 'NEED_LOGIN' || s === 'WRONG_ACCOUNT') return 'bad'
  if (s === 'RETRY_LATER' || s === 'FORBIDDEN' || s === 'DISCARDED') return 'warn'
  return ''
}

function fmtWhen(ts: number): string {
  if (!ts) return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  return `${sameDay ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function refresh() {
  loading.value = true
  try {
    st.value = await pushState()
    const live = isNative ? await readCastgc().catch(() => '') : ''
    castgc.value = isNative ? (live ? 'ok' : 'none') : ''
  } finally {
    loading.value = false
  }
}

const loginState = computed(() => {
  if (!isNative) return { tone: '' as const, text: '仅 App 内可用' }
  if (probe.value) {
    return {
      tone: toneOf(probe.value.status),
      text: `${labelOf(probe.value.status)}${probe.value.msg ? ` · ${probe.value.msg}` : ''}`
    }
  }
  const s = st.value
  if (!s) return { tone: '' as const, text: '读取中…' }
  if (s.needLogin) return { tone: 'bad' as const, text: '需要重新登录（提醒已暂停）' }
  if (!s.on) return { tone: '' as const, text: '新活动推送未开启' }
  if (!s.lastStatus) return { tone: '' as const, text: '尚未检查' }
  return { tone: toneOf(s.lastStatus), text: labelOf(s.lastStatus) }
})

const castgcState = computed(() => {
  if (!isNative) return { tone: '' as const, text: '仅 App 内可用' }
  if (castgc.value === '') return { tone: '' as const, text: '读取中…' }
  if (castgc.value === 'ok') return { tone: 'ok' as const, text: '正常（认证中心有登录票据）' }
  return { tone: 'warn' as const, text: '未发现统一认证票据，需要重新登录一次' }
})

const checkState = computed(() => {
  const s = st.value
  if (!s) return { tone: '' as const, text: '读取中…' }
  if (!s.on) return { tone: '' as const, text: '未开启新活动推送' }
  if (s.needLogin) return { tone: 'bad' as const, text: '已暂停（等待重新登录）' }
  if (!s.lastAt) return { tone: '' as const, text: '尚未运行' }
  return {
    tone: toneOf(s.lastStatus),
    text: `${labelOf(s.lastStatus)} · 连续失败 ${s.failCount} 次`
  }
})

const renewState = computed(() => {
  const s = st.value
  if (s?.lastRenewMsg) return { tone: 'warn' as const, text: s.lastRenewMsg }
  return { tone: '' as const, text: '未接入（学校 CAS 未提供官方后台续期接口）' }
})

const history = computed(() => st.value?.history || [])

async function doProbe() {
  if (probing.value) return
  probing.value = true
  msg.value = ''
  try {
    const r = await probePushSession()
    probe.value = r
    msg.value = r ? `探测结果：${labelOf(r.status)}${r.msg ? ' · ' + r.msg : ''}` : '仅 App 内可用'
  } finally {
    probing.value = false
    await refresh()
  }
}

async function doRepair() {
  if (repairing.value) return
  repairing.value = true
  msg.value = ''
  try {
    const r = await repairPushSession(true)
    msg.value = r.msg
    probe.value = null
  } finally {
    repairing.value = false
    await refresh()
  }
}

onMounted(() => {
  if (IS_DEV_EDITION) void refresh()
})
</script>

<template>
  <div class="page-plain health">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>登录健康中心</h1>
      <span class="dev">dev</span>
    </header>

    <div v-if="!IS_DEV_EDITION" class="empty">登录健康中心仅在 dev 版本提供</div>
    <template v-else>
      <section class="card sec">
        <div class="sec-hd"><h2>状态</h2></div>
        <div class="row">
          <span class="k">二课登录状态</span>
          <span class="v" :class="loginState.tone"><i class="dot" />{{ loginState.text }}</span>
        </div>
        <div class="row">
          <span class="k">统一认证状态</span>
          <span class="v" :class="castgcState.tone"><i class="dot" />{{ castgcState.text }}</span>
        </div>
        <div class="row">
          <span class="k">后台活动检查</span>
          <span class="v" :class="checkState.tone"><i class="dot" />{{ checkState.text }}</span>
        </div>
        <div class="row">
          <span class="k">官方后台续期</span>
          <span class="v" :class="renewState.tone"><i class="dot" />{{ renewState.text }}</span>
        </div>
        <p v-if="currentAccount?.name" class="sub">当前账号：{{ currentAccount.name }}</p>
      </section>

      <section class="card sec">
        <div class="sec-hd"><h2>时间与计数</h2></div>
        <div class="kv"><span>上次成功检查</span><b>{{ fmtWhen(st?.lastSuccessAt || 0) }}</b></div>
        <div class="kv"><span>上次检查</span><b>{{ fmtWhen(st?.lastAt || 0) }}</b></div>
        <div class="kv"><span>上次检查结果</span><b>{{ st?.lastMsg || '—' }}</b></div>
        <div class="kv"><span>上次续期尝试</span><b>{{ fmtWhen(st?.lastRenewAt || 0) }}</b></div>
        <div class="kv"><span>上次续期结果</span><b>{{ st?.lastRenewMsg || '—' }}</b></div>
        <div class="kv"><span>连续失败次数</span><b>{{ st?.failCount ?? 0 }} 次</b></div>
        <div class="kv"><span>下次计划检查</span><b>{{ fmtWhen(st?.nextAt || 0) }}</b></div>
        <div class="kv"><span>上次登录探测</span><b>{{ fmtWhen(st?.lastProbeAt || 0) }}{{ st?.lastProbeStatus ? ` · ${labelOf(st.lastProbeStatus)}` : '' }}</b></div>
      </section>

      <div class="acts">
        <button class="btn btn-tonal" :disabled="probing || !isNative" @click="doProbe">
          {{ probing ? '检查中…' : '检查登录状态' }}
        </button>
        <button class="btn" :disabled="repairing || !isNative" @click="doRepair">
          {{ repairing ? '恢复中…' : '重新登录恢复' }}
        </button>
      </div>
      <p v-if="msg" class="msg" role="status">{{ msg }}</p>

      <section class="card sec">
        <button class="logs-hd" @click="showLogs = !showLogs">
          <h2>运行记录</h2>
          <span class="cnt">{{ history.length }} 条</span>
          <svg class="chev" :class="{ open: showLogs }" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div v-show="showLogs">
          <p v-if="loading" class="sub">读取中…</p>
          <p v-else-if="!history.length" class="sub">还没有检查记录。</p>
          <div v-for="(h, i) in history" :key="i" class="log-row">
            <span class="t">{{ fmtWhen(h.at) }}</span>
            <span class="s" :class="toneOf(h.status)">{{ labelOf(h.status) }}</span>
            <span class="m">{{ h.msg || (h.found ? `新 ${h.found} 个` : '无新增') }}</span>
          </div>
        </div>
      </section>

      <p class="note">
        日志只保存时间、状态和说明，不保存 Cookie、密码或票据。当前学校使用 CAS 网页登录，
        未提供官方后台续期接口；登录明确失效后后台会暂停并提示一次，由你确认后重新登录恢复。
      </p>
    </template>
  </div>
</template>

<style scoped>
.health {
  padding: calc(var(--safe-top) + 12px) 14px 36px;
}
.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 12px;
}
.back {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--md-surface);
  color: var(--md-on-surface);
  display: grid;
  place-items: center;
  box-shadow: var(--shadow-1);
}
.hd h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 750;
  flex: 1;
  min-width: 0;
}
.dev {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}
.card {
  background: var(--md-surface);
  border-radius: var(--radius-lg);
  padding: 16px;
  box-shadow: var(--shadow-1);
  margin-bottom: 12px;
}
.sec-hd h2,
.logs-hd h2 {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 700;
}
.row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  border-top: 1px solid var(--md-outline);
  font-size: 13px;
}
.row:first-of-type {
  border-top: 0;
}
.k {
  flex: none;
  color: var(--md-on-surface-2);
}
.v {
  display: inline-flex;
  align-items: flex-start;
  gap: 6px;
  text-align: right;
  min-width: 0;
  overflow-wrap: anywhere;
  font-weight: 600;
  color: var(--md-on-surface-2);
}
.dot {
  flex: none;
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--md-on-surface-3);
}
.v.ok { color: var(--md-success); }
.v.ok .dot { background: var(--md-success); }
.v.warn { color: var(--md-warning); }
.v.warn .dot { background: var(--md-warning); }
.v.bad { color: var(--md-error); }
.v.bad .dot { background: var(--md-error); }
.kv {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 5px 0;
  font-size: 12.5px;
  line-height: 1.5;
}
.kv span {
  flex: none;
  color: var(--md-on-surface-3);
}
.kv b {
  font-weight: 600;
  text-align: right;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.sub {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-3);
}
.acts {
  display: flex;
  gap: 10px;
  margin: 12px 0 8px;
}
.acts .btn {
  flex: 1;
  min-width: 0;
}
.msg {
  margin: 6px 0 12px;
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.logs-hd {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
}
.logs-hd h2 {
  margin: 0;
  flex: 1;
}
.cnt {
  font-size: 12px;
  color: var(--md-on-surface-3);
}
.chev {
  color: var(--md-on-surface-3);
  transition: transform 0.18s var(--ease-standard);
}
.chev.open {
  transform: rotate(180deg);
}
.log-row {
  display: grid;
  grid-template-columns: auto auto 1fr;
  gap: 8px;
  align-items: start;
  padding: 7px 0;
  border-top: 1px solid var(--md-outline);
  font-size: 12px;
  line-height: 1.45;
}
.log-row .t {
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.log-row .s {
  font-weight: 600;
  color: var(--md-on-surface-2);
  white-space: nowrap;
}
.log-row .s.ok { color: var(--md-success); }
.log-row .s.warn { color: var(--md-warning); }
.log-row .s.bad { color: var(--md-error); }
.log-row .m {
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.note {
  margin: 8px 4px 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
</style>
