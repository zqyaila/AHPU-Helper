/**
 * 导航小工具。
 *
 * 起因是一个很具体的 bug：崩溃/被清理后自动恢复时，`router.replace(上次的页面)`
 * 会把首页从历史里顶掉，于是那一页变成"栈底"——左上角返回箭头点不动，
 * 物理返回键直接把 App 关掉。表现在用户这里是「一打开就在设置页，还退不出去」。
 *
 * 所以返回这件事不能想当然地调 `router.back()`：先看历史里到底有没有上一条。
 */
import router from '@/router'

/** 顶层页：它们本来就该是栈底，从这按返回直接退出 App 才符合预期 */
const TOP_LEVEL = ['/home', '/calendar', '/mine']

export function pathOf(fullPath: string): string {
  return fullPath.split('?')[0].split('#')[0]
}

export function isTopLevel(fullPath: string): boolean {
  return TOP_LEVEL.includes(pathOf(fullPath))
}

/**
 * 还能不能后退。
 *
 * vue-router 4 把上一条路径存在 `history.state.back`，初始加载时为 null；
 * 直接用 `history.length` 判断不可靠（浏览器从别的页面跳过来时它并不为 1）。
 */
export function canGoBack(): boolean {
  try {
    const st = window.history.state as { back?: string | null } | null
    return !!(st && st.back)
  } catch {
    return false
  }
}

/**
 * 返回上一页；没有上一页时回 `fallback`。
 * 绝不能退化成"什么都不做"——那在用户看来就是按钮坏了。
 */
export function goBack(fallback = '/home'): void {
  if (canGoBack()) {
    router.back()
    return
  }
  router.replace(fallback).catch(() => {})
}
