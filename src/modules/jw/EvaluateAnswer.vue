<script setup lang="ts">
/**
 * 评教问卷填写：按抓包的提交体（result1_i.questionName/questionId/content/score + result1Num/2Num）
 * 提交 finishAnswer / storageAnswer。
 */
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { goBack } from '@/nav'
import { showConfirm } from '@/core/ui/dialog'
import { withJw } from '@/core/auth/tickets'
import { getEvaluatePage, submitEvaluate, type EvalPage, type EvalLink, type EvalQuestion } from './api'

const route = useRoute()
const loading = ref(true)
const submitting = ref(false)
const err = ref('')
const msg = ref('')
const msgOk = ref(true)
const page = ref<EvalPage | null>(null)
const choices = ref<Record<number, number>>({})
const texts = ref<Record<number, string>>({})

const link = computed<EvalLink>(() => ({
  lessonId: String(route.query.el || ''),
  teacherId: String(route.query.t || ''),
  semesterId: String(route.query.s || ''),
  text: '',
  todo: true
}))

const courseHint = computed(() => {
  const c = String(route.query.course || '')
  const t = String(route.query.teacher || '')
  return [c, t].filter(Boolean).join(' · ')
})

const questions = computed(() => page.value?.questions || [])
const choiceQs = computed(() => questions.value.filter((q) => q.type !== 'subtitle' && q.options.length > 0))
const textQs = computed(() => questions.value.filter((q) => q.type !== 'subtitle' && q.options.length === 0))

function pick(q: EvalQuestion, index: number) {
  if (q.id == null) return
  choices.value = { ...choices.value, [q.id]: index }
}

/** 全部选“最满意”（比例最高的选项） */
function fillBest() {
  const next: Record<number, number> = { ...choices.value }
  for (const q of choiceQs.value) {
    if (q.id == null) continue
    const best = [...q.options].sort((a, b) => b.proportion - a.proportion)[0]
    next[q.id] = best ? best.index : 0
  }
  choices.value = next
}

function missing(): number {
  let n = 0
  for (const q of choiceQs.value) {
    if (q.required && q.id != null && choices.value[q.id] === undefined) n++
  }
  return n
}

async function load() {
  loading.value = true
  err.value = ''
  try {
    const p = await withJw((cred) => getEvaluatePage(cred, link.value))
    page.value = p
    // 默认每题选第一个选项（通常为“最满意”），用户可改
    const init: Record<number, number> = {}
    for (const q of p.questions) {
      if (q.id != null && q.options.length) init[q.id] = q.options[0].index
    }
    choices.value = init
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
}

async function submit(mode: 'finish' | 'storage') {
  if (submitting.value || !page.value) return
  const miss = missing()
  if (miss > 0) {
    msg.value = `还有 ${miss} 道必答题没选`
    msgOk.value = false
    return
  }
  if (mode === 'finish') {
    const sure = await showConfirm({
      title: '提交本次评教',
      message: '提交后不能再修改，确认提交吗？',
      icon: 'warning',
      okText: '提交'
    })
    if (!sure) return
  }
  submitting.value = true
  err.value = ''
  msg.value = ''
  try {
    const r = await withJw((cred) => submitEvaluate(cred, page.value!, choices.value, texts.value, mode))
    msg.value = r.message
    msgOk.value = r.ok
    if (r.ok && mode === 'finish') {
      window.setTimeout(() => goBack('/eval'), 600)
    }
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  submitting.value = false
}

onMounted(() => load())
</script>

<template>
  <div class="page-plain ea-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/eval')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>量化评教</h1>
      <button class="best" :disabled="!page" @click="fillBest">一键选“最满意”</button>
    </header>

    <div class="wrap">
      <p v-if="err" class="warn">{{ err }}</p>
      <p v-if="loading" class="empty">正在加载问卷…</p>

      <template v-if="page">
        <div class="top">
          <b>{{ page.title || '评教问卷' }}</b>
          <span v-if="page.course || courseHint">{{ [page.course, page.teacher].filter(Boolean).join(' · ') || courseHint }}</span>
        </div>

        <p v-if="msg" class="msg" :class="{ bad: !msgOk }">{{ msg }}</p>

        <template v-for="(q, i) in questions" :key="i">
          <p v-if="q.type === 'subtitle'" class="subtitle">{{ q.name }}</p>
          <div v-else class="q">
            <div class="q-name">
              <i>{{ i }})</i>{{ q.name }}
              <span v-if="q.proportion" class="q-w">{{ Math.round(q.proportion * 100) }}%</span>
            </div>
            <template v-if="q.options.length">
              <button
                v-for="o in q.options"
                :key="o.index"
                class="opt"
                :class="{ on: q.id != null && choices[q.id] === o.index }"
                @click="pick(q, o.index)"
              >
                <span class="radio" />
                <span class="opt-t">{{ o.name }}</span>
              </button>
            </template>
            <textarea
              v-else-if="q.id != null"
              v-model="texts[q.id]"
              class="ta"
              rows="3"
              placeholder="请输入你的意见（选填）"
            />
          </div>
        </template>
      </template>
    </div>

    <footer v-if="page" class="bar">
      <button class="b-ghost" :disabled="submitting" @click="submit('storage')">暂存</button>
      <button class="b-main" :disabled="submitting" @click="submit('finish')">{{ submitting ? '提交中…' : '提交评教' }}</button>
    </footer>
  </div>
</template>

<style scoped>
.ea-page {
  background: var(--md-surface-1);
  min-height: 100vh;
  padding-bottom: calc(86px + var(--safe-bottom));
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
.back {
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
.best {
  border: 1px solid var(--md-outline);
  background: transparent;
  border-radius: 6px;
  padding: 5px 9px;
  font-size: 12px;
  color: var(--md-on-surface);
  font-weight: 600;
}
.best:disabled {
  opacity: 0.5;
}
.wrap {
  padding: 0 20px 20px;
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
.top {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 12px 0;
  border-bottom: 1px solid var(--md-outline);
}
.top b {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.4;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.top span {
  font-size: 12px;
  line-height: 1.45;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.msg {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.6;
  background: var(--md-success-container);
  color: var(--md-on-success-container);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.msg.bad {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}
.subtitle {
  margin: 14px 0 0;
  padding: 10px 12px;
  border-left: 3px solid var(--md-on-surface);
  background: var(--md-surface-2);
  border-radius: 0 6px 6px 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.q {
  padding: 13px 0 4px;
  border-bottom: 1px solid var(--md-outline);
}
.q-name {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.6;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.q-name i {
  font-style: normal;
  margin-right: 4px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}
.q-w {
  margin-left: 6px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--md-on-surface-3);
}
.opt {
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 10px;
  margin-top: 7px;
  border: 1px solid var(--md-outline);
  border-radius: 7px;
  background: transparent;
  text-align: left;
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  line-height: 1.55;
}
.opt .radio {
  flex: none;
  width: 15px;
  height: 15px;
  margin-top: 1px;
  border-radius: 50%;
  border: 1.5px solid var(--md-on-surface-3);
}
.opt.on {
  border-color: var(--md-primary);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-weight: 600;
}
.opt.on .radio {
  border-color: var(--md-primary);
  background: radial-gradient(circle, var(--md-primary) 0 45%, transparent 50%);
}
.ta {
  width: 100%;
  margin-top: 8px;
  padding: 9px 10px;
  border: 1px solid var(--md-outline);
  border-radius: 7px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: 13px;
  line-height: 1.5;
  outline: none;
  resize: vertical;
}
.ta:focus {
  border-color: var(--md-primary);
}
.bar {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0;
  width: 100%;
  max-width: var(--page-max-w, 640px);
  display: flex;
  gap: 10px;
  padding: 10px 20px calc(10px + var(--safe-bottom));
  background: var(--md-surface-1);
  border-top: 1.5px solid var(--md-on-surface);
  z-index: 40;
}
.b-ghost,
.b-main {
  height: 46px;
  border-radius: 8px;
  font-size: 14.5px;
  font-weight: 700;
}
.b-ghost {
  flex: none;
  width: 96px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface);
}
.b-main {
  flex: 1;
  border: 0;
  background: var(--md-primary);
  color: var(--md-on-primary);
}
.b-ghost:disabled,
.b-main:disabled {
  opacity: 0.55;
}
</style>
