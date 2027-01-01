<script setup lang="ts">
/**
 * 发起请假。
 *
 * 字段与抓包里的 v2 提交体对齐：类型（code 不是 id）、起止时间、事由、
 * 审批人（obtainApproveFlow 实时预览，提交时原样回传）、离校与目的地。
 *
 * 附件走腾讯 COS 直传（obs.ts），提交时把地址放进 applyAttach。
 */
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { goBack } from '@/nav'
import { useRouter } from 'vue-router'
import {
  leaveTypes, typeCfg, approveFlow, applyLeave, checkOnceLeave, applyCondition,
  needsApplyLocation, newLeaveId, type LeaveType
} from './api'
import { withLeave } from '@/core/auth/tickets'
import { accountGuard } from '@/store/account'
import { deviceId } from '@/store/campus'
import { compressImage, uploadLeaveImage } from './obs'
import { normalizePhone, reasonLength, textEvents } from './form'
import { currentApplyLocation } from './geo'
import AreaPicker from './AreaPicker.vue'

const router = useRouter()
const assertCurrent = accountGuard()

const loading = ref(true)
const err = ref('')
const submitError = ref('')
const submitting = ref(false)
const locating = ref(false)
const needLocation = ref(false)
const types = ref<LeaveType[]>([])
const typeCode = ref<number>(1)
const cfg = ref<{ mustOut: number; reasonLimit: number; attachLimit: number } | null>(null)

const start = ref('')
const end = ref('')
const reason = ref('')
const outStatus = ref(false)
const address = ref('')
const areaOpen = ref(false)
const phone = ref('')
const reasonEvents = textEvents(reason)
const phoneEvents = textEvents(phone)
const reasonCount = computed(() => reasonLength(reason.value))
const mobile = computed(() => normalizePhone(phone.value))

const images = ref<{ preview: string; base64: string }[]>([])
const uploading = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
/** 附件上限：类型配置里给，没给就按 3 张 */
const imageLimit = computed(() => cfg.value?.attachLimit || 3)

const approver = ref<{ name: string } | null>(null)
const approverErr = ref('')
const checking = ref(false)

const selectedType = computed(() => types.value.find((t) => t.code === typeCode.value))
const needOut = computed(() => (cfg.value?.mustOut || 0) === 1)
const reasonMin = computed(() => cfg.value?.reasonLimit || selectedType.value?.reasonLimit || 10)

/** datetime-local 的值是 2026-12-13T19:00，提交要 2026-12-13 19:00:00 */
function toApi(v: string): string {
  if (!v) return ''
  const [d, t] = v.split('T')
  return `${d} ${(t || '00:00').slice(0, 5)}:00`
}

function nowLocal(offsetH = 1): string {
  const d = new Date(Date.now() + offsetH * 3600_000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 跨度（天） */
const spanDays = computed(() => {
  if (!start.value || !end.value || start.value >= end.value) return 0
  return (new Date(end.value).getTime() - new Date(start.value).getTime()) / 86400000
})

/** 计数、校验和提交使用相同的去首尾空白规则。 */
const checkMsg = computed(() => {
  if (!start.value || !end.value) return '先选好起止时间'
  if (start.value >= end.value) return '结束时间要晚于开始时间'
  if (spanDays.value > 30) return '单次请假不能超过 30 天'
  if (reasonCount.value < reasonMin.value) return `事由至少 ${reasonMin.value} 个字（现在 ${reasonCount.value}）`
  if (outStatus.value) {
    if (!address.value.trim()) return '离校需要填目的地（省/市/区）'
    if (!/^\d{11}$/.test(mobile.value)) return '紧急联系电话要填 11 位手机号'
  }
  return ''
})

// 预览、提交前复查和最终申请使用同一组本地时间，不做 UTC 换算。
const approvalParams = computed(() => {
  const leaveType = typeCode.value
  const startTime = toApi(start.value)
  const endTime = toApi(end.value)
  if (loading.value || !Number.isFinite(leaveType) || !types.value.some(t => t.code === leaveType)) return null
  if (!startTime || !endTime || startTime >= endTime || spanDays.value > 30) return null
  return { leaveType, startTime, endTime }
})

const canSubmit = computed(
  () => !loading.value && !checking.value && !submitting.value && !!approvalParams.value && !!approver.value && !checkMsg.value
)

/** 改类型/时间就重新问一次审批人，顺带把该类型的限制拉回来 */
let timer: ReturnType<typeof setTimeout> | undefined
let refreshSeq = 0
async function refresh() {
  const seq = ++refreshSeq
  approverErr.value = ''
  approver.value = null
  if (!start.value || !end.value || start.value >= end.value) return
  checking.value = true
  const code = typeCode.value
  const from = toApi(start.value)
  const to = toApi(end.value)
  try {
    assertCurrent()
    const c = await withLeave((cred) => typeCfg(cred, code))
    if (seq !== refreshSeq) return
    if (c) cfg.value = { mustOut: c.mustOut, reasonLimit: c.reasonLimit, attachLimit: c.attachLimit }
    if (needOut.value) outStatus.value = true
    const f = await withLeave((cred) => approveFlow(cred, code, from, to))
    if (seq !== refreshSeq) return
    approver.value = { name: f.first.userName || f.first.userId || '已匹配审批人' }
  } catch (e: any) {
    if (seq !== refreshSeq) return
    approverErr.value = String(e?.message || e)
  }
  if (seq === refreshSeq) checking.value = false
}

function scheduleRefresh() {
  if (loading.value) return
  // 选择变化时立即使旧审批人失效，不能在防抖窗口内按旧配置提交。
  ++refreshSeq
  clearTimeout(timer)
  approver.value = null
  approverErr.value = ''
  checking.value = false
  submitError.value = ''
  timer = setTimeout(refresh, 350)
}

watch([typeCode, start, end], scheduleRefresh, { flush: 'sync' })
onBeforeUnmount(() => {
  ++refreshSeq
  clearTimeout(timer)
})

async function pickImages(e: Event) {
  const el = e.target as HTMLInputElement
  const files = Array.from(el.files || [])
  el.value = ''
  for (const f of files) {
    if (images.value.length >= imageLimit.value) {
      err.value = `最多 ${imageLimit.value} 张图片`
      break
    }
    if (!f.type.startsWith('image/')) {
      err.value = '只能选图片'
      continue
    }
    try {
      images.value.push(await compressImage(f))
    } catch (e: any) {
      err.value = String(e?.message || e)
    }
  }
}

function removeImage(i: number) {
  images.value.splice(i, 1)
}

async function loadTypes() {
  const condition = await withLeave((cred) => applyCondition(cred, 1))
  assertCurrent()
  if (condition.error) throw new Error(condition.error)
  needLocation.value = needsApplyLocation(condition)
  const list = await withLeave((cred) => leaveTypes(cred))
  assertCurrent()
  if (!list.length) throw new Error('没有可用的请假类型')
  types.value = list
  const first = types.value.find((t) => t.code === 1) || types.value[0]
  if (first) typeCode.value = first.code
  start.value = nowLocal(1)
  end.value = nowLocal(2)
  loading.value = false
  await refresh()
}

async function submit() {
  const params = approvalParams.value
  if (!params || !canSubmit.value) return
  submitting.value = true
  submitError.value = ''
  try {
    assertCurrent()
    // 本地编号只用于 /apply，认证续期也复用同一申请编号，不能拿它查询已有假单。
    const fields = {
      leaveId: newLeaveId(),
      ...params,
      leaveName: selectedType.value!.name,
      mustOut: cfg.value?.mustOut || 0,
      reason: reason.value.trim(),
      outStatus: outStatus.value,
      address: address.value,
      urgencyMobile: mobile.value,
      deviceId: deviceId()
    }
    const photos = images.value.map(img => img.base64)
    // 整次提交用同一份凭据；只在会话失效时重换票重来，
    // 其它失败（比如网络超时）不自动重发，免得同一条请假提交两次
    await withLeave(async (cred) => {
      const guard = await checkOnceLeave(cred)
      assertCurrent()
      if (!guard.ok) throw new Error(guard.msg || '当前不能提交请假')

      locating.value = needLocation.value
      const location = needLocation.value ? await currentApplyLocation() : null
      locating.value = false
      assertCurrent()
      const attaches: { url: string; type: number }[] = []
      if (photos.length) {
        uploading.value = true
        try {
          for (const photo of photos) {
            const url = await uploadLeaveImage(cred, photo)
            assertCurrent()
            attaches.push({ url, type: 1 })
          }
        } finally {
          uploading.value = false
        }
      }

      if (params !== approvalParams.value) throw new Error('请假类型或时间已变更，请确认审批人后重新提交')
      await applyLeave(cred, { ...fields, location, attaches })
    }, { sessionOnly: true })
    router.replace('/leave')
  } catch (e: any) {
    submitError.value = String(e?.message || e)
  } finally {
    locating.value = false
    submitting.value = false
  }
}

onMounted(async () => {
  try {
    await loadTypes()
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
})
</script>

<template>
  <div class="page-plain ap">
    <header class="hd">
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>发起请假</h1>
    </header>

    <fieldset class="wrap" :disabled="submitting">
      <p v-if="err" class="warn">{{ err }}</p>

      <section class="card-sec">
        <div class="sec-t">请假类型</div>
        <div class="chips">
          <button
            v-for="t in types"
            :key="t.code"
            class="chip"
            :class="{ on: t.code === typeCode }"
            @click="typeCode = t.code"
          >
            {{ t.name }}
          </button>
        </div>
      </section>

      <section class="card-sec">
        <div class="sec-t">时间</div>
        <div class="row2">
          <label class="field">
            <span>开始</span>
            <input v-model="start" type="datetime-local" />
          </label>
          <label class="field">
            <span>结束</span>
            <input v-model="end" type="datetime-local" />
          </label>
        </div>
        <p v-if="start && end && start >= end" class="warn">结束时间要晚于开始时间</p>
      </section>

      <section class="card-sec">
        <div class="sec-t">事由</div>
        <textarea
          :value="reason"
          v-on="reasonEvents"
          class="ta"
          rows="4"
          placeholder="写清楚请假原因，审批人会看到"
        />
        <div class="cnt">
          已填 {{ reasonCount }} 字 · 至少 {{ reasonMin }} 字
        </div>
      </section>

      <section class="card-sec">
        <div class="sec-t">审批人</div>
        <div class="ap-row">
          <span v-if="checking" class="muted">正在查审批人…</span>
          <template v-else-if="approverErr">
            <span class="warn" role="alert">{{ approverErr }}</span>
            <button type="button" class="retry-flow" @click="refresh">重新查询审批人</button>
          </template>
          <span v-else-if="approver" class="ap-name">{{ approver.name }}</span>
          <span v-else class="muted">先选好类型和时间</span>
        </div>
        <p class="hint">由教务的审批流自动决定，不需要手填。</p>
      </section>

      <section class="card-sec">
        <div class="sec-t">
          离校
          <span v-if="needOut" class="tag">该类型必须填目的地</span>
        </div>
        <label class="switch-row">
          <span>是否离校</span>
          <input v-model="outStatus" type="checkbox" :disabled="needOut" />
        </label>
        <div class="out-collapse" :class="{ open: outStatus }" :inert="!outStatus || undefined">
          <div class="out-inner">
          <button class="field pick" @click="areaOpen = true">
            <span>目的地（省/市/区）</span>
            <b>{{ address || '点击选择' }}</b>
          </button>
          <label class="field">
            <span>紧急联系电话（{{ mobile.length }}/11 位）</span>
            <input :value="phone" v-on="phoneEvents" type="tel" inputmode="numeric" placeholder="11 位手机号，不能填自己" />
          </label>
          </div>
        </div>
      </section>

      <section class="card-sec">
        <div class="sec-t">
          图片附件
          <span class="tag">{{ images.length }}/{{ imageLimit }}</span>
        </div>
        <div class="thumbs">
          <div v-for="(img, i) in images" :key="i" class="thumb">
            <img :src="img.preview" alt="" />
            <button class="del" @click="removeImage(i)">✕</button>
          </div>
          <button v-if="images.length < imageLimit" class="add" @click="fileInput?.click()">＋</button>
        </div>
        <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="pickImages" />
        <p class="hint">只收图片（拍照的证明）。上传前会自动压缩到 1600px。</p>
      </section>

      <p v-if="checkMsg" class="warn">{{ checkMsg }}</p>

      <AreaPicker v-if="areaOpen" v-model="address" @close="areaOpen = false" />

      <p v-if="needLocation" class="hint">学校要求随申请提交当前位置和设备信息。仅在点击提交时定位。</p>
      <p v-if="submitError" class="warn" role="alert">{{ submitError }}</p>
      <button class="cta" :disabled="!canSubmit || uploading" @click="submit">
        {{ locating ? '正在定位…' : uploading ? '正在传图片…' : submitting ? '提交中…' : needLocation ? '定位并提交请假' : '提交请假' }}
      </button>
      <p class="tip">图片会直传到学校附件服务，提交时一并带上。</p>
    </fieldset>
  </div>
</template>

<style scoped>
.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 10px) 14px 4px;
}
.hd h1 {
  font-size: 18px;
  font-weight: 700;
}
.wrap {
  margin: 0;
  min-width: 0;
  border: 0;
  padding: 4px 14px calc(24px + var(--safe-bottom));
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.card-sec {
  border-radius: 14px;
  border: 1px solid var(--md-outline);
  background: var(--md-surface);
  padding: 12px;
}
.sec-t {
  font-size: 12.5px;
  font-weight: 700;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.tag {
  font-size: 10px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--md-warning) 18%, transparent);
  color: var(--md-on-warning-container);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  border: 1px solid var(--md-outline);
  background: transparent;
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 12.5px;
  color: var(--md-on-surface-3);
}
.chip.on {
  background: var(--md-primary);
  border-color: var(--md-primary);
  color: #fff;
  font-weight: 600;
}
.row2 {
  display: flex;
  gap: 10px;
}
.field {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.field span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.field.pick {
  width: 100%;
  text-align: left;
  border: 1px solid var(--md-outline);
  border-radius: 9px;
  background: transparent;
  padding: 7px 9px;
  margin-top: 2px;
}
.field.pick b {
  display: block;
  margin-top: 2px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--md-on-surface);
}
.field input {
  width: 100%;
  height: 36px;
  border: 1px solid var(--md-outline);
  border-radius: 9px;
  background: transparent;
  padding: 0 8px;
  font-size: 12.5px;
  color: var(--md-on-surface);
}
.ta {
  width: 100%;
  border: 1px solid var(--md-outline);
  border-radius: 10px;
  padding: 8px;
  font-size: 13px;
  line-height: 1.6;
  background: transparent;
  color: var(--md-on-surface);
  resize: none;
}
.cnt {
  margin-top: 4px;
  text-align: right;
  font-size: 10.5px;
  color: var(--md-on-surface-3);
}
.ap-row {
  min-height: 22px;
  font-size: 13px;
}
.ap-name {
  font-weight: 600;
  animation: ap-in var(--m-icon) var(--ease-natural) both;
}
/* 离校字段：展开/收起双向动画，内容保持原有响应式绑定，不做延迟卸载 */
.out-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--m-collapse) var(--ease-standard),
    opacity var(--m-icon) var(--ease-standard);
}
.out-collapse.open {
  grid-template-rows: 1fr;
  opacity: 1;
}
.out-inner {
  min-height: 0;
  overflow: hidden;
}
.thumb {
  animation: ap-in var(--m-icon) var(--ease-natural) both;
}
@keyframes ap-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .out-collapse { transition: none; }
  .ap-name, .thumb { animation: none; }
}
.retry-flow {
  display: block;
  margin-top: 6px;
  padding: 8px 12px;
  border: 1px solid var(--md-outline);
  border-radius: 6px;
  background: transparent;
  color: var(--md-primary);
  font-size: 13px;
}
.muted {
  color: var(--md-on-surface-3);
  font-size: 12px;
}
.hint,
.tip {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  margin-bottom: 8px;
}
.warn {
  font-size: 12px;
  color: var(--md-error);
  margin: 4px 0;
}
.thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.thumb {
  position: relative;
  width: 72px;
  height: 72px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--md-outline);
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.del {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 10px;
  line-height: 18px;
  padding: 0;
}
.add {
  width: 72px;
  height: 72px;
  border-radius: 10px;
  border: 1px dashed var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-3);
  font-size: 22px;
}
.cta {
  margin-top: 4px;
  width: 100%;
  height: 46px;
  border: 0;
  border-radius: 13px;
  background: var(--md-primary);
  color: #fff;
  font-size: 14.5px;
  font-weight: 600;
}
.cta:disabled {
  background: color-mix(in srgb, var(--md-on-surface) 8%, transparent);
  color: var(--md-on-surface-3);
}

/* ===== 方向 A 瑞士日程覆盖：纸面表单 + 分组细线 + 常驻标签 ===== */
.ap {
  background: var(--md-surface-1);
}
.ap .hd {
  padding: calc(var(--safe-top) + 14px) 20px 12px;
  border-bottom: 1px solid var(--md-outline);
}
.ap .hd h1 {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.2px;
}
.ap .wrap {
  padding: 4px 20px calc(var(--safe-bottom) + 28px);
}
.ap .card-sec {
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--md-outline);
  border-radius: 0;
  box-shadow: none;
  padding: 15px 0 14px;
  margin: 0;
}
.ap .sec-t {
  font-size: 13px;
  font-weight: 700;
  color: var(--md-on-surface);
  margin-bottom: 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ap .chips {
  gap: 8px;
}
.ap .chip {
  border-radius: 4px;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface-2);
  font-weight: 500;
}
.ap .chip.on {
  background: var(--md-primary-container);
  border-color: var(--md-primary);
  color: var(--md-on-primary-container);
  font-weight: 700;
}
.ap .field span {
  font-size: 12px;
  color: var(--md-on-surface-2);
  font-weight: 600;
}
.ap .field input,
.ap .ta {
  background: var(--md-surface);
  border: 1px solid var(--md-outline);
  border-radius: 6px;
}
.ap .ta:focus,
.ap .field input:focus {
  border-color: var(--md-primary);
  outline: none;
}
.ap .cta {
  height: 50px;
  border-radius: 8px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.3px;
  box-shadow: none;
}
.ap .warn {
  color: var(--md-error);
  font-size: 12px;
  line-height: 1.6;
}
.ap .tip {
  margin-top: 9px;
  font-size: 11px;
  color: var(--md-on-surface-3);
}
</style>
