/**
 * 活动封面共享元素转场（增强项，失败自动退回普通转场）。
 *
 * 仅在以下条件全部满足时播放：
 *  - 来源卡片封面存在且有效，目标封面已真实加载（complete + naturalWidth）
 *  - 活动 ID 一致、当前账号未切换、记录时间在 1.8 秒内
 *  - 浏览器支持 Web Animations API，用户未开启减少动态效果
 * 不发起任何额外网络请求（复用同一个图片地址），不改变路由与数据加载逻辑。
 */
import { prefersReducedMotion } from './index'

export interface CoverOrigin {
  acid: string
  uid: string
  src: string
  rect: { left: number; top: number; width: number; height: number }
  radius: number
  at: number
}

let pending: CoverOrigin | null = null
/** 返回列表时的反向记录：详情封面当前位置 → 列表卡片封面 */
let pendingReturn: CoverOrigin | null = null

function radiusOf(el: Element | null): number {
  if (!el) return 12
  try {
    const raw = getComputedStyle(el).borderRadius || ''
    const n = parseFloat(raw)
    return Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 12
  } catch {
    return 12
  }
}

/** 卡片点击时记住封面位置（只有图片已加载并且布局有效才记录） */
export function rememberCover(acid: string, uid: string, img: HTMLImageElement | null, host?: Element | null): void {
  if (!acid || !img || !img.complete || !img.naturalWidth) {
    pending = null
    return
  }
  const r = img.getBoundingClientRect()
  if (r.width < 8 || r.height < 8) {
    pending = null
    return
  }
  pending = {
    acid,
    uid,
    src: img.currentSrc || img.src,
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    radius: radiusOf(host || img.parentElement),
    at: Date.now()
  }
}

export function clearCover(): void {
  pending = null
  pendingReturn = null
}

/** 详情页卸载前记录封面当前位置（仅当图片已加载、有有效位置且在视口内） */
export function rememberReturnCover(acid: string, uid: string, img: HTMLImageElement | null, host?: Element | null): void {
  if (!acid || !img || !img.complete || !img.naturalWidth) {
    pendingReturn = null
    return
  }
  const r = img.getBoundingClientRect()
  const vh = typeof window !== 'undefined' ? window.innerHeight : 0
  if (r.width < 8 || r.height < 8 || r.bottom <= 0 || (vh && r.top >= vh)) {
    pendingReturn = null
    return
  }
  pendingReturn = {
    acid,
    uid,
    src: img.currentSrc || img.src,
    rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    radius: radiusOf(host || img.parentElement),
    at: Date.now()
  }
}

/** 列表卡片查找匹配的反向记录（不消费；同一活动可能有多张卡片，先确认可用再消费） */
export function peekReturnCover(acid: string, uid: string): CoverOrigin | null {
  const p = pendingReturn
  if (!p) return null
  if (Date.now() - p.at > 1800) {
    pendingReturn = null
    return null
  }
  if (p.acid !== acid || p.uid !== uid) return null
  return p
}

/** 消费反向记录（校验 acid/uid/时效/同一对象），成功返回 true */
export function consumeReturnCover(acid: string, uid: string): boolean {
  const p = peekReturnCover(acid, uid)
  if (!p) return false
  pendingReturn = null
  return true
}

/** 详情页读取并消费一次记录；ID/账号不匹配或超时都作废 */
export function consumeCover(acid: string, uid: string): CoverOrigin | null {
  const p = pending
  pending = null
  if (!p || p.acid !== acid || p.uid !== uid) return null
  if (Date.now() - p.at > 1800) return null
  return p
}

/** 把目标封面从来源位置无缝放大到自身位置；返回取消函数；条件不满足返回 null（不修改目标） */
export function playCoverMorph(origin: CoverOrigin, target: HTMLImageElement): (() => void) | null {
  if (prefersReducedMotion()) return null
  if (typeof document === 'undefined' || !target || typeof target.animate !== 'function') return null
  const src = target.currentSrc || target.src
  if (!src || src !== origin.src) return null
  const to = target.getBoundingClientRect()
  if (to.width < 8 || to.height < 8) return null
  try {
    const layer = document.createElement('div')
    layer.className = 'm-cover-morph'
    layer.setAttribute('aria-hidden', 'true')
    const cs = getComputedStyle(target)
    layer.style.cssText = [
      'position:fixed',
      'left:0',
      'top:0',
      'z-index:400',
      'pointer-events:none',
      'overflow:hidden',
      `width:${origin.rect.width}px`,
      `height:${origin.rect.height}px`,
      `transform:translate3d(${origin.rect.left}px,${origin.rect.top}px,0)`,
      `border-radius:${origin.radius}px`,
      'transform-origin:0 0',
      'background:var(--md-surface-2)',
      'will-change:transform'
    ].join(';')
    const img = document.createElement('img')
    img.src = origin.src
    img.alt = ''
    img.style.cssText = [
      'width:100%',
      'height:100%',
      'object-fit:cover',
      'display:block',
      `filter:${cs.filter && cs.filter !== 'none' ? cs.filter : 'none'}`
    ].join(';')
    layer.appendChild(img)

    const sx = to.width / origin.rect.width
    const sy = to.height / origin.rect.height
    const dx = to.left - origin.rect.left
    const dy = to.top - origin.rect.top
    const toRadius = Math.max(0, parseFloat(cs.borderTopLeftRadius || '0') || 0)

    target.style.visibility = 'hidden'
    document.body.appendChild(layer)

    const anim = layer.animate(
      [
        { transform: `translate3d(${origin.rect.left}px,${origin.rect.top}px,0) scale(1,1)`, borderRadius: `${origin.radius}px` },
        { transform: `translate3d(${dx + origin.rect.left}px,${dy + origin.rect.top}px,0) scale(${sx},${sy})`, borderRadius: `${toRadius / Math.max(sx, 0.01)}px` }
      ],
      { duration: 300, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
    )

    let finished = false
    const cleanup = () => {
      if (finished) return
      finished = true
      clearTimeout(guard)
      layer.remove()
      target.style.visibility = ''
    }
    // 动画事件缺失或页面切后台时也必须清理，不能留下残影或一直隐藏的封面
    const guard = setTimeout(cleanup, 460)
    anim.onfinish = cleanup
    if (anim.finished?.catch) anim.finished.catch(cleanup)
    return () => {
      try {
        anim.cancel()
      } catch {
        /* 忽略 */
      }
      cleanup()
    }
  } catch {
    return null
  }
}
