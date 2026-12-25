<script setup lang="ts">
/**
 * 全局确认 / 提示弹窗的渲染层（状态在 dialog.ts）。
 * 居中卡片 + 图标徽章 + 圆角按钮，配色全部取自主题变量，深浅色与导入主题自动适配。
 */
import { computed } from 'vue'
import { dialogState, settleDialog, type DialogIcon } from './dialog'

const s = computed(() => dialogState.value)

const ICONS: Record<DialogIcon, string> = {
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.2"/><path d="M12 7.4v.2"/>',
  success: '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.7 2.7L16 9.4"/>',
  warning: '<path d="M12 4.4 3.7 18.3a1 1 0 0 0 .85 1.5h14.9a1 1 0 0 0 .85-1.5L12 4.4Z"/><path d="M12 10v4"/><path d="M12 16.9v.2"/>',
  error: '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.4a2.6 2.6 0 1 1 3.9 2.2c-.9.6-1.4 1.1-1.4 2.1"/><path d="M12 16.6v.2"/>'
}
</script>

<template>
  <Teleport to="body">
    <Transition name="dlg">
      <div v-if="s" :key="s.id" class="dlg-mask" @click.self="settleDialog(false)">
        <div
          class="dlg-card"
          role="dialog"
          aria-modal="true"
          :aria-label="s.title"
          :class="{ danger: s.danger }"
        >
          <div class="dlg-head">
            <span class="dlg-icon" :class="'ic-' + s.icon">
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" v-html="ICONS[s.icon]" />
            </span>
            <h2 class="dlg-title">{{ s.title }}</h2>
            <p v-if="s.message" class="dlg-msg">{{ s.message }}</p>
          </div>

          <div class="dlg-acts" :class="{ single: s.kind === 'alert' }">
            <button v-if="s.kind === 'confirm'" class="dlg-btn ghost" @click="settleDialog(false)">
              {{ s.cancelText }}
            </button>
            <button
              class="dlg-btn main"
              :class="{ danger: s.kind === 'confirm' && s.danger }"
              @click="settleDialog(true)"
            >
              {{ s.okText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dlg-mask {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 26px 22px calc(var(--safe-bottom, 0px) + 26px);
  background: color-mix(in srgb, var(--md-on-surface) 36%, transparent);
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
  transition: opacity 0.2s ease;
  -webkit-tap-highlight-color: transparent;
}

.dlg-card {
  width: 100%;
  max-width: 328px;
  box-sizing: border-box;
  overflow: hidden;
  padding: 26px 22px 18px;
  border-radius: 26px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border: 1px solid color-mix(in srgb, var(--md-outline) 62%, transparent);
  box-shadow:
    0 28px 64px -16px rgba(0, 0, 0, 0.34),
    0 4px 14px rgba(0, 0, 0, 0.08);
  text-align: center;
  user-select: none;
}

.dlg-head {
  display: flex;
  flex-direction: column;
  align-items: center;
}

.dlg-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-bottom: 14px;
  border-radius: 18px;
  background: var(--md-primary-container);
  color: var(--md-primary);
}
.dlg-icon.ic-success {
  background: var(--md-success-container);
  color: var(--md-success);
}
.dlg-icon.ic-warning {
  background: var(--md-warning-container);
  color: var(--md-warning);
}
.dlg-icon.ic-error {
  background: var(--md-error-container);
  color: var(--md-error);
}
.dlg-icon.ic-question {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}
.dlg-icon.ic-info {
  background: var(--md-tertiary-container);
  color: var(--md-tertiary);
}

.dlg-title {
  margin: 0;
  max-width: 100%;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: -0.2px;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.dlg-card.danger .dlg-title {
  color: var(--md-on-surface);
}

.dlg-msg {
  margin: 8px 0 0;
  max-width: 100%;
  max-height: 46vh;
  overflow-y: auto;
  font-size: 13.5px;
  line-height: 1.68;
  color: var(--md-on-surface-2);
  white-space: pre-line;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.dlg-acts {
  display: flex;
  gap: 10px;
  margin-top: 22px;
}
.dlg-acts.single {
  display: block;
}
.dlg-acts.single .dlg-btn {
  width: 100%;
}

.dlg-btn {
  flex: 1;
  min-width: 0;
  min-height: 47px;
  padding: 8px 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  line-height: 1.25;
  border: none;
  border-radius: 15px;
  font-family: inherit;
  font-size: 14.5px;
  font-weight: 600;
  letter-spacing: 0.2px;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition:
    transform 0.12s ease,
    opacity 0.15s ease,
    background 0.15s ease;
  -webkit-tap-highlight-color: transparent;
}
.dlg-btn:active {
  transform: scale(0.965);
}

.dlg-btn.ghost {
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
}
.dlg-btn.ghost:active {
  background: var(--md-surface-3);
}

.dlg-btn.main {
  background: var(--md-primary);
  color: var(--md-on-primary);
  box-shadow: 0 8px 18px -8px color-mix(in srgb, var(--md-primary) 72%, transparent);
}
.dlg-btn.main.danger {
  background: var(--md-error);
  color: var(--md-on-error);
  box-shadow: 0 8px 18px -8px color-mix(in srgb, var(--md-error) 70%, transparent);
}

.dlg-enter-from,
.dlg-leave-to {
  opacity: 0;
}
.dlg-enter-active .dlg-card {
  animation: dlg-pop 0.28s cubic-bezier(0.2, 0.9, 0.3, 1.1);
}
.dlg-leave-active .dlg-card {
  transform: scale(0.96);
  opacity: 0.4;
  transition:
    transform 0.16s ease,
    opacity 0.16s ease;
}

@keyframes dlg-pop {
  from {
    transform: translateY(12px) scale(0.93);
    opacity: 0;
  }
  to {
    transform: translateY(0) scale(1);
    opacity: 1;
  }
}
</style>
