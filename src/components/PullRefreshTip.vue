<script setup lang="ts">
/**
 * 上滑刷新的浮动提示条：固定在底栏上方，挂在 body 上，
 * 避免被页面根节点的跟手位移 transform 影响 fixed 定位。
 * 状态：pull（箭头）→ ready（箭头翻转）→ refreshing（圆环）→ done（对勾）→ hidden。
 */
import type { PullState } from '@/core/ui/pullRefresh'

withDefaults(defineProps<{ state: PullState; text: string; placement?: 'top' | 'bottom' }>(), {
  placement: 'bottom'
})
</script>

<template>
  <Teleport to="body">
    <Transition name="pull-fade">
      <div v-if="state" class="pull-tip" :class="[state, placement]" role="status" aria-live="polite">
        <span class="pull-ico" aria-hidden="true">
          <svg v-if="state === 'done'" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <path d="m5 12.5 4.5 4.5L19 7.5" />
          </svg>
          <b v-else-if="state === 'error'" class="pull-err">!</b>
          <span v-else-if="state === 'refreshing'" class="pull-spin" />
          <svg v-else class="pull-arrow" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 5v14M6 13l6 6 6-6" />
          </svg>
        </span>
        <span>{{ text }}</span>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.pull-tip {
  --from-y: 6px;
  position: fixed;
  left: 50%;
  bottom: calc(var(--tabbar-h, 58px) + var(--safe-bottom, 0px) + 14px);
  transform: translate(-50%, 0);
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
  transition:
    background var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard);
}
.pull-tip.top {
  top: calc(var(--safe-top, 0px) + 14px);
  bottom: auto;
  --from-y: -6px;
}
.pull-tip.ready {
  background: var(--md-inverse-surface, var(--md-on-surface));
  color: var(--md-inverse-on-surface, var(--md-surface));
}
.pull-tip.done {
  background: var(--md-success, var(--md-primary));
  color: var(--md-on-primary);
}
.pull-tip.error {
  background: var(--md-error);
  color: var(--md-on-error, #fff);
}
.pull-err {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1.6px solid currentColor;
  font-size: 10px;
  line-height: 1;
}
.pull-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: none;
}
.pull-arrow {
  transform: rotate(0deg);
  transition: transform var(--m-icon) var(--ease-spring);
}
.pull-tip.ready .pull-arrow {
  transform: rotate(180deg);
}
.pull-tip.refreshing .pull-arrow,
.pull-tip.done .pull-arrow {
  transform: rotate(180deg);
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
  transition:
    opacity var(--m-icon) var(--ease-standard),
    transform var(--m-icon) var(--ease-natural);
}
.pull-fade-enter-from,
.pull-fade-leave-to {
  opacity: 0;
  transform: translate(-50%, var(--from-y));
}
@media (prefers-reduced-motion: reduce) {
  .pull-arrow {
    transition: none;
  }
}
</style>
