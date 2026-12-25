/**
 * 主题包校验（与 docs/模块化设计/validate-theme.mjs 同规则）。
 *
 * 注册内置包/导入自定义主题时都走这里；字段缺失/格式错误会被拒绝（errors），
 * 对比度不足只作为警告（warnings）提醒、不拦截导入。
 */
export const REQUIRED_COLORS = [
  'primary', 'on-primary', 'primary-container', 'on-primary-container',
  'secondary', 'on-secondary', 'secondary-container', 'on-secondary-container',
  'tertiary', 'on-tertiary', 'tertiary-container', 'on-tertiary-container',
  'surface', 'surface-1', 'surface-2', 'surface-3',
  'on-surface', 'on-surface-2', 'on-surface-3',
  'outline',
  'error', 'on-error', 'error-container', 'on-error-container',
  'success', 'on-success', 'success-container', 'on-success-container',
  'warning', 'on-warning', 'warning-container', 'on-warning-container',
  'accent', 'on-accent', 'accent-container', 'on-accent-container'
] as const

export const EXTRA_CATS = ['cat-de', 'cat-zhi', 'cat-ti', 'cat-mei', 'cat-lao', 'cat-he'] as const

const HEX = /^#[0-9a-fA-F]{6}$/
const SURFACES = ['surface', 'surface-1', 'surface-2', 'surface-3']

export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const lin = c.map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

export function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

type Rule = [string, string, number]

const RULES: Rule[] = [
  ...SURFACES.map((s): Rule => ['on-surface', s, 7]),
  ...SURFACES.map((s): Rule => ['on-surface-2', s, 4.5]),
  ['on-surface-3', 'surface', 2.4],
  ['on-surface-3', 'surface-1', 2.2],

  ['on-primary', 'primary', 4.5],
  ['on-primary-container', 'primary-container', 4.5],
  ['primary', 'surface', 3],
  ['secondary', 'surface', 3],
  ['secondary-container', 'surface', 1.1],
  ['on-secondary', 'secondary', 3],
  ['on-secondary-container', 'secondary-container', 4.5],
  ['tertiary', 'surface', 3],
  ['on-tertiary', 'tertiary', 3],
  ['on-tertiary-container', 'tertiary-container', 4.5],

  ['error', 'surface', 3],
  ['success', 'surface', 3],
  ['warning', 'surface', 3],
  ['accent', 'surface', 3],
  ['on-error-container', 'error-container', 4.5],
  ['on-success-container', 'success-container', 4.5],
  ['on-warning-container', 'warning-container', 4.5],
  ['on-accent-container', 'accent-container', 4.5],
  ['on-error', 'error', 3],
  ['on-success', 'success', 3],
  ['on-warning', 'warning', 3],
  ['on-accent', 'accent', 3],

  ['outline', 'surface', 1.15],
  ['outline', 'surface-1', 1.12],
  ['surface-1', 'surface', 1.01],
  ['surface-3', 'surface', 1.08]
]

function isObj(v: any): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export interface ThemeValidation {
  ok: boolean
  errors: string[]
  warnings: string[]
}

export function validateTheme(theme: any): ThemeValidation {
  const errors: string[] = []
  const warnings: string[] = []

  if (!isObj(theme)) return { ok: false, errors: ['主题包根节点必须是 JSON 对象'], warnings }
  if (theme.schemaVersion !== 1) errors.push('schemaVersion 必须是 1')
  if (typeof theme.id !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(theme.id)) {
    errors.push('id 必须是 1–32 位小写字母/数字/连字符，且以字母开头')
  }
  if (typeof theme.name !== 'string' || !theme.name.trim()) errors.push('name 不能为空')
  if (!isObj(theme.colors)) {
    errors.push('缺少 colors 对象')
    return { ok: false, errors, warnings }
  }

  for (const mode of ['light', 'dark'] as const) {
    const set = theme.colors[mode]
    if (!isObj(set)) {
      errors.push(`colors.${mode} 缺失`)
      continue
    }
    for (const k of REQUIRED_COLORS) {
      const v = set[k]
      if (v === undefined) errors.push(`colors.${mode} 缺少必需颜色：${k}`)
      else if (typeof v !== 'string' || !HEX.test(v)) errors.push(`colors.${mode}.${k} 必须是 #RRGGBB`)
    }
    for (const [fg, bg, min] of RULES) {
      const f = set[fg]
      const b = set[bg]
      if (typeof f !== 'string' || typeof b !== 'string' || !HEX.test(f) || !HEX.test(b)) continue
      const c = contrast(f, b)
      if (c < min) {
        warnings.push(`对比度提醒：colors.${mode}: ${fg} 在 ${bg} 上对比度 ${c.toFixed(2)}:1，低于建议值 ${min}:1`)
      }
    }
    if (set.extras !== undefined) {
      if (!isObj(set.extras)) {
        errors.push(`colors.${mode}.extras 必须是对象`)
      } else {
        for (const k of EXTRA_CATS) {
          const v = set.extras[k]
          if (v === undefined) continue
          if (typeof v !== 'string' || !HEX.test(v)) {
            errors.push(`colors.${mode}.extras.${k} 必须是 #RRGGBB`)
            continue
          }
          if (typeof set.surface === 'string' && HEX.test(set.surface) && contrast(v, set.surface) < 3) {
            warnings.push(`对比度提醒：colors.${mode}.extras.${k} 在 surface 上对比度不足建议值 3:1`)
          }
        }
        if (set.extras.course !== undefined) {
          const list = set.extras.course
          if (!Array.isArray(list) || list.length < 6 || list.length > 10) {
            errors.push(`colors.${mode}.extras.course 必须是 6–10 项的数组`)
          } else {
            list.forEach((it: any, i: number) => {
              if (!isObj(it) || !HEX.test(it.bg || '') || !HEX.test(it.fg || '') || !HEX.test(it.bar || '')) {
                errors.push(`colors.${mode}.extras.course[${i}] 需要 bg/fg/bar 三个 #RRGGBB`)
              } else if (contrast(it.fg, it.bg) < 4.5) {
                warnings.push(`对比度提醒：colors.${mode}.extras.course[${i}] 文字对比度不足建议值 4.5:1`)
              }
            })
          }
        }
      }
    }
  }

  if (theme.shape !== undefined) {
    if (!isObj(theme.shape)) errors.push('shape 必须是对象')
    else {
      for (const [k, v] of Object.entries(theme.shape)) {
        if (!/^radius-(xs|sm|md|lg|xl|full)$/.test(k)) warnings.push(`shape.${k} 不是已知圆角 token`)
        else if (typeof v !== 'string' || !/^\d+(\.\d+)?(px|rem)$/.test(v)) {
          errors.push(`shape.${k} 必须是 px/rem 长度（如 "16px"）`)
        }
      }
    }
  }
  if (theme.shadows !== undefined) {
    if (!isObj(theme.shadows)) errors.push('shadows 必须是对象')
    else {
      for (const mode of ['light', 'dark'] as const) {
        const s = theme.shadows[mode]
        if (s === undefined) continue
        if (!isObj(s)) {
          errors.push(`shadows.${mode} 必须是对象`)
          continue
        }
        for (const [k, v] of Object.entries(s)) {
          if (!['1', '2', '3'].includes(k)) warnings.push(`shadows.${mode}.${k} 不是已知阴影层级`)
          else if (typeof v !== 'string' || !v.trim()) errors.push(`shadows.${mode}.${k} 必须是非空 CSS 字符串`)
        }
      }
    }
  }

  if (theme.css !== undefined) {
    if (typeof theme.css !== 'string') {
      errors.push('css 必须是 CSS 字符串')
    } else {
      const css = theme.css
      if (css.length > 30000) errors.push('css 太长（上限 30000 字符）')
      if (/<\/style/i.test(css)) errors.push('css 不能包含 </style>')
      if (/@import\b/i.test(css)) errors.push('css 不支持 @import，请把样式直接写进来')
      if (/javascript\s*:/i.test(css)) errors.push('css 不支持 javascript: 地址')
      if (/expression\s*\(/i.test(css)) errors.push('css 不支持 expression()')
    }
  }


  // css 层不允许外链资源（App 常离线/弱网，也避免主题偷偷引入第三方资源）
  if (typeof theme.css === 'string' && /url\(\s*['"]?https?:/i.test(theme.css)) {
    errors.push('css 不允许外链资源（http/https），请改用渐变或内联 data URI')
  }

  // slots：主题自带的 HTML 片段（只能放内容与结构，脚本必须在 js 层）
  const HTML_BAD = [/<script/i, /<iframe/i, /<object/i, /<embed/i, /<link/i, /<style/i, /<meta/i, /\son[a-z]+\s*=/i, /javascript\s*:/i]
  let slots: Record<string, string> = {}
  if (theme.slots !== undefined) {
    if (!isObj(theme.slots)) {
      errors.push('slots 必须是 { 名称: HTML字符串 } 对象')
    } else {
      slots = theme.slots
      const keys = Object.keys(slots)
      if (keys.length > 24) errors.push('slots 最多 24 个')
      let total = 0
      for (const [k, v] of Object.entries(slots)) {
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(k)) errors.push(`slots 名称 "${k}" 不合法（小写字母开头，仅字母数字连字符，≤32 位）`)
        if (typeof v !== 'string') {
          errors.push(`slots.${k} 必须是 HTML 字符串`)
          continue
        }
        total += v.length
        if (v.length > 8000) errors.push(`slots.${k} 太长（单个上限 8000 字符）`)
        if (HTML_BAD.some((r) => r.test(v))) {
          errors.push(`slots.${k} 不允许包含 <script>/<iframe>/<style>/<link>/内联事件(onclick= 等)/javascript:`)
        }
      }
      if (total > 40000) errors.push('slots 总长度超过 40000 字符')
    }
  }

  // mounts：声明式把 slots 插到页面指定位置（按路由生效），不需要写 JS
  if (theme.mounts !== undefined) {
    if (!Array.isArray(theme.mounts)) {
      errors.push('mounts 必须是数组')
    } else {
      if (theme.mounts.length > 20) errors.push('mounts 最多 20 条')
      theme.mounts.forEach((m: any, i: number) => {
        if (!isObj(m)) {
          errors.push(`mounts[${i}] 必须是对象`)
          return
        }
        if (typeof m.slot !== 'string' || !(m.slot in slots)) errors.push(`mounts[${i}].slot 必须是 slots 里已定义的名字`)
        if (typeof m.target !== 'string' || !m.target.trim() || m.target.length > 160) {
          errors.push(`mounts[${i}].target 必须是有效的 CSS 选择器（≤160 字符）`)
        }
        const pos = m.position === undefined ? 'append' : m.position
        if (!['prepend', 'append', 'before', 'after'].includes(pos)) {
          errors.push(`mounts[${i}].position 只能是 prepend/append/before/after`)
        }
        if (m.routes !== undefined) {
          if (!Array.isArray(m.routes) || m.routes.some((r: any) => typeof r !== 'string' || !r.startsWith('/'))) {
            errors.push(`mounts[${i}].routes 必须是 ["/index"] 这种以 / 开头的路径数组（支持 "/detail/*" 前缀）`)
          }
        }
      })
    }
  }

  // js：主题脚本（DOM 层增删改 + 交互），运行在页面上下文，只允许可信来源
  if (theme.js !== undefined) {
    if (typeof theme.js !== 'string') {
      errors.push('js 必须是脚本字符串')
    } else {
      const js = theme.js
      if (js.length > 20000) errors.push('js 太长（上限 20000 字符）')
      const JS_BAD: [RegExp, string][] = [
        [/\beval\s*\(/, 'eval()'],
        [/\bnew\s+Function\b/, 'new Function'],
        [/\bfetch\s*\(/, 'fetch()（禁止网络请求）'],
        [/XMLHttpRequest/, 'XMLHttpRequest（禁止网络请求）'],
        [/WebSocket/, 'WebSocket（禁止网络请求）'],
        [/EventSource/, 'EventSource（禁止网络请求）'],
        [/\bimport\s*\(/, '动态 import（禁止加载外部代码）'],
        [/\brequire\s*\(/, 'require()'],
        [/document\.cookie/, 'document.cookie（禁止读取凭据）'],
        [/\blocalStorage\b/, 'localStorage（禁止读写应用数据，请用 api 或 DOM）'],
        [/\bsessionStorage\b/, 'sessionStorage'],
        [/\bindexedDB\b/, 'indexedDB'],
        [/window\.open\s*\(/, 'window.open()'],
        [/window\.location\s*=|location\.href\s*=[^=]|location\.(?:assign|replace)\s*\(/, '修改 location'],
      ]
      for (const [re, name] of JS_BAD) {
        if (re.test(js)) errors.push(`js 包含不允许的用法：${name}`)
      }
      try {
        // 只做语法检查，不执行
        new Function('api', `"use strict";\n${js}`)
      } catch (e: any) {
        errors.push(`js 语法错误：${e?.message || e}`)
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings }
}
