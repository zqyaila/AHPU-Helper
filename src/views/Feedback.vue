<script setup lang="ts">
/**
 * 问题反馈：问题类型 + 如何再现 + 问题描述 + 联系邮箱。
 * 自动附带只有版本号（不带账号/机型/页面，也不上传截图）。
 * 直接 POST 到 https://2.lsla.top/feedback（JSON）；原生端走 CapacitorHttp 避免 CORS。
 *
 * 表单内容用模块级 reactive + sessionStorage 做草稿：输入即存，页面重渲染/离开再回来
 * 都不会丢；只有提交成功才清空。两个输入框字段各自独立（steps / desc），互不影响。
 */
import { reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { goBack } from '@/nav'
import { showAlert } from '@/core/ui/dialog'
import pkg from '../../package.json'

const API = 'https://2.lsla.top/feedback'
const APP_VERSION = pkg.version
const DRAFT_KEY = 'erke.feedback.draft.v1'
const TYPES = ['功能异常', '界面显示', '登录 / 账号', '提醒 / 通知', '教务 / 课表', '其他 / 建议']
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

interface Draft {
  type: string
  steps: string
  desc: string
  email: string
}

function blankDraft(): Draft {
  return { type: '', steps: '', desc: '', email: '' }
}

function readDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY)
    if (raw) {
      const o = JSON.parse(raw) || {}
      return {
        type: String(o.type || ''),
        steps: String(o.steps || ''),
        desc: String(o.desc || ''),
        email: String(o.email || '')
      }
    }
  } catch {
    /* 坏数据按空草稿来 */
  }
  return blankDraft()
}

/** 草稿放在模块级：即使页面被重建（路由/键盘导致）内容也还在 */
const form = reactive<Draft>(readDraft())
watch(
  form,
  () => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...form }))
    } catch {
      /* 存不下只影响草稿恢复 */
    }
  },
  { deep: true }
)

const router = useRouter()
const busy = ref(false)
const formErr = ref('')

function validate(): string {
  if (!form.type) return '请选择问题类型'
  if (form.desc.trim().length < 5) return '请填写问题描述（至少 5 个字）'
  if (!EMAIL_RE.test(form.email.trim())) return '请填写正确的联系邮箱'
  return ''
}

async function postFeedback(body: Record<string, any>): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.post({
      url: API,
      headers: { 'Content-Type': 'application/json' },
      data: body,
      connectTimeout: 15000,
      readTimeout: 25000
    } as any)
    if (res.status >= 400) throw new Error(`服务器返回 HTTP ${res.status}`)
    return
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 25000)
  try {
    const r = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal
    })
    if (!r.ok) throw new Error(`服务器返回 HTTP ${r.status}`)
  } finally {
    clearTimeout(timer)
  }
}

async function submit() {
  if (busy.value) return
  formErr.value = ''
  const err = validate()
  if (err) {
    formErr.value = err
    return
  }
  busy.value = true
  try {
    await postFeedback({
      type: form.type,
      steps: form.steps.trim(),
      description: form.desc.trim(),
      email: form.email.trim(),
      version: APP_VERSION,
      createdAt: new Date().toISOString()
    })
    await showAlert({ title: '提交成功', message: '感谢反馈，我们会尽快查看。', icon: 'success' })
    Object.assign(form, blankDraft())
    try {
      sessionStorage.removeItem(DRAFT_KEY)
    } catch {
      /* 忽略 */
    }
    router.replace('/settings')
  } catch (e: any) {
    const msg = String(e?.message || e || '网络异常')
    await showAlert({
      title: '提交失败',
      message: `${msg}\n填写的内容已保留，可稍后重试。`,
      icon: 'warning'
    })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page-plain fb-page">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/mine')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>问题反馈</h1>
    </header>

    <div class="wrap">
      <section class="card sec">
        <div class="field">
          <label>问题类型<span class="req">*</span></label>
          <div class="chips">
            <button
              v-for="t in TYPES"
              :key="t"
              class="chip-opt"
              :class="{ on: form.type === t }"
              @click="form.type = t"
            >
              {{ t }}
            </button>
          </div>
        </div>

        <div class="field">
          <label>如何再现<span class="opt">选填</span></label>
          <textarea
            v-model="form.steps"
            rows="3"
            maxlength="1000"
            placeholder="例如：打开二课页 → 切到「即将报名」→ 下拉刷新，列表一直转圈"
          />
        </div>

        <div class="field">
          <label>问题描述<span class="req">*</span></label>
          <textarea
            v-model="form.desc"
            rows="4"
            maxlength="1500"
            placeholder="发生了什么、你期望是什么结果（至少 5 个字）"
          />
        </div>

        <div class="field">
          <label>联系邮箱<span class="req">*</span></label>
          <input v-model="form.email" type="email" maxlength="120" placeholder="方便我们回复你，例如 name@example.com" autocomplete="email" />
        </div>

        <div class="auto">
          <div class="auto-row"><span>将附带</span><b>仅版本号 v{{ APP_VERSION }}（不带账号等个人信息）</b></div>
        </div>

        <p v-if="formErr" class="form-err">{{ formErr }}</p>
        <button class="submit" :disabled="busy" @click="submit">
          {{ busy ? '提交中…' : '提交反馈' }}
        </button>
      </section>
    </div>
  </div>
</template>

<style scoped>
.fb-page {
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
.wrap {
  padding: 14px 20px calc(28px + var(--safe-bottom));
}
.sec {
  padding: 16px 16px 18px;
}
.field {
  margin-bottom: 14px;
}
.field label {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--md-on-surface-2);
  margin-bottom: 7px;
}
.req {
  margin-left: 3px;
  color: var(--md-error);
}
.opt {
  margin-left: 6px;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--md-on-surface-3);
}
.field input[type='email'],
.field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  color: var(--md-on-surface);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.55;
  outline: none;
}
.field input[type='email'] {
  height: 42px;
  padding: 0 12px;
}
.field textarea {
  resize: vertical;
  min-height: 78px;
}
.field input[type='email']:focus,
.field textarea:focus {
  border-color: var(--md-primary);
}
.chips {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.chip-opt {
  height: 34px;
  padding: 0 14px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  font-weight: 600;
  border: 1px solid transparent;
  transition: all 0.15s;
}
.chip-opt.on {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: var(--md-primary);
}
.auto {
  margin: 4px 0 14px;
  padding: 11px 12px;
  border-radius: var(--radius-sm);
  background: var(--md-surface-2);
  font-size: 11.5px;
  color: var(--md-on-surface-2);
}
.auto-row {
  display: flex;
  gap: 8px;
  line-height: 1.5;
  flex-wrap: wrap;
}
.auto-row span {
  flex: none;
  width: 54px;
  color: var(--md-on-surface-3);
}
.auto-row b {
  flex: 1;
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.form-err {
  margin: 0 0 10px;
  font-size: 12px;
  line-height: 1.55;
  color: var(--md-error);
}
.submit {
  width: 100%;
  height: 46px;
  border-radius: var(--radius-full);
  border: 0;
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 15px;
  font-weight: 700;
}
.submit:disabled {
  opacity: 0.55;
}
</style>
