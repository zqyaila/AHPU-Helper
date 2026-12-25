/**
 * 底栏顺序：用户可调，设备级偏好（不随账号切换）。
 *
 * 底栏项由内核三栏 + 各模块贡献的 tabs 合并而来；只存 key 数组，
 * 加载时按当前可用项过滤并补齐：模块被禁用/新增时，旧缓存既不会留下点进去 404 的栏目，
 * 也不会让新增栏目"消失"。
 */
import { reactive } from 'vue'
import { moduleTabs } from '@/core/module/registry'
import { isTabVisible } from '@/core/module/prefs'

export type TabKey = string

export interface TabMeta {
  key: string
  label: string
  icon: string
  to: string
  order?: number
}

/** 内核自有栏目；请假等业务栏目由模块的 tabs 贡献 */
const CORE_TABS: TabMeta[] = [
  { key: 'index', label: '首页', icon: 'home', to: '/index', order: 0 },
  { key: 'home', label: '二课', icon: 'grid', to: '/home', order: 10 },
  { key: 'mine', label: '我的', icon: 'mine', to: '/mine', order: 40 }
]

const KEY = 'erke.tabs.v1'

export function availableTabs(): TabMeta[] {
  const all: TabMeta[] = [...CORE_TABS]
  const seen = new Set(all.map((t) => t.key))
  for (const t of moduleTabs()) {
    if (!t || !t.key || !t.to || seen.has(t.key)) continue
    seen.add(t.key)
    all.push({ key: t.key, label: t.label, icon: t.icon, to: t.to, order: t.order })
  }
  // sort 是稳定的：order 相同按声明顺序（内核在前、模块按注册顺序）
  return all.filter((t) => isTabVisible(t.key)).sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
}

/** 当前第一个可见栏目：隐藏「首页」后，登录完成/返回兜底都落到这里 */
export function firstTabPath(): string {
  return availableTabs()[0]?.to || '/mine'
}

export function tabMeta(key: string): TabMeta | undefined {
  return availableTabs().find((t) => t.key === key)
}

export function sanitizeTabOrder(saved: unknown): string[] {
  const avail = availableTabs().map((t) => t.key)
  const src = Array.isArray(saved) ? saved.filter((k): k is string => typeof k === 'string') : []
  const kept = [...new Set(src.filter((k) => avail.includes(k)))]
  for (const k of avail) if (!kept.includes(k)) kept.push(k)
  return kept
}

export const tabState = reactive<{ keys: string[] }>({ keys: [] })

function loadSaved(): unknown {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(tabState.keys))
  } catch {
    /* 存不下就本次生效 */
  }
}

/** 模块 boot 完之后调用一次：用当前可用栏目校正已保存的顺序 */
export function initTabOrder(): void {
  tabState.keys = sanitizeTabOrder(loadSaved())
  save()
}

/** 上移/下移一位；越界不动 */
export function moveTab(index: number, dir: -1 | 1) {
  const to = index + dir
  if (to < 0 || to >= tabState.keys.length) return
  const keys = [...tabState.keys]
  ;[keys[index], keys[to]] = [keys[to], keys[index]]
  tabState.keys = keys
  save()
}

export function resetTabs() {
  tabState.keys = availableTabs().map((t) => t.key)
  save()
}

/** 给 TabBar 用；尚未 initTabOrder 时按可用项展示，避免底栏空白 */
export function tabItems(): TabMeta[] {
  const avail = availableTabs()
  if (!tabState.keys.length) return avail
  const map = new Map(avail.map((t) => [t.key, t]))
  const out: TabMeta[] = []
  for (const k of tabState.keys) {
    const t = map.get(k)
    if (t) out.push(t)
  }
  return out
}
