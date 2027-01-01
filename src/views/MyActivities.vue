<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { goBack } from '@/nav'
import BottomSheet from '@/components/BottomSheet.vue'
import PullRefreshTip from '@/components/PullRefreshTip.vue'
import { usePullRefresh } from '@/core/ui/pullRefresh'
import { getMyPendingEval, getMyActivities, getGradeList, getMem, getPjTags, submitEvaluate, fmtTime, parseTime } from '@/api'

const router = useRouter()
const route = useRoute()

type TabKey = 'pj' | 'mine' | 'grade'
const validTabs: TabKey[] = ['pj', 'mine', 'grade']
const initial = String(route.query.tab || '') as TabKey
const tab = ref<TabKey>(validTabs.includes(initial) ? initial : 'pj')

/* 一键评价 */
const showBatch = ref(false)
const batchRunning = ref(false)
const batchStar = ref(5)
const batchText = ref('好')
const pjTags = ref<{ value: string; key: string }[]>([])
const batchPick = ref<string[]>([])
const progress = ref({ done: 0, total: 0 })
const result = ref<{ ok: number; skip: number; fail: number; logs: { name: string; msg: string; ok: boolean }[] }>({
  ok: 0,
  skip: 0,
  fail: 0,
  logs: []
})
const batchFinished = ref(false)

const loading = ref(false)
const errorMsg = ref('')
const pending = ref<any[]>([])
const minePersonal = ref<any[]>([])
const grades = ref<any[]>([])
const mem = ref<any>(null)

/** 按 id 去重：防止接口返回重复记录导致学时虚高 */
const uniqueGrades = computed(() => {
  const seen = new Set<string>()
  const out: any[] = []
  for (const g of grades.value) {
    const key = g.id || `${g.hdmc}|${g.xnxq}|${g.xs}|${g.fzxs}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(g)
  }
  return out
})

/** 基础学时（xs）与发展学时（fzxs）分开展示 */
const totalBase = computed(() =>
  uniqueGrades.value.reduce((s, x) => s + (Number(x.xs) || 0), 0).toFixed(2)
)
const totalDev = computed(() =>
  uniqueGrades.value.reduce((s, x) => s + (Number(x.fzxs) || 0), 0).toFixed(2)
)
const totalAll = computed(() => (Number(totalBase.value) + Number(totalDev.value)).toFixed(2))

/** 已认定学时的活动名集合——用它来判断哪些活动"还没发放" */
const issuedSet = computed(() => new Set(uniqueGrades.value.map((g: any) => String(g.hdmc || '').trim())))

/**
 * 还没发放学时的活动。
 *
 * 判断依据不是减法，而是逐条对账：
 *   参加的（我的活动）里，凡是没出现在「学时明细」（已认定）里的，就是还没发放。
 * 这样能直接列出是哪几个活动，而不是只给一个差额。
 */
const notIssued = computed(() =>
  minePersonal.value
    .filter((a: any) => {
      const name = String(a.name || a.hdmc || '').trim()
      if (!name) return false
      if (issuedSet.value.has(name)) return false
      const xs = Number(a.XS ?? a.xs ?? 0)
      const fz = Number(a.FZXS ?? a.fzxs ?? 0)
      return !(xs > 0) && !(fz > 0)
    })
    .map((a: any) => {
      const t = String(a.enddatetime || a.startdatetime || '')
      return {
        key: a.hdbh || a.acid || a.name,
        name: String(a.name || a.hdmc || '活动'),
        date: t.slice(5, 10),
        plan: a.hdxs ?? a.HDXS ?? '',
        acid: a.hdbh || a.acid || ''
      }
    })
)

/** 学时明细本身不带日期，用"我的活动"里同名活动的结束时间当获得时间 */
function dateOf(name: string): string {
  const hit = minePersonal.value.find((a: any) => a.name === name || a.hdmc === name)
  const t = hit?.enddatetime || hit?.startdatetime || ''
  return String(t).slice(5, 10)
}

const termSel = ref('全部学期')

const termOptions = computed(() => {
  const set = new Set<string>()
  for (const g of uniqueGrades.value) if (g.xnxq) set.add(g.xnxq)
  return ['全部学期', ...Array.from(set).sort((a, b) => b.localeCompare(a))]
})

const gradeByTerm = computed(() => {
  const list =
    termSel.value === '全部学期'
      ? uniqueGrades.value
      : uniqueGrades.value.filter((g) => g.xnxq === termSel.value)
  const map: Record<string, any[]> = {}
  for (const g of list) {
    const k = g.xnxq || '未知学期'
    ;(map[k] ||= []).push(g)
  }
  return Object.entries(map).sort((a, b) => b[0].localeCompare(a[0]))
})

const loaded = ref<Record<TabKey, boolean>>({ pj: false, mine: false, grade: false })

async function load(t: TabKey, force = false) {
  if (loading.value) return
  if (loaded.value[t] && !force) return
  loading.value = true
  errorMsg.value = ''
  try {
    if (t === 'pj') pending.value = await getMyPendingEval(0)
    else if (t === 'mine') minePersonal.value = await getMyActivities(0, 0)
    else {
      // 学时明细要拿"我的活动"做两件事：算参加的总学时、按名字找活动日期
      const [g, m, mine] = await Promise.all([
        getGradeList(0),
        getMem().catch(() => null),
        getMyActivities(0, 0).catch(() => [])
      ])
      grades.value = g
      mem.value = m
      if (mine?.length) minePersonal.value = mine
    }
    loaded.value[t] = true
  } catch (e: any) {
    errorMsg.value = e?.message || '加载失败'
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: '/my' } }).catch(() => {})
    }
  } finally {
    loading.value = false
  }
}

function switchTab(t: TabKey) {
  tab.value = t
  load(t)
}

function openAcid(acid?: string) {
  if (acid) router.push(`/detail/${acid}`)
}

function statusChip(spzt: any) {
  const v = String(spzt)
  if (v === '1') return { text: '已通过', cls: 'ok' }
  if (v === '0') return { text: '审核中', cls: 'wait' }
  if (v === '2') return { text: '被拒', cls: 'no' }
  return { text: '—', cls: '' }
}

function openEval(a: any) {
  router.push({ path: `/evaluate/${a.hdbh}`, query: { name: a.name || '' } })
}

async function openBatch() {
  showBatch.value = true
  batchFinished.value = false
  result.value = { ok: 0, skip: 0, fail: 0, logs: [] }
  if (!pjTags.value.length) {
    try {
      pjTags.value = await getPjTags()
      batchPick.value = pjTags.value.map((t) => t.key)
    } catch {
      /* 无标签也能评 */
    }
  }
}

function toggleBatchTag(k: string) {
  const i = batchPick.value.indexOf(k)
  if (i >= 0) batchPick.value.splice(i, 1)
  else batchPick.value.push(k)
}

/**
 * 待评价阶段服务端只给 hdxs（预计学时），真实 xs 要等评价认定后才写入
 * （接口文档的示例里 xs/fzxs 都是 null，只有 hdxs 有值），所以分开说，
 * 别把"预计"当"已认定"显示。
 */
function hdLabel(a: any): string {
  const real = a?.xs
  if (real != null && real !== '' && Number(real) > 0) return `已认定 ${real} 学时`
  const plan = a?.hdxs ?? a?.hdHdxs
  if (plan == null || plan === '') return '学时待定'
  return `预计 ${plan} 学时`
}

async function startBatch() {
  const list = [...pending.value]
  if (!list.length || batchRunning.value) return
  batchRunning.value = true
  batchFinished.value = false
  progress.value = { done: 0, total: list.length }
  result.value = { ok: 0, skip: 0, fail: 0, logs: [] }
  const starVal = batchStar.value * 2
  const txt = batchText.value.trim() || '好'

  for (const a of list) {
    try {
      const r = await submitEvaluate({
        acid: a.hdbh,
        star: starVal,
        evaluate: txt,
        pjbq: batchPick.value
      })
      if (r.ok) result.value.ok++
      else if (r.msg.includes('未进行结果认定')) result.value.skip++
      else result.value.fail++
      result.value.logs.push({ name: a.name, msg: r.ok ? '成功' : r.msg, ok: r.ok })
    } catch (e: any) {
      result.value.fail++
      result.value.logs.push({ name: a.name, msg: e?.message || '请求失败', ok: false })
    }
    progress.value.done++
    // 节流，避免连续请求触发风控
    await new Promise((r) => setTimeout(r, 320))
  }

  batchRunning.value = false
  batchFinished.value = true
  loaded.value.pj = false
  await load('pj', true)
}

const {
  state: pullState,
  text: pullText,
  style: pullStyle,
  snap: pullSnap,
  onStart: onPullStart,
  onMove: onPullMove,
  onEnd: onPullEnd,
  onCancel: onPullCancel
} = usePullRefresh(async () => {
  await load(tab.value, true)
  return !errorMsg.value
})

/* 下拉刷新（覆盖整页根节点手势：到顶下拉 + 到底上滑两套互不干扰） */
const {
  state: pullDownState,
  text: pullDownText,
  style: pullDownStyle,
  snap: pullDownSnap,
  onStart: onPullDownStart,
  onMove: onPullDownMove,
  onEnd: onPullDownEnd,
  onCancel: onPullDownCancel
} = usePullRefresh(() => load(tab.value, true), { direction: 'down' })

function handleTouchStart(e: TouchEvent) {
  onPullStart(e)
  onPullDownStart(e)
}
function handleTouchMove(e: TouchEvent) {
  onPullMove(e)
  onPullDownMove(e)
}
function handleTouchEnd() {
  onPullEnd()
  onPullDownEnd()
}
function handleTouchCancel() {
  onPullCancel()
  onPullDownCancel()
}

onMounted(() => load(tab.value))
</script>

<template>
  <div
    class="page-plain my"
    :class="{ 'pull-snap': pullSnap && pullDownSnap }"
    :style="[pullStyle, pullDownStyle]"
    @touchstart.passive="handleTouchStart"
    @touchmove.passive="handleTouchMove"
    @touchend.passive="handleTouchEnd"
    @touchcancel.passive="handleTouchCancel"
  >
    <header class="hd">
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>我的活动</h1>
    </header>

    <div class="seg">
      <button class="seg-item" :class="{ on: tab === 'pj' }" @click="switchTab('pj')">待评价</button>
      <button class="seg-item" :class="{ on: tab === 'mine' }" @click="switchTab('mine')">已报名</button>
      <button class="seg-item" :class="{ on: tab === 'grade' }" @click="switchTab('grade')">学时明细</button>
    </div>

    <div class="wrap">
      <!-- 待评价 -->
      <template v-if="tab === 'pj'">
        <div v-if="loading && !pending.length" class="empty"><p>加载中…</p></div>
        <div v-else-if="!pending.length" class="empty">
          <span class="emoji">✨</span>
          <p>没有待评价的活动</p>
        </div>
        <div v-else class="list">
          <div class="pj-tip">
            <span>共 {{ pending.length }} 个待评价，评价后才认定学时</span>
            <button class="batch-btn" @click="openBatch">一键评价</button>
          </div>
          <article v-for="a in pending" :key="a.hdbh || a.hdbmbh" class="row" @click="openAcid(a.hdbh)">
            <div class="cover">
              <img v-if="a.hb" :src="a.hb" alt="" loading="lazy" />
            </div>
            <div class="body">
              <h3 class="clamp-2">{{ a.name }}</h3>
              <div class="meta">
                <span class="chip">{{ a.ekey }}</span>
                <span class="chip" :class="statusChip(a.spzt).cls">{{ statusChip(a.spzt).text }}</span>
              </div>
              <div class="sub">{{ fmtTime(a.startdatetime) }} · {{ a.location || '—' }}</div>
              <div class="row-foot">
                <span class="sub light">报名于 {{ fmtTime(a.bmsj) }}</span>
                <button class="eval-btn" @click.stop="openEval(a)">去评价</button>
              </div>
            </div>
          </article>
        </div>
      </template>

      <!-- 已报名 -->
      <template v-else-if="tab === 'mine'">
        <div v-if="loading && !minePersonal.length" class="empty"><p>加载中…</p></div>
        <div v-else-if="!minePersonal.length" class="empty">
          <span class="emoji">📭</span>
          <p>还没有已报名的活动</p>
        </div>
        <div v-else class="list">
          <article v-for="a in minePersonal" :key="a.hdbh || a.acid" class="row" @click="openAcid(a.hdbh || a.acid)">
            <div class="cover"><img v-if="a.hb" :src="a.hb" alt="" loading="lazy" /></div>
            <div class="body">
              <h3 class="clamp-2">{{ a.name }}</h3>
              <div class="sub">{{ fmtTime(a.startdatetime) }} · {{ a.location || '—' }}</div>
            </div>
          </article>
        </div>
      </template>

      <!-- 学时明细 -->
      <template v-else>
        <div v-if="loading && !grades.length" class="empty"><p>加载中…</p></div>
        <template v-else>
          <div class="sum card">
            <div class="sum-item">
              <span class="sv">{{ totalBase }}</span>
              <span class="sk">基础学时</span>
            </div>
            <div class="sum-item">
              <span class="sv dev">{{ totalDev }}</span>
              <span class="sk">发展学时</span>
            </div>
            <div class="sum-item">
              <span class="sv alt">{{ totalAll }}</span>
              <span class="sk">合计</span>
            </div>
          </div>

          <div class="meta-line">
            <span>{{ grades.length }} 条记录 · 参与 {{ mem?.hdnum ?? grades.length }} 个活动</span>
            <select v-model="termSel" class="term-sel">
              <option v-for="t in termOptions" :key="t" :value="t">{{ t }}</option>
            </select>
          </div>

          <div v-if="!grades.length" class="empty">
            <span class="emoji">📗</span>
            <p>还没有已认定的学时</p>
          </div>

          <section v-for="[term, items] in gradeByTerm" :key="term" class="term">
            <h2>{{ term }}</h2>
            <div class="card term-card">
              <div v-for="g in items" :key="g.id" class="grow">
                <div class="g-left">
                  <span class="gname">{{ g.hdmc }}</span>
                  <span class="gjx">{{ g.jx || '参与' }}<template v-if="dateOf(g.hdmc)"> · {{ dateOf(g.hdmc) }}</template></span>
                </div>
                <div class="gxs-box">
                  <span class="gxs">基础 +{{ g.xs }}</span>
                  <span class="gfz" v-if="Number(g.fzxs) > 0">发展 +{{ g.fzxs }}</span>
                </div>
              </div>
            </div>
          </section>

          <!-- 哪些活动还没发放学时 -->
          <section v-if="notIssued.length" class="pending">
            <h2 class="pending-h">还没发放学时（{{ notIssued.length }} 个）</h2>
            <div class="card term-card">
              <div v-for="a in notIssued" :key="a.key" class="grow" @click="a.acid && openAcid(a.acid)">
                <div class="g-left">
                  <span class="gname">{{ a.name }}</span>
                  <span class="gjx">{{ a.date || '—' }}</span>
                </div>
                <div class="gxs-box">
                  <span class="gpend">未发放</span>
                </div>
              </div>
            </div>
          </section>
        </template>
      </template>

      <div v-if="errorMsg" class="empty"><p>{{ errorMsg }}</p></div>
    </div>

    <!-- 一键评价 -->
    <BottomSheet :open="showBatch" label="一键评价" :close-on-mask="!batchRunning" @close="showBatch = false">
        <div class="sheet-hd">
          <h3>一键评价</h3>
          <button class="x" :disabled="batchRunning" @click="showBatch = false">✕</button>
        </div>

        <template v-if="!batchRunning && !batchFinished">
          <p class="sheet-desc">
            将对 <strong>{{ pending.length }}</strong> 个待评价活动逐个提交相同评价。
            服务端要求活动完成「结果认定」后才能评价，未认定的会自动跳过。
          </p>

          <div class="field">
            <label>星级</label>
            <div class="stars-sm">
              <button v-for="i in 5" :key="i" class="s" :class="{ on: i <= batchStar }" @click="batchStar = i">★</button>
              <span class="sv">{{ batchStar * 2 }} 分</span>
            </div>
          </div>

          <div class="field">
            <label>标签</label>
            <div class="tags">
              <button
                v-for="t in pjTags"
                :key="t.key"
                class="tag"
                :class="{ on: batchPick.includes(t.key) }"
                @click="toggleBatchTag(t.key)"
              >
                {{ t.value }}
              </button>
            </div>
          </div>

          <div class="field">
            <label>评价内容</label>
            <input v-model="batchText" class="txt" maxlength="60" placeholder="好" />
          </div>

          <div class="sheet-btns">
            <button class="btn btn-ghost" @click="showBatch = false">取消</button>
            <button class="btn" :disabled="!pending.length" @click="startBatch">开始（{{ pending.length }}）</button>
          </div>
        </template>

        <template v-else-if="batchRunning">
          <p class="sheet-desc">正在提交，请勿关闭…</p>
          <div class="pbar">
            <div class="pbar-fill" :style="{ transform: `scaleX(${progress.done / Math.max(1, progress.total)})` }" />
          </div>
          <p class="pnum">{{ progress.done }} / {{ progress.total }}</p>
        </template>

        <template v-else>
          <div class="result-grid">
            <div class="rg ok"><span>{{ result.ok }}</span><em>成功</em></div>
            <div class="rg skip"><span>{{ result.skip }}</span><em>未认定跳过</em></div>
            <div class="rg fail"><span>{{ result.fail }}</span><em>失败</em></div>
          </div>
          <div class="logs">
            <div v-for="(l, i) in result.logs" :key="i" class="log" :class="{ bad: !l.ok }">
              <span class="ln clamp-2">{{ l.name }}</span>
              <span class="lm">{{ l.msg }}</span>
            </div>
          </div>
          <button class="btn" style="width: 100%; margin-top: 12px" @click="showBatch = false">完成</button>
        </template>
    </BottomSheet>
    <PullRefreshTip :state="pullDownState" :text="pullDownText" placement="top" />
    <PullRefreshTip :state="pullState" :text="pullText" />
  </div>
</template>

<style scoped>
.my {
  padding-bottom: 30px;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 12px) 14px 8px;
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

.seg {
  display: flex;
  gap: 6px;
  margin: 6px 14px 12px;
  padding: 4px;
  background: var(--md-surface-2);
  border-radius: var(--radius-full);
}

.seg-item {
  flex: 1;
  height: 34px;
  border-radius: var(--radius-full);
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface-2);
  transition:
    background-color 0.18s var(--ease-standard),
    color 0.18s var(--ease-standard),
    box-shadow 0.18s var(--ease-standard);
}

.seg-item.on {
  background: var(--md-surface);
  color: var(--md-primary);
  box-shadow: var(--shadow-1);
}

.wrap {
  padding: 0 14px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pj-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: var(--md-warning);
  background: var(--md-warning-container);
  padding: 9px 12px;
  border-radius: var(--radius-sm);
}

.batch-btn {
  flex: none;
  height: 27px;
  padding: 0 11px;
  border-radius: var(--radius-full);
  background: var(--md-warning);
  color: #fff;
  font-size: 11.5px;
  font-weight: 700;
}

.row-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}

.eval-btn {
  flex: none;
  height: 28px;
  padding: 0 13px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: #fff;
  font-size: 11.5px;
  font-weight: 700;
}

.sheet-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.sheet-hd h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.x {
  color: var(--md-on-surface-3);
  font-size: 15px;
}

.sheet-desc {
  font-size: 12px;
  line-height: 1.65;
  color: var(--md-on-surface-2);
  margin: 0 0 14px;
}

.field {
  margin-bottom: 14px;
}

.field label {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-2);
  margin-bottom: 7px;
}

.stars-sm {
  display: flex;
  align-items: center;
  gap: 2px;
}

.s {
  font-size: 26px;
  line-height: 1;
  color: var(--md-surface-3);
  padding: 0 2px;
}

.s.on {
  color: var(--md-warning);
}

.sv {
  margin-left: 8px;
  font-size: 12px;
  color: var(--md-on-surface-3);
}

.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.tag {
  height: 32px;
  padding: 0 13px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 12px;
  font-weight: 600;
  border: 1px solid transparent;
}

.tag.on {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  border-color: var(--md-primary);
}

.txt {
  width: 100%;
  height: 42px;
  padding: 0 12px;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  background: var(--md-surface-1);
  font-size: 13.5px;
  outline: none;
}

.sheet-btns {
  display: flex;
  gap: 10px;
  margin-top: 6px;
}

.sheet-btns .btn {
  flex: 1;
}

.pbar {
  height: 8px;
  background: var(--md-surface-2);
  border-radius: var(--radius-full);
  overflow: hidden;
  margin: 10px 0 8px;
}

.pbar-fill {
  height: 100%;
  background: var(--md-primary);
  border-radius: var(--radius-full);
  transform-origin: left center;
  transition: transform 0.25s var(--ease-standard);
}

.pnum {
  text-align: center;
  font-size: 12px;
  color: var(--md-on-surface-3);
  margin: 0;
}

.result-grid {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.rg {
  flex: 1;
  background: var(--md-surface-1);
  border-radius: var(--radius-md);
  padding: 12px 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.rg span {
  font-size: 20px;
  font-weight: 800;
}

.rg em {
  font-size: 10.5px;
  font-style: normal;
  color: var(--md-on-surface-3);
}

.rg.ok span {
  color: var(--md-success);
}

.rg.skip span {
  color: var(--md-warning);
}

.rg.fail span {
  color: var(--md-error);
}

.logs {
  max-height: 220px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.log {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  padding: 7px 9px;
  border-radius: var(--radius-xs);
  background: var(--md-surface-1);
}

.ln {
  color: var(--md-on-surface-2);
  flex: 1;
}

.lm {
  color: var(--md-success);
  flex: none;
  font-weight: 600;
}

.log.bad .lm {
  color: var(--md-warning);
}

.row {
  display: flex;
  gap: 12px;
  padding: 12px;
  background: var(--md-surface);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-1);
  transition:
    transform var(--m-press) var(--ease-standard),
    background var(--m-icon) var(--ease-standard);
}
.row:active {
  transform: scale(0.985);
  background: var(--md-surface-2);
}
@media (prefers-reduced-motion: reduce) {
  .row:active { transform: none; }
}

.cover {
  width: 76px;
  height: 76px;
  flex: none;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--md-surface-2);
}

.cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.body h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
}

.meta {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
}

.chip.ok {
  background: var(--md-success-container);
  color: var(--md-success);
}

.chip.wait {
  background: var(--md-warning-container);
  color: var(--md-warning);
}

.chip.no {
  background: var(--md-error-container);
  color: var(--md-error);
}

.sub {
  font-size: 11.5px;
  color: var(--md-on-surface-2);
}

.sub.light {
  color: var(--md-on-surface-3);
}

.sum {
  display: flex;
  padding: 16px;
  margin-bottom: 14px;
}

.sum-item {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}

.sv {
  font-size: 20px;
  font-weight: 800;
  color: var(--md-primary);
}

.sv.dev {
  color: var(--md-tertiary);
}

.sv.alt {
  color: var(--md-on-surface);
}

.meta-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 2px 12px;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.term-sel {
  height: 30px;
  padding: 0 8px;
  border-radius: var(--radius-full);
  border: 1px solid var(--md-outline);
  background: var(--md-surface);
  color: var(--md-on-surface-2);
  font-size: 11.5px;
  outline: none;
}

.sk {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.term {
  margin-bottom: 14px;
}

.term h2 {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--md-on-surface-2);
  margin: 0 0 8px 2px;
}

.pending {
  margin-top: 14px;
}
.pending-h {
  font-size: 13px;
  font-weight: 700;
  margin: 0 0 6px 2px;
}
.gpend {
  font-size: 10.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-warning) 18%, transparent);
  color: var(--md-on-warning-container);
  white-space: nowrap;
}

.pending {
  margin-top: 14px;
}
.pending-h {
  font-size: 13px;
  font-weight: 700;
  margin: 0 0 6px 2px;
}
.gpend {
  font-size: 10.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-warning) 18%, transparent);
  color: var(--md-on-warning-container);
  white-space: nowrap;
}

.term-card {
  padding: 4px 14px;
}

.grow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 0;
  border-bottom: 1px solid var(--md-outline);
}

.grow:last-child {
  border-bottom: none;
}

.g-left {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.gname {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.gjx {
  font-size: 11px;
  color: var(--md-on-surface-3);
}

.gxs-box {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
  flex: none;
}

.gxs {
  font-size: 13px;
  font-weight: 800;
  color: var(--md-success);
}

.gfz {
  font-size: 11px;
  font-weight: 700;
  color: var(--md-tertiary);
}
</style>
