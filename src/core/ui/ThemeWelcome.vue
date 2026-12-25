<script setup lang="ts">
/**
 * 首次进入的主题选择（全局只提示一次）。
 *
 * 进入 App 后若从未选择过主题（erke.theme.picked.v1 不存在），弹出全屏选择面板，
 * 内置主题以「色卡预览 + 名称 + 一句描述」呈现；点卡片会实时把整套界面切换成该主题
 * （主题推荐深色的会自动切到深色）。点「使用」记住选择并关闭；点「先用默认」保持默认主题，
 * 之后都能在 设置 → 外观 里切换或导入 GPT 主题。
 */
import { computed, onMounted, ref } from 'vue'
import { listPacks, setMode, setPack, themeState, type ThemeSummary } from '@/core/theme/engine'

const PICK_KEY = 'erke.theme.picked.v1'
const DEFAULT_ID = 'default'

const open = ref(false)
const packs = ref<ThemeSummary[]>([])
const chosen = ref('')
let snapshot: { pack: string; mode: string } | null = null

const builtins = computed(() => packs.value.filter((p) => !p.custom))
const chosenPack = computed(() => packs.value.find((p) => p.id === chosen.value) || null)

function readPicked(): string {
  try {
    return localStorage.getItem(PICK_KEY) || ''
  } catch {
    return ''
  }
}
function writePicked(id: string) {
  try {
    localStorage.setItem(PICK_KEY, id)
  } catch {
    /* 存不下只是下次还会再问一次 */
  }
}

onMounted(() => {
  packs.value = listPacks()
  if (readPicked() || packs.value.filter((p) => !p.custom).length < 2) return
  snapshot = { pack: themeState.packId, mode: themeState.mode }
  chosen.value = themeState.packId
  open.value = true
})

function pick(p: ThemeSummary) {
  chosen.value = p.id
  setPack(p.id)
  // 主题推荐模式（例如夜航看板默认深色）只在首次选择时自动应用
  if (p.preferMode && p.preferMode !== 'auto' && themeState.mode !== p.preferMode) {
    setMode(p.preferMode)
  }
}

function confirm() {
  if (chosen.value && setPack(chosen.value)) writePicked(chosen.value)
  open.value = false
}

/** 先用默认：恢复打开面板前的状态，并记住不再提示 */
function useDefault() {
  if (snapshot) {
    setPack(snapshot.pack)
    if (snapshot.mode === 'light' || snapshot.mode === 'dark' || snapshot.mode === 'auto') {
      setMode(snapshot.mode)
    }
  } else {
    setPack(DEFAULT_ID)
  }
  writePicked(themeState.packId)
  open.value = false
}
</script>

<template>
  <div v-if="open" class="tw-mask" role="dialog" aria-modal="true" aria-label="选择主题">
    <div class="tw-sheet">
      <div class="tw-head">
        <span class="tw-kicker">欢迎使用徽程小助手</span>
        <h2>先挑一个喜欢的主题</h2>
        <p>点按预览，之后可在「设置 → 外观」里更换。</p>
      </div>

      <div class="tw-grid">
        <button
          v-for="p in builtins"
          :key="p.id"
          class="tw-card"
          :class="{ on: chosen === p.id }"
          :aria-pressed="chosen === p.id"
          @click="pick(p)"
        >
          <span class="tw-pv" :class="`pv-${p.id}`" :style="{ background: p.swatches.surface }">
            <i class="pv-bar" :style="{ background: p.swatches.primary }" />
            <i class="pv-dot" :style="{ background: p.swatches.accent }" />
            <i class="pv-line" :style="{ background: p.swatches.primary }" />
            <i class="pv-line short" :style="{ background: p.swatches.primary }" />
          </span>
          <span class="tw-name">
            {{ p.name }}
            <b v-if="p.preferMode === 'dark'" class="tw-tag">深色</b>
          </span>
          <span class="tw-desc">{{ p.description }}</span>
          <span v-if="chosen === p.id" class="tw-tick">✓</span>
        </button>
      </div>

      <div class="tw-foot">
        <button class="tw-ok" :disabled="!chosenPack" @click="confirm">
          {{ chosenPack ? `使用「${chosenPack.name}」` : '选择主题' }}
        </button>
        <button class="tw-skip" @click="useDefault">暂不更换</button>
      </div>
      <p class="tw-note">本机所有账号共用此设置。</p>
    </div>
  </div>
</template>

<style scoped>
.tw-mask {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  background: color-mix(in srgb, var(--md-on-surface) 32%, transparent);
  -webkit-backdrop-filter: blur(6px);
  backdrop-filter: blur(6px);
  animation: tw-in 0.2s ease-out;
}
@keyframes tw-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
.tw-sheet {
  width: 100%;
  max-width: var(--page-max-w, 640px);
  max-height: 92vh;
  overflow-y: auto;
  box-sizing: border-box;
  padding: calc(var(--safe-top) + 22px) 20px calc(var(--safe-bottom) + 20px);
  background: var(--md-surface-1);
  color: var(--md-on-surface);
  border-radius: 22px 22px 0 0;
  box-shadow: 0 -12px 40px rgba(0, 0, 0, 0.22);
  animation: tw-up 0.26s cubic-bezier(0.22, 0.8, 0.24, 1);
}
@keyframes tw-up {
  from {
    transform: translateY(28px);
    opacity: 0.4;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}
.tw-head {
  margin-bottom: 16px;
}
.tw-kicker {
  display: inline-block;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.6px;
  color: var(--md-primary);
}
.tw-head h2 {
  margin: 6px 0 4px;
  font-size: 23px;
  font-weight: 700;
  letter-spacing: -0.3px;
}
.tw-head p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--md-on-surface-2);
}

.tw-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.tw-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  padding: 10px 10px 12px;
  border-radius: 16px;
  border: 1.5px solid var(--md-outline);
  background: var(--md-surface);
  text-align: left;
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}
.tw-card:active {
  transform: scale(0.98);
}
.tw-card.on {
  border-color: var(--md-primary);
  box-shadow: 0 0 0 1px var(--md-primary);
}
.tw-pv {
  position: relative;
  display: block;
  height: 74px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--md-outline) 70%, transparent);
}
.pv-bar {
  position: absolute;
  left: 10px;
  top: 11px;
  width: 34px;
  height: 16px;
  border-radius: 4px;
}
.pv-dot {
  position: absolute;
  right: 11px;
  top: 11px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
}
.pv-line {
  position: absolute;
  left: 10px;
  top: 38px;
  width: 68%;
  height: 6px;
  border-radius: 3px;
  opacity: 0.75;
}
.pv-line.short {
  top: 50px;
  width: 42%;
  opacity: 0.4;
}
.tw-pv.pv-b-mist .pv-bar {
  width: 62%;
  height: 22px;
  border-radius: 7px;
}
.tw-pv.pv-b-mist .pv-dot {
  border-radius: 6px;
}
.tw-pv.pv-b-mist .pv-line {
  top: 41px;
  width: 42%;
  height: 15px;
  border-radius: 4px;
  opacity: 0.9;
}
.tw-pv.pv-b-mist .pv-line.short {
  left: 57%;
  top: 41px;
  width: 32%;
  height: 15px;
  opacity: 0.55;
}
.tw-pv.pv-c-night .pv-bar {
  height: 30px;
  width: 22px;
  border-radius: 4px;
  left: 20%;
}
.tw-pv.pv-c-night .pv-dot {
  left: 20%;
  right: auto;
  top: 10px;
  border-radius: 3px;
  opacity: 0.9;
}
.tw-pv.pv-c-night .pv-line {
  left: 44%;
  width: 42%;
  height: 6px;
}
.tw-pv.pv-c-night .pv-line.short {
  left: 44%;
  width: 26%;
}
.tw-pv.pv-d-campus .pv-bar {
  width: 70%;
  height: 10px;
  border-radius: 0;
  top: 14px;
}
.tw-pv.pv-d-campus .pv-dot {
  border-radius: 50%;
  width: 20px;
  height: 20px;
  right: 12px;
  top: 10px;
}
.tw-pv.pv-d-campus .pv-line {
  height: 2px;
  border-radius: 0;
}
.tw-pv.pv-d-campus .pv-line.short {
  height: 2px;
}
.tw-name {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  min-width: 0;
  margin-top: 4px;
  font-size: 14.5px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.tw-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 0 5px;
  line-height: 1.6;
  border-radius: 4px;
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
}
.tw-desc {
  font-size: 11px;
  line-height: 1.55;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.tw-tick {
  position: absolute;
  right: 10px;
  bottom: 10px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  background: var(--md-primary);
  color: var(--md-on-primary);
}

.tw-foot {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 18px;
}
.tw-ok {
  min-height: 50px;
  padding: 10px 16px;
  border-radius: 12px;
  border: 0;
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-family: inherit;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.2px;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.tw-ok:disabled {
  opacity: 0.5;
}
.tw-skip {
  height: 38px;
  border: 0;
  background: none;
  font-size: 12.5px;
  color: var(--md-on-surface-2);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.tw-note {
  margin: 10px 0 0;
  text-align: center;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
</style>
