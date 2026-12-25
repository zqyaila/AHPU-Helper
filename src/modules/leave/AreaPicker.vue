<script setup lang="ts">
/**
 * 省/市/区三列轮盘（与学校请假页的"目的地"一致）。
 *
 * 数据是学校用的那份 area.js（34 省 / 2900 区县），转成紧凑 JSON 随包走，
 * 不走网络：请假填地址时可能没网，实时拉 209KB 不现实。
 *
 * 交互：滚动吸附到中间那格即为选中；点某格也直接选。确认后回传 "省/市/区"。
 */
import { ref, computed, watch, onMounted, nextTick } from 'vue'
import area from '@/data/area.json'

const props = defineProps<{ modelValue?: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void; (e: 'close'): void }>()

const ITEM_H = 36

const provinces = area.p as string[]
const cityMap = area.c as Record<string, Record<string, string[]>>

const pi = ref(0)
const ci = ref(0)
const di = ref(0)

const cities = computed(() => Object.keys(cityMap[provinces[pi.value]] || {}))
const districts = computed(() => (cityMap[provinces[pi.value]] || {})[cities.value[ci.value]] || [])

const refP = ref<HTMLElement | null>(null)
const refC = ref<HTMLElement | null>(null)
const refD = ref<HTMLElement | null>(null)

const value = computed(() => {
  const p = provinces[pi.value] || ''
  const c = cities.value[ci.value] || ''
  const d = districts.value[di.value] || ''
  return [p, c, d].filter(Boolean).join('/')
})

/** 初始值回显：把 "省/市/区" 拆回来定位到对应下标 */
function applyInitial() {
  const parts = String(props.modelValue || '').split('/')
  if (parts.length < 1 || !parts[0]) return
  const p = provinces.indexOf(parts[0])
  if (p < 0) return
  pi.value = p
  const cs = Object.keys(cityMap[parts[0]] || {})
  const c = cs.indexOf(parts[1] || '')
  ci.value = c < 0 ? 0 : c
  const ds = (cityMap[parts[0]] || {})[cs[ci.value]] || []
  const d = ds.indexOf(parts[2] || '')
  di.value = d < 0 ? 0 : d
}

/** 滚动到底 = 选中第几项 */
function onScroll(kind: 'p' | 'c' | 'd', e: Event) {
  const el = e.target as HTMLElement
  const idx = Math.round(el.scrollTop / ITEM_H)
  if (kind === 'p') {
    if (idx !== pi.value && idx >= 0 && idx < provinces.length) {
      pi.value = idx
      ci.value = 0
      di.value = 0
    }
  } else if (kind === 'c') {
    if (idx !== ci.value && idx >= 0 && idx < cities.value.length) {
      ci.value = idx
      di.value = 0
    }
  } else if (idx !== di.value && idx >= 0 && idx < districts.value.length) {
    di.value = idx
  }
}

function scrollTo(el: HTMLElement | null, idx: number) {
  if (!el) return
  el.scrollTo({ top: idx * ITEM_H, behavior: 'smooth' })
}

// 列内容变化后，把对应列滚到选中项（首屏也要对齐）
watch([pi, ci, di], async () => {
  await nextTick()
  scrollTo(refC.value, ci.value)
  scrollTo(refD.value, di.value)
})

onMounted(async () => {
  applyInitial()
  await nextTick()
  scrollTo(refP.value, pi.value)
  scrollTo(refC.value, ci.value)
  scrollTo(refD.value, di.value)
})

function confirm() {
  emit('update:modelValue', value.value)
  emit('close')
}
</script>

<template>
  <div class="mask" @click.self="emit('close')">
    <div class="sheet">
      <div class="hd">
        <button class="cancel" @click="emit('close')">取消</button>
        <b>选择目的地</b>
        <button class="ok" @click="confirm">确定</button>
      </div>

      <div class="cols">
        <div class="band" />
        <div ref="refP" class="col" @scroll.passive="onScroll('p', $event)">
          <div class="pad" />
          <div v-for="(p, i) in provinces" :key="p" class="opt" :class="{ on: i === pi }" @click="pi = i; scrollTo(refP, i)">
            {{ p }}
          </div>
          <div class="pad" />
        </div>

        <div ref="refC" class="col" @scroll.passive="onScroll('c', $event)">
          <div class="pad" />
          <div v-for="(c, i) in cities" :key="c" class="opt" :class="{ on: i === ci }" @click="ci = i; scrollTo(refC, i)">
            {{ c }}
          </div>
          <div class="pad" />
        </div>

        <div ref="refD" class="col" @scroll.passive="onScroll('d', $event)">
          <div class="pad" />
          <div v-for="(d, i) in districts" :key="d" class="opt" :class="{ on: i === di }" @click="di = i; scrollTo(refD, i)">
            {{ d }}
          </div>
          <div class="pad" />
        </div>
      </div>

      <p class="cur">{{ value || '—' }}</p>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: rgba(0, 0, 0, 0.42);
  display: flex;
  align-items: flex-end;
}
.sheet {
  width: 100%;
  background: var(--md-surface);
  border-radius: 18px 18px 0 0;
  padding: 8px 12px calc(12px + var(--safe-bottom));
}
.hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 4px 8px;
}
.hd b {
  font-size: 14.5px;
}
.cancel,
.ok {
  border: 0;
  background: none;
  font-size: 13px;
  color: var(--md-on-surface-3);
}
.ok {
  color: var(--md-primary);
  font-weight: 600;
}
.cols {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 4px;
  height: 180px;
}
.band {
  position: absolute;
  left: 0;
  right: 0;
  top: 72px;
  height: 36px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--md-primary) 8%, transparent);
  pointer-events: none;
}
.col {
  height: 180px;
  overflow-y: auto;
  scroll-snap-type: y mandatory;
  scrollbar-width: none;
  text-align: center;
}
.col::-webkit-scrollbar {
  display: none;
}
.pad {
  height: 72px;
}
.opt {
  height: 36px;
  line-height: 36px;
  font-size: 13px;
  color: var(--md-on-surface-3);
  scroll-snap-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.opt.on {
  color: var(--md-on-surface);
  font-weight: 600;
}
.cur {
  margin: 8px 0 0;
  text-align: center;
  font-size: 12px;
  color: var(--md-on-surface-3);
}
</style>
