import { ref } from 'vue'
import { createRouter, createWebHashHistory, type RouteRecordRaw, type Router } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { isLoggedIn } from '@/store/account'
import { savedScroll } from '@/store/homeState'
import { activeModules } from '@/core/module/registry'
import { firstTabPath } from '@/store/tabOrder'
import { isTabVisible } from '@/core/module/prefs'
import { multiUser } from '@/env'
import { IS_DEV_EDITION } from '@/edition'

const routes: RouteRecordRaw[] = [
  /**
   * 网页版的根域名直接当签到码墙：这台服务器（2.lsla.top）本来就是同学凑钱买的，
   * 主要用途是看签到码，让用户输网址后再点一次「#/codes」是多余的。
   * App 里不受影响，照旧进首页。
   */
  { path: '/', redirect: () => (Capacitor.isNativePlatform() ? firstTabPath() : '/codes') },
  { path: '/login', component: () => import('@/views/Login.vue'), meta: { public: true, tab: false } },
  { path: '/index', component: () => import('@/views/Index.vue'), meta: { tab: 'index' } },
  { path: '/home', component: () => import('@/views/Home.vue'), meta: { tab: 'home' } },
  { path: '/search', component: () => import('@/views/Search.vue'), meta: { tab: false } },
  { path: '/calendar', component: () => import('@/views/Calendar.vue'), meta: { tab: 'calendar' } },
  { path: '/mine', component: () => import('@/views/Mine.vue'), meta: { tab: 'mine' } },
  { path: '/detail/:acid', component: () => import('@/views/Detail.vue'), meta: { tab: false } },
  { path: '/settings', component: () => import('@/views/Settings.vue'), meta: { tab: false } },
  { path: '/feedback', component: () => import('@/views/Feedback.vue'), meta: { tab: false } },
  { path: '/accounts', component: () => import('@/views/Accounts.vue'), meta: { tab: false } },
  { path: '/orgs', component: () => import('@/views/Orgs.vue'), meta: { tab: false } },
  { path: '/org/:zzbh', component: () => import('@/views/OrgDetail.vue'), meta: { tab: false } },
  { path: '/my', component: () => import('@/views/MyActivities.vue'), meta: { tab: false } },
  { path: '/session-health', component: () => import('@/views/SessionHealth.vue'), meta: { tab: false, devOnly: true } },
  { path: '/evaluate/:acid', component: () => import('@/views/Evaluate.vue'), meta: { tab: false } },
  // 签到码墙只在网页版存在：App 里没有这个入口，误入就退回首页
  { path: '/codes', component: () => import('@/views/SignCodes.vue'), meta: { public: true, tab: false, webOnly: true } }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior(to) {
    // 回到首页时恢复到离开时的位置：从活动详情返回不该被弹回列表顶部
    if (to.path === '/home' && savedScroll.value > 0) {
      return { top: savedScroll.value, behavior: 'auto' }
    }
    return { top: 0 }
  }
})

/** 底栏栏目对应的页面路径：被隐藏/其模块被关闭时不能停留 */
const TAB_PATH_KEYS: Record<string, string> = {
  '/index': 'index',
  '/home': 'home',
  '/edu': 'edu',
  '/mine': 'mine'
}

router.beforeEach((to) => {
  // dev 专属页面（登录健康中心）：正式包不允许进入
  if (to.meta.devOnly && !IS_DEV_EDITION) {
    return { path: firstTabPath(), replace: true }
  }

  // 签到码墙是网页专属页面：App 里既没有入口也不该有内容
  if (to.meta.webOnly && Capacitor.isNativePlatform()) {
    return { path: isLoggedIn.value ? firstTabPath() : '/login' }
  }

  // 栏目被取消勾选（或所属模块被关闭）时，页面不再可达
  const tabKey = TAB_PATH_KEYS[to.path]
  if (tabKey && !isTabVisible(tabKey)) {
    return { path: firstTabPath(), replace: true }
  }

  /**
   * 网页版只留签到码墙。
   *
   * 这台服务器（2.lsla.top）是同学凑钱买的，用途就是给在场的人看码，
   * 徽程小助手那套（登录、活动列表、详情…）只在 App 里用。所以网页版任何
   * 其它路径都收回 /codes，免得有人拿它当网站版用，也少一份被扫的入口。
   */
  if (!Capacitor.isNativePlatform() && to.path !== '/codes') {
    return { path: '/codes', replace: true }
  }

  // 添加账号场景：已登录也要允许进入登录页（带 add=1 标记）——只有开发版多用户才放行
  const adding = to.query.add === '1' && multiUser()
  /**
   * 会话失效被踢回登录页的标记。
   *
   * 这种情况下账号还留在 store 里（cookie 只是过期了，没被删），如果按
   * 「已登录就不许进登录页」处理，会被弹回首页 → 首页请求又失败 → 又跳登录 →
   * 又被弹回首页，无限循环。用户看到的只是反复出现的「操作受限，请联系管理员」，
   * 唯一的出路是先去设置里退出登录（把账号删掉）才能进登录页。
   * 所以这两个 query 必须放行。
   */
  const expired = to.query.auto === '1' || to.query.expired === '1'

  if (!to.meta.public && !isLoggedIn.value) {
    return { path: '/login', query: { redirect: to.fullPath } }
  }
  if (to.path === '/login' && isLoggedIn.value && !adding && !expired) {
    return { path: firstTabPath() }
  }
  return true
})

/** 崩溃自动恢复时用：记住崩溃前停在哪个页面 */
export const LAST_ROUTE_KEY = 'erke.lastRoute'

/**
 * 把已启用模块的路由挂进路由器（模块 boot 完后调用一次）。
 *
 * 放在 addRoute 而不是静态数组：模块 setup 失败的，其路由不该存在；
 * 兜底重定向必须最后加，否则会抢先匹配掉模块路由。
 */
export function installModuleRoutes(r: Router): void {
  for (const m of activeModules()) {
    for (const route of m.routes || []) {
      try {
        r.addRoute(route)
      } catch (e) {
        console.error(`[router] 模块 ${m.id} 的路由注册失败`, route?.path, e)
      }
    }
  }
  r.addRoute({ path: '/:pathMatch(.*)*', redirect: () => firstTabPath() })
}

/**
 * 路由切换动效：前进/返回按方向滑入滑出（新旧页面同时播放，不阻塞），
 * 底栏栏目之间切换只做极短淡入。历史栈位置（history.state.position）变大是前进，变小是返回。
 */
export type NavTransition = 'nav-forward' | 'nav-back' | 'nav-fade'
export const navTransition = ref<NavTransition>('nav-fade')
let lastHistoryPos: number | null = null

function readHistoryPos(): number | null {
  try {
    const st = window.history.state as { position?: unknown } | null
    return st && typeof st.position === 'number' ? st.position : null
  } catch {
    return null
  }
}

router.afterEach((to, from) => {
  // 登录页和首页不必记：恢复时回到这两处没有意义
  if (to.meta.public || to.path === '/home') {
    localStorage.removeItem(LAST_ROUTE_KEY)
  } else {
    localStorage.setItem(LAST_ROUTE_KEY, to.fullPath)
  }

  const pos = readHistoryPos()
  if (to.path !== from.path) {
    if (to.meta.tab && from.meta.tab) {
      // 底栏栏目间切换不做长动画
      navTransition.value = 'nav-fade'
    } else if (pos != null && lastHistoryPos != null && pos > lastHistoryPos) {
      navTransition.value = 'nav-forward'
    } else if (pos != null && lastHistoryPos != null && pos < lastHistoryPos) {
      navTransition.value = 'nav-back'
    } else {
      navTransition.value = 'nav-fade'
    }
  }
  if (pos != null) lastHistoryPos = pos
})

export default router
