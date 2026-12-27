/**
 * 上滑刷新（拉到底部继续上滑触发重新加载）。
 *
 * 两个页面（二课列表 / 首页日程 / 我的活动）共用同一套手势与状态，
 * 避免每处复制一份阻尼、震动、回弹逻辑：
 *   - 仅当页面已滚到底部时才响应上滑；
 *   - 拖动时内容跟手位移（阻尼 0.45x，最多 96px），松手带过渡回弹；
 *   - 到达阈值轻震一次，松手触发 refresh()，完成后短暂显示「已刷新」。
 */
import { computed, onScopeDispose, ref, type CSSProperties } from 'vue'

export type PullState = '' | 'pull' | 'ready' | 'refreshing' | 'done'

export function usePullRefresh(refresh: () => Promise<unknown> | unknown, trigger = 70) {
  const state = ref<PullState>('')
  const offset = ref(0)
  let startY = 0
  let tracking = false
  let vibed = false
  let doneTimer: ReturnType<typeof setTimeout> | null = null

  const text = computed(() => {
    switch (state.value) {
      case 'pull':
        return '继续上滑刷新'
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
    offset.value > 0 ? { transform: `translateY(${-offset.value}px)` } : {}
  )
  /** 拖拽中不做过渡（跟手），其余状态启用过渡 */
  const snap = computed(() => state.value !== 'pull' && state.value !== 'ready')

  function atPageBottom(): boolean {
    const doc = document.documentElement
    return window.scrollY + window.innerHeight >= doc.scrollHeight - 12
  }

  function onStart(e: TouchEvent) {
    if (state.value === 'refreshing') return
    if (!e.touches || e.touches.length !== 1) return
    if (!atPageBottom()) return
    tracking = true
    vibed = false
    startY = e.touches[0].clientY
    if (state.value === 'done') state.value = ''
  }

  function onMove(e: TouchEvent) {
    if (!tracking || !e.touches || !e.touches.length) return
    const dy = startY - e.touches[0].clientY
    if (dy > 0 && atPageBottom()) {
      // 阻尼：越拉越沉，最多上移 96px
      offset.value = Math.min(96, dy * 0.45)
    } else if (dy < 4) {
      offset.value = 0
    }
    if (dy > 10 && atPageBottom()) {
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
