<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { getOrgDetail, getOrgMembers, getOrgScores } from '@/api'
import { currentAccount as acc } from '@/store/account'
import { mergeOrgScores, cachedOrgScores, describeMerge } from '@/store/orgScores'

const route = useRoute()
const router = useRouter()
const zzbh = String(route.params.zzbh || '')

const info = ref<any>(null)
const members = ref<any[]>([])
const scores = ref<any[]>([])
const loading = ref(true)
const tab = ref<'mem' | 'score'>('mem')
const scoreLoading = ref(false)
const scoreError = ref('')
/** 本次合并的说明：拉到多少、补齐几个、更新几个 */
const scoreNote = ref('')
/** 本次没被服务端确认、靠本地记录补上的人，行上标个小「旧」 */
const staleSet = ref<Set<string>>(new Set())

/** 能否看全班成绩单完全由服务端的 isAdmin 决定，客户端不做判断只做展示控制 */
const isAdmin = computed(() => !!info.value?.isAdmin)

/** 成员排序：辅导员 → 班长/团支书 → 其他职务 → 学生 */
const sortedMembers = computed(() => {
  const rank = (r: string) => {
    const s = String(r || '')
    if (!s || s === '学生') return 99
    if (s.includes('辅导员')) return 0
    if (s.includes('班长') || s.includes('团支书')) return 1
    return 2
  }
  return [...members.value].sort((a, b) => rank(a.JSMC) - rank(b.JSMC))
})

/**
 * 二课成绩结算规则（学校口径）：
 * 基础、发展分别独立排名，按名次分档给分 —— 前 20% 得 95，20~50% 得 85，
 * 50~80% 得 75，末 20% 得 65；再按 基础 60% + 发展 40% 加权成二课成绩。
 * 例：基础 95、发展 85 → 95×0.6 + 85×0.4 = 91。
 */
function tierScore(rank: number, total: number): number {
  const p20 = Math.ceil(total * 0.2)
  const p50 = Math.ceil(total * 0.5)
  const p80 = Math.ceil(total * 0.8)
  if (rank <= p20) return 95
  if (rank <= p50) return 85
  if (rank <= p80) return 75
  return 65
}

/** 按学时值排名，同分同名次（1、1、3），避免同一学时被切进不同档 */
function rankByValue(list: any[], key: string): Map<string, number> {
  const sorted = [...list].sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0))
  const out = new Map<string, number>()
  let lastVal: number | null = null
  let lastRank = 0
  sorted.forEach((s, i) => {
    const v = Number(s[key]) || 0
    if (lastVal === null || v !== lastVal) {
      lastRank = i + 1
      lastVal = v
    }
    out.set(s.XH, lastRank)
  })
  return out
}

/** 成绩单：接口只给学时，名次与二课成绩都在前端算（接口无排名字段） */
const settled = computed(() => {
  const list = scores.value
  const n = list.length
  if (!n) return []
  const baseRk = rankByValue(list, 'SUMXS')
  const devRk = rankByValue(list, 'SUMFZXS')

  const rows = list.map((s: any) => {
    const br = baseRk.get(s.XH) || n
    const dr = devRk.get(s.XH) || n
    const bs = tierScore(br, n)
    const ds = tierScore(dr, n)
    return {
      ...s,
      br,
      dr,
      bs,
      ds,
      gradeRank: 0,
      total: Math.round((bs * 0.6 + ds * 0.4) * 10) / 10
    }
  })

  // 排序：先比二课成绩，同分（并列）再看学识总量——基础 + 发展学时多的排前面。
  // 名次仍然「同分同名次」，只有展示顺序按学识分先后；学识也一样多时依次比
  // 基础、发展，最后按学号兜底，保证每次进来顺序稳定。
  const xueShi = (r: any) => (Number(r.SUMXS) || 0) + (Number(r.SUMFZXS) || 0)
  const sorted = rows.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total
    if (xueShi(b) !== xueShi(a)) return xueShi(b) - xueShi(a)
    if ((Number(b.SUMXS) || 0) !== (Number(a.SUMXS) || 0)) {
      return (Number(b.SUMXS) || 0) - (Number(a.SUMXS) || 0)
    }
    if ((Number(b.SUMFZXS) || 0) !== (Number(a.SUMFZXS) || 0)) {
      return (Number(b.SUMFZXS) || 0) - (Number(a.SUMFZXS) || 0)
    }
    return String(a.XH || '').localeCompare(String(b.XH || ''))
  })
  let lastTotal = -1
  let lastRank = 0
  sorted.forEach((r, i) => {
    if (r.total !== lastTotal) {
      lastRank = i + 1
      lastTotal = r.total
    }
    r.gradeRank = lastRank
  })
  return sorted
})

/** 分档人数提示，让人能对照规则看出自己落在哪一档 */
const tierHint = computed(() => {
  const n = scores.value.length
  if (n < 2) return ''
  const a = Math.ceil(n * 0.2)
  const b = Math.ceil(n * 0.5)
  const c = Math.ceil(n * 0.8)
  const seg = (from: number, to: number) => (to > from ? `${from}–${to} 名` : `${from} 名`)
  return `本班 ${n} 人：${seg(1, a)} 95 分 · ${seg(a + 1, b)} 85 分 · ${seg(b + 1, c)} 75 分 · 第 ${c + 1} 名起 65 分`
})

const myXh = computed(() => String(acc.value?.xh || ''))

function isLead(role: string) {
  const s = String(role || '')
  return s.includes('辅导员') || s.includes('班长') || s.includes('团支书')
}

const PAGE_SIZE = 20
const MAX_PAGES = 20

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 翻页拉全班成绩。
 *
 * getOrgCj 每页 20 条，而且这个接口不太稳：有时某页忽然返回空，
 * 有时整轮只回一部分人。这里的做法是：
 *   1. 按页翻到底（不足一页即止），用学号去重
 *   2. 预期人数取「成员列表」和「组织详情里的人数」的较大值
 *   3. 没拉够预期人数时，整轮再来一遍 —— 第二遍经常能把第一遍漏的人捞回来
 *      （每页还是空的就隔 400ms 重试两次，别急着一口咬定没数据）
 * 上限 3 轮，还是不够就交给本地缓存补，不会无限打接口。
 */
async function fetchAllScores(expect: number): Promise<any[]> {
  const got = new Map<string, any>()

  for (let round = 0; round < 3; round++) {
    const before = got.size

    for (let p = 0; p < MAX_PAGES; p++) {
      let page = await getOrgScores(zzbh, p)
      // 中间页突然空：多半是接口抖动，先重试两次
      for (let t = 0; !page.length && p > 0 && got.size < expect && t < 2; t++) {
        await sleep(400 * (t + 1))
        page = await getOrgScores(zzbh, p)
      }
      if (!page.length) break
      for (const r of page) {
        const xh = String(r?.XH || '').trim()
        if (xh) got.set(xh, r)
      }
      if (page.length < PAGE_SIZE) break
    }

    // 一条都没拿到：网络或会话有问题，别在这儿硬撑
    if (!got.size) break
    // 不知道班级有多少人时，翻完一轮就够了
    if (!expect) break
    // 已经够数就不用再跑第二遍
    if (got.size >= expect) break
    // 这一轮一个新面孔都没捞到，再跑也没意义
    if (got.size === before) break
  }

  return [...got.values()]
}

/** 成员同理，orgMem 也是分页的 */
async function loadAllMembers() {
  const all: any[] = []
  for (let p = 0; p < 20; p++) {
    const r = await getOrgMembers(zzbh, p)
    if (!r.mem.length) break
    all.push(...r.mem)
    if (r.mem.length < 20) break
  }
  members.value = all
}

async function loadScores() {
  if (scoreLoading.value) return
  scoreLoading.value = true
  scoreError.value = ''
  try {
    // 预期人数：成员列表、组织详情里的 cys、以及本地攒过的最多人数，三者取大。
    // 本地人数是关键 —— 服务器这次少给了几个人时，靠它才知道还没拉够、要多跑一轮。
    const expect = Math.max(
      members.value.length,
      Number(info.value?.cys) || 0,
      cachedOrgScores(zzbh).length
    )
    const fresh = await fetchAllScores(expect)
    const m = mergeOrgScores(zzbh, fresh)
    scores.value = m.list
    staleSet.value = new Set(m.stale)
    scoreNote.value = m.fetched ? describeMerge(m) : '本次没取到数据，显示的是本地记录'
  } catch (e: any) {
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: route.fullPath } }).catch(() => {})
      return
    }
    // 接口挂了但本地有记录：照样把表显示出来，只是标注一下
    const cache = cachedOrgScores(zzbh)
    if (cache.length) {
      scores.value = cache
      staleSet.value = new Set()
      scoreNote.value = '网络异常，显示的是上次记录的名单'
    } else {
      scoreError.value = e?.message || '成绩单加载失败'
    }
  } finally {
    scoreLoading.value = false
  }
}

/** 用户手动再拉一次：本来就是为了把没加载到的人凑齐 */
async function refreshScores() {
  scoreError.value = ''
  await loadScores()
}

async function load() {
  loading.value = true
  try {
    const [d, m] = await Promise.all([
      getOrgDetail(zzbh).catch(() => null),
      loadAllMembers().catch(() => {
        members.value = []
      })
    ])
    info.value = d
    if (d?.isAdmin) loadScores()
  } catch (e: any) {
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: route.fullPath } }).catch(() => {})
    }
  } finally {
    loading.value = false
  }
}

function switchTab(t: 'mem' | 'score') {
  tab.value = t
}

onMounted(load)
</script>

<template>
  <div class="page-plain orgd">
    <header class="hd">
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>{{ info?.ZZMC || '组织' }}</h1>
    </header>

    <div class="wrap">
      <div v-if="loading" class="tip-line">加载中…</div>

      <template v-else>
        <!-- 组织信息 -->
        <div class="org-head">
          <img v-if="info?.ZZLOGO" :src="info.ZZLOGO" class="head-logo" alt="" />
          <span v-else class="head-logo ph">{{ (info?.ZZMC || '?').slice(-2) }}</span>
          <div class="head-main">
            <h2>{{ info?.ZZMC || '—' }}</h2>
            <p>{{ info?.PMC || '' }}</p>
            <p class="head-meta">
              {{ info?.cys || members.length }} 位成员
              <span v-if="isAdmin" class="badge-admin">管理员</span>
            </p>
          </div>
        </div>

        <!-- 切换 -->
        <div class="seg">
          <button class="seg-item" :class="{ on: tab === 'mem' }" @click="switchTab('mem')">
            成员 {{ members.length }}
          </button>
          <button class="seg-item" :class="{ on: tab === 'score' }" @click="switchTab('score')">
            班级成绩单
          </button>
        </div>

        <!-- 成员 -->
        <div v-if="tab === 'mem'" class="mem-list">
          <div v-for="(m, i) in sortedMembers" :key="m.XM + i" class="mem-row">
            <img v-if="m.IMG && !m.IMG.endsWith('.cn')" :src="m.IMG" class="mem-av" alt="" />
            <span v-else class="mem-av ph">{{ (m.XM || '?').slice(0, 1) }}</span>
            <span class="mem-name">{{ m.XM }}</span>
            <span class="mem-role" :class="{ lead: isLead(m.JSMC) }">{{ m.JSMC || '成员' }}</span>
          </div>
          <p v-if="!sortedMembers.length" class="tip-line">暂无成员数据</p>
        </div>

        <!-- 成绩单 -->
        <div v-else>
          <div v-if="!isAdmin" class="locked">
            <span class="lock-ico">🔒</span>
            <p>全班成绩单仅对组织管理员开放</p>
            <span class="lock-sub">通常由班长、团支书或辅导员查看</span>
          </div>

          <div v-else-if="scoreLoading && !settled.length" class="tip-line">加载中…</div>

          <div v-else-if="scoreError && !settled.length" class="score-fail">
            <p>{{ scoreError }}</p>
            <button class="bar-btn" @click="refreshScores">重试</button>
          </div>

          <div v-else-if="!settled.length" class="tip-line">暂无成绩数据</div>

          <div v-else class="score-list">
            <div class="score-bar">
              <span class="bar-note">{{ scoreLoading ? '正在重新拉取，稍等…' : scoreNote }}</span>
              <button class="bar-btn" :disabled="scoreLoading" @click="refreshScores">
                {{ scoreLoading ? '拉取中' : '重新拉取' }}
              </button>
            </div>
            <div class="score-hd">
              <span class="col-rk">成绩<br />名次</span>
              <span class="col-who">学生<span class="col-sub">学识名次</span></span>
              <span class="col-num">二课成绩</span>
            </div>
            <div
              v-for="s in settled"
              :key="s.XH"
              class="score-row"
              :class="{ top: s.gradeRank <= 3, me: myXh && s.XH === myXh }"
            >
              <span class="rk" :class="`r${s.gradeRank}`">{{ s.gradeRank }}</span>
              <div class="who">
                <strong>
                  {{ s.XM }}
                  <em v-if="myXh && s.XH === myXh" class="me-tag">我</em>
                </strong>
                <span>
                  基 {{ s.SUMXS }} 第{{ s.br }} · 发 {{ s.SUMFZXS }} 第{{ s.dr }}
                  <em v-if="staleSet.has(s.XH)" class="stale-tag" title="这次没从服务器拉到，用的是本地上次记录">旧</em>
                </span>
              </div>
              <div class="nums">
                <strong>{{ s.total }}</strong>
                <span>{{ s.bs }} / {{ s.ds }}</span>
              </div>
            </div>
            <p class="rule">{{ tierHint }}</p>
            <p class="rule sub">
              二课成绩 = 基础得分 × 60% + 发展得分 × 40%；名次下方为两科学时与各自学识排名。
              二课成绩相同即为并列名次，并列中按学识总量（基础 + 发展学时）从多到少排列。
            </p>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.orgd {
  padding-bottom: 30px;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px 10px;
}

.hd h1 {
  font-size: 19px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.back {
  flex: none;
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-full);
  color: var(--md-on-surface-2);
}

.wrap {
  padding: 4px 16px;
}

.tip-line {
  padding: 24px 0;
  text-align: center;
  font-size: 12.5px;
  color: var(--md-on-surface-3);
}

/* 组织头部 */
.org-head {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 14px;
  margin-bottom: 12px;
  border-radius: var(--radius-md);
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
}

.head-logo {
  flex: none;
  width: 52px;
  height: 52px;
  border-radius: var(--radius-sm);
  object-fit: cover;
  background: var(--md-surface-2);
}

.head-logo.ph {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 700;
  color: var(--md-on-surface-3);
}

.head-main {
  min-width: 0;
}

.head-main h2 {
  font-size: 16px;
  font-weight: 700;
}

.head-main p {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.head-meta {
  display: flex;
  align-items: center;
  gap: 6px;
}

.badge-admin {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

/* 切换 */
.seg {
  display: flex;
  gap: 6px;
  margin-bottom: 12px;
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
}

.seg-item.on {
  background: var(--md-surface);
  color: var(--md-primary);
  box-shadow: var(--shadow-1);
}

/* 成员 */
.mem-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
}

.mem-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 13px;
  background: var(--md-surface);
}

.mem-av {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  object-fit: cover;
  background: var(--md-surface-2);
}

.mem-av.ph {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  color: var(--md-on-surface-3);
}

.mem-name {
  flex: 1;
  font-size: 13.5px;
  font-weight: 550;
}

.mem-role {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-3);
}

.mem-role.lead {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

/* 成绩单 */
.locked {
  padding: 40px 20px;
  text-align: center;
  border-radius: var(--radius-md);
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
}

.lock-ico {
  font-size: 26px;
}

.locked p {
  margin: 10px 0 4px;
  font-size: 13.5px;
  font-weight: 600;
}

.lock-sub {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.score-list {
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
}

/* 顶部：本次合并说明 + 重新拉取 */
.score-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--md-surface-1);
  border-bottom: 1px solid var(--md-outline);
}

.bar-note {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--md-on-surface-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bar-btn {
  flex: none;
  border: 0;
  padding: 5px 11px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 11px;
  font-weight: 600;
}

.bar-btn:disabled {
  opacity: 0.5;
}

/* 接口失败且本地也没有记录 */
.score-fail {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 28px 20px;
  border-radius: var(--radius-md);
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
}

.score-fail p {
  margin: 0;
  font-size: 12.5px;
  color: var(--md-on-surface-3);
}

.score-hd {
  display: flex;
  align-items: center;
  padding: 9px 13px;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--md-on-surface-3);
  background: var(--md-surface-1);
  letter-spacing: 0.3px;
}

.col-rk {
  width: 38px;
  line-height: 1.25;
}

.col-who {
  flex: 1;
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.col-sub {
  font-weight: 500;
  color: var(--md-on-surface-3);
  opacity: 0.85;
}

.col-num {
  text-align: right;
}

.score-row {
  display: flex;
  align-items: center;
  padding: 10px 13px;
  border-top: 1px solid var(--md-outline);
}

.score-row.top {
  background: color-mix(in srgb, var(--md-primary) 4%, transparent);
}

.score-row.me {
  background: color-mix(in srgb, var(--md-primary) 9%, transparent);
}

.rk {
  flex: none;
  width: 38px;
  font-size: 13px;
  font-weight: 800;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}

.rk.r1 {
  color: var(--md-warning);
}

.rk.r2 {
  color: var(--md-on-surface-2);
}

.rk.r3 {
  color: var(--md-on-warning-container);
}

.who {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.who strong {
  font-size: 13.5px;
  font-weight: 600;
}

.who span {
  font-size: 10.5px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}

.nums {
  flex: none;
  text-align: right;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.nums strong {
  font-size: 15px;
  font-weight: 800;
  color: var(--md-primary);
  font-variant-numeric: tabular-nums;
}

.nums span {
  font-size: 10px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}

.me-tag {
  font-style: normal;
  font-size: 9.5px;
  font-weight: 700;
  padding: 1px 5px;
  margin-left: 4px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: #fff;
  vertical-align: 1px;
}

/* 本地补上来的行：低调标一下，别让人以为学时是刚刷新的 */
.stale-tag {
  font-style: normal;
  font-size: 9px;
  font-weight: 700;
  padding: 0 4px;
  margin-left: 4px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-3);
  vertical-align: 1px;
}

.rule {
  margin: 0;
  padding: 10px 13px;
  border-top: 1px solid var(--md-outline);
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}

.rule.sub {
  padding-top: 0;
  border-top: none;
}
</style>
