<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { showConfirm } from '@/core/ui/dialog'
import { getDetail, enrol, cancelEnrol, getPersonQdJl, parseTime, fmtTime, relativeFromNow, activityPhase, signContentExpireAt } from '@/api'
import type { ActivityDetail } from '@/api/types'
import { seatNumber } from '@/features/activities/list'
import { settings, humanMinutes } from '@/store/settings'
import { currentAccount, currentUid } from '@/store/account'
import { consumeCover, clearCover, playCoverMorph, rememberReturnCover } from '@/core/motion/sharedCover'
import { saveReminder, getReminder } from '@/store/reminder'
import { getSignCode, removeSignCode } from '@/store/signcode'
import type { SignCode } from '@/store/signcode'
import { recordMyActivity, wuyuOf } from '@/store/myActivity'
import { scheduleReminderDetailed, cancelReminder } from '@/notify'
import {
  isFavorite,
  toggleFavorite,
  refreshSnapshot,
  favoriteSaveFailed,
  clearFavoriteSaveError
} from '@/store/favorite'
import { activePartners, coEnrolActivity, summarizeCoResults } from '@/store/coEnrol'
import CoEnrolPicker from '@/components/CoEnrolPicker.vue'
import BottomSheet from '@/components/BottomSheet.vue'
import { renderQr } from '@/qr'
import { multiUser } from '@/env'
import { Capacitor, registerPlugin } from '@capacitor/core'

/** 系统闹钟兜底：国产 ROM 常拦截 AlarmManager，系统时钟最可靠 */
const SystemAlarm = registerPlugin<any>('SystemAlarm')

const route = useRoute()
const router = useRouter()
const acid = String(route.params.acid)

const detail = ref<ActivityDetail | null>(null)
const loading = ref(true)
const errorMsg = ref('')
const enrolling = ref(false)
const toast = ref('')
const showMembers = ref(false)
/** 收藏图标只在真实结果落定后播放一次轻弹（不早于实际状态） */
const favPop = ref(false)
let favPopTimer: ReturnType<typeof setTimeout> | null = null
function popFavIcon() {
  favPop.value = false
  requestAnimationFrame(() => {
    favPop.value = true
  })
  if (favPopTimer) clearTimeout(favPopTimer)
  favPopTimer = setTimeout(() => {
    favPop.value = false
    favPopTimer = null
  }, 260)
}
const showRemind = ref(false)
const remindEnrol = ref(settings.enrolLeadMinutes)
const remindAct = ref(settings.actLeadMinutes)
const remindOn = ref(false)

const ac = computed<any>(() => detail.value?.ac || {})

/* 封面共享元素转场：条件不满足时自动退回普通转场，不影响详情打开 */
const coverEl = ref<HTMLImageElement | null>(null)
let coverCancel: (() => void) | null = null
function tryCoverMorph() {
  const el = coverEl.value
  if (!el || !el.complete || !el.naturalWidth || coverCancel) return
  const origin = consumeCover(acid, String(currentUid.value || ''))
  if (!origin) return
  coverCancel = playCoverMorph(origin, el)
  if (!coverCancel) return
}
watch(
  () => ac.value?.HB,
  async (hb) => {
    if (!hb) return
    await nextTick()
    if (coverEl.value?.complete) tryCoverMorph()
  },
  { flush: 'post' }
)
onBeforeUnmount(() => {
  if (favPopTimer) clearTimeout(favPopTimer)
  // 返回列表时记录封面当前位置，列表卡片加载后从该位置收回；条件不满足时列表自然显示
  coverCancel?.()
  coverCancel = null
  clearCover()
  rememberReturnCover(acid, String(currentUid.value || ''), coverEl.value, coverEl.value?.parentElement || null)
})

const myMember = computed(() => {
  const xh = currentAccount.value?.xh
  if (!xh || !detail.value?.member) return null
  return detail.value.member.find((m) => m.XH === xh) || null
})

/**
 * 是否已报名。优先看名单，其次看服务端 canEnroll 文案
 * （老账号可能没存学号，仅靠名单会漏判，届时看不到取消入口）
 */
const seemsEnrolled = computed(() => {
  if (myMember.value) return true
  const t = String(detail.value?.canEnroll || '')
  return /通过|已报名|已参加/.test(t)
})

/** 按钮文案：优先用名单状态，其次用服务端 canEnroll */
const buttonText = computed(() => {
  const d = detail.value
  if (!d) return '加载中'
  const m = myMember.value
  if (m) {
    if (m.SPZTM === '0') return '报名审核中'
    if (m.SPZTM === '1') return '已报名'
    if (m.SPZTM === '2') return '报名被拒'
  }
  return d.canEnroll || '报名参加'
})

const canEnrolNow = computed(() => {
  const d = detail.value
  if (!d) return false
  if (myMember.value) return false
  if (d.ac?.ACSTATUS && d.ac.ACSTATUS > 5) return false
  const txt = buttonText.value
  return txt === '报名参加' || txt === ''
})

const phase = computed(() => activityPhase(ac.value as any))

const enrolCountdown = computed(() => {
  const s = parseTime(ac.value.ENROLSTARTDATETIME)
  const e = parseTime(ac.value.ENROLENDDATETIME)
  const now = Date.now()
  if (s && now < s.getTime()) return { label: '距报名开始', value: relativeFromNow(s) }
  if (e && now < e.getTime()) return { label: '距报名截止', value: relativeFromNow(e) }
  return null
})

const actCountdown = computed(() => {
  const s = parseTime(ac.value.STARTDATETIME)
  const now = Date.now()
  if (s && now < s.getTime()) return { label: '距活动开始', value: relativeFromNow(s) }
  return null
})

const quotaText = computed(() => {
  const used = seatNumber(ac.value.BMCOUNT)
  const limit = seatNumber(ac.value.RS)
  if (limit != null && limit > 0) {
    return used != null ? `已报 ${used} / ${limit}` : `限 ${limit} 人`
  }
  if (limit === 0) return used != null ? `不限名额 · 已报 ${used} 人` : '不限名额'
  if (used != null) return `已报 ${used} 人`
  return '名额待确认'
})

/**
 * 学时是**梯度**，不是累加。
 * 接口 credit 数组里每条对应一个档位（如一等奖/二等奖/参与，或按参与时长分档），
 * 之前把各档相加会得到离谱的数字（例：10+8+6+4=28，实际应展示 4~10）。
 *
 * 档位名称接口不返回（4 条的 dj 字段完全相同），只能从活动正文里提取奖项词，
 * 按学时从高到低对应，并标注"推断"，避免误导。
 */
const PRIZE_RE = /(特等奖|一等奖|二等奖|三等奖|优秀奖|参与奖|鼓励奖|入围奖|优胜奖|参与)/g

const creditTiers = computed(() => {
  const list = detail.value?.credit || []
  const tiers = list.map((c: any) => ({
    base: Number(c.score) || 0,
    dev: Number(c.fzxs) || 0
  }))
  // 高奖项对应高学时，按总量降序
  tiers.sort((a, b) => b.base + b.dev - (a.base + a.dev))

  const body = String(ac.value.BODY || '')
  const prizes: string[] = []
  const seen = new Set<string>()
  PRIZE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = PRIZE_RE.exec(body))) {
    const w = m[1]
    if (!seen.has(w)) {
      seen.add(w)
      prizes.push(w)
    }
  }

  // 奖项词数量与档位数接近时才采用，否则容易把"某某获三等奖"误当成档位
  const usable = prizes.length > 0 && Math.abs(prizes.length - tiers.length) <= 1

  return tiers.map((t, i) => ({
    ...t,
    label: usable && prizes[i] ? prizes[i] : tiers.length > 1 ? `第 ${i + 1} 档` : '',
    guessed: usable && !!prizes[i]
  }))
})

function fmtTierValues(vals: number[]): string {
  const v = Array.from(new Set(vals.filter((x) => x > 0))).sort((a, b) => a - b)
  if (!v.length) return '0'
  if (v.length === 1) return String(v[0])
  if (v.length <= 5) return v.join(' / ')
  return `${v[0]} ~ ${v[v.length - 1]}`
}

const creditText = computed(() => {
  const tiers = creditTiers.value

  if (!tiers.length) {
    const h = Number(ac.value.HDXS || 0)
    return h ? `${h} 学时` : '—'
  }

  const bases = tiers.map((t) => t.base)
  const devs = tiers.map((t) => t.dev)
  const hasBase = bases.some((v) => v > 0)
  const hasDev = devs.some((v) => v > 0)

  if (!hasBase && !hasDev) return '—'

  const parts: string[] = []
  if (hasBase) parts.push(`基础 ${fmtTierValues(bases)}`)
  if (hasDev) parts.push(`发展 ${fmtTierValues(devs)}`)
  const multi = tiers.length > 1 ? `（${tiers.length} 档）` : ''

  return parts.join(' · ') + multi
})

const tierGuessed = computed(() => creditTiers.value.some((t) => t.guessed))

/* ---------- 签到记录 ---------- */
const qdCount = ref(0)
const myQd = ref<any[]>([])

async function loadQd() {
  try {
    const r = await getPersonQdJl(acid)
    qdCount.value = r.count
    const xh = currentAccount.value?.xh || ''
    const nm = currentAccount.value?.name || ''
    // 明细里优先按学号认人，没有学号时退回姓名
    myQd.value = r.list.filter((d: any) => (xh && d.CYR === xh) || (!xh && nm && d.CYXM === nm))
  } catch {
    /* 无签到记录或接口不可用，忽略 */
  }
}

/* ---------- 已扫过的签到码 ---------- */
const code = ref<SignCode | null>(null)
const showQr = ref(false)
const qrUrl = ref('')
const qrErr = ref('')

const codeExpire = computed(() => (code.value ? signContentExpireAt(code.value.content) : null))
const codeExpired = computed(() => {
  const e = codeExpire.value
  return !!e && e.getTime() < Date.now()
})

const codeExpireText = computed(() => {
  const e = codeExpire.value
  if (!e) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(e.getMonth() + 1)}-${p(e.getDate())} ${p(e.getHours())}:${p(e.getMinutes())}`
})

async function openQr() {
  if (!code.value) return
  showQr.value = true
  if (qrUrl.value) return
  qrErr.value = ''
  try {
    // 优先原样编码扫到的原始文本。学校的签到码多为完整 URL（带 content 与 acid），
    // 只编码 content token 的话，别人用微信扫只会看到一串数字、不会跳签到页
    const payload = code.value.raw || code.value.content
    qrUrl.value = await renderQr(payload, 720)
  } catch (e: any) {
    qrErr.value = e?.message || '生成二维码失败'
  }
}

function dropCode() {
  removeSignCode(acid)
  code.value = null
  qrUrl.value = ''
  showQr.value = false
  showToast('已清除本地签到码')
}

/* ---------- 收藏 ---------- */
const fav = ref(false)

function toggleFav() {
  const payload = { ...ac.value, acid }
  const on = toggleFavorite(payload, false)
  if (favoriteSaveFailed()) {
    // 落盘失败（配额满）：内存里的状态也回滚，别显示成已收藏
    clearFavoriteSaveError()
    fav.value = isFavorite(acid)
    showToast('本地空间不足，收藏没保存')
    return
  }
  fav.value = on
  fav.value = on
  popFavIcon()
  showToast(on ? '已收藏' : '已取消收藏')
}

async function load() {
  loading.value = true
  errorMsg.value = ''
  try {
    detail.value = await getDetail(acid)
    // 已收藏的话用最新数据刷新快照：主办方改过报名时间，闹钟也要跟着改
    if (isFavorite(acid)) {
      refreshSnapshot({ ...ac.value, acid })
    }
    fav.value = isFavorite(acid)
    // 若我已在该活动名单中，记录到本地"我的活动"，供学时看板统计
    if (myMember.value) {
      recordMyActivity({
        acid,
        name: ac.value.NAME || '',
        xs: Number(ac.value.HDXS || 0),
        hd: wuyuOf(ac.value.EKY, ac.value.HDLX),
        start: ac.value.STARTDATETIME || '',
        status: myMember.value.SPZT || ''
      })
    }
    const r = getReminder(acid)
    remindOn.value = !!r
    if (r) {
      remindEnrol.value = r.enrolLead
      remindAct.value = r.actLead
    }

    // 签到记录（失败不影响主流程）
    loadQd()
    code.value = getSignCode(acid)
  } catch (e: any) {
    errorMsg.value = e?.message || '加载失败'
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: route.fullPath } }).catch(() => {})
    }
  } finally {
    loading.value = false
  }
}

let toastTimer: any = 0
function showToast(s: string, ms = 2200) {
  toast.value = s
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value = ''), ms)
}

async function doEnrol() {
  if (enrolling.value) return
  enrolling.value = true
  // 点下去那一刻就定下带谁：中途切账号、改勾选都不影响这一次
  const partners = activePartners.value.slice()
  const uids = partners.map((p) => p.uid)

  try {
    // 关键：所有账号同时发，不排队。
    // 谁先报上无所谓，晚发的那个只会更晚拿到名额。
    const [selfRes, others] = await Promise.all([
      // 自己失败时抛出 SessionExpiredError 之类，这里先接住，别让整体 rejected
      enrol(acid).then(
        (r) => ({ ok: true as const, r }),
        (e) => ({ ok: false as const, e })
      ),
      uids.length ? coEnrolActivity(acid, uids) : Promise.resolve([])
    ])

    // 自己成功了就要刷新页面状态；别人成功不影响本页显示，刷新也无害
    await load()

    const selfMsg = selfRes.ok
      ? selfRes.r.ok
        ? selfRes.r.status === '报名成功'
          ? '报名成功'
          : selfRes.r.status
        : selfRes.r.status
      : (selfRes as any).e?.message || '报名失败，请稍后重试'

    const selfOk = selfRes.ok && selfRes.r.ok
    const othersOk = others.filter((o) => o.ok).length

    if (!uids.length) {
      showToast(selfMsg)
      return
    }

    // 自己没报上但别人报上了，也要说清楚，不然用户以为全失败了
    if (!selfOk) {
      showToast(
        othersOk
          ? `${selfMsg}；不过${summarizeCoResults(others)}`
          : `${selfMsg}；${summarizeCoResults(others)}`,
        4400
      )
      return
    }

    showToast(`${selfMsg} · ${summarizeCoResults(others)}`, 4200)
  } finally {
    enrolling.value = false
  }
}

async function confirmEnrol() {
  if (!canEnrolNow.value) return
  const n = activePartners.value.length
  const extra = n
    ? `\n会和另 ${n} 个账号（${activePartners.value.map((a) => a.name || '未命名').join('、')}）同时提交。`
    : ''
  const ok = await showConfirm({
    title: '确认报名',
    message: `报名「${ac.value.NAME}」？${extra}`,
    icon: 'question',
    okText: '报名'
  })
  if (ok) await doEnrol()
}

/* ---------- 取消报名 ---------- */
const cancelling = ref(false)

async function doCancel() {
  if (cancelling.value) return
  cancelling.value = true
  try {
    const r = await cancelEnrol(acid)
    if (r.ok) {
      showToast('已取消报名')
      await load()
    } else {
      showToast(r.msg)
    }
  } catch (e: any) {
    showToast(e?.message || '取消失败，请稍后重试')
  } finally {
    cancelling.value = false
  }
}

async function confirmCancel() {
  if (cancelling.value) return
  const ok = await showConfirm({
    title: '取消报名',
    message: `取消「${ac.value.NAME}」的报名？\n取消后名额会释放，需要时需重新报名。`,
    icon: 'warning',
    danger: true,
    okText: '取消报名',
    cancelText: '再想想'
  })
  if (ok) await doCancel()
}

async function saveRemind() {
  const payload = {
    acid,
    name: ac.value.NAME,
    enrolStart: ac.value.ENROLSTARTDATETIME,
    actStart: ac.value.STARTDATETIME,
    enrolLead: remindEnrol.value,
    actLead: remindAct.value,
    enrolOn: settings.notifyEnrolStart,
    actOn: settings.notifyActStart
  }
  saveReminder(acid, payload)
  remindOn.value = true
  showRemind.value = false
  const out = await scheduleReminderDetailed({ ...payload, createdAt: Date.now() })

  if (!out.native) {
    showToast('提醒仅在 App 内生效')
  } else if (!out.granted) {
    showToast('未开启通知权限，请到「设置 → 通知提醒」授权')
  } else if (out.scheduled.length) {
    const first = out.scheduled[0].at
    const p = (n: number) => String(n).padStart(2, '0')
    const when = `${p(first.getMonth() + 1)}-${p(first.getDate())} ${p(first.getHours())}:${p(first.getMinutes())}`
    showToast(`已排期 ${out.scheduled.length} 个提醒，最近一次 ${when}`)
  } else {
    showToast('提醒时间已过，无法设置')
  }
}

async function removeRemind() {
  saveReminder(acid, null)
  await cancelReminder(acid)
  remindOn.value = false
  showRemind.value = false
  showToast('已取消提醒')
}

/** 把"活动开始前 N 分钟"写进系统时钟，避开 ROM 对 AlarmManager 的拦截 */
async function addSystemAlarm() {
  if (!Capacitor.isNativePlatform()) {
    showToast('系统闹钟仅在 App 内可用')
    return
  }
  const t = parseTime(ac.value.STARTDATETIME)
  if (!t) {
    showToast('活动时间未知，无法设置')
    return
  }
  const at = t.getTime() - (Number(remindAct.value) || 0) * 60000
  if (at <= Date.now()) {
    showToast('该时间已过，请调整提前量')
    return
  }
  try {
    await SystemAlarm.setAlarm({
      at,
      title: `二课：${ac.value.NAME || '活动'}`,
      skipUi: false
    })
    showToast('已打开时钟，请确认保存')
  } catch (e: any) {
    showToast(e?.message || '打开系统时钟失败')
  }
}

onMounted(load)
</script>

<template>
  <div class="page-plain detail">
    <div class="topbar">
      <button class="circle-btn" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <button class="circle-btn" :class="{ on: remindOn }" @click="showRemind = true">
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 4 1.5 5.5 1.5 5.5H5s1.5-1.5 1.5-5.5Z"/><path d="M10 18.5a2 2 0 0 0 4 0"/></svg>
      </button>
      <button class="circle-btn" :class="{ on: fav, pop: favPop }" aria-label="收藏" @click="toggleFav">
        <svg viewBox="0 0 24 24" width="19" height="19" :fill="fav ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3.8 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.6 9.9l5.8-.8L12 3.8Z"/></svg>
      </button>
    </div>

    <div v-if="loading" class="loading-wrap">
      <div class="skeleton hero-sk" />
      <div class="skeleton t1" />
      <div class="skeleton t2" />
    </div>

    <div v-else-if="errorMsg" class="empty">
      <span class="emoji">😕</span>
      <p>{{ errorMsg }}</p>
      <button class="btn btn-tonal btn-sm" @click="load">重试</button>
    </div>

    <template v-else-if="detail">
      <div class="content">
        <h1>{{ ac.NAME }}</h1>
        <div class="org-line">
          <span>{{ ac.ZZMC }}</span>
          <span class="dot">·</span>
          <span>{{ ac.KCMC || ac.HDBQ }}</span>
        </div>

        <div class="cd-row" v-if="enrolCountdown || actCountdown">
          <div class="cd" v-if="enrolCountdown">
            <span class="cd-l">{{ enrolCountdown.label }}</span>
            <span class="cd-v">{{ enrolCountdown.value }}</span>
          </div>
          <div class="cd" v-if="actCountdown">
            <span class="cd-l">{{ actCountdown.label }}</span>
            <span class="cd-v alt">{{ actCountdown.value }}</span>
          </div>
        </div>

        <div class="grid">
          <div class="cell">
            <span class="k">报名时间</span>
            <span class="v">{{ fmtTime(ac.ENROLSTARTDATETIME) }} — {{ fmtTime(ac.ENROLENDDATETIME) }}</span>
          </div>
          <div class="cell">
            <span class="k">活动时间</span>
            <span class="v">{{ fmtTime(ac.STARTDATETIME) }} — {{ fmtTime(ac.ENDDATETIME) }}</span>
          </div>
          <div class="cell">
            <span class="k">地点</span>
            <span class="v">{{ ac.LOCATION || '—' }}</span>
          </div>
          <div class="cell">
            <span class="k">学时</span>
            <span class="v">{{ creditText }}</span>
          </div>
          <div class="cell">
            <span class="k">已报名</span>
            <span class="v">{{ quotaText }}</span>
          </div>
          <div class="cell">
            <span class="k">面向对象</span>
            <span class="v">{{ ac.MXDX || '—' }}</span>
          </div>
        </div>

        <div class="target-box" v-if="detail.target && detail.target.length">
          <span class="k">报名范围</span>
          <div class="target-list">
            <span class="chip" v-for="(t, i) in detail.target" :key="i">{{ t || '不限' }}</span>
          </div>
        </div>

        <div v-if="code" class="code-card">
          <span class="code-ico">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="3.5" width="6" height="6" rx="1"/><rect x="14.5" y="3.5" width="6" height="6" rx="1"/><rect x="3.5" y="14.5" width="6" height="6" rx="1"/><path d="M14.5 14.5h2.5v2.5h-2.5zM18.5 18.5H21M14.5 20.5v-1M20.5 14.5v1.5"/></svg>
          </span>
          <div class="code-main">
            <strong>签到二维码</strong>
            <span v-if="codeExpired">已过期 · {{ codeExpireText }}</span>
            <span v-else-if="codeExpireText">有效期至 {{ codeExpireText }}</span>
            <span v-else>已保存本次扫到的码</span>
          </div>
          <button class="code-btn" @click="openQr">查看</button>
        </div>

        <div v-if="qdCount > 0" class="qd-bar">
          <span class="qd-ico">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>
          </span>
          <div class="qd-main">
            <strong>已签到 {{ qdCount }} 次</strong>
            <span v-if="myQd.length">我的记录：{{ myQd.map((d) => d.CYSJ).join('、') }}</span>
            <span v-else>可在活动签到记录中查看明细</span>
          </div>
        </div>

        <div class="hero compact">
          <img v-if="ac.HB" ref="coverEl" :src="ac.HB" alt="" @load="tryCoverMorph" />
          <div v-else class="hero-ph">{{ (ac.NAME || '活')[0] }}</div>
          <div class="hero-mask" />
          <div class="hero-tags">
            <span class="tag" v-if="ac.HDLX">{{ ac.HDLX }}</span>
            <span class="tag ghost" v-if="ac.HDJB">{{ ac.HDJB }}</span>
            <span class="tag ghost" v-if="phase">{{ phase.label }}</span>
          </div>
        </div>

        <section class="block" v-if="creditTiers.length > 1">
          <h2>学时档位</h2>
          <div class="tier-list">
            <div v-for="(t, i) in creditTiers" :key="i" class="tier-row">
              <span class="tier-no">{{ t.label }}</span>
              <span class="tier-val">
                <span v-if="t.base" class="tv base">基础 {{ t.base }}</span>
                <span v-if="t.dev" class="tv dev">发展 {{ t.dev }}</span>
                <span v-if="!t.base && !t.dev" class="tv">0</span>
              </span>
            </div>
          </div>
          <p class="tier-tip">
            <template v-if="tierGuessed">档位名称据活动简介推断，仅供参考；</template>实际认定哪一档，由主办方按奖项 / 参与时长确定。
          </p>
        </section>

        <section class="block" v-if="ac.BODY">
          <h2>活动介绍</h2>
          <p class="body-text">{{ ac.BODY }}</p>
        </section>

        <section class="block" v-if="!seemsEnrolled">
          <CoEnrolPicker v-if="multiUser()" title="共同报名" />
        </section>

        <section class="block" v-if="detail.member && detail.member.length">
          <button class="fold" @click="showMembers = !showMembers">
            <h2>报名名单 · {{ detail.member.length }} 人</h2>
            <svg :class="{ rot: showMembers }" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div class="members-collapse" :class="{ open: showMembers }" :inert="!showMembers || undefined">
            <div class="members-clip">
              <div class="members">
                <div class="mrow" v-for="m in detail.member.slice(0, 100)" :key="m.XH">
                  <span class="mname">{{ m.BMR }}</span>
                  <span class="mst" :data-status="m.SPZTM">{{ m.SPZT }}</span>
                </div>
                <p v-if="detail.member.length > 100" class="more-tip">仅显示前 100 条</p>
              </div>
            </div>
          </div>
        </section>

        <div class="bottom-space" />
      </div>

      <Teleport to="body">
        <div class="actionbar">
          <div class="ab-info">
            <span class="ab-k">{{ seemsEnrolled ? '我的状态' : '报名' }}</span>
            <span class="ab-v">{{ seemsEnrolled ? buttonText : quotaText }}</span>
            <span v-if="!seemsEnrolled && activePartners.length" class="ab-co">
              同报 {{ activePartners.length }} 人
            </span>
          </div>

          <button
            v-if="seemsEnrolled"
            class="btn ab-btn cancel-btn"
            :disabled="cancelling"
            @click="confirmCancel"
          >
            {{ cancelling ? '取消中…' : '取消报名' }}
          </button>

          <button
            v-else
            class="btn ab-btn"
            :class="{ disabled: !canEnrolNow }"
            :disabled="enrolling || !canEnrolNow"
            @click="confirmEnrol"
          >
            {{ enrolling ? '提交中…' : buttonText }}
          </button>
        </div>
      </Teleport>
    </template>

    <!-- 提醒设置面板 -->
    <BottomSheet :open="showRemind" label="提醒设置" @close="showRemind = false">
        <div class="sheet-hd">
          <h3>提醒设置</h3>
          <button class="sheet-x" @click="showRemind = false">✕</button>
        </div>

        <div class="remind-item" v-if="settings.notifyEnrolStart">
          <label>报名开始前</label>
          <div class="rm-input">
            <input v-model.number="remindEnrol" type="number" min="0" />
            <span>分钟</span>
          </div>
        </div>

        <div class="remind-item" v-if="settings.notifyActStart">
          <label>活动开始前</label>
          <div class="rm-input">
            <input v-model.number="remindAct" type="number" min="0" />
            <span>分钟</span>
          </div>
        </div>

        <p class="rm-tip">
          当前设置：报名前 {{ humanMinutes(remindEnrol) }}、活动前 {{ humanMinutes(remindAct) }}
        </p>

        <button class="alarm-link" @click="addSystemAlarm">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5"/><path d="M5 4.5 3 6.5M19 4.5l2 2"/></svg>
          同时设一个系统闹钟（更可靠）
        </button>

        <div class="sheet-btns">
          <button class="btn btn-ghost" @click="removeRemind">取消提醒</button>
          <button class="btn" @click="saveRemind">保存</button>
        </div>
    </BottomSheet>

    <!-- 签到二维码 -->
    <BottomSheet :open="showQr" label="签到二维码" @close="showQr = false">
        <div class="sheet-hd">
          <h3>签到二维码</h3>
          <button class="sheet-x" @click="showQr = false">✕</button>
        </div>

        <div class="qr-wrap">
          <p v-if="qrErr" class="qr-tip">{{ qrErr }}</p>
          <template v-else-if="qrUrl">
            <img :src="qrUrl" class="qr-img" alt="签到二维码" />
            <p class="qr-tip" :class="{ bad: codeExpired }">
              {{ codeExpired ? `此码已于 ${codeExpireText} 过期` : `有效期至 ${codeExpireText}` }}
            </p>
            <p v-if="code?.raw" class="qr-sub">与你扫到的那张码完全一致，微信、系统相机也能扫</p>
            <p v-else class="qr-sub">这条是旧版只存的内容串，重新扫一次可生成完整码</p>
          </template>
          <p v-else class="qr-tip">生成中…</p>
        </div>

        <div class="sheet-btns">
          <button class="btn btn-ghost" @click="dropCode">清除记录</button>
          <button class="btn" @click="showQr = false">关闭</button>
        </div>
    </BottomSheet>

    <Teleport to="body">
      <transition name="fade">
        <div v-if="toast" class="toast">{{ toast }}</div>
      </transition>
    </Teleport>
  </div>
</template>

<style scoped>
.detail {
  position: relative;
  padding-bottom: 0;
}

.topbar {
  position: absolute;
  top: calc(var(--safe-top) + 10px);
  left: 0;
  right: 0;
  padding: 0 14px;
  display: flex;
  justify-content: space-between;
  z-index: 10;
}

.circle-btn {
  width: 38px;
  height: 38px;
  border-radius: var(--radius-full);
  background: rgba(255, 255, 255, 0.9);
  color: var(--md-on-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-1);
  transition:
    transform var(--m-press) var(--ease-standard),
    background var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard);
}
.circle-btn:active { transform: scale(0.92); }
.circle-btn.pop svg { animation: fav-pop 240ms var(--ease-spring); }
@keyframes fav-pop {
  0% { transform: scale(0.82); }
  55% { transform: scale(1.16); }
  100% { transform: scale(1); }
}
.members-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--m-collapse) var(--ease-standard),
    opacity var(--m-icon) var(--ease-standard);
}
.members-collapse.open { grid-template-rows: 1fr; opacity: 1; }
.members-clip { min-height: 0; overflow: hidden; }
@media (prefers-reduced-motion: reduce) {
  .circle-btn:active { transform: none; }
  .circle-btn.pop svg { animation: none; }
  .members-collapse { transition: none; }
}

.circle-btn.on {
  background: var(--md-primary);
  color: #fff;
}

.hero {
  position: relative;
  height: 248px;
  background: var(--md-surface-2);
  overflow: hidden;
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
}

.hero img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.hero-ph {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 68px;
  font-weight: 800;
  color: var(--md-on-surface-3);
  background: linear-gradient(135deg, var(--md-primary-container), var(--md-surface-2));
}

.hero-mask {
  position: absolute;
  inset: 0;
  background: linear-gradient(to bottom, rgba(15, 23, 42, 0.25) 0%, transparent 40%, rgba(15, 23, 42, 0.5) 100%);
  pointer-events: none;
}

.hero-tags {
  position: absolute;
  left: 14px;
  bottom: 14px;
  display: flex;
  gap: 6px;
}

.tag {
  padding: 3px 10px;
  border-radius: var(--radius-full);
  font-size: 11.5px;
  font-weight: 700;
  background: var(--md-primary);
  color: #fff;
}

.tag.ghost {
  background: rgba(255, 255, 255, 0.9);
  color: var(--md-on-surface);
}

.content {
  padding: 16px 14px 0;
}

.content h1 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 800;
  line-height: 1.35;
}

.org-line {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  color: var(--md-on-surface-2);
  margin-bottom: 14px;
}

.dot {
  opacity: 0.5;
}

.cd-row {
  display: flex;
  gap: 10px;
  margin-bottom: 14px;
}

.cd {
  flex: 1;
  background: var(--md-primary-container);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cd-l {
  font-size: 11px;
  color: var(--md-on-primary-container);
  opacity: 0.85;
}

.cd-v {
  font-size: 15px;
  font-weight: 800;
  color: var(--md-on-primary-container);
}

.cd-v.alt {
  color: var(--md-on-primary-container);
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--md-outline);
  border-radius: var(--radius-md);
  overflow: hidden;
  margin-bottom: 12px;
}

.cell {
  background: var(--md-surface);
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cell .k {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.cell .v {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--md-on-surface);
  line-height: 1.4;
}

.target-box {
  background: var(--md-surface);
  border-radius: var(--radius-md);
  padding: 12px;
  margin-bottom: 12px;
}

.target-box .k {
  font-size: 11px;
  color: var(--md-on-surface-3);
  display: block;
  margin-bottom: 6px;
}

.target-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* 学时档位 */
.tier-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tier-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  border-radius: var(--radius-xs);
  background: var(--md-surface-1);
}

.tier-no {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.tier-val {
  display: flex;
  gap: 8px;
}

.tv {
  font-size: 12.5px;
  font-weight: 700;
}

.tv.base {
  color: var(--md-success);
}

.tv.dev {
  color: var(--md-tertiary);
}

.tier-tip {
  margin: 9px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}

/* 签到状态 */
.qd-bar {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin: 10px 0 4px;
  padding: 11px 12px;
  border-radius: var(--radius-sm);
  background: var(--md-success-container);
}

.qd-ico {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--md-success);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
}

.qd-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.qd-main strong {
  font-size: 13px;
  font-weight: 700;
  color: var(--md-success);
}

.qd-main span {
  font-size: 11px;
  line-height: 1.5;
  color: var(--md-on-surface-2);
}

/* 已扫过的签到码 */
.code-card {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 10px 0 4px;
  padding: 11px 12px;
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
}

.code-ico {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  display: flex;
  align-items: center;
  justify-content: center;
}

.code-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.code-main strong {
  font-size: 13px;
  font-weight: 700;
}

.code-main span {
  font-size: 11px;
  line-height: 1.5;
  color: var(--md-on-surface-3);
}

.code-btn {
  flex: none;
  padding: 6px 14px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}

.qr-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 6px 0 14px;
}

/* 白底是必须的：二维码在深色背景下对比度不足，扫码器读不出。
   内边距也算静区的一部分，不能小于 12px */
.qr-img {
  width: 240px;
  height: 240px;
  max-width: 72vw;
  max-height: 72vw;
  padding: 12px;
  border-radius: 12px;
  background: #fff;
}

.qr-tip {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  text-align: center;
}

.qr-tip.bad {
  color: var(--md-error);
}

.qr-sub {
  margin: -2px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  text-align: center;
  opacity: 0.85;
}

.block {
  background: var(--md-surface);
  border-radius: var(--radius-md);
  padding: 14px;
  margin-bottom: 12px;
}

.block h2 {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 700;
}

.body-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--md-on-surface-2);
  white-space: pre-wrap;
}

.fold {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0;
}

.fold h2 {
  margin: 0;
}

.fold svg {
  color: var(--md-on-surface-3);
  transition: transform var(--m-icon) var(--ease-spring);
}

.fold svg.rot {
  transform: rotate(180deg);
}

.members {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 280px;
  overflow-y: auto;
}

.mrow {
  display: flex;
  justify-content: space-between;
  font-size: 12.5px;
  padding: 6px 0;
  border-bottom: 1px dashed var(--md-outline);
}

.mst[data-status="1"] {
  color: var(--md-success);
}
.mst[data-status="0"] {
  color: var(--md-warning);
}
.mst[data-status="2"] {
  color: var(--md-error);
}

.more-tip {
  text-align: center;
  font-size: 11px;
  color: var(--md-on-surface-3);
  margin: 8px 0 0;
}

.bottom-space {
  height: 96px;
}

.actionbar {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0;
  width: 100%;
  max-width: 640px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px calc(10px + var(--safe-bottom));
  background: var(--md-surface);
  border-top: 1px solid var(--md-outline);
  z-index: 20;
}

.ab-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.ab-k {
  font-size: 10.5px;
  color: var(--md-on-surface-3);
}

.ab-v {
  font-size: 13px;
  font-weight: 700;
}

/* 底栏提示这次会顺带报几个人，不用翻上去看卡片 */
.ab-co {
  font-size: 10px;
  font-weight: 700;
  color: var(--md-primary);
}

.ab-btn {
  flex: 1;
  height: 46px;
  font-size: 15.5px;
}

.ab-btn.disabled {
  background: var(--md-surface-2);
  color: var(--md-on-surface-3);
}

.cancel-btn {
  background: var(--md-error-container);
  color: var(--md-error);
}

.loading-wrap {
  padding: 80px 14px 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.hero-sk {
  height: 240px;
  border-radius: var(--radius-lg);
}

.t1 {
  height: 22px;
  width: 80%;
}

.t2 {
  height: 16px;
  width: 50%;
}

.sheet-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}

.sheet-hd h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.sheet-x {
  font-size: 15px;
  color: var(--md-on-surface-3);
}

.remind-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 0;
  border-bottom: 1px solid var(--md-outline);
}

.remind-item label {
  font-size: 13.5px;
  color: var(--md-on-surface-2);
}

.rm-input {
  display: flex;
  align-items: center;
  gap: 6px;
}

.rm-input input {
  width: 78px;
  height: 38px;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  text-align: center;
  font-weight: 700;
}

.rm-input span {
  font-size: 12px;
  color: var(--md-on-surface-3);
}

.rm-tip {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  margin: 12px 0;
}

.sheet-btns {
  display: flex;
  gap: 10px;
}

.alarm-link {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 38px;
  margin: 4px 0 10px;
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  font-weight: 600;
}

.alarm-link:active {
  background: var(--md-surface-2);
}

.sheet-btns .btn {
  flex: 1;
}

.toast {
  position: fixed;
  left: 50%;
  bottom: 108px;
  transform: translateX(-50%);
  background: rgba(15, 23, 42, 0.9);
  color: #fff;
  padding: 9px 16px;
  border-radius: var(--radius-full);
  font-size: 13px;
  z-index: 200;
  max-width: 80vw;
  text-align: center;
}

/* ===== 方向 A 瑞士日程覆盖 ===== */
.detail {
  background: var(--md-surface-1);
}
.detail .topbar {
  top: calc(var(--safe-top) + 10px);
  padding: 0 20px;
}
.detail .circle-btn {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--md-surface-1);
  border: 1px solid var(--md-outline);
  box-shadow: none;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
.detail .circle-btn.on {
  background: var(--md-primary);
  border-color: var(--md-primary);
  color: var(--md-on-primary);
}
.detail .content {
  padding: calc(var(--safe-top) + 58px) 20px 0;
}
.detail .content h1 {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.3px;
}
.detail .org-line {
  font-size: 12.5px;
  color: var(--md-on-surface-2);
}
.detail .cd-row .cd {
  border-radius: 6px;
}
.detail .grid {
  border-radius: 6px;
  gap: 1px;
  background: var(--md-outline);
}
.detail .cell {
  background: var(--md-surface-1);
}
.detail .cell .k {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.detail .cell .v {
  font-size: 13px;
  font-weight: 600;
}
.detail .hero.compact {
  height: 176px;
  border-radius: 6px;
  margin: 4px 0 14px;
}
.detail .block h2 {
  font-size: 15px;
  font-weight: 700;
}
/* actionbar / toast 已 Teleport 到 body，避免路由转场 transform 改变 fixed 定位参照 */
.actionbar {
  background: var(--md-surface-1);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  border-top: 1.5px solid var(--md-on-surface);
  padding: 10px 20px calc(10px + var(--safe-bottom));
}
.ab-btn {
  border-radius: 8px;
  height: 46px;
  font-weight: 700;
}
</style>
