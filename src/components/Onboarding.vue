<script setup lang="ts">
/**
 * 指引遮罩：点空白处（整块遮罩都算）进入下一步，最后一步点"开始使用"。
 * 手势上也允许左右滑，和首页课表一致。
 */
import { ref, computed } from 'vue'
import { STEPS, markOnboardDone } from '@/store/onboard'

const idx = ref(0)
const step = computed(() => STEPS[idx.value])
const last = computed(() => idx.value === STEPS.length - 1)

let touchX = 0
function onStart(e: TouchEvent) {
  touchX = e.touches[0].clientX
}
function onEnd(e: TouchEvent) {
  const dx = e.changedTouches[0].clientX - touchX
  if (Math.abs(dx) > 50) next(dx < 0 ? 1 : -1)
}

function next(dir = 1) {
  if (dir > 0 && last.value) {
    finish()
    return
  }
  const to = idx.value + dir
  if (to < 0 || to >= STEPS.length) return
  idx.value = to
}

function finish() {
  markOnboardDone()
}
</script>

<template>
  <div class="mask" @click="next(1)" @touchstart.passive="onStart" @touchend.passive="onEnd">
    <div class="card" @click.stop>
      <button class="skip" @click.stop="finish">跳过</button>

      <div class="ico">{{ step.icon }}</div>
      <h2>{{ step.title }}</h2>
      <p class="desc">{{ step.desc }}</p>

      <ul v-if="step.tips?.length" class="tips">
        <li v-for="t in step.tips" :key="t">{{ t }}</li>
      </ul>

      <div class="dots">
        <i v-for="(s, i) in STEPS" :key="s.title" class="dot" :class="{ on: i === idx }" />
      </div>

      <button class="cta" @click.stop="next(1)">
        {{ last ? '开始使用' : '下一步' }}
      </button>
      <p class="hint">点空白处也可以继续</p>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(12, 14, 18, 0.62);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.card {
  position: relative;
  width: 100%;
  max-width: 340px;
  background: var(--md-surface);
  border-radius: 20px;
  padding: 22px 20px 16px;
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.28);
  animation: pop 0.22s ease-out;
}
@keyframes pop {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
}
.skip {
  position: absolute;
  top: 12px;
  right: 14px;
  border: 0;
  background: none;
  color: var(--md-on-surface-3);
  font-size: 12px;
}
.ico {
  font-size: 30px;
  line-height: 1;
  margin-bottom: 10px;
}
h2 {
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.2px;
}
.desc {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--md-on-surface-3);
}
.tips {
  margin: 10px 0 0;
  padding-left: 16px;
}
.tips li {
  font-size: 12px;
  line-height: 1.7;
  color: var(--md-on-surface-3);
}
.dots {
  display: flex;
  justify-content: center;
  gap: 6px;
  margin: 16px 0 12px;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--md-outline);
}
.dot.on {
  width: 16px;
  border-radius: 3px;
  background: var(--md-primary);
}
.cta {
  width: 100%;
  height: 44px;
  border: 0;
  border-radius: 12px;
  background: var(--md-primary);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
}
.hint {
  margin: 8px 0 0;
  text-align: center;
  font-size: 10.5px;
  color: var(--md-on-surface-3);
}
</style>
