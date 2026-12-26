<script setup lang="ts">
/**
 * 通用底部弹层：遮罩淡入淡出 + 面板从底部滑入/滑出（进出都有动画）。
 * 打开时从 translateY(100%) 滑入；关闭时更快地滑回底部并卸掉节点。
 * 默认点击遮罩关闭，点击面板内部不关闭；`closeOnMask=false` 时（例如提交中）点遮罩不关闭。
 */
withDefaults(
  defineProps<{
    open: boolean
    label?: string
    /** 层级：底栏是 50，默认 100 足够盖住 */
    z?: number
    closeOnMask?: boolean
  }>(),
  { label: '', z: 100, closeOnMask: true }
)

const emit = defineEmits<{ (e: 'close'): void }>()

function onMask() {
  emit('close')
}
</script>

<template>
  <Teleport to="body">
    <Transition name="bs">
      <div
        v-if="open"
        class="bs-root"
        :style="{ zIndex: z }"
        @click.self="closeOnMask && onMask()"
      >
        <div class="bs-panel" role="dialog" aria-modal="true" :aria-label="label">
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
  background: rgba(15, 23, 42, 0.42);
  transition: opacity var(--motion-base, 200ms) var(--ease-standard, ease);
  will-change: opacity;
}

.bs-panel {
  width: 100%;
  max-width: var(--page-max-w, 640px);
  max-height: 84vh;
  overflow-y: auto;
  box-sizing: border-box;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border-radius: var(--radius-xl) var(--radius-xl) 0 0;
  padding: 18px 18px calc(18px + var(--safe-bottom));
  transform: translateY(0);
  transition: transform var(--motion-base, 200ms) var(--ease-emphasized, ease);
  will-change: transform;
}

.bs-enter-from,
.bs-leave-to {
  opacity: 0;
}

.bs-enter-from .bs-panel,
.bs-leave-to .bs-panel {
  transform: translateY(100%);
}

/* 离开比进入快一点，减少等待 */
.bs-leave-active {
  transition-duration: var(--motion-leave, 160ms);
}
.bs-leave-active .bs-panel {
  transition-duration: var(--motion-leave, 160ms);
  transition-timing-function: var(--ease-standard, ease);
}
</style>
