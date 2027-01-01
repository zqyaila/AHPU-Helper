<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { tabItems } from '@/store/tabOrder'
import { useSlidingIndicator } from '@/core/motion/useSlidingIndicator'

const props = defineProps<{ active: string }>()
const router = useRouter()

const icons: Record<string, string> = {
  home: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-6h5v6"/></svg>`,
  search: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 9.5h17M8 3v3.5M16 3v3.5"/></svg>`,
  mine: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="4.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="6" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="6" rx="1.6"/></svg>`,
  leave: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h9l4 4V20.5H6z"/><path d="M15 3.5v4h4"/><path d="M9 13h6M9 16.5h4"/></svg>`,
  edu: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 12 4l9 4.5-9 4.5z"/><path d="M7 11.5v4.2c1.3 1.2 3 1.8 5 1.8s3.7-.6 5-1.8v-4.2"/><path d="M21 8.5V14"/></svg>`,
  gear: `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 14.5c.3-.8.3-1.7 0-2.5l1.7-1.3-1.8-3.1-2 .8c-.6-.5-1.3-.9-2-1.1l-.3-2.1h-3.6l-.3 2.1c-.7.2-1.4.6-2 1.1l-2-.8-1.8 3.1L4.6 12c-.3.8-.3 1.7 0 2.5l-1.7 1.3 1.8 3.1 2-.8c.6.5 1.3.9 2 1.1l.3 2.1h3.6l.3-2.1c.7-.2 1.4-.6 2-1.1l2 .8 1.8-3.1z"/></svg>`
}

/**
 * 底栏：顺序/数量由「设置 → 底栏顺序」和模块开关决定，不写死固定栏数。
 * 选中胶囊是唯一的共享滑动指示器，按当前激活按钮的实际位置计算。
 */
const items = computed(() => tabItems())
const barEl = ref<HTMLElement | null>(null)
const indicator = useSlidingIndicator(
  barEl,
  () => barEl.value?.querySelector<HTMLElement>('.tab.on .ico') || null,
  () => [props.active, items.value.map((it) => it.key).join(',')]
)
const capsuleStyle = indicator.style
const capsuleReady = indicator.ready
const capsuleMoving = indicator.moving

function go(to: string) {
  router.push(to)
}
</script>

<template>
  <nav ref="barEl" class="tabbar" aria-label="主导航">
    <span
      class="tab-capsule"
      :class="{ ready: capsuleReady }"
      :style="capsuleStyle"
      aria-hidden="true"
    >
      <i :class="{ moving: capsuleMoving }" />
    </span>
    <button
      v-for="it in items"
      :key="it.key"
      class="tab"
      :class="{ on: active === it.key }"
      :data-mkey="it.key"
      :aria-current="active === it.key ? 'page' : undefined"
      @click="go(it.to)"
    >
      <span class="ico" aria-hidden="true" v-html="icons[it.icon || it.key]" />
      <span class="lbl">{{ it.label }}</span>
    </button>
  </nav>
</template>

<style scoped>
.tabbar {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0;
  width: 100%;
  max-width: var(--page-max-w, 640px);
  height: calc(var(--tabbar-h) + var(--safe-bottom));
  padding-bottom: var(--safe-bottom);
  display: flex;
  align-items: stretch;
  background: var(--md-surface);
  border-top: 1px solid var(--md-outline);
  z-index: 50;
}

/* 共享滑动胶囊：外层只负责位移，内层负责拉伸，互不覆盖 transform */
.tab-capsule {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 0;
  pointer-events: none;
  opacity: 0;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  transition: transform var(--m-tab) var(--ease-natural);
}
.tab-capsule.ready {
  opacity: 1;
}
.tab-capsule i {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: inherit;
  transform: scaleX(1);
  transition: transform var(--m-release) var(--ease-spring);
}
.tab-capsule i.moving {
  transform: scaleX(1.1);
}

.tab {
  flex: 1;
  min-width: 0;
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--md-on-surface-3);
  transition: color var(--m-icon) var(--ease-standard);
}

.tab.on {
  color: var(--md-primary);
}

.tab:active {
  color: var(--md-primary);
}

.ico {
  position: relative;
  display: flex;
  padding: 3px 15px;
  border-radius: var(--radius-full);
  line-height: 0;
  transform: translateY(0) scale(1);
  transition:
    color var(--m-icon) var(--ease-standard),
    transform var(--m-release) var(--ease-spring);
}

.tab.on .ico {
  color: var(--md-on-primary-container);
  transform: translateY(-1.5px) scale(1);
}

.tab:not(:disabled):active .ico {
  transform: translateY(-1px) scale(0.92);
  transition-duration: var(--m-press);
  transition-timing-function: var(--ease-standard);
}

.lbl {
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.2px;
  transition: color var(--m-icon) var(--ease-standard);
  white-space: nowrap;
}

.tab.on .lbl {
  font-weight: 700;
}
</style>
