/**
 * Qinglan Motion（青岚动效）基础工具：时长/缓动常量、减少动态效果、页面可见性、轻震与错峰。
 * 只放跨组件复用的纯逻辑与轻量 composable，具体动效仍优先用 CSS/Transition 完成。
 */
import { onMounted, onBeforeUnmount, onScopeDispose, ref, watch, type Ref } from 'vue'

/** 与 tokens.css 的 --m-* 保持一致的毫秒值（供 JS 计时/WAAPI 使用） */
export const MOTION_MS = {
  press: 85,
  release: 180,
  icon: 180,
  tab: 240,
  tabFast: 180,
  pageIn: 270,
  pageOut: 210,
  sheetIn: 290,
  sheetOut: 210,
  dialog: 240,
  dialogOut: 180,
  collapse: 230,
  list: 200,
  stagger: 30,
  theme: 320
} as const

/** 会话级一次性标记：列表/日程入场动画只在本次 App 会话首次展示时播放 */
export const motionSession = { indexAgenda: false, homeTabs: new Set<string>() }

export const EASE = {
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  emphasized: 'cubic-bezier(0.22, 1, 0.36, 1)',
  natural: 'cubic-bezier(0.16, 1, 0.3, 1)',
  spring: 'cubic-bezier(0.34, 1.18, 0.64, 1)',
  exit: 'cubic-bezier(0.4, 0, 1, 1)'
} as const

/** 当前系统是否开启「减少动态效果」 */
export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** 响应式减少动态效果偏好（监听系统切换，组件卸载自动解绑） */
export function useReducedMotion(): Ref<boolean> {
  const reduced = ref(prefersReducedMotion())
  let mq: MediaQueryList | null = null
  const onChange = () => {
    reduced.value = !!mq?.matches
  }
  onMounted(() => {
    try {
      mq = window.matchMedia('(prefers-reduced-motion: reduce)')
      reduced.value = mq.matches
      mq.addEventListener?.('change', onChange)
    } catch {
      /* 忽略 */
    }
  })
  onBeforeUnmount(() => {
    try {
      mq?.removeEventListener?.('change', onChange)
    } catch {
      /* 忽略 */
    }
  })
  return reduced
}

/** 页面是否可见（后台时暂停装饰动画） */
export function usePageVisible(): Ref<boolean> {
  const visible = ref(typeof document === 'undefined' ? true : document.visibilityState !== 'hidden')
  const onChange = () => {
    visible.value = document.visibilityState !== 'hidden'
  }
  onMounted(() => document.addEventListener('visibilitychange', onChange))
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', onChange))
  return visible
}

/** 列表错峰延迟（毫秒）：超过 maxItems 后不再继续累加，避免长列表尾部等待 */
export function staggerDelay(index: number, maxItems = 6, step = MOTION_MS.stagger): number {
  if (index < 0) return 0
  return Math.min(index, Math.max(0, maxItems - 1)) * step
}

/** 轻震反馈（不支持或用户关闭动画时静默忽略） */
export function safeVibrate(ms = 8): void {
  if (prefersReducedMotion()) return
  try {
    navigator.vibrate?.(ms)
  } catch {
    /* 忽略 */
  }
}

/** 延迟显示标记：条件持续为真超过 delay 毫秒才变 true（用于避免快速请求闪一下骨架屏），变假立即复位 */
export function useDelayedFlag(source: () => boolean, delay = 120): Ref<boolean> {
  const flag = ref(false)
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  watch(
    source,
    (on) => {
      if (!on) {
        clear()
        flag.value = false
        return
      }
      if (flag.value || timer) return
      timer = setTimeout(() => {
        timer = null
        flag.value = true
      }, delay)
    },
    { immediate: true }
  )
  onScopeDispose(() => {
    clear()
    flag.value = false
  })
  return flag
}

/** 下一次绘制后执行；返回取消函数（组件卸载/重复调用可取消） */
export function afterNextFrame(fn: () => void): () => void {
  let alive = true
  const raf = requestAnimationFrame(() => {
    if (alive) fn()
  })
  return () => {
    alive = false
    cancelAnimationFrame(raf)
  }
}
