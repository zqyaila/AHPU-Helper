/**
 * 下拉 / 上滑刷新（页面到顶继续下拉、到底继续上滑触发重新加载）。
 *
 * 首页日程、二课列表、我的活动共用同一套手势与状态，避免每处复制一份阻尼、震动、回弹逻辑：
 *   - 下拉：仅页面已在顶部（scrollY <= 0）时响应；上滑：仅页面已滚到底部时响应；
 *   - 拖动时内容跟手位移：非线性阻尼，起步灵敏、越拉越沉，接近上限平滑减速（最多 96px）；
 *   - 松手带过渡回弹；到达阈值只轻震一次；touchcancel 只取消不触发刷新；
 *   - 多指触摸 / 横向滑动（方向锁定）只取消本次手势，不让页面卡在位移状态。
 */
import { computed, onScopeDispose, ref, type CSSProperties } from 'vue'

export type PullState = '' | 'pull' | 'ready' | 'refreshing' | 'done' | 'error'
export type PullDirection = 'up' | 'down'

export interface PullRefreshOptions {
  /** down=到顶下拉刷新（默认），up=到底上滑刷新 */
  direction?: PullDirection
  /** 触发刷新的拖动距离（px） */
  trigger?: number
  /** 最大位移（px） */
  max?: number
}

/** 非线性阻尼：位移 = max * d / (d + max * k)。d 很小时接近 1:1（跟手灵敏），d 越大越沉并渐近 max */
function damp(d: number, max: number): number {
  if (d <= 0) return 0
  return (max * d) / (d + max * 0.9)
}

export function usePullRefresh(
  refresh: () => Promise<unknown> | unknown,
  options: PullRefreshOptions = {}
) {
  const down = options.direction === 'down'
  const trigger = options.trigger ?? 70
  const max = options.max ?? 96
  const state = ref<PullState>('')
  const offset = ref(0)
  let startY = 0
  let startX = 0
  let tracking = false
  let locked: '' | 'v' | 'h' = ''
  let vibed = false
  let doneTimer: ReturnType<typeof setTimeout> | null = null
  let mounted = true

  const text = computed(() => {
    switch (state.value) {
      case 'pull':
        return down ? '下拉刷新' : '继续上滑刷新'
      case 'ready':
        return '松开刷新'
      case 'refreshing':
        return '正在刷新数据…'
      case 'done':
        return '已刷新'
      case 'error':
        return '刷新失败，请稍后重试'
      default:
        return ''
    }
  })
  /** 拖动进度 0~1，用于提示条上的小箭头/圆环进度 */
  const progress = computed(() => Math.min(1, offset.value / max))

  /** 绑定到页面根节点的跟手位移；松手后由 .pull-snap 过渡回弹 */
  const style = computed<CSSProperties>(() =>
    offset.value > 0 ? { transform: `translateY(${down ? offset.value : -offset.value}px)` } : {}
  )
  /** 拖拽中不做过渡（跟手），其余状态启用过渡 */
  const snap = computed(() => state.value !== 'pull' && state.value !== 'ready')

  function atEdge(): boolean {
    if (down) {
      const y = window.scrollY || document.documentElement.scrollTop || 0
      return y <= 0
    }
    const doc = document.documentElement
    return window.scrollY + window.innerHeight >= doc.scrollHeight - 12
  }

  function reset() {
    tracking = false
    locked = ''
    vibed = false
    offset.value = 0
    if (state.value === 'pull' || state.value === 'ready') state.value = ''
  }

  function onStart(e: TouchEvent) {
    if (state.value === 'refreshing') return
    if (!e.touches || e.touches.length !== 1) {
      reset()
      return
    }
    if (!atEdge()) return
    tracking = true
    locked = ''
    vibed = false
    startY = e.touches[0].clientY
    startX = e.touches[0].clientX
    if (state.value === 'done') state.value = ''
  }

  function onMove(e: TouchEvent) {
    if (!tracking) return
    if (!e.touches || e.touches.length !== 1) {
      // 多指加入：只取消本次手势，避免页面卡在位移状态
      reset()
      return
    }
    const currentY = e.touches[0].clientY
    const currentX = e.touches[0].clientX
    const dx = currentX - startX
    // 统一成“已拉动距离”：下拉时手指下移为正，上滑时手指上移为正
    const dy = down ? currentY - startY : startY - currentY

    // 方向锁定：先明显横向滑动就放弃刷新，把手势让给页面内的左右切换
    if (!locked) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        reset()
        return
      }
      if (Math.abs(dy) > 6) locked = 'v'
    }
    if (locked !== 'v') return

    if (dy > 0 && atEdge()) {
      offset.value = damp(dy, max)
      if (dy >= trigger) {
        if (!vibed) {
          vibed = true
          // 减少动态效果时连震动也一并静默
          try {
            if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) navigator.vibrate?.(8)
          } catch {
            /* 不支持震动就算了 */
          }
        }
        state.value = 'ready'
      } else {
        state.value = 'pull'
      }
    } else {
      offset.value = 0
      state.value = ''
    }
  }

  function onEnd() {
    if (!tracking) return
    tracking = false
    locked = ''
    vibed = false
    if (state.value !== 'ready') {
      offset.value = 0
      if (state.value === 'pull') state.value = ''
      return
    }
    offset.value = 0
    void run()
  }

  /** touchcancel：只取消，不触发刷新（即便已经拉到 ready 也丢弃本次手势） */
  function onCancel() {
    if (state.value === 'refreshing') return
    reset()
  }

  async function run() {
    if (state.value === 'refreshing') return
    state.value = 'refreshing'
    offset.value = 0
    if (doneTimer) {
      clearTimeout(doneTimer)
      doneTimer = null
    }
    const settle = (ok: boolean) => {
      if (!mounted) return
      state.value = ok ? 'done' : 'error'
      doneTimer = setTimeout(
        () => {
          if (state.value === 'done' || state.value === 'error') state.value = ''
          doneTimer = null
        },
        ok ? 900 : 1500
      )
    }
    try {
      // refresh 可返回 false 或 { ok: false } 表示失败（内部 catch / 局部错误），避免失败被显示成「已刷新」
      const result: unknown = await refresh()
      const failed =
        result === false ||
        (!!result && typeof result === 'object' && (result as { ok?: unknown }).ok === false)
      settle(!failed)
    } catch {
      settle(false)
    }
  }

  onScopeDispose(() => {
    mounted = false
    tracking = false
    if (doneTimer) clearTimeout(doneTimer)
    doneTimer = null
  })

  return { state, offset, text, progress, style, snap, onStart, onMove, onEnd, onCancel, run }
}
