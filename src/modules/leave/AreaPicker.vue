<script setup lang="ts">
/**
 * 省/市/区三列轮盘（与学校请假页的"目的地"一致）。
 *
 * 数据是学校用的那份 area.js（34 省 / 2900 区县），转成紧凑 JSON 随包走，
 * 不走网络：请假填地址时可能没网，实时拉 209KB 不现实。
 *
 * 交互：滚动吸附到中间那格即为选中；点某格也直接选。确认后回传 "省/市/区"。
 */
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { pushSheetBack } from '@/core/ui/sheetBack'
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

type Column = 'p' | 'c' | 'd'

/** 点击和滚动共用联动规则。子列用父级 key 换新，旧列的惯性不会传给新列表。 */
function select(kind: Column, idx: number) {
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

function onScroll(kind: Column, e: Event) {
  const el = e.currentTarget as HTMLElement
  // 只读当前列，吸附交给原生 scroll-snap，不让 JS 动画打断手指或惯性。
  select(kind, Math.round(el.scrollTop / ITEM_H))
}

function pick(kind: Column, idx: number, el: HTMLElement | null) {
  select(kind, idx)
  if (el) el.scrollTop = idx * ITEM_H
}

// 首次渲染前恢复三级下标，避免省份从 0 滚过中间项时清空回显。
applyInitial()
let unregisterBack: (() => void) | null = null
/** 关闭立即通知父级（关闭后重新打开必须重建选择器并回到已选位置，测试也校验这一行为） */
function requestClose() {
  emit('close')
}
onMounted(() => {
  unregisterBack = pushSheetBack(requestClose)
  if (refP.value) refP.value.scrollTop = pi.value * ITEM_H
  if (refC.value) refC.value.scrollTop = ci.value * ITEM_H
  if (refD.value) refD.value.scrollTop = di.value * ITEM_H
})

function confirm() {
  emit('update:modelValue', value.value)
  requestClose()
}

onBeforeUnmount(() => {
  unregisterBack?.()
  unregisterBack = null
})
</script>

<template>
  <div class="mask" @click.self="requestClose">
    <div class="sheet">
      <div class="hd">
        <button class="cancel" @click="requestClose">取消</button>
        <b>选择目的地</b>
        <button class="ok" @click="confirm">确定</button>
      </div>

      <div class="cols">
        <div class="band" />
        <div ref="refP" class="col" @scroll.passive="onScroll('p', $event)">
          <div class="pad" />
          <div v-for="(p, i) in provinces" :key="p" class="opt" :class="{ on: i === pi }" @click="pick('p', i, refP)">
            {{ p }}
          </div>
          <div class="pad" />
        </div>

        <div :key="`city-${pi}`" ref="refC" class="col" @scroll.passive="onScroll('c', $event)">
          <div class="pad" />
          <div v-for="(c, i) in cities" :key="c" class="opt" :class="{ on: i === ci }" @click="pick('c', i, refC)">
            {{ c }}
          </div>
          <div class="pad" />
        </div>

        <div :key="`district-${pi}-${ci}`" ref="refD" class="col" @scroll.passive="onScroll('d', $event)">
          <div class="pad" />
          <div v-for="(d, i) in districts" :key="d" class="opt" :class="{ on: i === di }" @click="pick('d', i, refD)">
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
  animation: ap-sheet-in var(--m-sheet-in) var(--ease-emphasized) both;
}
.mask { animation: ap-mask-in var(--m-sheet-in) var(--ease-standard) both; }
@keyframes ap-mask-in { from { background-color: rgba(0, 0, 0, 0); } to { background-color: rgba(0, 0, 0, 0.42); } }
@keyframes ap-sheet-in { from { transform: translateY(100%); } to { transform: translateY(0); } }
@media (prefers-reduced-motion: reduce) {
  .sheet, .mask { animation: none; }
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
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  touch-action: pan-y;
  overflow-anchor: none;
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
