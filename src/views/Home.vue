<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { showAlert } from '@/core/ui/dialog'
import { useRouter } from 'vue-router'
import Glyph from '@/components/Glyph.vue'
import { newestFirst } from '@/features/activities/list'
import ActivityCard from '@/components/ActivityCard.vue'
import AccountSheet from '@/components/AccountSheet.vue'
import PullRefreshTip from '@/components/PullRefreshTip.vue'
import { usePullRefresh } from '@/core/ui/pullRefresh'
import { useSlidingIndicator } from '@/core/motion/useSlidingIndicator'
import { motionSession, prefersReducedMotion, useDelayedFlag } from '@/core/motion'
import { multiUser } from '@/env'
import { getActivities, filterActivities, parseTime, relativeFromNow, type ListType } from '@/api'
import type { Activity } from '@/api/types'
import { settings } from '@/store/settings'
import {
  currentAccount,
  setAccountProfile,
  accountState,
  onAccountSwitch
} from '@/store/account'
import { rememberOrgNames, inferCollege } from '@/data/colleges'
import { getUserDetail, activitySignInOut, signContentExpireAt } from '@/api'
import { saveSignCode } from '@/store/signcode'
import { shareScannedCode } from '@/store/share'
import { coSignIn, summarizeSignResults, isAlreadySigned } from '@/store/coSign'
import {
  allFavorites,
  adoptFavorites,
  clearFavoriteSaveError,
  favoriteSaveFailed,
  removeFavorite,
  toggleFavorite,
  type Favorite
} from '@/store/favorite'
import {
  activeType,
  lists,
  errors, resetFeed, fetchPage,
  states,
  ignoreFilter,
  savedScroll,
  cacheOwner,
  type TabKey
} from '@/store/homeState'
import {
  soonList,
  soonState,
  soonScanned,
  soonExhausted,
  soonError,
  scanSoon,
  resetSoon,
  soonStale
} from '@/store/soon'
import { Capacitor } from '@capacitor/core'

import { QrScan } from '@/core/native'

/** 账号快捷切换面板 */
const sheetOpen = ref(false)
/**
 * 头像点击：
 *   开发版（多用户）→ 弹账号切换 / 添加面板
 *   正式版（单账号）→ 直接去「我的」，不提供任何切换或添加账号的入口
 */
function onAvatar() {
  if (multiUser()) {
    sheetOpen.value = !sheetOpen.value
    return
  }
  router.push('/mine')
}
/** 下拉的锚点：头像本身的实时位置 */
const avatarEl = ref<HTMLElement | null>(null)

const router = useRouter()

/**
 * 前两个走服务端分页，后两个是本地数据：
 * 收藏来自 localStorage，即将报名来自「全部活动」的扫描缓存（也不额外请求接口）
 */
const tabs: { key: TabKey; label: string; hint: string }[] = [
  { key: 3, label: '可报名', hint: '当前可报名，按发布时间排序' },
  { key: 0, label: '全部活动', hint: '全校最新发布' },
  { key: 'fav', label: '我的收藏', hint: '收藏的活动' },
  { key: 'soon', label: '即将报名', hint: '全校还没到报名时间的活动' }
]

function isRemote(t: TabKey): t is 0 | 3 {
  return typeof t === 'number'
}

/* 栏目下划线：共享滑动指示器，按激活栏目按钮的真实位置计算 */
const segEl = ref<HTMLElement | null>(null)
const { style: segStyle, ready: segReady } = useSlidingIndicator(
  segEl,
  () => segEl.value?.querySelector<HTMLElement>('.seg-item.on') || null,
  () => [activeType.value, tabs.length]
)

/* 栏目切换：内容轻微方向性淡入；快速连点只保留最后一次 */
const tabFx = ref('')
let tabFxRaf = 0
function playTabFx(from: TabKey, to: TabKey) {
  tabFx.value = ''
  cancelAnimationFrame(tabFxRaf)
  if (prefersReducedMotion()) return
  const a = tabs.findIndex((x) => x.key === from)
  const b = tabs.findIndex((x) => x.key === to)
  if (a < 0 || b < 0 || a === b) return
  const cls = b > a ? 'tab-from-right' : 'tab-from-left'
  tabFxRaf = requestAnimationFrame(() => {
    tabFx.value = cls
  })
}

/* 列表首次入场错峰：每个栏目每次会话只播一次，返回/缓存不重播 */
const staggerOn = ref<TabKey | ''>('')
let staggerTimer: ReturnType<typeof setTimeout> | null = null
function armStagger(t: TabKey) {
  if (motionSession.homeTabs.has(String(t))) return
  motionSession.homeTabs.add(String(t))
  staggerOn.value = t
  if (staggerTimer) clearTimeout(staggerTimer)
  staggerTimer = setTimeout(() => {
    if (staggerOn.value === t) staggerOn.value = ''
    staggerTimer = null
  }, 520)
}
function riseClass(idx: number) {
  return staggerOn.value === activeType.value && idx < 6 ? 'm-list-rise' : ''
}
function riseStyle(idx: number) {
  return staggerOn.value === activeType.value && idx < 6 ? { '--i': idx } : undefined
}

const isFavTab = computed(() => activeType.value === 'fav')
const isSoonTab = computed(() => activeType.value === 'soon')
/** 走服务端分页的栏目 */
const isServerTab = computed(() => isRemote(activeType.value))
/** 参与筛选的栏目：服务端列表和全校扫描结果用同一套筛选条件 */
const filterableTab = computed(() => isServerTab.value || isSoonTab.value)

const errorMsg = computed(() => {
  const t = activeType.value
  return isRemote(t) ? errors[t] : t === 'soon' ? soonError.value : ''
})
const sentinel = ref<HTMLElement | null>(null)


/** 服务端列表：按筛选条件过滤后按发布时间倒序 */
const remoteShown = computed(() => {
  const t = activeType.value
  if (!isRemote(t)) return []
  const raw = lists[t] || []
  const filtered = ignoreFilter.value ? raw : filterActivities(raw, settings)
  return newestFirst(filtered)
})

/** 收藏数据放 localStorage，改动后 bump 一次触发重算（切 tab、增删、开关都要） */
const favTick = ref(0)

const favItems = computed(() => {
  favTick.value
  return allFavorites()
})

/** acid → 收藏项，模板里用来判断某条是否已收藏 */
const favMap = computed(() => {
  const m = new Map<string, Favorite>()
  for (const f of favItems.value) m.set(f.acid, f)
  return m
})

/** 全校即将报名：与其它栏目同一套筛选条件，按开抢时间升序（最近要抢的排最前） */
const soonShown = computed(() => {
  const filtered = ignoreFilter.value ? soonList.value : filterActivities(soonList.value, settings)
  return filtered
})

/** 空态与计数统一看这个 */
const shown = computed<Activity[]>(() => {
  if (isFavTab.value) return favItems.value.map((f) => f.snap)
  if (isSoonTab.value) return soonShown.value
  return remoteShown.value
})

watch(
  () => [activeType.value, shown.value.length] as const,
  ([t, n]) => {
    if (n > 0) armStagger(t)
  },
  { immediate: false }
)

/** 当前栏目的总数（筛选前）：服务端=已拉取条数，收藏=收藏数，即将报名=扫到的条数 */
const rawCount = computed(() => {
  if (isFavTab.value) return favItems.value.length
  if (isSoonTab.value) return soonList.value.length
  const t = activeType.value
  return isRemote(t) ? (lists[t] || []).length : 0
})
/** 被筛选条件挡掉的条数 */
const hiddenCount = computed(() => Math.max(0, rawCount.value - shown.value.length))

const loadingFirst = computed(() => {
  if (isSoonTab.value) return soonState.value === 'loading' && !soonList.value.length
  const t = activeType.value
  return isRemote(t) && states[t] === 'loading' && !shown.value.length
})
/** 骨架屏延迟 140ms 出现：快速/缓存的请求直接出内容，不闪一下骨架 */
const showSkeleton = useDelayedFlag(() => loadingFirst.value, 140)
const hasMore = computed(() => {
  if (isSoonTab.value) return !soonExhausted.value
  const t = activeType.value
  return isRemote(t) ? states[t] !== 'nomore' : false
})

/** 模板里 states[x] / load(x) 需要一个确定的数字，本地 tab 时退回默认值（该分支不会渲染） */
const curRemote = computed<ListType>(() => {
  const t = activeType.value
  return isRemote(t) ? t : 3
})

const filterSummary = computed(() => {
  if (!settings.filterEnabled) return '未启用筛选'
  const f = settings.filters
  if (!f) return '全部范围'
  const parts: string[] = []
  if (f.mode !== 'advanced') {
    if (f.simple.cls.length) parts.push(`班级 ${f.simple.cls.join('/')}`)
  } else {
    if (f.school.units.length) parts.push(`校级排除 ${f.school.units.length}`)
    if (f.college.units.length) parts.push(`院级 ${f.college.units.length}`)
    if (f.cls.units.length) parts.push(`班级 ${f.cls.units.join('/')}`)
    if (f.xq.length) parts.push(f.xq.join('/'))
  }
  return parts.length ? parts.join(' · ') : '全部范围'
})

function accountLabel() {
  const n = currentAccount.value?.name
  return n ? n.slice(-2) : '我'
}

async function load(type: ListType, reset = false) {
  try {
    const data = await fetchPage(type, reset, page => getActivities(type, page, 10))
    if (data?.length) rememberOrgNames(data)
  } catch {
    /* 加载错误已由 fetchPage 写入 errors 状态并在列表区提示 */
  }
}

function more() {
  const t = activeType.value
  if (isRemote(t)) return load(t)
  if (t === 'soon') return scanSoon({ pages: 2 })
}

// v-if 切换栏目、空态或首次加载都会替换列表尾部的元素。
watch(sentinel, (el, _, cleanup) => {
  if (!el || typeof IntersectionObserver === 'undefined') return
  const io = new IntersectionObserver(entries => {
    if (sentinel.value !== el || errorMsg.value || !hasMore.value) return
    if (entries.some(entry => entry.isIntersecting)) more()
  }, { rootMargin: '240px' })
  io.observe(el)
  cleanup(() => io.disconnect())
}, { flush: 'post' })

function switchTab(t: TabKey) {
  if (activeType.value === t) return
  const from = activeType.value
  activeType.value = t
  playTabFx(from, t)
  // 切换 Tab 时恢复筛选，避免"查看全部"状态带到其它 Tab 造成误解
  ignoreFilter.value = false
  if (isRemote(t)) {
    if (!lists[t].length && states[t] !== 'nomore') load(t, true)
    return
  }
  if (t === 'soon') {
    // 缓存还新鲜就直接用，切栏目不该卡一下
    if (!soonList.value.length || soonStale()) scanSoon({ reset: true })
    return
  }
  // 从详情页收藏回来，数据可能变了，每次切进来重读
  favTick.value++
}

function open(a: Activity) {
  router.push(`/detail/${a.acid}`)
}

function goSettings() {
  router.push('/settings')
}

async function refresh() {
  const t = activeType.value
  if (isRemote(t)) {
    await load(t, true)
    return !errors[t]
  }
  if (t === 'soon') {
    await scanSoon({ reset: true })
    return !soonError.value
  }
  favTick.value++
  return true
}

/* ---------- 上滑刷新（拉到底部后继续上滑触发当前栏目重新加载） ---------- */
const {
  state: pullState,
  text: pullText,
  style: pullStyle,
  snap: pullSnap,
  onStart: onPullStart,
  onMove: onPullMove,
  onEnd: onPullEnd,
  onCancel: onPullCancel
} = usePullRefresh(refresh)

/* 下拉刷新（覆盖整页根节点手势：到顶下拉 + 到底上滑两套互不干扰） */
const {
  state: pullDownState,
  text: pullDownText,
  style: pullDownStyle,
  snap: pullDownSnap,
  onStart: onPullDownStart,
  onMove: onPullDownMove,
  onEnd: onPullDownEnd,
  onCancel: onPullDownCancel
} = usePullRefresh(refresh, { direction: 'down' })

function handleTouchStart(e: TouchEvent) {
  onPullStart(e)
  onPullDownStart(e)
}
function handleTouchMove(e: TouchEvent) {
  onPullMove(e)
  onPullDownMove(e)
}
function handleTouchEnd() {
  onPullEnd()
  onPullDownEnd()
}
function handleTouchCancel() {
  onPullCancel()
  onPullDownCancel()
}

/** 老账号可能还没识别学院（旧版本只存了单数 college），进首页时补一次 */
function ensureCollege() {
  const acc = currentAccount.value
  if (!acc || acc.colleges?.length || acc.college) return
  getUserDetail()
    .then((u) => {
      if (u?.zy) {
        const c = inferCollege(u.zy)
        setAccountProfile(acc.uid, { major: u.zy, colleges: c ? [c] : [] })
      }
    })
    .catch(() => {})
}

/**
 * 缓存作废：账号换了之后，列表缓存（尤其是「我的关注」）、即将报名、
 * 临时忽略筛选都属于上一个人，全部清掉，回到「可报名」重新拉。
 */
function syncAccountCache() {
  const uid = accountState.currentId
  if (cacheOwner.value === uid) return
  resetFeed(uid)
  resetSoon()
}

let pageAlive = false

/** 切账号之后：收藏、筛选、我的关注都按新账号重算 */
function onAccountSwitched() {
  favTick.value++
  syncAccountCache()
  ensureCollege()
  if (!pageAlive) return
  const t = activeType.value
  if (isRemote(t)) load(t, true)
  else if (t === 'soon') scanSoon({ reset: true })
}

const offAccountSwitch = onAccountSwitch(() => onAccountSwitched())

/* ---------- 收藏 ---------- */
function openFav(f: Favorite) {
  router.push(`/detail/${f.acid}`)
}

/** 收藏没写进本地（几乎只有配额满）：明确告诉用户，别让人以为已经存好了 */
function checkFavSaved() {
  if (!favoriteSaveFailed()) return
  clearFavoriteSaveError()
  void showAlert({
    title: '收藏没能保存',
    message:
      '本地存储空间不足，这次的收藏没能保存。\n' +
      '可以删掉一些不用的旧收藏，或到「账号」里删掉多余的账号后再试。',
    icon: 'warning'
  })
}

/** 即将报名栏目里直接收藏 */
function favSoon(a: Activity) {
  if (favMap.value.has(a.acid)) return
  toggleFavorite(a, false)
  favTick.value++
  checkFavSaved()
}

/** 距开抢还有多久，显示在卡片下方 */
function openIn(a: Activity): string {
  const t = parseTime(a.enrolstartdatetime)
  if (!t) return ''
  const rel = relativeFromNow(t)
  return rel === '已到时间' ? '即将开抢' : `${rel}后开抢`
}

function onRemove(acid: string) {
  const f = favMap.value.get(acid)
  removeFavorite(acid, f?.uid)
  favTick.value++
  checkFavSaved()
}

/* ---------- 扫码签到 ---------- */
const scanning = ref(false)

/** 从扫码结果里同时取出 content 与 acid（签到码的 URL 里两者都有） */
function parseScan(text: string): { content: string; acid: string } {
  const t = text.trim()
  const cm = t.match(/[?&#]content=([^&#]+)/)
  const am = t.match(/[?&#]acid=([^&#]+)/)

  let content = ''
  if (cm) content = decodeURIComponent(cm[1])
  else if (/^\s*content=/i.test(t)) content = decodeURIComponent(t.replace(/^\s*content=/i, ''))
  else if (/^[0-9a-zA-Z]{32,}$/.test(t)) content = t

  return { content, acid: am ? decodeURIComponent(am[1]) : '' }
}

/** 相机与相册共用的后续处理 */
async function handleScannedText(text: string) {
  if (!text) return
  const { content, acid } = parseScan(text)

  if (!content) {
    await showAlert({ title: '无法识别', message: '这不是签到二维码', icon: 'warning' })
    return
  }

  // 与学校前端同一套过期判断，过期就不浪费一次请求
  const exp = signContentExpireAt(content)
  if (exp && exp.getTime() < Date.now()) {
    const p = (n: number) => String(n).padStart(2, '0')
    await showAlert({
      title: '二维码已过期',
      message: `有效期至 ${exp.getFullYear()}-${p(exp.getMonth() + 1)}-${p(exp.getDate())} ${p(exp.getHours())}:${p(exp.getMinutes())}`,
      icon: 'warning'
    })
    return
  }

  // 先存下来：即使这次签到失败（比如已经签过），回详情页还能把码调出来重扫
  // 存原始文本而不是只存 content —— 复现时要原样编码，别人的扫码工具才能读到同样的东西
  if (acid) saveSignCode(acid, content, text)

  // 顺手传到自己的签到码墙。不 await：上传慢/失败都不该拖住签到本身
  shareScannedCode(acid, content, text)

  // 自己的和别人的同时发：串行发一遍等于让人站在现场多等三倍时间
  const [mine, others] = await Promise.all([
    activitySignInOut(content).catch((e: any) => ({
      ok: false,
      msg: e?.name === 'SessionExpiredError' ? '登录已失效，请重新登录' : e?.message || '请求失败'
    })),
    coSignIn(content)
  ])

  const mineOk = mine.ok || isAlreadySigned(mine.msg)
  const lines = [mineOk ? mine.msg || '签到成功' : `签到失败：${mine.msg}`]
  const co = summarizeSignResults(others)
  if (co) lines.push(co)
  await showAlert({
    title: mineOk ? '签到成功' : '签到失败',
    message: lines.join('\n'),
    icon: mineOk ? 'success' : 'warning'
  })

  // 签到成功后进入对应活动详情
  if (mineOk && acid) {
    router.push(`/detail/${acid}`)
  }
}

async function doScan() {
  if (!Capacitor.isNativePlatform()) {
    await showAlert({ title: '仅 App 内可用', message: '扫码签到仅在 App 内可用', icon: 'info' })
    return
  }
  if (scanning.value) return

  scanning.value = true
  try {
    // 相机与相册都在同一个扫码界面里，用户自行切换
    const res = await QrScan.scan()
    await handleScannedText(String(res?.text || ''))
  } catch (e: any) {
    const msg = String(e?.message || '')
    if (!/cancel/i.test(msg)) {
      await showAlert({ title: '扫码失败', message: msg || '没有识别到二维码，再试一次', icon: 'error' })
    }
  } finally {
    scanning.value = false
  }
}

onMounted(async () => {
  pageAlive = true
  syncAccountCache()

  // 收藏是按 uid 分目录存的，换过 uid（或历史上串过一次号）时旧目录会读不到，
  // 表现就是「收藏莫名其妙全消失」。同一个学号只可能是同一个人，
  // 所以当前账号一条都没有时，按学号把旧目录里的收藏认领回来（源数据不删）。
  try {
    const acc = currentAccount.value
    if (acc?.xh) {
      const n = adoptFavorites(acc.xh, acc.uid)
      if (n > 0) {
        favTick.value++
        setTimeout(() => void showAlert({ title: '收藏已找回', message: `已从旧的登录记录里找回 ${n} 条收藏`, icon: 'success' }), 300)
      }
    }
  } catch {
    /* 认领失败就当没有，不影响首页 */
  }

  ensureCollege()

  // 返回首页时接着上次的栏目走：有缓存就不重新请求，避免列表闪一下
  const first = activeType.value
  if (isRemote(first) && !lists[first].length && states[first] !== 'nomore') await load(first, true)
  if (first === 'soon' && (!soonList.value.length || soonStale())) scanSoon({ reset: true })

  await nextTick()
  if (!pageAlive) return
})

onBeforeUnmount(() => {
  // 记下滚动位置；栏目和数据都在 store 里，返回时不会丢
  savedScroll.value = window.scrollY || document.documentElement.scrollTop || 0
  pageAlive = false
  offAccountSwitch()
})

// 从设置页返回时，筛选条件变化会通过 computed 自动生效
</script>

<template>
  <div
    class="page home campus-page"
    :class="{ 'pull-snap': pullSnap && pullDownSnap }"
    :style="[pullStyle, pullDownStyle]"
    @touchstart.passive="handleTouchStart"
    @touchmove.passive="handleTouchMove"
    @touchend.passive="handleTouchEnd"
    @touchcancel.passive="handleTouchCancel"
  >
    <header class="hd campus-head">
      <h1>第二课堂</h1>
      <div class="hd-right">
        <button class="icon-btn" aria-label="搜索" @click="router.push('/search')">
          <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
        </button>
        <button class="icon-btn" :disabled="scanning" aria-label="扫码签到" @click="doScan">
          <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 8.5V5.5A1.5 1.5 0 0 1 5.5 4h3M15.5 4h3A1.5 1.5 0 0 1 20 5.5v3M20 15.5v3a1.5 1.5 0 0 1-1.5 1.5h-3M8.5 20h-3A1.5 1.5 0 0 1 4 18.5v-3"/>
            <path d="M4 12h16"/>
          </svg>
        </button>
        <button
          ref="avatarEl"
          class="avatar"
          :class="{ open: sheetOpen }"
          :aria-label="multiUser() ? '切换账号' : '我的'"
          @click="onAvatar"
        >
          <img v-if="currentAccount?.avatar" :src="currentAccount.avatar" alt="" />
          <span v-else>{{ accountLabel() }}</span>
          <i v-if="multiUser() && accountState.accounts.length > 1" class="acc-dot">
            {{ accountState.accounts.length }}
          </i>
        </button>
      </div>
    </header>

    <div ref="segEl" class="seg">
      <span class="seg-ind" :class="{ ready: segReady }" :style="segStyle" aria-hidden="true"><i /></span>
      <button
        v-for="t in tabs"
        :key="t.key"
        class="seg-item" :aria-pressed="activeType === t.key"
        :class="{ on: activeType === t.key }"
        @click="switchTab(t.key)"
      >
        {{ t.label }}
      </button>
    </div>

    <div v-if="filterableTab" class="filter-line">
      <button class="filter-chip" @click="goSettings">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg>
        <span class="ellipsis">
          {{ ignoreFilter ? '筛选已临时关闭' : settings.filterEnabled ? filterSummary : '未启用筛选' }}
        </span>
        <span v-if="hiddenCount > 0 && !ignoreFilter" class="minus">-{{ hiddenCount }}</span>
      </button>
      <span class="count" v-if="rawCount">
        <template v-if="hiddenCount > 0 && !ignoreFilter">{{ shown.length }} / {{ rawCount }} 个</template>
        <template v-else>{{ shown.length }} 个</template>
      </span>
    </div>

    <button
      v-if="hiddenCount > 0 || ignoreFilter"
      class="showall"
      @click="ignoreFilter = !ignoreFilter"
    >
      {{ ignoreFilter ? '恢复筛选' : `有 ${hiddenCount} 个被筛选隐藏，点此查看全部` }}
    </button>

    <div v-if="loadingFirst && !showSkeleton" class="list" :class="tabFx" aria-hidden="true"></div>
    <div v-else-if="showSkeleton" class="list" :class="tabFx" aria-busy="true">
      <div v-for="i in 4" :key="i" class="sk-card">
        <div class="skeleton sk-img" />
        <div class="sk-body">
          <div class="skeleton sk-t1" />
          <div class="skeleton sk-t2" />
          <div class="skeleton sk-t3" />
        </div>
      </div>
    </div>

    <div v-else-if="errorMsg && !shown.length" class="empty" :class="tabFx">
      <Glyph name="alert" :size="36"/>
      <p>{{ errorMsg }}</p>
      <button class="btn btn-tonal btn-sm" @click="refresh">重试</button>
    </div>

    <div v-else-if="!shown.length" class="empty" :class="tabFx">
      <Glyph :name="isFavTab ? 'star' : isSoonTab ? 'clock' : 'inbox'" :size="36"/>
      <p v-if="hiddenCount">当前结果均被筛选隐藏</p>
      <p v-else-if="isSoonTab">
        {{
          soonState === 'loading'
            ? '正在查找即将报名的活动…'
            : soonError || `最近 ${soonScanned} 条活动里没有还没到报名时间的`
        }}
      </p>
      <p v-else-if="isFavTab">还没有收藏的活动</p>
      <p v-else>暂时没有符合条件的活动</p>
      <button v-if="isFavTab" class="btn btn-ghost btn-sm" @click="switchTab(3)">
        去可报名列表看看
      </button>
      <button v-else-if="hasMore" class="btn btn-tonal btn-sm" @click="more">继续加载</button>
      <button v-else-if="isSoonTab" class="btn btn-ghost btn-sm" @click="scanSoon({ reset: true })">
        重新查找
      </button>
      <button v-else class="btn btn-ghost btn-sm" @click="goSettings">调整筛选</button>
    </div>

    <!-- 我的收藏：纯本地数据 -->
    <div v-else-if="isFavTab" class="list" :class="tabFx">
      <div v-for="(f, idx) in favItems" :key="f.acid" class="fav-item" :class="riseClass(idx)" :style="riseStyle(idx)">
        <ActivityCard :a="f.snap" @open="openFav(f)" />
        <div class="fav-bar">
          <button class="rm" @click="onRemove(f.acid)">移除</button>
        </div>
      </div>
    </div>

    <!-- 即将报名：全校扫描结果，可就地收藏 -->
    <div v-else-if="isSoonTab" class="list" :class="tabFx">
      <div v-for="(a, idx) in soonShown" :key="a.acid" class="fav-item" :class="riseClass(idx)" :style="riseStyle(idx)">
        <ActivityCard :a="a" @open="open(a)" />
        <div class="fav-bar">
          <button v-if="favMap.has(a.acid)" class="fav-add" @click="onRemove(a.acid)">已收藏 · 取消</button>
          <button v-else class="fav-add" @click="favSoon(a)">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m12 4 2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>
            收藏
          </button>
          <span class="soon-when">{{ openIn(a) }}</span>
        </div>
      </div>
      <div v-if="!errorMsg" ref="sentinel" class="sentinel">
        <span v-if="soonState === 'loading'">查找中…</span>
        <span v-else-if="soonExhausted">— 已扫描最近 {{ soonScanned }} 条活动 —</span>
        <button v-else class="btn btn-ghost btn-sm" @click="scanSoon({ pages: 2 })">
          继续往更早的活动找
        </button>
      </div>
    </div>

    <div v-else class="list" :class="tabFx">
      <ActivityCard
        v-for="(a, idx) in remoteShown"
        :key="a.acid"
        :a="a"
        :class="riseClass(idx)"
        :style="riseStyle(idx)"
        @open="open"
      />
      <div v-if="!errorMsg" ref="sentinel" class="sentinel">
        <span v-if="states[curRemote] === 'loading'">加载中…</span>
        <span v-else-if="!hasMore">— 已加载全部 {{ rawCount }} 条 —</span>
        <button v-else class="btn btn-ghost btn-sm" @click="load(curRemote)">加载更多</button>
      </div>
    </div>

    <div v-if="errorMsg && shown.length" class="sentinel" role="status">
      {{ errorMsg }} <button class="btn btn-tonal btn-sm" @click="more">重试</button>
    </div>
    <PullRefreshTip :state="pullDownState" :text="pullDownText" placement="top" />
    <PullRefreshTip :state="pullState" :text="pullText" />
    <AccountSheet :open="sheetOpen" :anchor="avatarEl" @close="sheetOpen = false" />
  </div>
</template>

<style scoped>
.hd-right {display:flex;align-items:center;gap:8px}
.avatar {position:relative;display:grid;place-items:center;width:38px;height:38px;padding:0;border-radius:50%;font-weight:650;background:var(--md-primary-container);color:var(--md-on-primary-container)}
.avatar img {width:38px;height:38px;object-fit:cover;border-radius:50%}
.avatar.open {outline:2px solid var(--md-primary)}
.acc-dot {position:absolute;right:-4px;top:-4px;background:var(--md-primary);color:var(--md-on-primary);border-radius:18px;font:600 10px/17px var(--font);min-width:17px}
.seg {position:relative;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-bottom:1px solid var(--md-outline)}
.seg-ind {position:absolute;left:0;top:0;z-index:0;pointer-events:none;opacity:0;transition:transform var(--m-tab-fast) var(--ease-natural)}
.seg-ind.ready {opacity:1}
.seg-ind i {position:absolute;left:50%;bottom:0;width:22px;height:3px;margin-left:-11px;border-radius:4px;background:var(--md-primary)}
.seg-item {position:relative;z-index:1;font-size:clamp(13px,3.7vw,15px);height:44px;padding:0;color:var(--md-on-surface-2);background:transparent;transition:color var(--m-icon) var(--ease-standard),transform var(--m-press) var(--ease-standard)}
.seg-item.on {font-weight:700;color:var(--md-primary)}
.seg-item:active {transform:scale(0.96)}
.tab-from-right {animation:tab-in-right var(--m-tab-fast) var(--ease-natural) both}
.tab-from-left {animation:tab-in-left var(--m-tab-fast) var(--ease-natural) both}
@keyframes tab-in-right {from {opacity:0;transform:translateX(8px)} to {opacity:1;transform:none}}
@keyframes tab-in-left {from {opacity:0;transform:translateX(-8px)} to {opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce) {
  .tab-from-right,.tab-from-left {animation:none}
  .seg-item:active {transform:none}
}
.filter-line {display:flex;justify-content:space-between;align-items:center;margin:9px 0}
.filter-chip {display:flex;max-width:78%;align-items:center;gap:6px;min-height:36px;padding:0 10px;color:var(--md-on-surface-2);background:var(--md-surface-2);border-radius:10px;font-size:12px}
.filter-chip svg {flex:none}
.minus {color:var(--md-primary)}
.count {font-size:12px;color:var(--md-on-surface-3)}
.showall {width:100%;margin-bottom:12px;padding:10px;background:var(--md-primary-container);color:var(--md-on-primary-container);border-radius:10px}
.list {display:flex;flex-direction:column;gap:12px}
.seg + .list {margin-top:16px}
.fav-bar {flex-wrap:wrap}
.sw,.rm,.fav-add {min-height:36px}
.sw input:focus-visible + .track {outline:2px solid var(--md-primary)}
/* 收藏项：卡片 + 下方操作栏 */
.fav-item {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.fav-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 6px 2px;
  font-size: 12px;
  color: var(--md-on-surface-3);
}

/* 即将报名栏目里的收藏按钮 */
.fav-add {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: 0;
  border-radius: var(--radius-full, 999px);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 600;
}

.soon-when {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  color: var(--md-primary);
}

.sw {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}

.sw input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.track {
  position: relative;
  flex: none;
  width: 34px;
  height: 20px;
  border-radius: 10px;
  background: var(--md-outline);
  transition: background var(--m-icon) var(--ease-standard);
}

.thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  transition: transform var(--m-icon) var(--ease-spring);
}

.sw input:checked + .track {
  background: var(--md-primary);
}

.sw input:checked + .track .thumb {
  transform: translateX(14px);
}

.lbl {
  color: var(--md-on-surface-2);
}

.res {
  color: var(--md-error);
}

.res.ok {
  color: var(--md-primary);
}

/* 重试中/会话预热提示：不是失败，用中性色，别让人以为已经没戏了 */
.res.wait {
  color: var(--md-on-surface-3);
}

.rm {
  margin-left: auto;
  padding: 4px 6px;
  border: 0;
  background: none;
  font-size: 12px;
  color: var(--md-on-surface-3);
}

.sentinel {
  padding: 16px 0 6px;
  text-align: center;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.sk-card {
  display: flex;
  gap: 12px;
  padding: 12px;
  background: var(--md-surface);
  border-radius: var(--radius-lg);
}

.sk-img {
  width: 92px;
  height: 92px;
  flex: none;
  border-radius: var(--radius-md);
}

.sk-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 4px;
}

.sk-t1 {
  height: 15px;
  width: 82%;
}
.sk-t2 {
  height: 12px;
  width: 55%;
}
.sk-t3 {
  height: 12px;
  width: 40%;
  margin-top: auto;
}



</style>
