<script setup lang="ts">
/**
 * 上滑刷新的浮动提示条：固定在底栏上方，挂在 body 上，
 * 避免被页面根节点的跟手位移 transform 影响 fixed 定位。
 */
import type { PullState } from '@/core/ui/pullRefresh'

withDefaults(defineProps<{ state: PullState; text: string; placement?: 'top' | 'bottom' }>(), {
  placement: 'bottom'
})
</script>

<template>
  <Teleport to="body">
    <Transition name="pull-fade">
      <div v-if="state" class="pull-tip" :class="[state, placement]">
        <span v-if="state === 'refreshing'" class="pull-spin" />
        <span>{{ text }}</span>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.pull-tip {
  position: fixed;
  left: 50%;
  bottom: calc(var(--tabbar-h, 58px) + var(--safe-bottom, 0px) + 14px);
  transform: translateX(-50%);
  z-index: 55;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 14px;
  border-radius: 999px;
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 8px 20px -8px color-mix(in srgb, var(--md-primary) 70%, transparent);
  pointer-events: none;
  white-space: nowrap;
}
.pull-tip.top {
  top: calc(var(--safe-top, 0px) + 14px);
  bottom: auto;
}
.pull-tip.ready {
  background: var(--md-inverse-surface, var(--md-on-surface));
  color: var(--md-inverse-on-surface, var(--md-surface));
}
.pull-tip.done {
  background: var(--md-success, var(--md-primary));
  color: var(--md-on-primary);
}
.pull-spin {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, currentColor 30%, transparent);
  border-top-color: currentColor;
  animation: spin 0.8s linear infinite;
}
.pull-fade-enter-active,
.pull-fade-leave-active {
  transition: opacity var(--motion-leave) var(--ease-standard);
}
.pull-fade-enter-from,
.pull-fade-leave-to {
  opacity: 0;
}
</style>
