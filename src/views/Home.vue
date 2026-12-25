<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { showAlert } from '@/core/ui/dialog'
import { useRouter } from 'vue-router'
import ActivityCard from '@/components/ActivityCard.vue'
import AccountSheet from '@/components/AccountSheet.vue'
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
  pages,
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
  soonStale
} from '@/store/soon'
import { ensureSession } from '@/session'
import { Capacitor, registerPlugin } from '@capacitor/core'

const NATIVE = Capacitor.isNativePlatform()

/** 原生扫码插件（zxing-android-embedded 封装） */
const QrScan = registerPlugin<any>('QrScan')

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

function isRemote(t: TabKey): t is ListType {
  return typeof t === 'number'
}

const isFavTab = computed(() => activeType.value === 'fav')
const isSoonTab = computed(() => activeType.value === 'soon')
/** 走服务端分页的栏目 */
const isServerTab = computed(() => isRemote(activeType.value))
/** 参与筛选的栏目：服务端列表和全校扫描结果用同一套筛选条件 */
const filterableTab = computed(() => isServerTab.value || isSoonTab.value)

/** 当前栏目的说明文案（写在脚本里，模板里的内联箭头推断不出类型） */
const errorMsg = ref('')
const sentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null

/** 服务端列表：按筛选条件过滤后按发布时间倒序 */
const remoteShown = computed(() => {
  const t = activeType.value
  if (!isRemote(t)) return []
  const raw = lists[t] || []
  const filtered = ignoreFilter.value ? raw : filterActivities(raw, settings)
  return [...filtered].sort((a, b) => {
    const ta = parseTime(a.pubdatetime)?.getTime() || 0
    const tb = parseTime(b.pubdatetime)?.getTime() || 0
    return tb - ta
  })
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
  return [...filtered].sort(
    (a, b) =>
      (parseTime(a.enrolstartdatetime)?.getTime() || 0) -
      (parseTime(b.enrolstartdatetime)?.getTime() || 0)
  )
})

/** 空态与计数统一看这个 */
const shown = computed<Activity[]>(() => {
  if (isFavTab.value) return favItems.value.map((f) => f.snap)
  if (isSoonTab.value) return soonShown.value
  return remoteShown.value
})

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
  if (states[type] === 'loading') return
  if (!reset && states[type] === 'nomore') return
  states[type] = 'loading'
  errorMsg.value = ''
  if (reset) {
    pages[type] = 0
    lists[type] = []
  }
  try {
    const page = pages[type] || 0
    const data = await getActivities(type, page, 10)
    if (!data.length) {
      states[type] = 'nomore'
      return
    }
    lists[type] = page === 0 ? data : [...lists[type], ...data]
    pages[type] = page + 1
    // 后端每页 50 条且不返回总数，只有返回空数组才代表到底
    states[type] = data.length === 0 ? 'nomore' : 'idle'
    // 收集主办方名称，用于补全"学院"下拉选项
    rememberOrgNames(data)
  } catch (e: any) {
    states[type] = 'idle'
    errorMsg.value = e?.message || '加载失败'
    if (e?.name === 'SessionExpiredError') {
      // 不再直接跳登录页。
      //
      // 以前这里 replace 到 /login?auto=1，用户看到的就是「莫名其妙蹦到选账号
      // 那一页」——尤其是在自动重登还在进行、或者一屏请求同时失效的时候。
      // 现在把重登条摆出来：要重试、要换学号都由用户点，页面本身不动。
      reloginErr.value = e?.message || '登录已失效'
      relogin.value = 'fail'
    }
  }
}

function switchTab(t: TabKey) {
  if (activeType.value === t) return
  activeType.value = t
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
  if (isRemote(t)) await load(t, true)
  else if (t === 'soon') await scanSoon({ reset: true })
  else favTick.value++
}

/* ---------- 上滑刷新（拉到底部后继续上滑触发当前栏目重新加载） ---------- */
const pullState = ref<'' | 'pull' | 'ready' | 'refreshing' | 'done'>('')
const pullText = computed(() => {
  switch (pullState.value) {
    case 'pull':
      return '继续上滑刷新'
    case 'ready':
      return '松开刷新'
    case 'refreshing':
      return '正在刷新数据…'
    case 'done':
      return '已刷新'
    default:
      return ''
  }
})
let pullStartY = 0
let pullTracking = false

function atPageBottom(): boolean {
  const doc = document.documentElement
  return window.scrollY + window.innerHeight >= doc.scrollHeight - 12
}

function onPullStart(e: TouchEvent) {
  if (pullState.value === 'refreshing') return
  if (!e.touches || e.touches.length !== 1) return
  if (!atPageBottom()) return
  pullTracking = true
  pullStartY = e.touches[0].clientY
  if (pullState.value === 'done') pullState.value = ''
}

function onPullMove(e: TouchEvent) {
  if (!pullTracking || !e.touches || !e.touches.length) return
  const dy = pullStartY - e.touches[0].clientY
  if (dy > 10 && atPageBottom()) {
    pullState.value = dy >= 70 ? 'ready' : 'pull'
  } else if (dy < 4) {
    pullState.value = ''
  }
}

function onPullEnd() {
  if (!pullTracking) return
  pullTracking = false
  if (pullState.value !== 'ready') {
    if (pullState.value === 'pull') pullState.value = ''
    return
  }
  void doPullRefresh()
}

async function doPullRefresh() {
  if (pullState.value === 'refreshing') return
  pullState.value = 'refreshing'
  try {
    await refresh()
    pullState.value = 'done'
    setTimeout(() => {
      if (pullState.value === 'done') pullState.value = ''
    }, 900)
  } catch {
    pullState.value = ''
  }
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
  cacheOwner.value = uid
  for (const k of [0, 3, 5]) {
    lists[k] = []
    pages[k] = 0
    states[k] = 'idle'
  }
  soonList.value = []
  ignoreFilter.value = false
  savedScroll.value = 0
  activeType.value = 3
}

let pageAlive = false

/** 切账号之后：收藏、筛选、我的关注都按新账号重算 */
function onAccountSwitched() {
  favTick.value++
  relogin.value = 'idle'
  soonList.value = []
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

/* ---------- 抢课前手动刷新登录 ---------- */
const relogin = ref<'idle' | 'busy' | 'ok' | 'fail'>('idle')
/** 上次失败的真实原因（认证中心里是别人 / 用户关了窗口 …） */
const reloginErr = ref('')
let reloginTimer: any = null

const reloginTip = computed(() => {
  switch (relogin.value) {
    case 'busy':
      return '正在自动换一张新会话（几秒）；认证中心也过期时会弹出登录页，学号密码已填好'
    case 'ok':
      return '登录已刷新，开抢时用的就是这张新会话'
    case 'fail':
      return reloginErr.value || '认证中心里不是这个账号的会话了，需要重新登录一次'
    default:
      return '学校会话放久了会失效，抢课前点一下换成新鲜的'
  }
})

const reloginLabel = computed(() => {
  switch (relogin.value) {
    case 'busy':
      return '刷新中…'
    case 'ok':
      return '已刷新'
    case 'fail':
      return '重新登录'
    default:
      return '刷新登录'
  }
})

/** 连续失败几次才放弃自动、改让用户去登录页手动选账号 */
let reloginFails = 0

/**
 * 手动刷新一次学校会话。
 *
 * 以前是开抢前每 20 分钟自动静默重登一次，但短时间内反复换 JSESSIONID
 * 容易撞上认证中心的风控（弹验证码、二次校验），而且静默重登要起一次 WebView，
 * 后台还会被系统拦。改回用户主动点：什么时候换由人决定，频率也自然降下来了。
 */
async function refreshLogin() {
  if (relogin.value === 'busy') return
  if (reloginTimer) clearTimeout(reloginTimer)
  relogin.value = 'busy'
  reloginErr.value = ''
  // 静默拿不到就自动开一次可见登录窗口；认证中心里若是别人，会先清掉那份会话再开，
  // 保证窗口里问的是「你自己」的账号，而不是被 CAS 直接放行成上一个人。
  const r = await ensureSession(true)
  relogin.value = r.ok ? 'ok' : 'fail'
  reloginErr.value = r.ok ? '' : r.reason
  if (r.ok) {
    reloginFails = 0
    reloginTimer = setTimeout(() => {
      if (relogin.value === 'ok') relogin.value = 'idle'
    }, 5000)
  } else {
    reloginFails++
  }
}

function onReloginTap() {
  // 失败态仍然先重试：现在这条路会自动清会话再开窗口，
  // 用户拖一下滑块就能回自己账号，比跳去登录页再点一次少一步。
  // 连着几次都不成（多半是密码/滑块有问题），才交回登录页手动选账号。
  if (relogin.value === 'fail' && reloginFails >= 3) {
    relogin.value = 'idle'
    router.replace({ path: '/login', query: { redirect: '/home' } }).catch(() => {})
    return
  }
  refreshLogin()
}

/**
 * 「换个学号」：不重试自动那套，直接去登录页自己挑账号。
 *
 * 自动重登一路走下来仍然登成别人时（多半是本机记住的学号/密码对不上，
 * 或者认证中心那份会话怎么都清不掉），必须留一条能让人自己动手的路，
 * 否则界面会一直卡在同一条提示上。
 */
function goOtherAccount() {
  relogin.value = 'idle'
  reloginFails = 0
  router.replace({ path: '/login', query: { redirect: '/home' } }).catch(() => {})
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
  if (isRemote(first) && !lists[first].length) await load(first, true)
  if (first === 'soon' && (!soonList.value.length || soonStale())) scanSoon({ reset: true })

  await nextTick()
  if (sentinel.value) {
    observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting || !hasMore.value) return
        const cur = activeType.value
        if (isRemote(cur)) {
          if (states[cur] === 'idle') load(cur)
        } else if (cur === 'soon' && soonState.value !== 'loading') {
          // 即将报名是边扫边找，继续往更早的活动翻
          scanSoon({ pages: 2 })
        }
      },
      { rootMargin: '240px' }
    )
    observer.observe(sentinel.value)
  }

  // 路由的 scrollBehavior 一般已经还原过位置；列表刚渲染完高度不够时会被截断，这里补一次
  if (savedScroll.value > 0 && window.scrollY === 0) {
    const y = savedScroll.value
    requestAnimationFrame(() =>
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }))
    )
  }
})

onBeforeUnmount(() => {
  // 记下滚动位置；栏目和数据都在 store 里，返回时不会丢
  savedScroll.value = window.scrollY || document.documentElement.scrollTop || 0
  observer?.disconnect()
  observer = null
  pageAlive = false
  offAccountSwitch()
})

// 从设置页返回时，筛选条件变化会通过 computed 自动生效
</script>

<template>
  <div class="page home" @touchstart.passive="onPullStart" @touchmove.passive="onPullMove" @touchend.passive="onPullEnd" @touchcancel.passive="onPullEnd">
    <header class="hd">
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
          aria-label="切换账号"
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

    <div class="seg">
      <button
        v-for="t in tabs"
        :key="t.key"
        class="seg-item"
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

    <!-- 我的收藏：抢课前手动把会话换成新鲜的（定时自动换太频繁，容易被认证中心风控） -->
    <!-- 会话失效时其它 tab 也把这条摆出来，比直接跳到登录页温和得多 -->
    <div v-if="NATIVE && (isFavTab || relogin !== 'idle')" class="login-bar" :class="relogin">
      <span class="lb-dot" />
      <div class="lb-body">
        <strong>账号登录<em v-if="currentAccount?.name"> · {{ currentAccount.name }}</em></strong>
        <span>{{ reloginTip }}</span>
      </div>
      <button v-if="relogin === 'fail'" class="lb-btn ghost" @click="goOtherAccount">
        换个学号
      </button>
      <button class="lb-btn" :disabled="relogin === 'busy'" @click="onReloginTap">
        {{ reloginLabel }}
      </button>
    </div>

    <div v-if="loadingFirst" class="list">
      <div v-for="i in 4" :key="i" class="sk-card">
        <div class="skeleton sk-img" />
        <div class="sk-body">
          <div class="skeleton sk-t1" />
          <div class="skeleton sk-t2" />
          <div class="skeleton sk-t3" />
        </div>
      </div>
    </div>

    <div v-else-if="errorMsg && !shown.length" class="empty">
      <span class="emoji">😕</span>
      <p>{{ errorMsg }}</p>
      <button class="btn btn-tonal btn-sm" @click="refresh">重试</button>
    </div>

    <div v-else-if="!shown.length" class="empty">
      <span class="emoji">{{ isFavTab ? '⭐' : isSoonTab ? '⏳' : '🗂️' }}</span>
      <p v-if="isSoonTab">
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
      <button v-else-if="isSoonTab" class="btn btn-ghost btn-sm" @click="scanSoon({ reset: true })">
        重新查找
      </button>
      <button v-else class="btn btn-ghost btn-sm" @click="goSettings">调整筛选</button>
    </div>

    <!-- 我的收藏：纯本地数据 -->
    <div v-else-if="isFavTab" class="list">
      <div v-for="f in favItems" :key="f.acid" class="fav-item">
        <ActivityCard :a="f.snap" @open="openFav(f)" />
        <div class="fav-bar">
          <button class="rm" @click="onRemove(f.acid)">移除</button>
        </div>
      </div>
    </div>

    <!-- 即将报名：全校扫描结果，可就地收藏 -->
    <div v-else-if="isSoonTab" class="list">
      <div v-for="a in soonShown" :key="a.acid" class="fav-item">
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
      <div ref="sentinel" class="sentinel">
        <span v-if="soonState === 'loading'">查找中…</span>
        <span v-else-if="soonExhausted">— 已扫描最近 {{ soonScanned }} 条活动 —</span>
        <button v-else class="btn btn-ghost btn-sm" @click="scanSoon({ pages: 2 })">
          继续往更早的活动找
        </button>
      </div>
    </div>

    <div v-else class="list">
      <ActivityCard v-for="a in remoteShown" :key="a.acid" :a="a" @open="open" />
      <div ref="sentinel" class="sentinel">
        <span v-if="states[curRemote] === 'loading'">加载中…</span>
        <span v-else-if="!hasMore">— 已加载全部 {{ rawCount }} 条 —</span>
        <button v-else class="btn btn-ghost btn-sm" @click="load(curRemote)">加载更多</button>
      </div>
    </div>

    <!-- 上滑刷新提示 -->
    <Transition name="pull-fade">
      <div v-if="pullState" class="pull-tip" :class="pullState">
        <span v-if="pullState === 'refreshing'" class="pull-spin" />
        <span>{{ pullText }}</span>
      </div>
    </Transition>

    <AccountSheet :open="sheetOpen" :anchor="avatarEl" @close="sheetOpen = false" />
  </div>
</template>

<style scoped>
.home {
  /* 底栏 fixed：底部内边距自己留，最后一个活动才不会被压在底栏下面 */
  padding: calc(var(--safe-top) + 14px) 14px calc(var(--tabbar-h) + var(--safe-bottom) + 20px);
}

.hd {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}

.hd-left h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 800;
  letter-spacing: 0.3px;
}

.hd-left p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-3);
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hd-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.icon-btn {
  width: 38px;
  height: 38px;
  border-radius: var(--radius-full);
  background: var(--md-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--md-on-surface-2);
  box-shadow: var(--shadow-1);
}

.avatar {
  position: relative;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-full);
  flex: none;
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 13px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--md-outline);
}

.avatar img {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-full);
  object-fit: cover;
  display: block;
}

/* 展开状态下头像加一圈主色描边，和下面垂出来的面板连成一体 */
.avatar.open {
  border-color: var(--md-primary);
  box-shadow: 0 0 0 2px var(--md-primary-container);
}

/* 多个账号时头像右上角显示账号数，暗示"这里可以切换" */
.acc-dot {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: #fff;
  border: 1.5px solid var(--md-surface);
  font-size: 9.5px;
  font-style: normal;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
}

.seg {
  display: flex;
  gap: 6px;
  padding: 4px;
  background: var(--md-surface-2);
  border-radius: var(--radius-full);
  margin-bottom: 10px;
}

.search-row {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.search-entry {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 14px;
  background: var(--md-surface);
  border-radius: var(--radius-full);
  box-shadow: var(--shadow-1);
  color: var(--md-on-surface-3);
  font-size: 13.5px;
  min-width: 0;
}

.scan-btn {
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-1);
}

.scan-btn:disabled {
  opacity: 0.6;
}

.scan-btn:active {
  transform: scale(0.94);
}

/* 扫码方式选择 */
.scan-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 120;
}

.scan-sheet {
  width: 100%;
  max-width: 640px;
  background: var(--md-surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 18px 18px calc(18px + var(--safe-bottom));
  animation: up 0.22s ease;
}

@keyframes up {
  from {
    transform: translateY(40px);
    opacity: 0.7;
  }
}

.scan-sheet h3 {
  margin: 0 0 14px;
  font-size: 16px;
  font-weight: 700;
}

.scan-opt {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  margin-bottom: 9px;
  border-radius: var(--radius-md);
  background: var(--md-surface-1);
  text-align: left;
}

.scan-opt:active {
  background: var(--md-surface-2);
}

.so-ico {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-sm);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  display: flex;
  align-items: center;
  justify-content: center;
}

.so-txt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.so-txt strong {
  font-size: 13.5px;
  font-weight: 650;
}

.so-txt em {
  font-style: normal;
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.seg-item {
  flex: 1;
  height: 36px;
  border-radius: var(--radius-full);
  font-size: 13.5px;
  font-weight: 600;
  color: var(--md-on-surface-2);
  transition: all 0.18s ease;
}

.seg-item.on {
  background: var(--md-surface);
  color: var(--md-primary);
  box-shadow: var(--shadow-1);
}

.filter-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  padding: 0 2px;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  max-width: 68%;
  padding: 0 11px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 600;
}

.filter-chip svg {
  flex: none;
}

.minus {
  flex: none;
  font-size: 10.5px;
  font-weight: 800;
  padding: 0 5px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--md-primary) 20%, transparent);
}

.count {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.showall {
  width: 100%;
  padding: 9px 12px;
  margin-bottom: 10px;
  border-radius: var(--radius-sm);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 600;
  text-align: center;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* 收藏页顶部的登录状态条 */
.login-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  margin-bottom: 10px;
  border-radius: var(--radius-md);
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
}

.lb-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--md-success);
}

.login-bar.busy .lb-dot {
  background: var(--md-warning);
  animation: lb-blink 1s ease-in-out infinite;
}

.login-bar.ok .lb-dot {
  background: var(--md-success);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--md-success) 22%, transparent);
}

.login-bar.fail .lb-dot {
  background: var(--md-error);
}

@keyframes lb-blink {
  50% {
    opacity: 0.25;
  }
}

.lb-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lb-body strong {
  font-size: 12.5px;
  font-weight: 700;
}

.lb-body strong em {
  font-style: normal;
  color: var(--md-primary);
}

.lb-body span {
  font-size: 11px;
  line-height: 1.35;
  color: var(--md-on-surface-3);
}

.lb-btn {
  flex: none;
  padding: 6px 12px;
  border: 0;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 650;
  transition: transform 0.12s, opacity 0.15s;
}

.lb-btn:active {
  transform: scale(0.95);
}

.lb-btn:disabled {
  opacity: 0.6;
}

/* 次要动作：失败态才出现，样式弱于主按钮 */
.lb-btn.ghost,
.login-bar.fail .lb-btn.ghost {
  background: transparent;
  color: var(--md-primary);
  border: 1px solid var(--md-outline);
}

.login-bar.ok .lb-btn {
  background: var(--md-success-container);
  color: var(--md-success);
}

.login-bar.fail .lb-btn {
  background: var(--md-error-container);
  color: var(--md-error);
}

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
  transition: background 0.18s;
}

.thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  transition: transform 0.18s;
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

/* 上滑刷新提示（固定在底栏上方） */
.pull-tip {
  position: fixed;
  left: 50%;
  bottom: calc(var(--tabbar-h, 58px) + var(--safe-bottom, 0px) + 14px);
  transform: translateX(-50%);
  z-index: 55;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 8px 20px -8px color-mix(in srgb, var(--md-primary) 70%, transparent);
  pointer-events: none;
  white-space: nowrap;
}
.pull-tip.ready {
  background: var(--md-inverse-surface, var(--md-on-surface));
  color: var(--md-inverse-on-surface, var(--md-surface));
}
.pull-tip.done {
  background: var(--md-success, var(--md-primary));
  color: var(--md-on-primary);
}
.pull-spin {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, currentColor 30%, transparent);
  border-top-color: currentColor;
  animation: pull-rotate 0.8s linear infinite;
}
@keyframes pull-rotate {
  to {
    transform: rotate(360deg);
  }
}
.pull-fade-enter-active,
.pull-fade-leave-active {
  transition: opacity 0.16s ease;
}
.pull-fade-enter-from,
.pull-fade-leave-to {
  opacity: 0;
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

/* ===== 方向 A 瑞士日程覆盖：纸面、细线、选中线、固定名额列 ===== */
.home {
  padding: calc(var(--safe-top) + 18px) 20px calc(var(--tabbar-h) + var(--safe-bottom) + 24px);
  background: var(--md-surface-1);
}
.hd {
  margin-bottom: 4px;
  align-items: center;
}
.hd h1 {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.4px;
  color: var(--md-on-surface);
}
.hd-right {
  gap: 2px;
}
.icon-btn {
  width: 38px;
  height: 38px;
  background: transparent;
  box-shadow: none;
  color: var(--md-on-surface);
}
.icon-btn:disabled {
  opacity: 0.5;
}
.avatar {
  width: 34px;
  height: 34px;
  margin-left: 4px;
  border-radius: 50%;
  background: var(--md-surface-2);
  border: 1px solid var(--md-outline);
  font-weight: 700;
}
.seg {
  gap: 22px;
  padding: 0;
  margin: 8px 0 6px;
  background: transparent;
  border-radius: 0;
  border-bottom: 1px solid var(--md-outline);
}
.seg-item {
  flex: none;
  height: auto;
  padding: 0 0 10px;
  border-radius: 0;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--md-on-surface-2);
}
.seg-item.on {
  background: transparent;
  box-shadow: inset 0 -2px 0 var(--md-primary);
  color: var(--md-primary);
  font-weight: 700;
}
.filter-line {
  margin-bottom: 8px;
}
.filter-chip {
  height: 26px;
  border-radius: 4px;
  background: transparent;
  border: 1px solid var(--md-outline);
  color: var(--md-on-surface-2);
  font-weight: 500;
}
.showall {
  border-radius: 6px;
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
}
.list {
  gap: 0;
}
</style>
