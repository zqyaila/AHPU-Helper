<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { goBack } from '@/nav'
import Glyph from '@/components/Glyph.vue'
import { mergePage } from '@/features/activities/list'
import ActivityCard from '@/components/ActivityCard.vue'
import { useDelayedFlag } from '@/core/motion'
import { useTextInput } from '@/core/ui/textInput'
import { searchByName } from '@/api'
import type { Activity } from '@/api/types'

const router = useRouter()
const kw = ref('')
const {
  el: kwEl,
  events: kwEvents,
  startPoll: kwStartPoll,
  stopPoll: kwStopPoll,
  reset: kwReset
} = useTextInput(kw)
const list = ref<Activity[]>([])
const loading = ref(false)
const searched = ref(false)
const errorMsg = ref('')
const page = ref(0)
const nomore = ref(false)
const history = ref<string[]>([])
/** 骨架屏延迟 140ms 出现，避免快速搜索闪一下 */
const skShow = useDelayedFlag(() => loading.value && !list.value.length, 140)

/* 新一轮搜索前 6 条结果轻微错峰入场；翻页追加不重播 */
const riseOn = ref(false)
let riseTimer: ReturnType<typeof setTimeout> | null = null
function armRise() {
  riseOn.value = false
  if (riseTimer) clearTimeout(riseTimer)
  requestAnimationFrame(() => {
    riseOn.value = true
  })
  riseTimer = setTimeout(() => {
    riseOn.value = false
    riseTimer = null
  }, 520)
}
function riseClass(idx: number) {
  return riseOn.value && idx < 6 ? 'm-list-rise' : ''
}
function riseStyle(idx: number) {
  return riseOn.value && idx < 6 ? { '--i': idx } : undefined
}

const K_HIS = 'erke.search.history.v1'

function loadHistory() {
  try {
    const items = JSON.parse(localStorage.getItem(K_HIS) || '[]')
    if (Array.isArray(items)) history.value = items.filter(x => typeof x === 'string').slice(0, 12)
  } catch {
    history.value = []
  }
}

function pushHistory(k: string) {
  const arr = [k, ...history.value.filter((x) => x !== k)].slice(0, 12)
  history.value = arr
  try { localStorage.setItem(K_HIS, JSON.stringify(arr)) } catch { /* 仅保留本次历史 */ }
}

function clearHistory() {
  history.value = []
  try { localStorage.removeItem(K_HIS) } catch { /* 本地存储不可用 */ }
}

let timer: ReturnType<typeof setTimeout>
let generation = 0

function invalidate() {
  clearTimeout(timer)
  generation++
  loading.value = false
}

// 输入发生变化就使旧响应失效，包括下一次防抖请求尚未发出的窗口。
watch(() => kw.value.trim(), k => {
  invalidate()
  page.value = 0
  nomore.value = false
  errorMsg.value = ''
  list.value = []
  searched.value = false
  if (k) timer = setTimeout(() => doSearch(true), 380)
}, { flush: 'sync' })
onBeforeUnmount(invalidate)
onBeforeUnmount(() => {
  if (riseTimer) clearTimeout(riseTimer)
})

function onEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  kw.value = (e.target as HTMLInputElement).value
  doSearch(true)
}

async function doSearch(reset = false) {
  clearTimeout(timer)
  const k = kw.value.trim()
  if (!k || loading.value || (!reset && nomore.value)) return
  const active = ++generation
  const index = reset ? 0 : page.value
  loading.value = true
  errorMsg.value = ''
  try {
    const data = await searchByName(k, index)
    if (generation !== active) return
    list.value = mergePage(reset ? [] : list.value, data)
    if (reset) armRise()
    nomore.value = !data.length
    page.value = index + 1
    searched.value = true
    if (reset) pushHistory(k)
  } catch (e: any) {
    if (generation !== active) return
    errorMsg.value = e?.message || '搜索失败'
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: '/search' } }).catch(() => {})
    }
  } finally {
    if (generation === active) loading.value = false
  }
}

function pickHistory(k: string) {
  kw.value = k
  doSearch(true)
}

function open(a: Activity) {
  router.push(`/detail/${a.acid}`)
}

onMounted(loadHistory)
</script>

<template>
  <div class="page search">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <div class="searchbox">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
        <input
          ref="kwEl"
          :value="kw"
          v-on="kwEvents"
          type="search"
          placeholder="搜索活动名称"
          enterkeyhint="search"
          aria-label="活动名称"
          @focus="kwStartPoll"
          @blur="kwStopPoll"
          @keydown.enter="onEnter"
        />
        <button v-if="kw" class="clear" aria-label="清空输入" @click="kwReset()">✕</button>
      </div>
    </header>

    <div v-if="!searched && !kw.trim()" class="hint-area">
      <div v-if="history.length" class="his-block">
        <div class="his-hd">
          <span>搜索历史</span>
          <button @click="clearHistory">清空</button>
        </div>
        <div class="his-list">
          <button v-for="h in history" :key="h" class="chip" @click="pickHistory(h)">{{ h }}</button>
        </div>
      </div>
      <div v-else class="empty">
        <Glyph name="search" :size="34"/>
        <p>输入活动名称开始搜索</p>
      </div>
    </div>

    <div v-if="loading && !list.length && !skShow" class="list" aria-hidden="true"></div>
    <div v-else-if="loading && !list.length" class="list" aria-busy="true">
      <div v-for="i in 3" :key="i" class="sk-card">
        <div class="skeleton sk-img" />
        <div class="sk-body">
          <div class="skeleton sk-t1" />
          <div class="skeleton sk-t2" />
        </div>
      </div>
    </div>

    <div v-else-if="errorMsg && !list.length" class="empty">
      <Glyph name="alert" :size="34"/>
      <p>{{ errorMsg }}</p>
      <button class="btn btn-tonal btn-sm" @click="doSearch(true)">重试</button>
    </div>

    <div v-else-if="searched && !list.length" class="empty">
      <Glyph name="inbox" :size="34"/>
      <p>没有找到「{{ kw }}」相关活动</p>
    </div>

    <div v-else-if="list.length" class="list">
      <ActivityCard
        v-for="(a, idx) in list"
        :key="a.acid"
        :a="a"
        :class="riseClass(idx)"
        :style="riseStyle(idx)"
        @open="open"
      />
      <div class="more">
        <span v-if="errorMsg" role="status">{{ errorMsg }}</span>
        <button v-if="!nomore" class="btn btn-ghost btn-sm" :disabled="loading" @click="doSearch(false)">
          {{ loading ? '加载中…' : errorMsg ? '重试' : '加载更多' }}
        </button>
        <span v-else class="end">— 没有更多了 —</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.search {
  padding: calc(var(--safe-top) + 14px) 14px 0;
}

.hd {
  position: sticky;
  top: var(--safe-top);
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 10px;
  background: linear-gradient(var(--md-surface-1) 70%, transparent);
}

.back {
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 50%;
  background: var(--md-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-1);
  color: var(--md-on-surface);
}

.searchbox {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 46px;
  padding: 0 14px;
  background: var(--md-surface);
  border-radius: var(--radius-full);
  box-shadow: var(--shadow-1);
  color: var(--md-on-surface-3);
}

.searchbox input {
  min-width: 0;
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14.5px;
  color: var(--md-on-surface);
}

.searchbox input::placeholder {
  color: var(--md-on-surface-3);
}

.clear {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: var(--md-surface-3);
  color: var(--md-on-surface-2);
  font-size: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.his-block {
  margin-top: 8px;
}

.his-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  color: var(--md-on-surface-3);
  margin-bottom: 10px;
  padding: 0 2px;
}

.his-hd button {
  font-size: 12px;
  color: var(--md-primary);
}

.his-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.his-list .chip {
  height: 30px;
  padding: 0 13px;
  font-size: 12.5px;
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
  color: var(--md-on-surface-2);
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.more {
  align-items: center;
  gap: 12px;
  display: flex;
  justify-content: center;
  padding: 14px 0;
}

.end {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.sk-card {
  display: flex;
  gap: 12px;
  padding: 12px;
  background: var(--md-surface);
  border-radius: var(--radius-lg);
}

.sk-img {
  width: 92px;
  height: 92px;
  border-radius: var(--radius-md);
}

.sk-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 6px;
}

.sk-t1 {
  height: 15px;
  width: 80%;
}

.sk-t2 {
  height: 12px;
  width: 50%;
}
</style>
