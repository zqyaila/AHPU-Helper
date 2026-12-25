<script setup lang="ts">
/**
 * 签到码墙（网页版）。
 *
 * 为什么是独立页面而不是塞进首页：这个页面要能在没登录时打开
 * （室友用自己的手机点链接就能看），所以路由标了 public，
 * 也不该出现在底部 tab 里。App 里没有这个页面（路由 meta.webOnly 会挡掉）。
 *
 * 口令只存在浏览器本地，链接里的 ?key= 只用于首次进入，不会回传给服务器以外的地方。
 */
import { ref, onMounted, onBeforeUnmount, computed } from 'vue'
import { useRoute } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import QRCode from 'qrcode'
import { goBack } from '@/nav'
import { showAlert, showConfirm } from '@/core/ui/dialog'
import {
  share,
  setViewKey,
  fetchCodes,
  deleteCode,
  checkShareKey,
  type SharedCode
} from '@/store/share'

const route = useRoute()
const native = Capacitor.isNativePlatform()

const list = ref<SharedCode[]>([])
const qr = ref<Record<string, string>>({})
const loading = ref(false)
const errorMsg = ref('')
const keyInput = ref('')
const gateError = ref('')
const checking = ref(false)

/** 口令门：没配过口令就显示输入框 */
const needKey = computed(() => !share.key || !!gateError.value)

function deepLink(c: SharedCode) {
  const p = new URLSearchParams()
  if (c.acid) p.set('acid', c.acid)
  p.set('content', c.content)
  p.set('raw', c.raw || c.content)
  return 'erke://sign?' + p.toString()
}

const pad = (n: number) => String(n).padStart(2, '0')

function fmt(ts: number) {
  if (!ts) return ''
  const d = new Date(ts)
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function expireText(c: SharedCode) {
  if (!c.expireAt) return ''
  const d = new Date(c.expireAt)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function makeQr(c: SharedCode) {
  try {
    // 编码 raw：与学校那张码等价，别人用相机扫也能读到同样的内容
    qr.value[c.id] = await QRCode.toDataURL(c.raw || c.content, {
      margin: 1,
      width: 420,
      errorCorrectionLevel: 'M',
      color: { dark: '#111827', light: '#ffffff' }
    })
  } catch {
    /* 单个码画不出来不影响其他卡片 */
  }
}

async function load() {
  if (!share.key) return
  loading.value = true
  errorMsg.value = ''
  try {
    const codes = await fetchCodes()
    list.value = codes
    for (const c of codes) makeQr(c)
  } catch (e: any) {
    errorMsg.value = e?.message || '加载失败，检查服务器地址与网络'
  } finally {
    loading.value = false
  }
}

async function submitKey() {
  const k = keyInput.value.trim()
  if (!k) return
  checking.value = true
  gateError.value = ''
  try {
    const ok = await checkShareKey(k)
    if (!ok) {
      gateError.value = '口令不正确'
      return
    }
    setViewKey(k)
    await load()
  } finally {
    checking.value = false
  }
}

/**
 * 同一活动可能有多张码（现场换码、不同入口各贴一张、几个人各扫一次）。
 * 全部平铺在页面上会很乱，所以按活动叠起来：只画最上面那张（最新的），
 * 底下露出纸片边缘表示「还有 N 个」。
 */
interface CodeGroup {
  key: string
  top: SharedCode
  rest: SharedCode[]
}

const groups = computed<CodeGroup[]>(() => {
  const map = new Map<string, SharedCode[]>()
  for (const c of list.value) {
    // 活动名最能代表「同一个活动」；没有名字（详情没补上）才退到 acid / content
    const k = (c.name || '').trim() || c.acid || c.content
    const arr = map.get(k)
    if (arr) arr.push(c)
    else map.set(k, [c])
  }
  return [...map.entries()]
    .map(([key, arr]) => {
      const sorted = [...arr].sort((a, b) => (b.scannedAt || 0) - (a.scannedAt || 0))
      return { key, top: sorted[0], rest: sorted.slice(1) }
    })
    .sort((a, b) => (b.top.scannedAt || 0) - (a.top.scannedAt || 0))
})

async function removeGroup(g: CodeGroup) {
  const label = g.top.name || '这个签到码'
  const tail = g.rest.length ? `这一组共 ${g.rest.length + 1} 个码，会一起删掉。` : ''
  const ok = await showConfirm({
    title: '删除签到码',
    message: `删除「${label}」？${tail}`,
    danger: true,
    okText: '删除'
  })
  if (!ok) return
  const ids = [g.top.id, ...g.rest.map((c) => c.id)]
  let allOk = true
  for (const id of ids) {
    if (!(await deleteCode(id))) allOk = false
  }
  if (!allOk) {
    await showAlert({ title: '删除未完成', message: '部分删除失败，请重试', icon: 'warning' })
    await load()
    return
  }
  const gone = new Set(ids)
  list.value = list.value.filter((x) => !gone.has(x.id))
  for (const id of ids) delete qr.value[id]
}

async function goSign(c: SharedCode) {
  if (c.expired) {
    await showAlert({ title: '二维码已过期', message: '这个码已经过期了，签到会被学校拒绝', icon: 'warning' })
    return
  }
  window.location.href = deepLink(c)
}

let timer: any = 0

onMounted(async () => {
  if (native) return
  const q = String(route.query.key || '').trim()
  if (q) {
    keyInput.value = q
    // 链接里带了口令：先验证，对了才写进本地
    const ok = await checkShareKey(q)
    if (ok) setViewKey(q)
    else gateError.value = '链接里的口令不正确'
  }
  if (share.key) await load()
  // 页面上停留时定时刷新：别人刚传的码不用手动刷
  timer = setInterval(() => {
    if (share.key && !loading.value) load()
  }, 60_000)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="page-plain codes">
    <header class="hd">
      <button v-if="native" class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>签到码墙</h1>
      <button v-if="share.key" class="refresh" :disabled="loading" @click="load">
        {{ loading ? '刷新中' : '刷新' }}
      </button>
    </header>

    <div class="wrap">
      <div v-if="native" class="notice">
        签到码墙只在网页版提供，App 里没有这个页面。手机浏览器打开
        <code>https://2.lsla.top/#/codes</code> 即可。
      </div>

      <template v-else>
        <section v-if="needKey" class="gate card">
          <h2>输入访问口令</h2>
          <p>这个页面只给同学看，口令在群里问一声。输入一次，本机就会记住。</p>
          <div class="gate-row">
            <input
              v-model="keyInput"
              class="input"
              type="text"
              inputmode="text"
              autocomplete="off"
              placeholder="访问口令"
              @keyup.enter="submitKey"
            />
            <button class="btn btn-primary" :disabled="checking" @click="submitKey">
              {{ checking ? '验证中' : '进入' }}
            </button>
          </div>
          <p v-if="gateError" class="err">{{ gateError }}</p>
        </section>

        <template v-else>
          <div v-if="loading && !list.length" class="tip-line">加载中…</div>

          <div v-else-if="errorMsg" class="empty">
            <span class="emoji">😕</span>
            <p>{{ errorMsg }}</p>
            <button class="btn btn-tonal btn-sm" @click="load">重试</button>
          </div>

          <div v-else-if="!list.length" class="empty">
            <span class="emoji">📭</span>
            <p>还没有人上传签到码</p>
            <span class="sub">在 App 里扫一次签到码，就会自动出现在这里</span>
          </div>

          <div
            v-for="g in groups"
            :key="g.key"
            class="code-card card"
            :class="{ dead: g.top.expired, stacked: g.rest.length > 0 }"
          >
            <div class="code-head">
              <div class="code-title">
                <strong>{{ g.top.name || '未命名活动' }}</strong>
                <span v-if="g.top.acid" class="acid">#{{ g.top.acid }}</span>
              </div>
              <span v-if="g.rest.length" class="stack-n">共 {{ g.rest.length + 1 }} 个</span>
              <span v-if="g.top.expired" class="badge bad">已过期</span>
              <span v-else class="badge ok">可签到</span>
            </div>

            <div class="code-body">
              <img v-if="qr[g.top.id]" :src="qr[g.top.id]" class="qr" alt="签到二维码" />
              <div v-else class="qr ph">二维码生成中…</div>

              <div class="meta">
                <div v-if="g.top.timeText" class="row"><span class="k">时间</span><span class="v">{{ g.top.timeText }}</span></div>
                <div v-if="g.top.place" class="row"><span class="k">地点</span><span class="v">{{ g.top.place }}</span></div>
                <div class="row"><span class="k">扫于</span><span class="v">{{ fmt(g.top.scannedAt) }}</span></div>
                <div v-if="g.top.uploader" class="row"><span class="k">上传</span><span class="v">{{ g.top.uploader }}</span></div>
                <div v-if="g.top.ip" class="row"><span class="k">来源</span><span class="v mono">{{ g.top.ip }}</span></div>
                <div v-if="g.top.expireAt" class="row"><span class="k">有效至</span><span class="v">{{ expireText(g.top) }}</span></div>
              </div>
            </div>

            <p v-if="g.rest.length" class="stack-hint">
              还有 {{ g.rest.length }} 个更早的码叠在下面，签到用最上面这张。
            </p>

            <div class="code-foot">
              <button class="btn btn-primary" :disabled="g.top.expired" @click="goSign(g.top)">前往签到</button>
              <button class="btn btn-ghost btn-sm" @click="removeGroup(g)">删除</button>
            </div>
            <p class="hint">
              手机上点「前往签到」会打开 App 自动签；电脑上请用手机扫左边的码。
            </p>
          </div>

          <p class="foot-note">
            签到码等于「本人到场」的凭证。只把口令和链接发给确实在场的人。
            <br />
            每次上传都会记录上传人与来源 IP，恶意传播可以追查；发现不对劲的条目点「删除」即可。
          </p>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.codes {
  padding-bottom: 32px;
  overflow-x: hidden;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px 10px;
  position: sticky;
  top: 0;
  background: var(--md-surface);
  z-index: 2;
}

.hd h1 {
  flex: 1;
  font-size: 17px;
  font-weight: 600;
  margin: 0;
}

.back,
.refresh {
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  padding: 6px;
  border-radius: 10px;
  font-size: 13px;
}

.refresh {
  color: var(--md-primary);
  padding: 6px 10px;
}

.wrap {
  padding: 0 14px;
}

.notice {
  margin: 12px 0;
  padding: 14px;
  border-radius: 14px;
  background: var(--md-surface-2);
  font-size: 13px;
  line-height: 1.6;
}

.card {
  background: var(--md-surface);
  border-radius: 16px;
  box-shadow: var(--shadow-1);
}

.gate {
  padding: 18px 16px;
  margin-top: 8px;
}

.gate h2 {
  margin: 0 0 6px;
  font-size: 16px;
}

.gate p {
  margin: 0 0 12px;
  font-size: 12.5px;
  color: var(--md-on-surface);
  line-height: 1.6;
}

.gate-row {
  display: flex;
  gap: 8px;
}

.input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--md-outline);
  border-radius: 12px;
  padding: 10px 12px;
  font-size: 15px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  letter-spacing: 1px;
}

.err {
  color: var(--md-error);
  margin: 8px 0 0;
  font-size: 12.5px;
}

.code-card {
  padding: 14px;
  margin-top: 12px;
}

.code-card.dead {
  opacity: 0.72;
}

/**
 * 同一活动的多个码叠成一张：底下用两层 box-shadow 露出纸边，
 * 最上面那张（最新的）才是有效的那张。列表里因此只出现一张卡片。
 */
.code-card.stacked {
  margin-bottom: 20px;
  box-shadow:
    var(--shadow-1),
    0 5px 0 -1px var(--md-surface-2),
    0 5px 0 0 var(--md-outline),
    0 10px 0 -2px var(--md-surface-2),
    0 10px 0 -1px var(--md-outline);
}

.stack-n {
  flex: none;
  align-self: center;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
}

.stack-hint {
  margin: 10px 0 0;
  font-size: 11.5px;
  color: var(--md-on-surface);
}

.code-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.code-title {
  flex: 1;
  min-width: 0;
}

.code-title strong {
  display: block;
  font-size: 15px;
  line-height: 1.35;
  word-break: break-all;
}

.acid {
  font-size: 11px;
  color: var(--md-on-surface);
}

.badge {
  flex: none;
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
}

.badge.ok {
  background: rgba(37, 99, 235, 0.1);
  color: var(--md-primary);
}

.badge.bad {
  background: rgba(220, 38, 38, 0.1);
  color: var(--md-error);
}

.code-body {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-top: 10px;
}

.qr {
  width: 116px;
  height: 116px;
  border-radius: 10px;
  background: #fff;
  flex: none;
  object-fit: contain;
}

.qr.ph {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--md-on-surface-3);
  border: 1px dashed var(--md-outline);
}

.meta {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
  justify-content: center;
}

.row {
  display: flex;
  gap: 8px;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.4;
}

.row .k {
  flex: none;
  width: 42px;
  color: var(--md-on-surface);
}

.row .v.mono {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.2px;
}

.row .v {
  flex: 1 1 0;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.code-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.code-foot .btn-primary {
  flex: 1 1 140px;
}

.code-foot .btn-ghost {
  flex: none;
}

.btn {
  border: 0;
  border-radius: 12px;
  padding: 11px 16px;
  font-size: 14px;
  font-weight: 600;
}

.btn-primary {
  background: var(--md-primary);
  color: #fff;
}

.btn-primary:disabled {
  opacity: 0.45;
}

.btn-tonal {
  background: rgba(37, 99, 235, 0.1);
  color: var(--md-primary);
}

.btn-ghost {
  background: transparent;
  color: var(--md-on-surface);
}

.btn-sm {
  padding: 8px 12px;
  font-size: 13px;
}

.hint {
  margin: 8px 0 0;
  font-size: 11.5px;
  color: var(--md-on-surface);
  line-height: 1.5;
}

.foot-note {
  margin: 18px 4px 0;
  font-size: 11.5px;
  color: var(--md-on-surface);
  line-height: 1.6;
}

.tip-line {
  padding: 30px 0;
  text-align: center;
  color: var(--md-on-surface);
  font-size: 13px;
}

.empty {
  padding: 56px 20px;
  text-align: center;
  color: var(--md-on-surface);
}

.empty .emoji {
  font-size: 40px;
}

.empty p {
  margin: 10px 0;
  font-size: 14px;
}

.empty .sub {
  font-size: 12px;
}
</style>
