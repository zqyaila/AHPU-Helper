/**
 * 共享滑动指示器（底栏胶囊、分段控制、日期条等复用）。
 *
 * 只通过 transform: translate3d 移动固定尺寸的指示块（避免动 left/width/height），
 * 位置按目标元素与容器的实际 getBoundingClientRect 计算，兼容任意数量/顺序/隐藏/窗口尺寸变化。
 * 首次定位不做动画，避免挂载时从错误位置飞入；连续切换直接改变目标，不排队。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties, type Ref } from 'vue'
import { MOTION_MS } from './index'

export interface SlidingIndicatorOptions {
  /** 指示块尺寸（与 CSS 中一致）；不传则取目标元素的尺寸 */
  size?: () => { width: number; height: number } | null
  /** 目标元素在容器内的偏移微调 */
  offsetY?: number
}

export function useSlidingIndicator(
  container: Ref<HTMLElement | null>,
  target: () => HTMLElement | null,
  deps: () => unknown,
  options: SlidingIndicatorOptions = {}
) {
  const ready = ref(false)
  const moving = ref(false)
  const x = ref(0)
  const y = ref(0)
  const width = ref(0)
  const height = ref(0)
  let ro: ResizeObserver | null = null
  let observedTarget: HTMLElement | null = null
  let moveTimer: ReturnType<typeof setTimeout> | null = null
  let raf = 0
  let lastX = 0
  let lastY = 0

  function stopStretch() {
    moving.value = false
    if (moveTimer) {
      clearTimeout(moveTimer)
      moveTimer = null
    }
  }

  function measure(animate: boolean) {
    const box = container.value
    const el = target()
    if (!box || !el) return
    const br = box.getBoundingClientRect()
    const er = el.getBoundingClientRect()
    if (!er.width || !er.height) return
    const size = options.size?.() || { width: er.width, height: er.height }
    width.value = size.width
    height.value = size.height
    x.value = er.left - br.left + (er.width - size.width) / 2
    y.value = er.top - br.top + (size.height - er.height) / 2 + (options.offsetY || 0)

    const changed = Math.abs(x.value - lastX) > 0.5 || Math.abs(y.value - lastY) > 0.5
    lastX = x.value
    lastY = y.value
    if (!ready.value) {
      ready.value = true
      return
    }
    if (animate && changed) {
      // 移动时轻微横向拉伸，到位后恢复（只用于小元素指示器）
      moving.value = true
      if (moveTimer) clearTimeout(moveTimer)
      moveTimer = setTimeout(() => {
        moving.value = false
        moveTimer = null
      }, Math.max(120, MOTION_MS.tab - 80))
    }
    observeTarget(el)
  }

  function schedule(animate = true) {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => measure(animate))
  }

  function observeTarget(el: HTMLElement) {
    if (!ro || observedTarget === el) return
    if (observedTarget) ro.unobserve(observedTarget)
    observedTarget = el
    ro.observe(el)
  }

  const style = computed<CSSProperties>(() => {
    if (!ready.value) return { opacity: '0', transform: 'translate3d(0,0,0)', width: `${width.value}px`, height: `${height.value}px` }
    return {
      width: `${width.value}px`,
      height: `${height.value}px`,
      transform: `translate3d(${x.value}px, ${y.value}px, 0)`
    }
  })

  watch(
    deps,
    () => {
      schedule(true)
    },
    { flush: 'post' }
  )

  function onResize() {
    schedule(false)
  }

  onMounted(async () => {
    await nextTick()
    if (container.value && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => schedule(false))
      ro.observe(container.value)
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('orientationchange', onResize)
    // 首次定位不带过渡
    measure(false)
  })

  onBeforeUnmount(() => {
    cancelAnimationFrame(raf)
    stopStretch()
    ro?.disconnect()
    ro = null
    window.removeEventListener('resize', onResize)
    window.removeEventListener('orientationchange', onResize)
  })

  return { style, ready, moving, sync: (animate = true) => schedule(animate) }
}
