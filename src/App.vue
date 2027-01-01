<script setup lang="ts">
import { handleTopSheetBack } from '@/core/ui/sheetBack'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import TabBar from '@/components/TabBar.vue'
import ThemeWelcome from '@/core/ui/ThemeWelcome.vue'
import { loadEnv, multiUser } from '@/env'
import { checkUpdate, updatePrompt, closeUpdatePrompt, restoreUpdateTask } from '@/updatePrompt'
import AppDialog from '@/core/ui/AppDialog.vue'
import UpdateDialog from '@/components/UpdateDialog.vue'
import { dialogState, settleDialog } from '@/core/ui/dialog'
import { startForegroundWatch } from '@/newPush'
import { lastCrash } from '@/keepalive'
import { isLoggedIn, currentAccount, enforceSingleAccount } from '@/store/account'
import { readCreds, forgetCred } from '@/loginCreds'
import { LAST_ROUTE_KEY, navTransition } from '@/router'
import { firstTabPath } from '@/store/tabOrder'
import { canGoBack, isTopLevel } from '@/nav'

const route = useRoute()
const router = useRouter()

const CHECK_KEY = 'erke.update.checkedAt'
/** 本地日期 YYYY-MM-DD：每天首次进入 App 检查一次更新 */
function todayKey(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 上次异常退出已经被提示过的时刻，避免同一件事反复弹 */
const CRASH_SHOWN_KEY = 'erke.crash.shownAt'

/** 崩溃恢复后的轻提示 */
const reviveTip = ref('')

/**
 * 不值得还原的页面：设置类页面本身就是二级页，一打开就停在设置里、
 * 返回还退不出去，比回到首页更让人困惑。
 */
const RESTORE_SKIP = ['/login', '/settings', '/keepalive', '/accounts', '/orgs']

/**
 * 还原到退出前那一页。
 *
 * 这里不能用 replace 一把梭：replace 会把首页从历史里顶掉，目标页就成了栈底，
 * 左上角返回箭头没反应、物理返回键直接退出 App（v3.13.1 之前的实际表现）。
 * 顶层页本来就该是栈底，可以 replace；二级页先确保首页在栈底，再 push。
 */
async function restoreRoute(target: string) {
  if (isTopLevel(target)) {
    await router.replace(target).catch(() => {})
    return
  }
  if (route.path !== firstTabPath()) {
    await router.replace(firstTabPath()).catch(() => {})
  }
  router.push(target).catch(() => {})
}

/**
 * 上次是不是被崩溃/清理带走的？
 *
 * 原生层在崩溃时记了时间、在下次冷启动时补记了「被系统结束」，这里只负责
 * 把刚发生的那次告诉用户，并试着回到崩溃前那一页——否则用户看到的就是
 * 打开以后回到首页、刚才填到一半的东西全没了。
 */
async function checkRevive() {
  if (!Capacitor.isNativePlatform()) return
  const c = await lastCrash()
  if (!c) return
  // 只对刚刚发生的那次提示：几天前的旧记录不打扰
  if (Date.now() - c.at > 3 * 60 * 1000) return
  if (localStorage.getItem(CRASH_SHOWN_KEY) === String(c.at)) return
  localStorage.setItem(CRASH_SHOWN_KEY, String(c.at))

  const back = localStorage.getItem(LAST_ROUTE_KEY)
  const target = back ? back.split('?')[0] : ''
  if (back && back !== route.fullPath && isLoggedIn.value && !RESTORE_SKIP.includes(target)) {
    await restoreRoute(back)
  }

  reviveTip.value = c.kind === 'crash' ? '上次异常退出，已自动恢复' : '上次被系统清理，已自动恢复'
  window.setTimeout(() => (reviveTip.value = ''), 4200)
}

/**
 * 物理返回键兜底。
 *
 * 原生默认是「能后退就后退，不能后退就退出 App」。可自动恢复之后历史里可能只剩
 * 当前这一页（尤其是设置、保活这类二级页），一按返回就直接把 App 关了。
 * 这里改成：退不了就回首页，只有站在顶层 tab 页时才真的退出。
 */
function watchBackButton() {
  CapApp.addListener('backButton', () => {
    // 弹窗开着时，返回键先关弹窗，而不是把页面退掉
    if (dialogState.value) {
      settleDialog(false)
      return
    }
    if (updatePrompt.open) {
      closeUpdatePrompt()
      return
    }
    // 底部弹层（提醒设置、签到码、课程详情、审批说明等）：先关最上层，不可关闭时只消费不穿透
    if (handleTopSheetBack()) return
    if (canGoBack()) {
      router.back()
      return
    }
    if (isTopLevel(route.path)) {
      CapApp.exitApp()
      return
    }
    router.replace(firstTabPath()).catch(() => {})
  })
}


/** 启动时静默检查更新，只在发现新版本时弹 App 内更新弹窗 */
/**
 * 正式版单账号：本机保存的学号密码也只留当前账号那份，
 * 免得登录页 / 设置 → 账号里还列着别的学号（dev 包不受影响）。
 */
async function pruneOtherCreds() {
  try {
    if (!currentAccount.value) return
    const r = await readCreds()
    const acc = currentAccount.value
    for (const c of r.items) {
      const mine = (!!c.uid && c.uid === acc.id) || c.user === acc.xh || c.user === acc.uid
      if (!mine) await forgetCred(c.user)
    }
  } catch {
    /* 清理失败不影响启动 */
  }
}

onMounted(async () => {
  await loadEnv()
  // 正式版强制单账号：清掉历史遗留的多余账号（dev 包不受影响）
  enforceSingleAccount()
  if (!multiUser()) void pruneOtherCreds()
  startForegroundWatch()
  checkRevive()

  if (!Capacitor.isNativePlatform()) return

  watchBackButton()
  // 恢复上次未完成/已下载好的更新（后台下载完成会弹窗提示安装）
  void restoreUpdateTask()

  try {
    const today = todayKey()
    if (localStorage.getItem(CHECK_KEY) === today) return
    localStorage.setItem(CHECK_KEY, today)
    await checkUpdate(false)
  } catch {
    /* 检查失败不影响使用 */
  }
})
</script>

<template>
  <div class="app-root">
    <router-view v-slot="{ Component }">
      <transition :name="navTransition">
        <component :is="Component" :key="route.path === '/login' ? route.path : [route.path, currentAccount?.uid].join(':')" />
      </transition>
    </router-view>
    <TabBar v-if="route.meta.tab" :active="String(route.meta.tab)" />

    <!-- 首次进入的主题选择（只提示一次，选完可在设置里改） -->
    <ThemeWelcome />
    <!-- 崩溃恢复提示 -->
    <div v-if="reviveTip" class="revive-tip">{{ reviveTip }}</div>
    <!-- 全局确认 / 提示弹窗与更新弹窗 -->
    <AppDialog />
    <UpdateDialog />
  </div>
</template>

<style>
.app-root {
  /* 按内容长高（不钉死视口高度），滚动交给文档本身——
     否则内容一超出，部分 WebView 算不出滚动范围，页面就「滑不动」 */
  min-height: 100%;
  position: relative;
  max-width: var(--page-max-w, 640px);
  margin: 0 auto;
  background: var(--md-surface-1);
}

/* 页面切换动效：前进（进入下一级）从右侧滑入，返回反向；两者同时播放避免等待 */
.nav-forward-enter-active,
.nav-back-enter-active {
  background: var(--md-surface-1);
  transition:
    transform var(--m-page-in) var(--ease-natural),
    opacity var(--m-page-in) var(--ease-standard);
}
.nav-forward-leave-active,
.nav-back-leave-active {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  background: var(--md-surface-1);
  pointer-events: none;
  transition:
    transform var(--m-page-out) var(--ease-exit),
    opacity var(--m-page-out) var(--ease-standard);
}
/* 只在过渡进行中提升合成层，结束后释放 */
.nav-forward-enter-active,
.nav-back-enter-active,
.nav-forward-leave-active,
.nav-back-leave-active {
  will-change: transform, opacity;
}
.nav-forward-enter-from {
  transform: translateX(22px);
  opacity: 0.55;
}
.nav-forward-leave-to {
  transform: translateX(-12px);
  opacity: 0;
}
.nav-back-enter-from {
  transform: translateX(-22px);
  opacity: 0.55;
}
.nav-back-leave-to {
  transform: translateX(12px);
  opacity: 0;
}

/* 底栏栏目切换/替换：旧页立即让位，新页只做 0.12s 淡入 */
.nav-fade-enter-active {
  transition: opacity var(--m-tab-fast) var(--ease-standard);
}
.nav-fade-leave-active {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  opacity: 0;
  pointer-events: none;
  transition: none;
}
.nav-fade-enter-from {
  opacity: 0;
}

.revive-tip {
  position: fixed;
  left: 50%;
  top: calc(var(--safe-top) + 14px);
  transform: translateX(-50%);
  z-index: 60;
  padding: 9px 16px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-on-surface) 92%, transparent);
  color: var(--md-surface-1);
  font-size: 12.5px;
  font-weight: 600;
  box-shadow: var(--shadow-2);
  animation: revive-in var(--m-tab-fast) var(--ease-natural);
}

@keyframes revive-in {
  from {
    opacity: 0;
    transform: translate(-50%, -8px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}
</style>
