<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { goBack } from '@/nav'
import ActivityCard from '@/components/ActivityCard.vue'
import { searchByName } from '@/api'
import type { Activity } from '@/api/types'

const router = useRouter()
const kw = ref('')
const list = ref<Activity[]>([])
const loading = ref(false)
const searched = ref(false)
const errorMsg = ref('')
const page = ref(0)
const nomore = ref(false)
const history = ref<string[]>([])

const K_HIS = 'erke.search.history.v1'

function loadHistory() {
  try {
    history.value = JSON.parse(localStorage.getItem(K_HIS) || '[]')
  } catch {
    history.value = []
  }
}

function pushHistory(k: string) {
  const arr = [k, ...history.value.filter((x) => x !== k)].slice(0, 12)
  history.value = arr
  localStorage.setItem(K_HIS, JSON.stringify(arr))
}

function clearHistory() {
  history.value = []
  localStorage.removeItem(K_HIS)
}

let timer: any = null
watch(kw, (v) => {
  clearTimeout(timer)
  if (!v.trim()) {
    list.value = []
    searched.value = false
    return
  }
  timer = setTimeout(() => doSearch(true), 420)
})

/**
 * 回车提交。
 *
 * 不能直接依赖 v-model：中文输入法下"回车上屏"的那一瞬间，input 事件可能还没同步到 kw，
 * 于是搜到的是**上一次的值**（表现为"要删一个字才能搜"）。
 * 这里直接读 DOM 的当前值，绕开时序问题。
 */
function onEnter(e: Event) {
  const el = e.target as HTMLInputElement | null
  if (el && typeof el.value === 'string') kw.value = el.value
  doSearch(true)
}

async function doSearch(reset = false) {
  const k = kw.value.trim()
  if (!k) return
  if (loading.value) return
  if (!reset && nomore.value) return
  loading.value = true
  errorMsg.value = ''
  try {
    if (reset) {
      page.value = 0
      list.value = []
      nomore.value = false
    }
    const data = await searchByName(k, page.value)
    list.value = reset ? data : [...list.value, ...data]
    // 接口不返回总数，只有空结果才代表到底
    nomore.value = data.length === 0
    page.value += 1
    searched.value = true
    if (reset) pushHistory(k)
  } catch (e: any) {
    errorMsg.value = e?.message || '搜索失败'
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: '/search' } }).catch(() => {})
    }
  } finally {
    loading.value = false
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
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <div class="searchbox">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
        <input
          v-model="kw"
          type="search"
          placeholder="搜索活动名称"
          enterkeyhint="search"
          @keyup.enter="onEnter"
          @search="onEnter"
        />
        <button v-if="kw" class="clear" @click="kw = ''">✕</button>
      </div>
    </header>

    <div v-if="!searched && !kw" class="hint-area">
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
        <span class="emoji">🔍</span>
        <p>输入活动名称开始搜索</p>
      </div>
    </div>

    <div v-if="loading && !list.length" class="list">
      <div v-for="i in 3" :key="i" class="sk-card">
        <div class="skeleton sk-img" />
        <div class="sk-body">
          <div class="skeleton sk-t1" />
          <div class="skeleton sk-t2" />
        </div>
      </div>
    </div>

    <div v-else-if="errorMsg" class="empty">
      <span class="emoji">😕</span>
      <p>{{ errorMsg }}</p>
    </div>

    <div v-else-if="searched && !list.length" class="empty">
      <span class="emoji">🫙</span>
      <p>没有找到「{{ kw }}」相关活动</p>
    </div>

    <div v-else-if="list.length" class="list">
      <ActivityCard v-for="a in list" :key="a.acid" :a="a" @open="open" />
      <div class="more">
        <button v-if="!nomore" class="btn btn-ghost btn-sm" :disabled="loading" @click="doSearch(false)">
          {{ loading ? '加载中…' : '加载更多' }}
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
  top: 0;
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
  width: 20px;
  height: 20px;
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
