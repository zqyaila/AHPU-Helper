<script setup lang="ts">
/**
 * 应用更新弹窗（状态与流程在 updatePrompt.ts）。
 * 比普通确认框更正式一点：版本号大字、更新说明列表、下载进度/速度/剩余时间。
 * 下载中可「后台下载」关掉弹窗继续下，也可「中断下载」保留进度稍后继续。
 */
import { computed } from 'vue'
import {
  updatePrompt,
  closeUpdatePrompt,
  startUpdate,
  pauseUpdate,
  installUpdate
} from '@/updatePrompt'

const p = computed(() => updatePrompt)

/** 更新说明：`- xxx` 解析成条目，其余按段落；去掉简易 markdown 记号 */
const parsed = computed(() => {
  const bullets: string[] = []
  const paras: string[] = []
  const clean = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
  for (const raw of (p.value.notes || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = /^[-*•·]\s*(.+)$/.exec(line)
    if (m) bullets.push(clean(m[1]))
    else paras.push(clean(line))
  }
  return { bullets, paras }
})

const pct = computed(() => Math.max(0, Math.min(100, Math.round(p.value.progress))))

function fmtBytes(n: number): string {
  if (!(n > 0)) return '0 KB'
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

const speedText = computed(() => {
  const s = p.value.speed
  if (!(s > 0)) return ''
  if (s >= 1048576) return `${(s / 1048576).toFixed(1)} MB/s`
  return `${Math.max(1, Math.round(s / 1024))} KB/s`
})

const etaText = computed(() => {
  const s = p.value.speed
  const total = p.value.total
  const received = p.value.received
  if (!(s > 0) || !(total > 0) || received >= total) return ''
  const sec = Math.max(1, Math.round((total - received) / s))
  if (sec < 60) return `剩余约 ${sec} 秒`
  return `剩余约 ${Math.floor(sec / 60)} 分 ${sec % 60} 秒`
})

const detail = computed(() => {
  if (p.value.phase === 'downloading') {
    if (!(p.value.total > 0)) return '正在连接更新服务器…'
    const parts = [`已下载 ${fmtBytes(p.value.received)} / ${fmtBytes(p.value.total)}`]
    if (speedText.value) parts.push(speedText.value)
    if (etaText.value) parts.push(etaText.value)
    return parts.join(' · ')
  }
  if (p.value.phase === 'paused') {
    return p.value.total > 0
      ? `已中断下载，已保留 ${pct.value}%（${fmtBytes(p.value.received)} / ${fmtBytes(p.value.total)}）`
      : '已中断下载'
  }
  if (p.value.phase === 'done') {
    return p.value.total > 0 ? `安装包已下载完成（${fmtBytes(p.value.total)}）` : '安装包已下载完成'
  }
  return ''
})

const tip = computed(() => {
  switch (p.value.phase) {
    case 'downloading':
      return '可以点「后台下载」关闭弹窗，下载会在后台继续；完成后通知栏点击安装'
    case 'paused':
      return '已下载的部分会保留，点「继续下载」会从断点接着下'
    case 'done':
      return '点「立即安装」打开系统安装器；如果没有自动弹出，可在通知栏点击安装通知'
    case 'error':
      return '已下载的部分会保留，点「重试」会从断点继续'
    default:
      return '应用内多线程下载并支持断点续传，完成后打开系统安装器'
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="upd">
      <div v-if="p.open" class="upd-mask" @click.self="closeUpdatePrompt()">
        <div class="upd-card" role="dialog" aria-modal="true" :aria-label="`发现新版本 v${p.version}`">
          <div class="upd-head">
            <span class="upd-ico">
              <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 15.5V5" />
                <path d="m7.5 9.5 4.5-4.5 4.5 4.5" />
                <path d="M4.5 19.5h15" />
              </svg>
            </span>
            <span class="upd-kicker">发现新版本</span>
            <h2 class="upd-ver">v{{ p.version }}</h2>
            <p class="upd-sub">
              当前 v{{ p.current }}<template v-if="p.size"> · {{ p.size }}</template>
            </p>
          </div>

          <div class="upd-body">
            <template v-if="parsed.bullets.length || parsed.paras.length">
              <div class="upd-sec-title"><i />本次更新</div>
              <div class="upd-notes">
                <p v-for="(t, i) in parsed.paras" :key="'p' + i" class="upd-para">{{ t }}</p>
                <div v-for="(t, i) in parsed.bullets" :key="'b' + i" class="upd-item">
                  <span class="dot" />
                  <span>{{ t }}</span>
                </div>
              </div>
            </template>

            <div v-if="p.phase === 'downloading' || p.phase === 'paused' || p.phase === 'done'" class="upd-progress">
              <div v-if="p.phase === 'downloading'" class="upd-status">
                <span class="spinner" />
                <span>正在下载更新</span>
              </div>
              <div class="upd-bar">
                <i :style="{ transform: `scaleX(${pct / 100})` }" />
              </div>
              <p class="upd-detail">{{ detail }}</p>
            </div>

            <p v-if="p.error" class="upd-err">{{ p.error }}</p>
          </div>

          <div class="upd-foot">
            <div class="upd-acts">
              <template v-if="p.phase === 'ready'">
                <button class="upd-btn ghost" @click="closeUpdatePrompt()">稍后再说</button>
                <button class="upd-btn main" @click="startUpdate()">立即更新</button>
              </template>
              <template v-else-if="p.phase === 'downloading'">
                <button class="upd-btn ghost" @click="closeUpdatePrompt()">后台下载</button>
                <button class="upd-btn danger" @click="pauseUpdate()">中断下载</button>
              </template>
              <template v-else-if="p.phase === 'paused'">
                <button class="upd-btn ghost" @click="closeUpdatePrompt()">稍后再说</button>
                <button class="upd-btn main" @click="startUpdate()">继续下载</button>
              </template>
              <template v-else-if="p.phase === 'done'">
                <button class="upd-btn ghost" @click="closeUpdatePrompt()">关闭</button>
                <button class="upd-btn main" @click="installUpdate()">立即安装</button>
              </template>
              <template v-else>
                <button class="upd-btn ghost" @click="closeUpdatePrompt()">稍后再说</button>
                <button class="upd-btn main" @click="startUpdate()">重试</button>
              </template>
            </div>
            <p class="upd-tip">{{ tip }}</p>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.upd-mask {
  position: fixed;
  inset: 0;
  z-index: 280;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 22px 20px calc(var(--safe-bottom, 0px) + 22px);
  background: color-mix(in srgb, var(--md-on-surface) 42%, transparent);
  transition: opacity var(--m-dialog) var(--ease-standard);
  -webkit-tap-highlight-color: transparent;
}

.upd-card {
  width: 100%;
  max-width: 348px;
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 28px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  border: 1px solid color-mix(in srgb, var(--md-outline) 62%, transparent);
  box-shadow:
    0 30px 70px -18px rgba(0, 0, 0, 0.38),
    0 4px 14px rgba(0, 0, 0, 0.08);
  user-select: none;
}

.upd-head {
  flex: none;
  padding: 24px 22px 16px;
  text-align: center;
  background: linear-gradient(
    165deg,
    color-mix(in srgb, var(--md-primary) 16%, var(--md-surface)) 0%,
    var(--md-surface) 78%
  );
}

.upd-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 54px;
  height: 54px;
  border-radius: 19px;
  background: var(--md-primary);
  color: var(--md-on-primary);
  box-shadow: 0 10px 22px -8px color-mix(in srgb, var(--md-primary) 78%, transparent);
}

.upd-kicker {
  display: block;
  margin-top: 12px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 2px;
  color: var(--md-primary);
}

.upd-ver {
  margin: 4px 0 0;
  font-size: 25px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: -0.4px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.upd-sub {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.upd-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 22px 0;
}

.upd-sec-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  color: var(--md-on-surface-2);
  letter-spacing: 0.3px;
}
.upd-sec-title i {
  width: 3px;
  height: 11px;
  border-radius: 2px;
  background: var(--md-primary);
}

.upd-notes {
  margin-top: 8px;
  padding: 12px 14px;
  border-radius: 16px;
  background: var(--md-surface-2);
  max-height: 188px;
  overflow-y: auto;
  font-size: 13px;
  line-height: 1.62;
  color: var(--md-on-surface-2);
  text-align: left;
}

.upd-para {
  margin: 0 0 6px;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.upd-para:last-child {
  margin-bottom: 0;
}

.upd-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 7px;
}
.upd-item:last-child {
  margin-bottom: 0;
}
.upd-item .dot {
  flex: none;
  width: 5px;
  height: 5px;
  margin-top: 8px;
  border-radius: 50%;
  background: var(--md-primary);
}
.upd-item span:last-child {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.upd-progress {
  margin-top: 12px;
  padding: 11px 12px 12px;
  border-radius: 16px;
  background: var(--md-surface-2);
}

.upd-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--md-on-surface-2);
  text-align: center;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.upd-bar {
  height: 7px;
  margin: 8px auto 0;
  width: 100%;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-outline) 28%, transparent);
  overflow: hidden;
}
.upd-bar i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transform-origin: left center;
  transition: transform var(--m-icon) linear;
}

.upd-detail {
  margin: 7px 0 0;
  text-align: center;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.spinner {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--md-primary) 30%, transparent);
  border-top-color: var(--md-primary);
  animation: spin 0.8s linear infinite;
}

.upd-err {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--md-error);
  text-align: center;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.upd-foot {
  flex: none;
  padding: 16px 22px calc(16px + env(safe-area-inset-bottom, 0px));
}

.upd-acts {
  display: flex;
  gap: 10px;
}

.upd-btn {
  flex: 1;
  min-width: 0;
  min-height: 47px;
  padding: 8px 10px;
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
    opacity 0.15s ease;
  -webkit-tap-highlight-color: transparent;
}
.upd-btn:active:not(:disabled) {
  transform: scale(0.965);
}
.upd-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.upd-btn.ghost {
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
}
.upd-btn.danger {
  background: var(--md-error-container);
  color: var(--md-error);
}
.upd-btn.main {
  background: var(--md-primary);
  color: var(--md-on-primary);
  box-shadow: 0 8px 18px -8px color-mix(in srgb, var(--md-primary) 72%, transparent);
}

.upd-tip {
  margin: 10px 0 0;
  text-align: center;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.upd-enter-from,
.upd-leave-to {
  opacity: 0;
}
.upd-enter-active .upd-card {
  animation: upd-pop var(--m-dialog) var(--ease-emphasized);
}
.upd-leave-active .upd-card {
  transform: scale(0.97) translateY(4px);
  opacity: 0;
  transition:
    transform var(--m-dialog-out) var(--ease-standard),
    opacity var(--m-dialog-out) var(--ease-standard);
}
@keyframes upd-pop {
  from {
    transform: translateY(10px) scale(0.96);
    opacity: 0;
  }
  to {
    transform: translateY(0) scale(1);
    opacity: 1;
  }
}
</style>
