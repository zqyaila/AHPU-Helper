<script setup lang="ts">
/**
 * 通用底部弹层：遮罩渐显渐隐 + 面板从底部滑入/滑出（进入 290ms，退出 210ms）。
 * 顶部把手可向下拖动关闭：下拉越多遮罩越淡，过阈值关闭、否则自然回弹；
 * 只从把手起手，不影响面板内滚动、输入框和滚轮；closeOnMask=false（提交/批量中）时禁用拖动与遮罩关闭。
 * 打开期间向 sheetBack 注册返回键处理，物理返回键先关最上层弹层。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { pushSheetBack } from '@/core/ui/sheetBack'

const props = withDefaults(
  defineProps<{
    open: boolean
    label?: string
    /** 层级：底栏是 50，默认 100 足够盖住 */
    z?: number
    closeOnMask?: boolean
    /** 是否允许把手下拉关闭（默认允许；closeOnMask=false 时自动禁用） */
    dismissible?: boolean
  }>(),
  { label: '', z: 100, closeOnMask: true, dismissible: true }
)

const emit = defineEmits<{ (e: 'close'): void }>()

const panelEl = ref<HTMLElement | null>(null)
const dragY = ref(0)
const dragging = ref(false)
const maskDim = ref(1)

let startY = 0
let lastY = 0
let lastT = 0
let velocity = 0
let resetTimer: ReturnType<typeof setTimeout> | null = null
let unregisterBack: (() => void) | null = null

const canDrag = computed(() => props.dismissible && props.closeOnMask)
const rootStyle = computed(() => ({ zIndex: props.z, '--bs-mask': String(maskDim.value) }))
const panelStyle = computed(() => ({ '--bs-drag': `${dragY.value}px` }))

watch(
  () => props.open,
  (open) => {
    if (unregisterBack) {
      unregisterBack()
      unregisterBack = null
    }
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
    if (open) {
      dragY.value = 0
      dragging.value = false
      maskDim.value = 1
      unregisterBack = pushSheetBack(() => {
        if (props.closeOnMask && props.dismissible) emit('close')
      })
    } else {
      // 等离场动画结束再清位移，保留松手时的位置平滑滑出
      resetTimer = setTimeout(() => {
        dragY.value = 0
        dragging.value = false
        maskDim.value = 1
        resetTimer = null
      }, 260)
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  unregisterBack?.()
  if (resetTimer) clearTimeout(resetTimer)
})

function onGrabStart(e: TouchEvent) {
  if (!canDrag.value || e.touches.length !== 1) return
  dragging.value = true
  startY = e.touches[0].clientY
  lastY = startY
  lastT = performance.now()
  velocity = 0
}

function onGrabMove(e: TouchEvent) {
  if (!dragging.value) return
  if (e.touches.length !== 1) {
    endDrag(false)
    return
  }
  const y = e.touches[0].clientY
  const dy = Math.max(0, y - startY)
  dragY.value = dy
  const h = panelEl.value?.offsetHeight || 360
  maskDim.value = Math.max(0.15, 1 - dy / h)
  const now = performance.now()
  const dt = now - lastT
  if (dt > 0) velocity = (y - lastY) / dt
  lastY = y
  lastT = now
}

function onGrabEnd() {
  if (!dragging.value) return
  const h = panelEl.value?.offsetHeight || 360
  const far = dragY.value > Math.min(120, h * 0.28)
  const flick = velocity > 0.55 && dragY.value > 24
  endDrag(far || flick)
}

function endDrag(shouldClose: boolean) {
  if (!dragging.value && !shouldClose) return
  dragging.value = false
  if (shouldClose) {
    emit('close')
  } else {
    dragY.value = 0
    maskDim.value = 1
  }
}

function onMask() {
  if (props.closeOnMask) emit('close')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="bs">
      <div
        v-if="open"
        class="bs-root"
        :class="{ dragging }"
        :style="rootStyle"
        @click.self="onMask"
      >
        <div
          ref="panelEl"
          class="bs-panel"
          :style="panelStyle"
          role="dialog"
          aria-modal="true"
          :aria-label="label"
        >
          <div
            v-if="canDrag"
            class="bs-grab"
            aria-hidden="true"
            @touchstart.passive="onGrabStart"
            @touchmove.prevent="onGrabMove"
            @touchend="onGrabEnd"
            @touchcancel="endDrag(false)"
          >
            <i />
          </div>
          <slot />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.bs-root {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: transparent;
  transition: opacity var(--m-sheet-in) var(--ease-standard);
}
.bs-root::before {
  content: '';
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.42);
  opacity: var(--bs-mask, 1);
}

.bs-panel {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: var(--page-max-w, 640px);
  max-height: 84vh;
  overflow-y: auto;
  box-sizing: border-box;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 18px 18px calc(18px + var(--safe-bottom));
  transform: translateY(var(--bs-drag, 0px));
  transition: transform var(--m-sheet-in) var(--ease-emphasized);
}

/* 把手：只占用面板顶部留白的一条窄带，touch-action:none 避免与滚动冲突 */
.bs-grab {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: none;
  z-index: 2;
}
.bs-grab i {
  display: block;
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--md-on-surface-3);
  opacity: 0.45;
}

.bs-enter-from,
.bs-leave-to {
  opacity: 0;
}

/* 离场目标与拖动位移都走 transform 样式表，不在内联样式上覆盖，保证离场动画从手指位置继续 */
.bs-enter-from .bs-panel,
.bs-leave-to .bs-panel {
  transform: translateY(100%);
}

.bs-root.dragging::before,
.bs-root.dragging .bs-panel {
  transition: none;
}

/* 离开比进入快一点，减少等待；只在过渡中提升合成层 */
.bs-enter-active,
.bs-leave-active {
  will-change: opacity;
}
.bs-enter-active .bs-panel,
.bs-leave-active .bs-panel {
  will-change: transform;
}
.bs-leave-active {
  transition-duration: var(--m-sheet-out);
  transition-timing-function: var(--ease-standard);
  pointer-events: none;
}
.bs-leave-active .bs-panel {
  transition-duration: var(--m-sheet-out);
  transition-timing-function: var(--ease-standard);
}
@media (prefers-reduced-motion: reduce) {
  .bs-root,
  .bs-panel {
    transition: none;
  }
}
</style>
