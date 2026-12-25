<script setup lang="ts">
/**
 * 量化评教（新教务 xjwxt stdEvaluate）：本学期教学任务与评教入口。
 */
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { withJw, ensureJw } from '@/core/auth/tickets'
import { getEvaluateList, type EvalItem, type EvalLink } from './api'

const router = useRouter()
const loading = ref(true)
const reloading = ref(false)
const err = ref('')
const items = ref<EvalItem[]>([])

async function load(force = false) {
  loading.value = true
  err.value = ''
  try {
    items.value = await withJw(async (cred) => {
      if (force) await ensureJw(true)
      return getEvaluateList(cred)
    })
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
}

async function reloadAll() {
  if (reloading.value) return
  reloading.value = true
  err.value = ''
  try {
    await ensureJw(true)
  } catch (e: any) {
    err.value = `重新登录教务失败：${String(e?.message || e)}`
    reloading.value = false
    return
  }
  await load(true)
  reloading.value = false
}

function open(it: EvalItem, l: EvalLink) {
  if (!l.todo) return
  router.push({
    path: '/eval/answer',
    query: { el: l.lessonId, t: l.teacherId, s: l.semesterId, course: it.name, teacher: it.teacher }
  })
}

onMounted(() => load())
</script>

<template>
  <div class="page-plain ev-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>量化评教</h1>
      <button class="reload" :disabled="reloading" aria-label="刷新" @click="reloadAll">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <p v-if="err" class="warn">{{ err }}</p>
      <p v-if="loading && !items.length" class="empty">正在加载评教任务…</p>
      <p v-else-if="!loading && !err && !items.length" class="empty">本学期没有需要评教的任务。</p>

      <article v-for="(it, i) in items" :key="it.no + i" class="ev-row">
        <div class="c-name">{{ it.name || '课程' }}</div>
        <div class="c-meta">
          <span>{{ it.teacher || '—' }}</span>
          <span v-if="it.category">{{ it.category }}</span>
          <span v-if="it.questionnaire">{{ it.questionnaire }}</span>
        </div>
        <div class="c-links">
          <button
            v-for="(l, j) in it.links"
            :key="j"
            class="lk"
            :class="{ done: !l.todo }"
            :disabled="!l.todo"
            @click="open(it, l)"
          >
            {{ l.text || (l.todo ? '进行评教' : '已评') }}
          </button>
          <span v-if="!it.links.length" class="c-meta">暂无可评的教师</span>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.ev-page {
  background: var(--md-surface-1);
  min-height: 100vh;
}
.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 14px) 20px 12px;
  border-bottom: 1.5px solid var(--md-on-surface);
}
.hd h1 {
  flex: 1;
  margin: 0;
  font-size: 19px;
  font-weight: 700;
}
.back,
.reload {
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--md-on-surface-2);
  padding: 0;
}
.reload:disabled {
  opacity: 0.5;
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.wrap {
  padding: 0 20px calc(28px + var(--safe-bottom));
}
.warn {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-error);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.empty {
  margin: 16px 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.ev-row {
  padding: 13px 0;
  border-bottom: 1px solid var(--md-outline);
  /* 行样式独立命名（ev-row）：避开全局 .card 卡片框与主题的通用 .card 规则 */
  background: transparent;
  border-radius: 0;
  box-shadow: none;
}
.c-name {
  font-size: 15px;
  font-weight: 650;
  color: var(--md-on-surface);
  line-height: 1.4;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.c-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}
.lk {
  min-height: 30px;
  height: auto;
  padding: 4px 10px;
  line-height: 1.3;
  white-space: normal;
  overflow-wrap: anywhere;
  border-radius: 6px;
  border: 1px solid var(--md-primary);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 600;
}
.lk.done {
  border-color: var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-3);
  font-weight: 500;
}
.lk:disabled {
  opacity: 0.75;
}
</style>
