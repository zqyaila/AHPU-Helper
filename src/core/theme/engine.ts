/**
 * 主题引擎：mode（浅色/深色/跟随系统）× pack（主题包 JSON，纯数据）。
 *
 * 为什么放内核：所有页面和模块的样式变量都由它写到 <html> 上，
 * 且必须早于 Vue 挂载执行，否则首屏会闪一下默认色。
 * 主题包本身与外观设置 UI 在 modules/theme，引擎不认识具体有哪些包。
 */
import { reactive } from 'vue'
import { validateTheme } from './validate'

export type ThemeMode = 'light' | 'dark' | 'auto'

export interface ThemeState {
  mode: ThemeMode
  packId: string
}

export interface ThemeSummary {
  id: string
  name: string
  description: string
  author: string
  custom: boolean
  /** 是否含 slots / mounts / js 层（会改页面结构或运行脚本） */
  scripted: boolean
  /** 可选：主题推荐的深浅模式（首次选择该主题时自动切到它，例如深色看板） */
  preferMode?: 'light' | 'dark' | 'auto'
  swatches: { primary: string; surface: string; accent: string }
}

/** 主题脚本/图层最近一次运行错误（UI 用来提示，不打断 App） */
export const layerState = reactive({ error: '' })

const STATE_KEY = 'erke.theme.v2'
const LEGACY_MODE_KEY = 'erke.theme.v1'
const CUSTOM_KEY = 'erke.theme.custom.v1'
const DEFAULT_ID = 'default'

export const themeState = reactive<ThemeState>({ mode: 'light', packId: DEFAULT_ID })

const packs = new Map<string, any>()
const builtinIds = new Set<string>()
let customPacks: any[] = []
let managed = new Set<string>()
let media: MediaQueryList | null = null
let cssEl: HTMLStyleElement | null = null
let inited = false

/* ---------- 主题的 DOM / 脚本层（slots / mounts / js） ---------- */
let layersActive = false
let mountedPackId = ''
let layerCleanups: (() => void)[] = []
let layerNodes: Node[] = []
let routeNodes: Node[] = []
let mountNodes: Node[] = []
let routeHandlers: ((path: string) => void)[] = []
let inRouteCb = false
let routeTimers: number[] = []
let hashListener: (() => void) | null = null
const listeners = new Set<(s: ThemeState) => void>()

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function loadCustom(): any[] {
  const list = readJson<any[]>(CUSTOM_KEY, [])
  if (!Array.isArray(list)) return []
  return list.filter((p) => validateTheme(p).ok && p.id !== DEFAULT_ID && !builtinIds.has(p.id))
}

function persistCustom() {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(customPacks))
  } catch {
    /* 配额满时本次仍可用内存里的包，下次启动会丢，提示交给导入界面 */
  }
}

function persistState() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({ mode: themeState.mode, packId: themeState.packId }))
  } catch {
    /* 存不下本次生效 */
  }
}

function resolvedMode(): 'light' | 'dark' {
  if (themeState.mode === 'auto') {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return themeState.mode
}

function setProp(name: string, value: string) {
  managed.add(name)
  document.documentElement.style.setProperty(name, value)
}

function clearManaged() {
  for (const k of managed) document.documentElement.style.removeProperty(k)
  managed = new Set()
}

/**
 * 把主题 CSS 的每条声明在文本层面加上 !important。
 *
 * 为什么必须这么做：组件样式几乎都是 scoped 后代选择器（如 `.idx .two[data-v-x]`，
 * 3 个类级权重），主题的 `html[data-theme-pack="x"] .two` 只有 2 个类级；此外还有内联
 * style。直接改文本比遍历 CSSOM 更可靠：`background: var(--x)` 这类简写在 CSSOM 里长写
 * 值为空，没法补 important（之前就因此丢掉了背景覆盖）；而且个别 WebView 不允许读 cssRules。
 * @keyframes / @-webkit-keyframes 内不能有 important，整块原样跳过；@media / @supports
 * 递归处理（它们的子规则同样会被补上）。
 */
function addImportant(decl: string): string {
  const t = decl.trim()
  if (!t || !t.includes(':')) return decl
  if (/^@/.test(t) || /!\s*important\s*$/i.test(t)) return decl
  const lead = decl.slice(0, decl.length - decl.trimStart().length)
  return lead + t + ' !important'
}

export function boostCssText(css: string): string {
  let out = ''
  let buf = ''
  let i = 0
  const n = css.length
  // 上下文栈：rules（选择器/分组 at-rule 内）、decl（声明块内）、key（骨架屏动画内，不处理）
  const stack: ('rules' | 'decl' | 'key')[] = ['rules']
  const keyRe = /@(?:-\w+-)?keyframes\b/i
  const groupRe = /^@(?:media|supports|container|layer|document)\b/i
  while (i < n) {
    const ch = css[i]
    if (ch === '{') {
      const prelude = buf
      buf = ''
      const t = prelude.trim()
      const kind = keyRe.test(t) || stack.includes('key') ? 'key' : groupRe.test(t) ? 'rules' : 'decl'
      out += prelude + '{'
      stack.push(kind)
      i++
    } else if (ch === '}') {
      const ctx = stack[stack.length - 1]
      if (ctx === 'decl' && buf.trim()) out += addImportant(buf)
      else out += buf
      buf = ''
      stack.pop()
      out += '}'
      i++
    } else if (ch === ';') {
      const ctx = stack[stack.length - 1]
      if (ctx === 'decl') out += addImportant(buf) + ';'
      else out += buf + ';'
      buf = ''
      i++
    } else {
      buf += ch
      i++
    }
  }
  out += buf
  return out
}

/** 主题包可选 css：整套 UI 换肤（字体、卡片、布局、背景、动效）都走这里；
 *  颜色仍由 token 驱动，CSS 只做样式层，便于切换深浅时不用两套重复写。 */
function applyCss(css: string) {
  if (typeof document === 'undefined' || !document.head) return
  if (!cssEl) {
    cssEl = document.getElementById('erke-theme-css') as HTMLStyleElement | null
    if (!cssEl) {
      cssEl = document.createElement('style')
      cssEl.id = 'erke-theme-css'
      document.head.appendChild(cssEl)
    }
  }
  cssEl.textContent = css ? boostCssText(css) : ''
}



function currentPath(): string {
  const h = (typeof location !== 'undefined' && location.hash) || ''
  const p = h.replace(/^#/, '').split('?')[0]
  return p || '/'
}

function resolveTarget(target: string | Element): Element | null {
  if (typeof target !== 'string') return target
  try {
    return document.querySelector(target)
  } catch {
    return null
  }
}

function removeNodes(list: Node[]) {
  for (const n of list) {
    try {
      n.parentNode?.removeChild(n)
    } catch {
      /* 页面已切换/节点已被 Vue 移除 */
    }
  }
  list.length = 0
}

function insertNodes(target: Element, html: string, position: string, bucket: Node[]): Element | null {
  if (!html) return null
  const tpl = document.createElement('template')
  tpl.innerHTML = html.trim()
  const nodes = Array.from(tpl.content.childNodes)
  if (!nodes.length) return null
  const frag = document.createDocumentFragment()
  for (const n of nodes) frag.appendChild(n)
  try {
    if (position === 'prepend') target.insertBefore(frag, target.firstChild)
    else if (position === 'before') target.parentNode?.insertBefore(frag, target)
    else if (position === 'after') target.parentNode?.insertBefore(frag, target.nextSibling)
    else target.appendChild(frag)
  } catch {
    return null
  }
  for (const n of nodes) bucket.push(n)
  return (nodes.find((n) => n.nodeType === 1) as Element) || null
}

/** 主题新增节点统一入口：onRoute 回调里加的算“本页节点”，换页自动清掉 */
function layerInsert(target: string | Element, html: string, position = 'append'): Element | null {
  const el = resolveTarget(target)
  if (!el || !html) return null
  return insertNodes(el, html, position, inRouteCb ? routeNodes : layerNodes)
}

function routeMatch(routes: any, path: string): boolean {
  if (!Array.isArray(routes) || !routes.length) return true
  return routes.some((r: any) => {
    if (typeof r !== 'string') return false
    if (r === path) return true
    if (r.endsWith('/*')) return path.startsWith(r.slice(0, -1))
    if (r.includes('*')) {
      const src = '^' + r.split('*').map((x: string) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$'
      return new RegExp(src).test(path)
    }
    return false
  })
}

function applyMounts(pack: any) {
  removeNodes(mountNodes)
  if (!pack || !Array.isArray(pack.mounts) || !pack.slots) return
  const path = currentPath()
  for (const m of pack.mounts) {
    if (!m || !routeMatch(m.routes, path)) continue
    const html = pack.slots[m.slot]
    if (typeof html !== 'string' || !html) continue
    const target = resolveTarget(m.target)
    if (target) insertNodes(target, html, m.position || 'append', mountNodes)
  }
}

function runRouteCallbacks(path: string) {
  removeNodes(routeNodes)
  inRouteCb = true
  for (const fn of routeHandlers) {
    try {
      fn(path)
    } catch (e) {
      console.error('[theme] onRoute 回调异常', e)
    }
  }
  inRouteCb = false
}

/**
 * 路由渲染与过渡动画完成后才有目标节点：挂载点分别试 100ms / 280ms 后生效，
 * 回调只在 280ms 时调一次（避免重复插入/重复绑定）。
 */
function scheduleRouteWork(pack: any, initial = false) {
  for (const t of routeTimers) clearTimeout(t)
  routeTimers = []
  const base = initial ? 120 : 100
  routeTimers.push(
    window.setTimeout(() => {
      if (mountedPackId === (pack?.id || '')) applyMounts(pack)
    }, base)
  )
  routeTimers.push(
    window.setTimeout(() => {
      if (mountedPackId !== (pack?.id || '')) return
      applyMounts(pack)
      runRouteCallbacks(currentPath())
    }, base + 180)
  )
}

function deactivateLayers() {
  if (hashListener && typeof window !== 'undefined') {
    window.removeEventListener('hashchange', hashListener)
    hashListener = null
  }
  for (const fn of layerCleanups) {
    try {
      fn()
    } catch (e) {
      console.error('[theme] 主题清理回调异常', e)
    }
  }
  layerCleanups = []
  routeHandlers = []
  for (const t of routeTimers) clearTimeout(t)
  routeTimers = []
  removeNodes(layerNodes)
  removeNodes(routeNodes)
  removeNodes(mountNodes)
  inRouteCb = false
  mountedPackId = ''
  layerState.error = ''
}

function makeLayerApi(pack: any) {
  return {
    root: document.documentElement,
    query: (sel: string): Element | null => resolveTarget(sel),
    /** 把 slots 里的 HTML 片段插到目标（返回插入的第一个元素，便于绑事件） */
    slot: (target: string | Element, name: string, position?: string): Element | null =>
      layerInsert(target, pack?.slots?.[name] || '', position || 'append'),
    /** 直接插入一段 HTML（同样受校验与自动清理管理） */
    add: (target: string | Element, html: string, position?: string): Element | null =>
      layerInsert(target, html, position || 'append'),
    /** 路由变化时回调（含首次）；在回调里新增的节点换页自动清理 */
    onRoute: (fn: (path: string) => void) => {
      if (typeof fn === 'function') routeHandlers.push(fn)
    },
    /** 主题被切换/关闭时执行，用来移除自己绑的全局监听、定时器等 */
    onCleanup: (fn: () => void) => {
      if (typeof fn === 'function') layerCleanups.push(fn)
    }
  }
}

function activateLayers(pack: any) {
  deactivateLayers()
  if (typeof document === 'undefined' || typeof window === 'undefined') return
  mountedPackId = pack?.id || ''
  hashListener = () => scheduleRouteWork(pack, false)
  window.addEventListener('hashchange', hashListener)
  if (!pack) return

  if (typeof pack.js === 'string' && pack.js.trim()) {
    try {
      const fn = new Function('api', `"use strict";\n${pack.js}`)
      fn(makeLayerApi(pack))
    } catch (e: any) {
      layerState.error = `主题脚本执行失败：${e?.message || e}`
      console.error('[theme] 主题脚本执行失败', e)
    }
  }
  scheduleRouteWork(pack, true)
}

/** 应用挂载完成后调用一次（boot.ts）：启动主题的 DOM / 脚本层 */
export function mountThemeLayers(): void {
  if (layersActive) {
    activateLayers(packs.get(themeState.packId))
    return
  }
  layersActive = true
  activateLayers(packs.get(themeState.packId))
}

function apply() {
  const root = document.documentElement
  const resolved = resolvedMode()
  const pack = packs.get(themeState.packId)

  clearManaged()

  if (pack) {
    const set = pack.colors?.[resolved] || {}
    for (const [k, v] of Object.entries(set)) {
      if (k === 'extras' || typeof v !== 'string') continue
      setProp(`--md-${k}`, v)
    }
    const extras = set.extras || {}
    for (const [k, v] of Object.entries(extras)) {
      if (k === 'course' || typeof v !== 'string') continue
      setProp(`--erke-${k}`, v)
    }
    if (pack.shape && typeof pack.shape === 'object') {
      for (const [k, v] of Object.entries(pack.shape)) {
        if (typeof v === 'string') setProp(`--${k}`, v)
      }
    }
    const shadows = pack.shadows?.[resolved] || {}
    for (const [k, v] of Object.entries(shadows)) {
      if (typeof v === 'string') setProp(`--shadow-${k}`, v)
    }
  }

  root.dataset.theme = resolved
  root.dataset.themePack = themeState.packId
  root.style.colorScheme = resolved
  applyCss(pack && typeof pack.css === 'string' ? pack.css : '')
  if (layersActive && mountedPackId !== (pack?.id || '')) activateLayers(pack)

  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) {
    const fallback = resolved === 'dark' ? '#0f172a' : '#2563eb'
    const color = pack
      ? resolved === 'dark'
        ? pack.colors?.dark?.surface
        : pack.colors?.light?.primary
      : fallback
    meta.setAttribute('content', String(color || fallback))
  }

  for (const fn of listeners) {
    try {
      fn({ ...themeState })
    } catch {
      /* 单个订阅者异常不影响其它 */
    }
  }
}

/** 启动最先调用（同步）：恢复模式与主题包并立刻应用，避免首屏闪色 */
export function initTheme(): void {
  if (inited) return
  inited = true

  customPacks = loadCustom()
  for (const p of customPacks) packs.set(p.id, p)

  const saved = readJson<Partial<ThemeState> | null>(STATE_KEY, null)
  if (saved && (saved.mode === 'light' || saved.mode === 'dark' || saved.mode === 'auto')) {
    themeState.mode = saved.mode
    themeState.packId = typeof saved.packId === 'string' ? saved.packId : DEFAULT_ID
  } else {
    // 旧版只有 light/dark/auto 一个键，没有主题包概念
    let legacy = ''
    try {
      legacy = localStorage.getItem(LEGACY_MODE_KEY) || ''
    } catch {
      legacy = ''
    }
    themeState.mode = legacy === 'dark' || legacy === 'light' || legacy === 'auto' ? legacy : 'light'
    themeState.packId = DEFAULT_ID
    persistState()
    try {
      localStorage.removeItem(LEGACY_MODE_KEY)
    } catch {
      /* 忽略 */
    }
  }

  if (typeof window !== 'undefined' && window.matchMedia) {
    media = window.matchMedia('(prefers-color-scheme: dark)')
    try {
      media.addEventListener('change', () => {
        if (themeState.mode === 'auto') apply()
      })
    } catch {
      // 老 WebView 只有 addListener
      ;(media as any).addListener?.(() => {
        if (themeState.mode === 'auto') apply()
      })
    }
  }

  apply()
}

export function registerPack(pack: any, opts: { builtin?: boolean } = {}): void {
  const res = validateTheme(pack)
  if (!res.ok) {
    throw new Error(`主题包不合法：${res.errors.slice(0, 3).join('；')}`)
  }
  packs.set(pack.id, pack)
  if (opts.builtin) builtinIds.add(pack.id)
  // 启动时先 initTheme（那时 builtin 包还没注册），注册到当前选中的包就立刻重放一次
  if (inited && themeState.packId === pack.id) apply()
}

export interface ThemeOrigin {
  x: number
  y: number
}

let themeFadeTimer: ReturnType<typeof setTimeout> | null = null
let activeVt: any = null

function reducedMotion(): boolean {
  try {
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function ensureVtStyle(): void {
  if (document.getElementById('erke-vt-style')) return
  const style = document.createElement('style')
  style.id = 'erke-vt-style'
  style.textContent = `
::view-transition-old(root),::view-transition-new(root){animation:none;mix-blend-mode:normal}
::view-transition-old(root){z-index:1}
::view-transition-new(root){z-index:2;animation:erke-vt-in var(--m-theme,320ms) var(--ease-standard) both}
@keyframes erke-vt-in{from{clip-path:circle(0 at var(--vt-x,50%) var(--vt-y,50%))}to{clip-path:circle(var(--vt-r,120vmax) at var(--vt-x,50%) var(--vt-y,50%))}}
`
  document.head.appendChild(style)
}

/**
 * 主题切换的视觉层（不改变主题逻辑）：
 * 1. 支持 View Transitions 且用户未开启减少动态效果：从点击位置圆形扩散换肤，连点会取消上一次；
 * 2. 不支持时：短暂给 html 加 theme-fading，让颜色平滑过渡；
 * 3. 首次启动/程序化切换（无 origin）或减少动态效果：直接生效，不播放动画。
 */
function applyWithThemeMotion(origin?: ThemeOrigin): void {
  if (typeof document === 'undefined') {
    apply()
    return
  }
  const root = document.documentElement
  if (!origin || reducedMotion()) {
    apply()
    return
  }
  const startVT = (document as any).startViewTransition
  if (typeof startVT === 'function') {
    try {
      activeVt?.skipTransition?.()
      const vw = window.innerWidth || 360
      const vh = window.innerHeight || 640
      const r = Math.ceil(Math.hypot(Math.max(origin.x, vw - origin.x), Math.max(origin.y, vh - origin.y)))
      root.style.setProperty('--vt-x', `${Math.round(origin.x)}px`)
      root.style.setProperty('--vt-y', `${Math.round(origin.y)}px`)
      root.style.setProperty('--vt-r', `${r}px`)
      ensureVtStyle()
      const vt = startVT.call(document, () => apply())
      activeVt = vt
      if (vt?.finished?.finally) {
        vt.finished.finally(() => {
          if (activeVt === vt) activeVt = null
        })
      }
      return
    } catch {
      /* 能力不可用或调用失败时退回淡色过渡 */
    }
  }
  root.classList.add('theme-fading')
  apply()
  if (themeFadeTimer) clearTimeout(themeFadeTimer)
  themeFadeTimer = setTimeout(() => {
    root.classList.remove('theme-fading')
    themeFadeTimer = null
  }, 380)
}

export function setMode(mode: ThemeMode, origin?: ThemeOrigin): void {
  if (mode !== 'light' && mode !== 'dark' && mode !== 'auto') return
  if (themeState.mode === mode) return
  themeState.mode = mode
  persistState()
  if (inited) applyWithThemeMotion(origin)
}

export function setPack(packId: string, origin?: ThemeOrigin): boolean {
  if (packId !== DEFAULT_ID && !packs.has(packId)) return false
  if (themeState.packId === packId) return true
  themeState.packId = packId
  persistState()
  if (inited) applyWithThemeMotion(origin)
  return true
}

export function getThemeState(): ThemeState {
  return { mode: themeState.mode, packId: themeState.packId }
}

export function onThemeChange(cb: (s: ThemeState) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function listPacks(): ThemeSummary[] {
  return [...packs.values()].map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description || '',
    author: p.author || '',
    custom: !builtinIds.has(p.id),
    scripted: !!(p.js || (Array.isArray(p.mounts) && p.mounts.length)),
    preferMode: p.preferMode === 'dark' || p.preferMode === 'light' || p.preferMode === 'auto' ? p.preferMode : undefined,
    swatches: {
      primary: (p.preferMode === 'dark' ? p.colors?.dark : p.colors?.light)?.primary || '#2563eb',
      surface: (p.preferMode === 'dark' ? p.colors?.dark : p.colors?.light)?.surface || '#ffffff',
      accent: (p.preferMode === 'dark' ? p.colors?.dark : p.colors?.light)?.accent || '#e8734a'
    }
  }))
}

/** 把模型输出的 ```json 围栏/前后废话剥掉，只取 JSON 主体 */
export function extractThemeJson(text: string): string {
  const t = String(text || '').trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t)
  const body = fence ? fence[1].trim() : t
  try {
    JSON.parse(body)
    return body
  } catch {
    const s = body.indexOf('{')
    const e = body.lastIndexOf('}')
    return s >= 0 && e > s ? body.slice(s, e + 1) : body
  }
}

export interface ImportResult {
  ok: boolean
  errors: string[]
  pack?: { id: string; name: string }
  /** 仅提醒、不拦截的项（例如对比度不足） */
  warnings?: string[]
  /** 含 slots / mounts / js 时先返回它，确认来源可信后再带 allowLayers 二次调用 */
  needsConfirm?: boolean
  risks?: string[]
}

/** 导入主题：校验 →（含 HTML/脚本层时二次确认）→ 存本地 → 注册并立即切换 */
export function importTheme(text: string, opts: { allowLayers?: boolean } = {}): ImportResult {
  let obj: any
  try {
    obj = JSON.parse(extractThemeJson(text))
  } catch (e: any) {
    return { ok: false, errors: [`JSON 解析失败：${e?.message || e}`] }
  }
  const res = validateTheme(obj)
  if (!res.ok) return { ok: false, errors: res.errors.slice(0, 12) }
  if (obj.id === DEFAULT_ID) return { ok: false, errors: ['id=default 是内置主题保留标识，请让 AI 换一个 id'] }
  if (builtinIds.has(obj.id)) return { ok: false, errors: [`id=${obj.id} 与内置主题重复，请换一个 id`] }

  const risks: string[] = []
  if (obj.js) risks.push('主题包含脚本（js）：会修改界面结构并处理交互')
  if (obj.slots && Object.keys(obj.slots).length) risks.push('主题包含自定义 HTML 片段（slots）：会新增界面元素')
  if (Array.isArray(obj.mounts) && obj.mounts.length) risks.push('主题包含结构插入规则（mounts）：会在页面指定位置改写布局')
  if (risks.length && !opts.allowLayers) {
    return { ok: false, errors: [], needsConfirm: true, risks, warnings: res.warnings }
  }

  const i = customPacks.findIndex((p) => p.id === obj.id)
  if (i >= 0) customPacks[i] = obj
  else customPacks.push(obj)
  persistCustom()
  packs.set(obj.id, obj)
  // 覆盖同 id 的自定义主题时 packId 没变，apply() 不会重挂图层，需要在切换前记下来
  const samePack = themeState.packId === obj.id
  setPack(obj.id)
  if (layersActive && samePack) activateLayers(obj)
  return { ok: true, errors: [], pack: { id: obj.id, name: obj.name }, warnings: res.warnings }
}

export function removeCustomPack(id: string): boolean {
  if (builtinIds.has(id)) return false
  const i = customPacks.findIndex((p) => p.id === id)
  if (i < 0) return false
  customPacks.splice(i, 1)
  persistCustom()
  packs.delete(id)
  if (themeState.packId === id) setPack(DEFAULT_ID)
  return true
}

/**
 * 课表课程配色。主题包提供 extras.course 时按课程名哈希取色板；
 * 否则沿用旧版 hsl 算法，保证没有课程色板的主题也不难看。
 */
export function courseColor(name: string): { bg: string; fg: string; bar: string } {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
  const pack = packs.get(themeState.packId)
  const list = pack?.colors?.[resolvedMode()]?.extras?.course
  if (Array.isArray(list) && list.length && typeof list[0] === 'object') {
    const it = list[h % list.length]
    if (it && it.bg && it.fg && it.bar) return { bg: it.bg, fg: it.fg, bar: it.bar }
  }
  return { bg: `hsl(${h} 72% 95%)`, fg: `hsl(${h} 55% 32%)`, bar: `hsl(${h} 62% 54%)` }
}

/** 读主题扩展分类色（--erke-cat-*），给「我的」五育维度之类用 */
export function themeExtra(name: string, fallback = ''): string {
  if (typeof document === 'undefined') return fallback
  const v = document.documentElement.style.getPropertyValue(`--erke-${name}`)
  return v ? v.trim() : fallback
}
