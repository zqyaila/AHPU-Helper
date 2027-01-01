<script setup lang="ts">
/**
 * 外观设置（由主题模块贡献给设置页）。
 *
 * 模式与主题包正交；主题包是 GPT 生成的纯 JSON，粘贴或选文件导入，
 * 字段缺失/格式错误的包会被 validateTheme 拒绝；对比度不足只作为警告提醒、不拦截导入。
 */
import { computed, ref } from 'vue'
import {
  themeState,
  listPacks,
  setMode,
  setPack,
  importTheme,
  removeCustomPack,
  layerState,
  type ThemeMode,
  type ThemeSummary
} from '@/core/theme/engine'
import { REQUIRED_COLORS } from '@/core/theme/validate'
import { showConfirm } from '@/core/ui/dialog'
import { MINIMAL_THEME_TEXT } from './sample'

const packs = ref<ThemeSummary[]>(listPacks())
const currentPack = computed(() => themeState.packId)
const currentDesc = computed(() => packs.value.find((p) => p.id === currentPack.value)?.description || '')

const openImport = ref(false)
const openHelp = ref(false)
const jsonText = ref('')
const errors = ref<string[]>([])
const notice = ref('')
const warnList = ref<string[]>([])
const fileInput = ref<HTMLInputElement | null>(null)

/** 最小可用模板（来自 ./sample，含必须字段，已通过校验） */
const templatePretty = MINIMAL_THEME_TEXT

/** 导入必填清单的纯文本版（方便复制给 GPT 或留档） */
const CHECKLIST_TEXT = [
  '主题 JSON 必须是合法 JSON（无注释、无尾逗号、双引号），可以带代码围栏或前后说明文字。',
  '必须字段：schemaVersion=1、id（小写字母开头，1-32 位小写字母/数字/连字符，不能用 default / a-swiss / b-mist / c-night / d-campus）、name（非空，≤24 字）、colors.light、colors.dark。',
  `colors.light 与 colors.dark 各必须包含这 ${REQUIRED_COLORS.length} 个颜色键（值必须是 #RRGGBB）：${REQUIRED_COLORS.join('、')}`,
  '对比度建议（仅提醒、不拦截）：正文 on-surface 对 surface/surface-1/2/3 建议 ≥7:1；次要文字 on-surface-2 建议 ≥4.5:1；按钮/容器内文字 on-primary、on-primary-container、on-secondary-container、on-tertiary-container、on-error/success/warning/accent-container 建议 ≥4.5:1；主色/强调/错误/成功/警告/强调色及 secondary/tertiary 对 surface 建议 ≥3:1；outline 对 surface 建议 ≥1.15:1、对 surface-1 ≥1.12:1；surface-3 对 surface ≥1.08:1。不达标只会在导入后列出提醒，仍可正常使用。',
  '可选字段：author、description、preferMode（light/dark/auto）、shape（radius-xs/sm/md/lg/xl/full）、shadows（light/dark 的 1/2/3 阴影）、colors.<mode>.extras（cat-de/zhi/ti/mei/lao/he 对 surface ≥3:1；course 为 6-10 项 {bg,fg,bar}，fg 对 bg ≥4.5:1）、css（≤30000 字符，自动加 !important；禁 @import、</style>、javascript:、expression(、url(http)）、slots（≤24 个 HTML 片段，禁 script/iframe/style/link/内联事件）、mounts（≤20 条声明式插入）、js（≤20000 字符主题脚本，禁网络/eval/cookie/localStorage/window.open/改 location）。'
].join('\n')

function toggleHelp() {
  openHelp.value = !openHelp.value
}

/** 复制文本：优先 Clipboard API，失败退回 textarea + execCommand */
async function copyText(text: string, okMsg: string) {
  let ok = false
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok) {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.left = '-9999px'
      ta.style.top = '0'
      document.body.appendChild(ta)
      ta.select()
      ok = document.execCommand('copy')
      document.body.removeChild(ta)
    } catch {
      ok = false
    }
  }
  notice.value = ok ? okMsg : '复制失败，请长按文本手动选择复制'
  window.setTimeout(() => {
    if (notice.value === okMsg) notice.value = ''
  }, 2600)
}

function copyTemplate() {
  copyText(MINIMAL_THEME_TEXT, '已复制最小主题模板 JSON')
}
function copyChecklist() {
  copyText(CHECKLIST_TEXT, '已复制必填字段清单')
}
function fillTemplate() {
  jsonText.value = MINIMAL_THEME_TEXT
  openImport.value = true
  errors.value = []
  warnList.value = []
  notice.value = '已填入模板：改 id、name 和颜色后即可「校验并应用」'
}

const MODES: { key: ThemeMode; label: string }[] = [
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
  { key: 'auto', label: '跟随系统' }
]

function refresh() {
  packs.value = listPacks()
}

function originOf(e?: Event) {
  const m = e as MouseEvent | undefined
  if (m && Number.isFinite(m.clientX) && Number.isFinite(m.clientY)) return { x: m.clientX, y: m.clientY }
  return undefined
}

function choose(id: string, e?: Event) {
  if (!setPack(id, originOf(e))) return
  notice.value = ''
  errors.value = []
  warnList.value = []
}

function toggleImport() {
  openImport.value = !openImport.value
  errors.value = []
  notice.value = ''
  warnList.value = []
}

function pickFile() {
  fileInput.value?.click()
}

function onFile(e: Event) {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0]
  if (!f) return
  const reader = new FileReader()
  reader.onload = () => {
    jsonText.value = String(reader.result || '')
    errors.value = []
  }
  reader.readAsText(f)
  el.value = ''
}

async function doImport() {
  errors.value = []
  notice.value = ''
  warnList.value = []
  if (!jsonText.value.trim()) {
    errors.value = ['先粘贴主题 JSON，或选择一个 .json 文件']
    return
  }
  let res = importTheme(jsonText.value)
  if (!res.ok && res.needsConfirm) {
    const risks = (res.risks || []).map((r) => `· ${r}`).join('\n')
    const ok = await showConfirm({
      title: '该主题包含 HTML / 脚本层',
      message:
        `${risks}\n\n脚本会在页面内运行以修改页面结构和交互，校验会拦截常见危险调用，但请确认来源可信（优先用你自己让 GPT 生成的主题）。\n\n继续导入并应用？`,
      icon: 'warning',
      danger: true,
      okText: '继续导入'
    })
    if (!ok) return
    res = importTheme(jsonText.value, { allowLayers: true })
  }
  if (!res.ok) {
    errors.value = res.errors.length ? res.errors : ['导入失败']
    return
  }
  refresh()
  warnList.value = res.warnings || []
  notice.value = `已应用主题：${res.pack?.name}（${res.pack?.id}）${warnList.value.length ? ` · ${warnList.value.length} 条对比度提醒（仅提醒，不影响使用）` : ''}`
  jsonText.value = ''
  openImport.value = false
}

async function del(p: ThemeSummary) {
  const sure = await showConfirm({
    title: '删除自定义主题',
    message: `删除自定义主题「${p.name}」？`,
    danger: true,
    okText: '删除'
  })
  if (!sure) return
  if (removeCustomPack(p.id)) {
    refresh()
    notice.value = `已删除自定义主题：${p.name}`
  }
}
</script>

<template>
  <section class="card sec">
    <div class="sec-hd">
      <h2>外观</h2>
      <div class="hd-ops">
        <button class="import-toggle" @click="toggleHelp">{{ openHelp ? '收起帮助' : '导入帮助' }}</button>
        <button class="import-toggle" @click="toggleImport">{{ openImport ? '收起' : '主题导入' }}</button>
      </div>
    </div>
    <p class="sec-desc">
      深浅模式与主题包相互独立。主题包不只是配色：可用 css 整套换肤，还可用 slots / mounts / js 新增界面元素、重排结构与绑定交互（不只是改样式）。
    </p>

    <!-- 深浅模式 -->
    <div class="chips">
      <button
        v-for="m in MODES"
        :key="m.key"
        class="chip-opt"
        :class="{ on: themeState.mode === m.key }"
        @click="setMode(m.key, originOf($event))"
      >
        {{ m.label }}
      </button>
    </div>

    <!-- 主题包 -->
    <div class="pack-grid">
      <div
        v-for="p in packs"
        :key="p.id"
        class="pack"
        :class="{ on: p.id === currentPack }"
        role="button"
        tabindex="0"
        @click="choose(p.id, $event)"
        @keydown.enter="choose(p.id, $event)"
      >
        <span class="dots">
          <i :style="{ background: p.swatches.surface }" />
          <i :style="{ background: p.swatches.primary }" />
          <i :style="{ background: p.swatches.accent }" />
        </span>
        <span class="pack-name">{{ p.name }}</span>
        <span class="pack-tag">{{ p.custom ? '自定义' : '内置' }}{{ p.scripted ? ' · 含结构/脚本' : '' }}</span>
        <span v-if="p.id === currentPack" class="tick">✓</span>
        <button v-if="p.custom" class="del" @click.stop="del(p)">删除</button>
      </div>
    </div>
    <p v-if="currentDesc" class="pack-desc">{{ currentDesc }}</p>

    <!-- 导入主题帮助：必须要素 / 可选字段 / 可复制的最小模板 -->
    <div v-if="openHelp" class="help">
      <div class="help-h">
        <b>导入主题帮助</b>
        <button class="mini primary" @click="copyTemplate">复制模板 JSON</button>
      </div>

      <h4>必须包含（缺字段或格式不对会被拒绝；对比度不达标只提醒）</h4>
      <ul class="help-list">
        <li><code>schemaVersion</code>：固定为 <code>1</code></li>
        <li><code>id</code>：小写字母开头，1–32 位小写字母/数字/连字符；不能用内置保留的 <code>default</code>、<code>b-mist</code>、<code>c-night</code>、<code>d-campus</code></li>
        <li><code>name</code>：主题名，非空，最多 24 字（建议 ≤8 个汉字）</li>
        <li><code>colors.light</code>、<code>colors.dark</code>：浅色与深色各一套，每套都必须包含下面 36 个键，值只能是 <code>#RRGGBB</code></li>
      </ul>
      <div class="tok-grid">
        <code v-for="k in REQUIRED_COLORS" :key="k">{{ k }}</code>
      </div>
      <p class="help-note">
        对比度建议（只是提醒，不是硬性要求）：正文 ≥7:1；次要文字 ≥4.5:1；按钮与容器内文字 ≥4.5:1；主色 / 强调色 / 图标 ≥3:1；outline 对 surface ≥1.15:1、对 surface-1 ≥1.12:1；surface-3 对 surface ≥1.08:1。不达标不会阻止导入，应用后会在下方列出提醒。
      </p>

      <h4>可以包含（全部可选，不需要就删掉）</h4>
      <ul class="help-list">
        <li><code>author</code>（≤40 字）、<code>description</code>（≤200 字）、<code>preferMode</code>（<code>"light"</code> / <code>"dark"</code> / <code>"auto"</code>，首次选中该主题时自动应用）</li>
        <li><code>shape</code>：圆角 <code>radius-xs</code> / <code>radius-sm</code> / <code>radius-md</code> / <code>radius-lg</code> / <code>radius-xl</code> / <code>radius-full</code>，值为 <code>px</code> 或 <code>rem</code></li>
        <li><code>shadows</code>：<code>{ "light": { "1": "…", "2": "…", "3": "…" }, "dark": { … } }</code>，值为 CSS 阴影</li>
        <li><code>colors.&lt;mode&gt;.extras</code>：分类色 <code>cat-de</code> / <code>cat-zhi</code> / <code>cat-ti</code> / <code>cat-mei</code> / <code>cat-lao</code> / <code>cat-he</code>（对 surface ≥3:1）；课程色板 <code>course</code>：6–10 项 <code>{ "bg", "fg", "bar" }</code>（fg 对 bg ≥4.5:1）</li>
        <li><code>css</code>：整套 UI 样式（≤30000 字符），注入后自动加 <code>!important</code> 覆盖组件样式；禁 <code>@import</code>、<code>&lt;/style&gt;</code>、<code>javascript:</code>、<code>expression(</code>、外链 <code>url(http…)</code>。可用变量：<code>--md-*</code>、<code>--erke-*</code>、<code>--radius-*</code>、<code>--shadow-*</code>、<code>--page-max-w</code>、<code>--tabbar-h</code>、<code>--row-h</code>、<code>--wcol-h</code>、<code>--cover-filter</code></li>
        <li><code>slots</code>：自带 HTML 片段（最多 24 个，单个 ≤8000、总计 ≤40000 字符）；禁 <code>&lt;script&gt;</code>、<code>&lt;iframe&gt;</code>、<code>&lt;style&gt;</code>、<code>&lt;link&gt;</code>、内联事件（<code>onclick=</code> 等）、<code>javascript:</code></li>
        <li><code>mounts</code>：声明式插入 <code>[{ "slot": "片段名", "target": "CSS选择器", "position": "prepend|append|before|after", "routes": ["/index"] }]</code>（最多 20 条，position 默认 append，routes 省略 = 所有页面）</li>
        <li><code>js</code>：主题脚本（≤20000 字符），参数 <code>api</code> 提供 <code>query / slot / add / onRoute / onCleanup</code>；禁 <code>fetch</code> / <code>XMLHttpRequest</code> / <code>WebSocket</code> / <code>eval</code> / <code>new Function</code> / 动态 <code>import()</code> / <code>cookie</code> / <code>localStorage</code> / <code>window.open</code> / 修改 <code>location</code>。含 slots / mounts / js 的主题导入前会弹二次确认</li>
      </ul>

      <h4>最小可用模板（复制后改 id、name、颜色即可）</h4>
      <pre class="help-code">{{ templatePretty }}</pre>
      <div class="help-ops">
        <button class="mini primary" @click="copyTemplate">复制模板 JSON</button>
        <button class="mini" @click="fillTemplate">填入导入框</button>
        <button class="mini" @click="copyChecklist">复制必填清单</button>
      </div>
      <p class="help-note">
        支持粘贴带 json 代码围栏或前后带说明文字的回复；必须是合法 JSON（无注释、无尾逗号、双引号）。完整说明与给 GPT 的提示词见 docs/模块化设计/03-给GPT的主题设计提示词.md。
      </p>
    </div>

    <!-- 导入 GPT 生成的主题 -->
    <div v-if="openImport" class="import">
      <textarea
        v-model="jsonText"
        class="json-input"
        rows="8"
        spellcheck="false"
        placeholder="粘贴主题 JSON（GPT 生成的也可；含带代码围栏的整段输出）。可选 css 字段可改变整套 UI 样式"
      />
      <div class="import-ops">
        <button class="mini" @click="pickFile">选择 .json 文件</button>
        <button class="mini primary" @click="doImport">校验并应用</button>
        <input ref="fileInput" type="file" accept=".json,application/json,text/plain" hidden @change="onFile" />
      </div>
      <p class="hint">
        主题=配色/圆角/阴影 + css（整套换肤）+ 可选 slots / mounts / js（新增组件、改结构、交互）。含 HTML/脚本的主题导入前会二次确认；字段缺失、颜色格式错误或含非法代码会被拒绝并列出原因；对比度不达标只提醒、不拦截。提示词见 docs/模块化设计/03-给GPT的主题设计提示词.md。
      </p>
      <ul v-if="errors.length" class="errs">
        <li v-for="(e, i) in errors" :key="i">{{ e }}</li>
      </ul>
    </div>

    <p v-if="notice" class="notice">{{ notice }}</p>
    <ul v-if="warnList.length" class="warns">
      <li v-for="(w, i) in warnList" :key="i">{{ w }}</li>
    </ul>
    <p v-if="layerState.error" class="errs layer-err">{{ layerState.error }}</p>
  </section>
</template>

<style scoped>
.sec {
  padding: 16px;
  margin-bottom: 12px;
}
.sec-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sec-hd h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}
.sec-desc {
  margin: 4px 0 12px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.import-toggle {
  flex: none;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-full);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--md-primary);
  background: var(--md-primary-container);
}
.chips {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.chip-opt {
  height: 34px;
  padding: 0 15px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  font-weight: 600;
  border: 1px solid transparent;
  transition:
    background-color var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard),
    border-color var(--m-icon) var(--ease-standard),
    transform var(--m-press) var(--ease-standard);
}
.chip-opt:active { transform: scale(0.96); }
.chip-opt.on {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: var(--md-primary);
}

.pack-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 14px;
}
.pack {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  padding: 12px 12px 10px;
  border-radius: var(--radius-md);
  border: 1.5px solid var(--md-outline);
  background: var(--md-surface-1);
  text-align: left;
  transition: border-color var(--m-icon) var(--ease-standard), background var(--m-icon) var(--ease-standard), transform var(--m-press) var(--ease-standard);
}
.pack:active { transform: scale(0.98); }
@media (prefers-reduced-motion: reduce) { .pack:active, .chip-opt:active { transform: none; } }
.pack.on {
  border-color: var(--md-primary);
  background: var(--md-primary-container);
}
.dots {
  display: flex;
  gap: 4px;
}
.dots i {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--md-outline);
}
.pack-name {
  padding-right: 18px;
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.38;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.pack.on .pack-name {
  color: var(--md-on-primary-container);
}
.pack-tag {
  padding-right: 36px;
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.pack.on .pack-tag {
  color: var(--md-on-primary-container);
  opacity: 0.75;
}
.tick {
  position: absolute;
  top: 8px;
  right: 10px;
  font-size: 13px;
  font-weight: 700;
  color: var(--md-primary);
}
.del {
  position: absolute;
  right: 8px;
  bottom: 7px;
  padding: 2px 6px;
  font-size: 10.5px;
  border-radius: var(--radius-full);
  color: var(--md-error);
  background: var(--md-error-container);
}
.pack-desc {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.import {
  margin-top: 14px;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--md-surface-2);
}
.json-input {
  width: 100%;
  padding: 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--md-outline);
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.5;
  resize: vertical;
  outline: none;
}
.json-input:focus {
  border-color: var(--md-primary);
}
.import-ops {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.mini {
  height: 34px;
  padding: 0 14px;
  border-radius: var(--radius-full);
  font-size: 12.5px;
  font-weight: 600;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border: 1px solid var(--md-outline);
}
.mini.primary {
  border-color: transparent;
  background: var(--md-primary);
  color: var(--md-on-primary);
}
.hint {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.errs {
  margin: 8px 0 0;
  padding: 8px 10px 8px 24px;
  border-radius: var(--radius-sm);
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 11.5px;
  line-height: 1.6;
}
.layer-err {
  margin-top: 10px;
}
.hd-ops {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.help {
  margin-top: 14px;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--md-surface-2);
  border: 1px solid var(--md-outline);
}
.help-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.help-h b {
  font-size: 13.5px;
  color: var(--md-on-surface);
}
.help h4 {
  margin: 12px 0 5px;
  font-size: 12px;
  font-weight: 700;
  color: var(--md-on-surface);
}
.help-list {
  margin: 0;
  padding-left: 16px;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--md-on-surface-2);
}
.help-list li + li {
  margin-top: 3px;
}
.help-list code,
.tok-grid code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border: 1px solid color-mix(in srgb, var(--md-outline) 70%, transparent);
  word-break: break-all;
}
.tok-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0 4px;
}
.help-note {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.65;
  color: var(--md-on-surface-3);
}
.help-code {
  margin: 6px 0 0;
  padding: 10px;
  max-height: 220px;
  overflow: auto;
  border-radius: var(--radius-sm);
  background: var(--md-surface);
  border: 1px solid var(--md-outline);
  color: var(--md-on-surface);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  line-height: 1.5;
  white-space: pre;
  -webkit-overflow-scrolling: touch;
}
.help-ops {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.warns {
  margin: 10px 0 0;
  padding: 8px 10px 8px 24px;
  border-radius: var(--radius-sm);
  background: var(--md-warning-container);
  color: var(--md-on-warning-container);
  font-size: 11.5px;
  line-height: 1.65;
}
.notice {
  margin: 12px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-success);
}
</style>
