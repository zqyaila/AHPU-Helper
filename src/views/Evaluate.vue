<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { getPjTags, getMyEvaluate, submitEvaluate, getDetail } from '@/api'

const route = useRoute()
const router = useRouter()
const acid = String(route.params.acid)

const title = ref(String(route.query.name || ''))
const loading = ref(true)
const submitting = ref(false)
const existing = ref<any>(null)
const tags = ref<{ value: string; key: string }[]>([])
const picked = ref<string[]>([])
const star = ref(5)
const text = ref('好')
const toast = ref('')
const errMsg = ref('')

const QUICK = ['好', '很好，活动组织有序', '内容充实，收获很大', '希望以后多举办']

const readonly = computed(() => !!existing.value)

const starValue = computed(() => star.value * 2)

function showToast(s: string) {
  toast.value = s
  setTimeout(() => (toast.value = ''), 2200)
}

function toggleTag(k: string) {
  if (readonly.value) return
  const i = picked.value.indexOf(k)
  if (i >= 0) picked.value.splice(i, 1)
  else picked.value.push(k)
}

async function load() {
  loading.value = true
  errMsg.value = ''
  try {
    const [tagList, mine] = await Promise.all([
      getPjTags().catch(() => []),
      getMyEvaluate(acid).catch(() => null)
    ])
    tags.value = tagList
    // 默认全选（与网页端一致）
    picked.value = tagList.map((t) => t.key)

    if (mine) {
      existing.value = mine
      star.value = Math.max(1, Math.round((Number(mine.star) || 10) / 2))
      text.value = mine.evaluate || ''
      if (!title.value) title.value = mine.name || ''
      // 已有评价的标签回填
      if (typeof mine.pjbq === 'string' && mine.pjbq) {
        picked.value = mine.pjbq.split(',').filter(Boolean)
      }
    }

    if (!title.value) {
      const d = await getDetail(acid).catch(() => null)
      if (d?.ac?.NAME) title.value = d.ac.NAME
    }
  } catch (e: any) {
    errMsg.value = e?.message || '加载失败'
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: route.fullPath } }).catch(() => {})
    }
  } finally {
    loading.value = false
  }
}

async function doSubmit() {
  if (submitting.value || readonly.value) return
  if (!text.value.trim()) {
    showToast('请填写评价内容')
    return
  }
  submitting.value = true
  try {
    const r = await submitEvaluate({
      acid,
      star: starValue.value,
      evaluate: text.value.trim(),
      pjbq: picked.value
    })
    if (r.ok) {
      showToast('评价成功')
      setTimeout(() => goBack(), 900)
    } else {
      showToast(r.msg)
    }
  } catch (e: any) {
    showToast(e?.message || '提交失败')
  } finally {
    submitting.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page-plain ev">
    <header class="hd">
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>活动评价</h1>
    </header>

    <div v-if="loading" class="wrap">
      <div class="skeleton sk-title" />
      <div class="skeleton sk-box" />
    </div>

    <div v-else-if="errMsg" class="empty">
      <span class="emoji">😕</span>
      <p>{{ errMsg }}</p>
      <button class="btn btn-tonal btn-sm" @click="load">重试</button>
    </div>

    <div v-else class="wrap">
      <div class="card ac-card">
        <h2 class="clamp-2">{{ title || '活动' }}</h2>
        <p class="sub" v-if="existing">
          {{ existing.startdatetime }} · {{ existing.location }}
        </p>
      </div>

      <div v-if="readonly" class="done-banner">
        <span class="done-ico">✓</span>
        <div>
          <strong>你已评价过这个活动</strong>
          <p>{{ existing.evaluate || '无评价内容' }} · {{ existing.star }} 分</p>
        </div>
      </div>

      <section class="card sec">
        <h3>总体评分</h3>
        <div class="stars">
          <button
            v-for="i in 5"
            :key="i"
            class="star"
            :class="{ on: i <= star }"
            :disabled="readonly"
            @click="star = i"
          >
            <svg viewBox="0 0 24 24" width="34" height="34" :fill="i <= star ? 'currentColor' : 'none'" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
              <path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4.1-4 5.7-.8z" />
            </svg>
          </button>
        </div>
        <p class="score-tip">{{ starValue }} 分</p>
      </section>

      <section class="card sec">
        <h3>评价标签<span class="hint">可多选</span></h3>
        <div class="tags">
          <button
            v-for="t in tags"
            :key="t.key"
            class="tag"
            :class="{ on: picked.includes(t.key) }"
            @click="toggleTag(t.key)"
          >
            {{ t.value }}
          </button>
        </div>
        <p v-if="!tags.length" class="hint">暂无可用标签</p>
      </section>

      <section class="card sec">
        <h3>评价内容</h3>
        <textarea
          v-model="text"
          rows="4"
          :readonly="readonly"
          placeholder="说说你的感受…"
          maxlength="200"
        />
        <div class="quick" v-if="!readonly">
          <button v-for="q in QUICK" :key="q" class="chip" @click="text = q">{{ q }}</button>
        </div>
      </section>

      <div class="bottom-pad" />
    </div>

    <div class="bar" v-if="!loading && !errMsg">
      <button class="btn submit" :disabled="submitting || readonly" @click="doSubmit">
        {{ readonly ? '已评价' : submitting ? '提交中…' : '提交评价' }}
      </button>
    </div>

    <transition name="fade">
      <div v-if="toast" class="toast">{{ toast }}</div>
    </transition>
  </div>
</template>

<style scoped>
.ev {
  padding-bottom: 0;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 12px) 14px 10px;
}

.back {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--md-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-1);
}

.hd h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 800;
}

.wrap {
  padding: 0 14px;
}

.ac-card {
  padding: 14px;
  margin-bottom: 12px;
}

.ac-card h2 {
  margin: 0 0 5px;
  font-size: 15.5px;
  font-weight: 700;
  line-height: 1.4;
}

.sub {
  margin: 0;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.done-banner {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  background: var(--md-success-container);
  border-radius: var(--radius-md);
  padding: 12px 14px;
  margin-bottom: 12px;
}

.done-ico {
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 50%;
  background: var(--md-success);
  color: #fff;
  font-size: 13px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.done-banner strong {
  font-size: 13.5px;
  color: var(--md-success);
}

.done-banner p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-2);
}

.sec {
  padding: 15px;
  margin-bottom: 12px;
}

.sec h3 {
  margin: 0 0 12px;
  font-size: 14px;
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 6px;
}

.hint {
  font-size: 11px;
  font-weight: 400;
  color: var(--md-on-surface-3);
}

.stars {
  display: flex;
  gap: 6px;
  justify-content: center;
}

.star {
  color: var(--md-surface-3);
  padding: 2px;
  transition: transform 0.12s, color 0.15s;
}

.star.on {
  color: var(--md-warning);
}

.star:active {
  transform: scale(0.88);
}

.score-tip {
  text-align: center;
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-3);
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tag {
  height: 34px;
  padding: 0 15px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  font-weight: 600;
  border: 1px solid transparent;
  transition: all 0.15s;
}

.tag.on {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: var(--md-primary);
}

textarea {
  width: 100%;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  padding: 11px;
  font-size: 13.5px;
  line-height: 1.6;
  resize: none;
  outline: none;
}

textarea:focus {
  border-color: var(--md-primary);
}

.quick {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 10px;
}

.quick .chip {
  height: 28px;
  font-size: 11.5px;
  cursor: pointer;
}

.bottom-pad {
  height: 84px;
}

.bar {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: 0;
  width: 100%;
  max-width: 640px;
  padding: 10px 14px calc(10px + var(--safe-bottom));
  background: color-mix(in srgb, var(--md-surface) 92%, transparent);
  backdrop-filter: blur(16px);
  border-top: 1px solid var(--md-outline);
}

.submit {
  width: 100%;
  height: 46px;
}

.sk-title {
  height: 40px;
  margin-bottom: 12px;
}

.sk-box {
  height: 120px;
}

.toast {
  position: fixed;
  left: 50%;
  bottom: 100px;
  transform: translateX(-50%);
  background: rgba(15, 23, 42, 0.9);
  color: #fff;
  padding: 9px 16px;
  border-radius: var(--radius-full);
  font-size: 13px;
  z-index: 200;
  max-width: 80vw;
  text-align: center;
}
</style>
