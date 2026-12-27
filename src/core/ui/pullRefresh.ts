/**
 * 下拉 / 上滑刷新（页面到顶继续下拉、到底继续上滑触发重新加载）。
 *
 * 首页日程、二课列表、我的活动共用同一套手势与状态，避免每处复制一份阻尼、震动、回弹逻辑：
 *   - 下拉：仅页面已在顶部（scrollY <= 0）时响应；上滑：仅页面已滚到底部时响应；
 *   - 拖动时内容跟手位移（阻尼 0.45x，最多 96px），松手带过渡回弹；
 *   - 到达阈值轻震一次，松手触发 refresh()，完成后短暂显示「已刷新」。
 */
import { computed, onScopeDispose, ref, type CSSProperties } from 'vue'

export type PullState = '' | 'pull' | 'ready' | 'refreshing' | 'done'
export type PullDirection = 'up' | 'down'

export interface PullRefreshOptions {
  /** down=到顶下拉刷新（默认），up=到底上滑刷新 */
  direction?: PullDirection
  /** 触发刷新的拖动距离（px） */
  trigger?: number
}

export function usePullRefresh(
  refresh: () => Promise<unknown> | unknown,
  options: PullRefreshOptions = {}
) {
  const down = options.direction === 'down'
  const trigger = options.trigger ?? 70
  const state = ref<PullState>('')
  const offset = ref(0)
  let startY = 0
  let tracking = false
  let vibed = false
  let doneTimer: ReturnType<typeof setTimeout> | null = null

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
      default:
        return ''
    }
  })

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

  function onStart(e: TouchEvent) {
    if (state.value === 'refreshing') return
    if (!e.touches || e.touches.length !== 1) return
    if (!atEdge()) return
    tracking = true
    vibed = false
    startY = e.touches[0].clientY
    if (state.value === 'done') state.value = ''
  }

  function onMove(e: TouchEvent) {
    if (!tracking || !e.touches || !e.touches.length) return
    const currentY = e.touches[0].clientY
    // 统一成“已拉动距离”：下拉时手指下移为正，上滑时手指上移为正
    const dy = down ? currentY - startY : startY - currentY
    if (dy > 0 && atEdge()) {
      // 阻尼：越拉越沉，最多位移 96px
      offset.value = Math.min(96, dy * 0.45)
    } else if (dy < 4) {
      offset.value = 0
    }
    if (dy > 10 && atEdge()) {
      if (dy >= trigger) {
        if (state.value !== 'ready' && !vibed) {
          vibed = true
          try {
            navigator.vibrate?.(8)
          } catch {
            /* 不支持震动就算了 */
          }
        }
        state.value = 'ready'
      } else {
        state.value = 'pull'
      }
    } else if (dy < 4) {
      state.value = ''
    }
  }

  function onEnd() {
    if (!tracking) return
    tracking = false
    vibed = false
    if (state.value !== 'ready') {
      offset.value = 0
      if (state.value === 'pull') state.value = ''
      return
    }
    offset.value = 0
    void run()
  }

  async function run() {
    if (state.value === 'refreshing') return
    state.value = 'refreshing'
    offset.value = 0
    if (doneTimer) {
      clearTimeout(doneTimer)
      doneTimer = null
    }
    try {
      await refresh()
      state.value = 'done'
      doneTimer = setTimeout(() => {
        if (state.value === 'done') state.value = ''
        doneTimer = null
      }, 900)
    } catch {
      state.value = ''
    }
  }

  onScopeDispose(() => {
    if (doneTimer) clearTimeout(doneTimer)
  })

  return { state, offset, text, style, snap, onStart, onMove, onEnd, run }
}
