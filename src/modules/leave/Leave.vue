<script setup lang="ts">
/**
 * 请假：能否请假的判定、我的请假、详情（含审批流水与附件）。
 *
 * 「请假未结束不能再次请假」不是本地规则，是服务端 checkApplyCondition 返回
 * allowLeave=0，并且会带一句 notAllowTitle 说明——直接展示它，别自己编话术。
 *
 * 入口只在服务端**明确**说不能请时才禁用。查询本身失败（接口抖动、字段换了写法）
 * 不算「不能请假」：否则明明能请假的人会被一句查询失败拦在表单外面，
 * 而真正准确的拦截在提交时的 checkOnceLeave。
 */
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  basicInfo,
  isEnabled,
  applyCondition,
  listLeaves,
  checkOnceLeave,
  terminateLeave,
  reportLeave,
  typeCfg,
  detailLeave,
  withdrawLeave,
  isActiveLeave,
  canReportLeave,
  isReportDone,
  leaveTime,
  leaveTypes,
  type LeaveDetail,
  type LeaveItem,
  type ApplyCondition
} from './api'
import { withLeave } from '@/core/auth/tickets'
import { pushSheetBack } from '@/core/ui/sheetBack'
import { locateInReportPlaces, type ScopeResult } from './geoMath'
import { goBack } from '@/nav'
import BottomSheet from '@/components/BottomSheet.vue'
import { showConfirm } from '@/core/ui/dialog'
import { deviceId } from '@/store/campus'
import { leavePageScope } from './cache'
import { currentFix, reverseAddress } from './geo'

const router = useRouter()
const loading = ref(true)
const err = ref('')
const info = ref<any>(null)
/** 三态：true 已启用 / false 服务端明确说未启用 / null 没问到 */
const enabled = ref<boolean | null>(null)
const cond = ref<ApplyCondition | null>(null)
/** checkOnceLeave 的拒绝原话（空 = 可提交） */
const onceMsg = ref('')
/** listOther 返回的 allowApply：这才是"现在能不能请假" */
const allowApply = ref(true)
const rows = ref<any[]>([])
const detail = ref<LeaveDetail | null>(null)
const detailErr = ref('')
const detailOpen = ref(false)
const detailLoading = ref(false)
const toast = ref('')

/**
 * 本地缓存：和二课列表一样，先把上次的假条画出来，再去服务端刷新。
 * 这样从别的页面切回请假、或者切账号回来，都不会先白一下。
 */
const page = leavePageScope()

/**
 * 还没结束的假：即将休假 / 正在休假中 / 销假逾期 / 待审批。
 * 这几种都意味着"这次请完还没销"，再提交一定被拦，本地先拦下并说清是哪一条。
 */
const activeLeave = computed(() => rows.value.find((r: any) => isActiveLeave(r)) || null)

/**
 * 能不能请假：**服务端有明确结论就听服务端的**。
 *
 * 本地那套"看有没有未结束的假"只用来解释原因——服务端说能请就是能请，
 * 不能因为我们自己算出来"还有一条没结束"就把人挡在门外（那种误拦最难解释，
 * 而且真正准的拦截在提交时的 checkOnceLeave）。
 */
/**
 * 能不能请假 = 三道闸门都过：
 *   ① isUse 模块有没有开（只表示开没开，不代表能不能请）
 *   ② checkApplyCondition{type:1} 的 allowLeave 是否为 1
 *   ③ checkOnceLeave 是否 code 0（最终闸门，2210070011 = 有未结束/审批中的假）
 */
const canApply = computed(() => {
  if (enabled.value === false) return false
  if (onceMsg.value) return false
  // allowApply 是列表接口给的权威信号；checkApplyCondition 的 allowLeave 不作数
  // （实测：allowApply=1、allowLeave=0 时官方页面照样能请）
  return allowApply.value
})

/** 拦截的真实原因，分成三段说清楚，避免只显示一句"暂不可请假" */
const blockDetail = computed(() => {
  if (enabled.value === false) return '这个学校/年级没有开通请假模块（isUse≠1）'
  if (onceMsg.value) {
    const a = activeLeave.value
    return a ? `未结束的那条：${a.typeName} ${a.start} → ${a.end}（${a.statusText}）` : ''
  }
  if (!allowApply.value) return '服务端 listOther.allowApply=0（并不是 allowLeave 那个字段）'
  return ''
})

/** 不可请假的原因：优先说"哪条还没结束"，其次用服务端给的话 */
const blockReason = computed(() => {
  // checkOnceLeave 的原话最准（例如"当前存在正在审批中的请假申请单/有未结束的假期时，无法再次申请请假"）
  if (onceMsg.value) return onceMsg.value
  if (!allowApply.value) return '当前不可请假（服务端 allowApply=0）'
  return ''
})

let loadSeq = 0
async function load() {
  // 序号：多次刷新时晚返回的旧结果不能覆盖新结果（同 LeaveApply 的 refreshSeq）
  const seq = ++loadSeq
  loading.value = true
  err.value = ''
  try {
    page.assertCurrent()
    const [on, bi, condition, once, list] = await Promise.allSettled([
      withLeave((c) => isEnabled(c)),
      withLeave((c) => basicInfo(c)),
      withLeave((c) => applyCondition(c, 1)),
      withLeave((c) => checkOnceLeave(c)),
      withLeave((c) => listLeaves(c, 1, 20))
    ])
    if (seq !== loadSeq) return
    // 单个请求成功后，其它请求仍可能在等待；必须在整批结束后复核一次。
    page.assertCurrent()
    if (on.status === 'fulfilled') enabled.value = on.value
    if (bi.status === 'fulfilled') info.value = bi.value

    if (condition.status === 'fulfilled') cond.value = condition.value
    else {
      cond.value = {
        allow: true,
        known: false,
        error: String((condition.reason as any)?.message || condition.reason || '查询失败'),
        limitDays: 0,
        reason: '',
        reasonUrl: '',
        disclaimers: '',
        raw: null
      }
    }

    // checkOnceLeave 才是最终闸门：它说不行就是不行（2210070011 = 有未结束/审批中的假）
    onceMsg.value = once.status === 'fulfilled' && !once.value.ok ? once.value.msg : ''

    if (list.status === 'fulfilled') {
      rows.value = list.value.rows
      allowApply.value = list.value.allowApply
    } else throw list.reason
    if (bi.status === 'fulfilled') page.write({ info: bi.value, cond: cond.value, rows: list.value.rows })
  } catch (e: any) {
    if (seq === loadSeq) err.value = String(e?.message || e)
  }
  if (seq === loadSeq) loading.value = false
}

/**
 * 提前结束请假（正在休假中才有）。
 * 抓包实测：POST /leave/terminate {"leaveIds":"<id>","needApproval":1,"terminationReason":"…"}
 */
const terminating = ref('')
async function terminate(id: string, typeName: string) {
  if (!id || terminating.value) return
  const reason = window.prompt(`提前结束这次${typeName || '请假'}，填写原因：`, '二课结束')
  if (reason === null) return
  terminating.value = id
  try {
    await withLeave((cred) => terminateLeave(cred, [id], reason.trim() || '提前结束'))
    flash('已提交提前结束')
    await load()
  } catch (e: any) {
    flash(String(e?.message || e))
  }
  terminating.value = ''
}

async function openDetail(id: string, forReport = false) {
  if (!id) return
  detailOpen.value = true
  detailLoading.value = true
  detailErr.value = ''
  detail.value = null
  try {
    detail.value = await withLeave((cred) => detailLeave(cred, id, deviceId()))
  } catch (e: any) {
    detailErr.value = String(e?.message || e)
  }
  detailLoading.value = false
  // 列表点「销假」进入：详情确认「还没销假且处于可销假状态」后直接弹销假面板；已销过则只展示详情
  if (forReport && canReport.value) openReport()
}

function closeDetail() {
  detailOpen.value = false
  detail.value = null
}

function flash(msg: string) {
  toast.value = msg
  setTimeout(() => (toast.value = ''), 2600)
}

function onApply() {
  router.push('/leave/apply')
}

/** 撤销：只有服务端说 allowWithdraw=1 才给按钮 */
const withdrawing = ref(false)

/* ---------------- 销假 ---------------- */
const reportOpen = ref(false)
const reportFix = ref<{ lat: number; lng: number } | null>(null)
/** 坐标换算到百度坐标系后的提交值，以及当前是否落在学校销假范围 */
const reportScope = ref<ScopeResult | null>(null)

function openReport() {
  reportFix.value = null
  reportScope.value = null
  reportAddr.value = ''
  reportErr.value = ''
  reportOpen.value = true
}
const reportBusy = ref('')
const reportErr = ref('')
/** 销假地址：逆地理查回来的结果，也允许手改——代理环境/无网时百度逆地理会失败 */
const reportAddr = ref('')

/**
 * 能不能销假（离校返校销假）：
 * 以服务端 detailOther.isReport==='1' 为准（学校按请假类型/规则决定是否需要销假，离校假才会开启）；
 * 再排除待审批、已驳回/撤销、已销过假与销假审批中。与官方前端 showReportButton 规则一致。
 */
const canReport = computed(() => {
  const d = detail.value
  if (!d) return false
  if (!d.reportEnabled) return false
  if (d.status === 1 || d.status === 3) return false
  if (d.reportStatus === 1) return false // 销假审批中
  if (isReportDone(d.reportStatus)) return false
  return true
})

/**
 * 列表行是否显示「去销假」入口：列表接口没有 isReport，只能看离校标记 out=1，
 * 再用阶段/时间做粗筛（已驳回/过期、未开始、超过 14 天的不显示）；点进去仍以详情 isReport 为准。
 */
function rowCanReport(r: LeaveItem): boolean {
  if (!r.outSchool) return false
  if (r.status === 1 || r.status === 3 || r.status === 10) return false
  if ([4, 10, 100].includes(r.actStatus)) return false
  if (isReportDone(r.reportStatus)) return false
  const start = leaveTime(r.start)
  const end = leaveTime(r.end)
  const now = Date.now()
  if (start && now < start - 3600_000) return false
  if (end && now - end > 14 * 864e5) return false
  return true
}

/* 销假面板打开时把物理返回键交给它（先关面板，不直接退出请假页） */
let unregisterReportBack: (() => void) | null = null
watch(reportOpen, (open) => {
  if (unregisterReportBack) {
    unregisterReportBack()
    unregisterReportBack = null
  }
  if (open) unregisterReportBack = pushSheetBack(() => { reportOpen.value = false })
})
onBeforeUnmount(() => {
  unregisterReportBack?.()
  unregisterReportBack = null
})


/**
 * 请假类型 code：优先用列表/详情解析时带出的 typeCode，
 * 实在没有才按类型名去类型表里查；查不到就报错，绝不默认当成 1（事假以外的类型会提交错）。
 */
async function resolveTypeCode(item: { typeCode?: number | null; typeName?: string } | null | undefined): Promise<number> {
  const direct = Number(item?.typeCode)
  if (item?.typeCode != null && Number.isFinite(direct) && direct > 0) return direct
  const name = String(item?.typeName || '').trim()
  if (!name) throw new Error('缺少请假类型信息，请刷新后重试')
  const types = await withLeave((c) => leaveTypes(c))
  const hit = (types as any[]).find((t: any) => String(t.name || '').trim() === name)
  const code = Number(hit?.code)
  if (!hit || !Number.isFinite(code) || code <= 0) {
    throw new Error(`未找到请假类型「${name}」对应的编码，请刷新后重试`)
  }
  return code
}

/**
 * 取一次当前位置：原始定位是 WGS-84，学校销假范围与 /report 用的是百度 BD-09 坐标。
 * 这里换算后先判断是否落在学校配置的销假范围内，并保留换算后的坐标用于提交。
 */
async function pickFix() {
  if (reportBusy.value) return
  reportErr.value = ''
  reportScope.value = null
  reportBusy.value = '定位中…'
  try {
    const fix = await currentFix()
    const scope = locateInReportPlaces(fix, detail.value?.reportPlaces || [])
    reportScope.value = scope
    reportFix.value = { lat: scope.latitude, lng: scope.longitude }
    const addr = await reverseAddress(fix)
    // 逆地理失败时给的是"当前位置(31.3, 118.4)"这种占位，别直接拿去当地址
    reportAddr.value = addr.startsWith('当前位置') ? '' : addr
    if (!scope.inScope) {
      const where = scope.place?.address ? `最近：${scope.place.address}，` : ''
      reportErr.value = `当前位置不在销假范围内（${where}约 ${Math.round(scope.distance)} 米），请进入销假范围后再销假`
    } else if (!reportAddr.value) {
      reportErr.value = '没查到地址，请手动填写你在的位置'
    }
  } catch (e: any) {
    reportErr.value = String(e?.message || e)
  }
  reportBusy.value = ''
}

async function doReport() {
  if (!detail.value || reportBusy.value) return
  reportErr.value = ''
  try {
    if (!reportFix.value) throw new Error('先点「取当前定位」拿到坐标')
    if (reportScope.value && !reportScope.value.inScope) {
      const s = reportScope.value
      throw new Error(`当前位置不在销假范围内${s.place?.address ? `（${s.place.address}）` : ''}，约 ${Math.round(s.distance)} 米，请进入范围后再销假`)
    }
    if (!reportAddr.value.trim()) throw new Error('请填写销假地址')
    const fix = reportFix.value
    const address = reportAddr.value.trim()

    reportBusy.value = '提交中…'
    const code = detail.value.leaveCode || (await resolveTypeCode(detail.value))
    const cfg = await withLeave((c) => typeCfg(c, code)).catch(() => null)
    const needApproval = Number(detail.value.reportApply || cfg?.reportApply) || 0
    const approverWid = needApproval
      ? String(detail.value.raw?.detail?.approverWid || detail.value.raw?.detail?.approverId || '')
      : ''

    await withLeave((c) =>
      reportLeave(c, {
        id: detail.value!.id,
        needApproval,
        leaveType: code,
        reportLocation: address,
        approverWid,
        explain: detail.value.reportApplyExplain || '',
        lat: fix.lat,
        lng: fix.lng
      })
    )

    reportOpen.value = false
    closeDetail()
    await load()
    flash('已销假')
  } catch (e: any) {
    reportErr.value = String(e?.message || e)
  }
  reportBusy.value = ''
}

async function withdraw() {
  if (!detail.value || withdrawing.value) return
  withdrawing.value = true
  try {
    const type = await resolveTypeCode(detail.value)
    await withLeave((cred) => withdrawLeave(cred, detail.value!.id, type))
    closeDetail()
    await load()
    flash('已撤销')
  } catch (e: any) {
    flash(String(e?.message || e))
  }
  withdrawing.value = false
}

/** 状态色：驳回/逾期红，审批中/休假中黄，其余中性 */
function tone(t: string): string {
  if (/驳回|逾期|过期|撤销/.test(t)) return 'bad'
  if (/待审批|即将|正在|待提交/.test(t)) return 'run'
  return 'ok'
}

/**
 * 时间统一成 "2026-12-13 19:00"。
 * 详情接口里日期和时间之间有时是 T、有时没分隔，直接拼会出现 "2026-12-1319:00"。
 */
function niceTime(v: string): string {
  const t = String(v || '').trim()
  if (!t) return '—'
  const m = /^(\d{4}-\d{2}-\d{2})[ T]?(\d{2}:\d{2})/.exec(t)
  return m ? `${m[1]} ${m[2]}` : t
}

function openUrl(u: string) {
  if (u) window.open(u, '_blank')
}


/** 撤销挡路的那条假（被拦时最常见就是它） */
const withdrawingActive = ref(false)
async function withdrawActive() {
  const a = activeLeave.value
  if (!a || withdrawingActive.value) return
  const sure = await showConfirm({
    title: '撤销这条请假',
    message: `${a.typeName} ${a.start} → ${a.end}（${a.statusText}）`,
    icon: 'warning',
    danger: true,
    okText: '撤销'
  })
  if (!sure) return
  withdrawingActive.value = true
  try {
    const code = await resolveTypeCode(a)
    await withLeave((cred) => withdrawLeave(cred, a.id, code))
    flash('已撤销')
    await load()
  } catch (e: any) {
    flash(String(e?.message || e))
  }
  withdrawingActive.value = false
}

onMounted(() => {
  const hit = page.read()
  if (hit) {
    info.value = hit.info || null
    cond.value = hit.cond || null
    rows.value = hit.rows || []
    loading.value = false
  }
  load()
})
</script>

<template>
  <div class="page-plain lv">
    <header class="hd">
      <button class="back" aria-label="返回" @click="goBack('/edu')">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7" /></svg>
      </button>
      <h1>请假</h1>
      <button class="rf" @click="load" :disabled="loading">{{ loading ? '刷新中' : '刷新' }}</button>
    </header>

    <div class="wrap">
      <p v-if="err" class="warn">{{ err }}</p>

      <!-- 身份 + 能否请假 -->
      <section class="hero">
        <div class="hero-top">
          <div class="who">
            <b>{{ info?.name || '—' }}</b>
            <span>{{ info?.no || '' }}<template v-if="info?.depart"> · {{ info.depart }}</template></span>
          </div>
          <span class="pill" :class="canApply ? 'ok' : 'bad'">
            {{ enabled === false ? '未启用' : canApply ? '可请假' : '暂不可请假' }}
          </span>
        </div>

        <p v-if="enabled === false" class="blocked">学校没有为这个账号开通请假，暂时不能在这里提交。</p>
        <p v-else-if="!canApply" class="blocked">
          {{ blockReason || '还有未结束的请假，结束后才能再提交' }}
          <button v-if="cond?.reasonUrl" class="link" @click="openUrl(cond.reasonUrl)">查看说明</button>
          <button class="link" @click="load">重新检查</button>
          <button v-if="activeLeave" class="link danger" :disabled="withdrawingActive" @click="withdrawActive">
            {{ withdrawingActive ? '撤销中…' : '撤销这条' }}
          </button>
          <span v-if="blockDetail" class="why">{{ blockDetail }}</span>
        </p>
        <p v-else-if="cond?.limitDays" class="hint">单次最多 {{ cond.limitDays }} 天</p>

        <button class="cta" :disabled="!canApply" @click="onApply">发起请假</button>
      </section>

      <!-- 列表 -->
      <section class="list">
        <div class="list-h">
          <h2>我的请假</h2>
          <span>{{ rows.length }}</span>
        </div>

        <div v-for="r in rows" :key="r.id" class="item" @click="openDetail(r.id)">
          <span class="bar" :class="tone(r.statusText)"></span>
          <div class="i-main">
            <div class="i-top">
              <b>{{ r.typeName }}</b>
              <span class="st" :class="tone(r.statusText)">{{ r.statusText }}</span>
            </div>
            <div class="i-time">
              {{ r.start }} — {{ r.end }}<template v-if="r.duration"> · {{ r.duration }}</template>
            </div>
            <div v-if="r.reason" class="i-reason">{{ r.reason }}</div>
            <div class="i-act">
              <span v-if="r.earlyEnd" class="mini-tag">已提前结束</span>
              <button
                v-if="rowCanReport(r)"
                class="mini-btn report"
                @click.stop="openDetail(r.id, true)"
              >
                去销假
              </button>
              <button
                v-if="r.actStatus === 6"
                class="mini-btn"
                :disabled="terminating === r.id"
                @click.stop="terminate(r.id, r.typeName)"
              >
                {{ terminating === r.id ? '提交中…' : '提前结束' }}
              </button>
            </div>
          </div>
        </div>

        <p v-if="!rows.length" class="empty">{{ loading ? '加载中…' : '还没有请假记录' }}</p>
      </section>
    </div>

    <!-- 详情 -->
    <BottomSheet :open="detailOpen" label="请假详情" @close="closeDetail">
        <div class="grab"></div>
        <div class="sh-top">
          <h3>{{ detail?.typeName || '请假详情' }}</h3>
          <span v-if="detail" class="st" :class="tone(detail.statusText)">{{ detail.statusText }}</span>
        </div>

        <div class="sh-body">
          <p v-if="detailLoading" class="empty">加载中…</p>
          <p v-else-if="detailErr" class="warn">{{ detailErr }}</p>
          <template v-else-if="detail">
            <div class="kv"><span>时间</span><b>{{ niceTime(detail.start) }} → {{ niceTime(detail.end) }}</b></div>
            <div class="kv" v-if="detail.duration"><span>时长</span><b>{{ detail.duration }}</b></div>
            <div class="kv"><span>事由</span><b>{{ detail.reason || '—' }}</b></div>
            <div class="kv" v-if="detail.approver"><span>审批人</span><b>{{ detail.approver }}</b></div>
            <div class="kv" v-if="detail.dorm"><span>宿舍</span><b>{{ detail.dorm }}</b></div>
            <div class="kv" v-if="detail.overdue"><span>提示</span><b class="warn-t">审批未在假期结束前完成（已逾期）</b></div>
            <div class="kv" v-if="detail.reportStatus === 1"><span>销假</span><b>销假审批中</b></div>

            <template v-if="detail.attaches.length">
              <div class="sub-h">附件</div>
              <button v-for="(a, i) in detail.attaches" :key="i" class="att" @click="openUrl(a.url)">
                附件 {{ i + 1 }} <span>打开 ›</span>
              </button>
            </template>

            <button
              v-if="canReport"
              class="withdraw report"
              @click="openReport"
            >
              销假（回到学校报到）
            </button>

            <button
              v-if="detail.statusText === '正在休假中'"
              class="withdraw end"
              :disabled="!!terminating"
              @click="terminate(detail.id, detail.typeName)"
            >
              {{ terminating ? '提交中…' : '提前结束这次请假' }}
            </button>

            <button v-if="detail.withdrawable && !detail.overdue" class="withdraw" :disabled="withdrawing" @click="withdraw">
              {{ withdrawing ? '撤销中…' : '撤销这次请假' }}
            </button>

            <template v-if="detail.logs.length">
              <div class="sub-h">审批进度</div>
              <div v-for="(l, i) in detail.logs" :key="i" class="log">
                <span class="dot" :class="l.status === 3 ? 'ok' : l.status === 2 ? 'bad' : ''"></span>
                <div class="log-b">
                  <b>{{ l.text }}</b>
                  <span>{{ l.time }}</span>
                </div>
              </div>
            </template>
          </template>
        </div>
    </BottomSheet>

    <!-- 销假：传送到 body 并盖在详情弹层之上 -->
    <Teleport to="body">
    <div v-if="reportOpen" class="rpt-mask" @click.self="reportOpen = false">
      <div class="rpt">
        <h3>销假</h3>
        <p class="rpt-desc">
          销假要带位置：先取当前位置，用它提交。若你人在宿舍、正常销假一直失败，
          再考虑下面的应急方式。
        </p>

        <label class="rpt-field">
          <span>销假地址（可修改）</span>
          <input v-model="reportAddr" type="text" placeholder="如：校本部-男生宿舍22号楼" />
        </label>
        <p v-if="detail?.reportPlaces?.length" class="rpt-coord">
          销假范围：{{ detail.reportPlaces.map((p) => p.address).filter(Boolean).join('、') || '学校配置范围' }}
        </p>
        <p v-if="reportFix" class="rpt-coord">
          已取到坐标：{{ reportFix.lat.toFixed(5) }}, {{ reportFix.lng.toFixed(5) }}
          <template v-if="reportScope?.inScope && reportScope.place">
            · 在「{{ reportScope.place.address }}」范围内（约 {{ Math.round(reportScope.distance) }} 米）
          </template>
        </p>

        <div class="rpt-row">
          <button class="rpt-btn ghost" :disabled="!!reportBusy" @click="pickFix">
            {{ reportBusy === '定位中…' ? '定位中…' : reportFix ? '重新定位' : '取当前定位' }}
          </button>
          <button
            class="rpt-btn primary"
            :disabled="!!reportBusy || !reportFix || (!!reportScope && !reportScope.inScope)"
            @click="doReport"
          >
            {{ reportBusy === '提交中…' ? '提交中…' : '用当前位置销假' }}
          </button>
        </div>

        <p v-if="reportErr" class="warn">{{ reportErr }}</p>
        <button class="rpt-cancel" @click="reportOpen = false">取消</button>
      </div>
    </div>
    </Teleport>

    <Teleport to="body">
      <transition name="toast">
        <div v-if="toast" class="toast">{{ toast }}</div>
      </transition>
    </Teleport>
  </div>
</template>

<style scoped>
.link.danger {
  color: var(--md-error);
}
.warn-t {
  color: var(--md-error);
}
.warn-t {
  color: var(--md-error);
}
.i-act {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.mini-tag {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-on-surface) 6%, transparent);
  color: var(--md-on-surface-3);
}
.mini-btn {
  border: 1px solid color-mix(in srgb, var(--md-primary) 40%, transparent);
  background: color-mix(in srgb, var(--md-primary) 8%, transparent);
  color: var(--md-primary);
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 999px;
}
.mini-btn:disabled {
  opacity: 0.6;
}
.mini-btn.report {
  background: color-mix(in srgb, var(--md-primary) 14%, transparent);
  border-color: color-mix(in srgb, var(--md-primary) 55%, transparent);
  font-weight: 600;
}
.why {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  color: var(--md-on-surface-3);
  line-height: 1.5;
}

.link.danger {
  color: var(--md-error);
}
.warn-t {
  color: var(--md-error);
}
.warn-t {
  color: var(--md-error);
}
.i-act {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.mini-tag {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-on-surface) 6%, transparent);
  color: var(--md-on-surface-3);
}
.mini-btn {
  border: 1px solid color-mix(in srgb, var(--md-primary) 40%, transparent);
  background: color-mix(in srgb, var(--md-primary) 8%, transparent);
  color: var(--md-primary);
  font-size: 11px;
  padding: 3px 9px;
  border-radius: 999px;
}
.mini-btn:disabled {
  opacity: 0.6;
}
.why {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  color: var(--md-on-surface-3);
  line-height: 1.5;
}

.withdraw.end {
  border-color: color-mix(in srgb, var(--md-primary) 45%, var(--md-outline));
  background: color-mix(in srgb, var(--md-primary) 8%, transparent);
  color: var(--md-primary);
}
.withdraw.report {
  border-color: color-mix(in srgb, var(--md-primary) 45%, var(--md-outline));
  background: color-mix(in srgb, var(--md-primary) 10%, transparent);
  color: var(--md-primary);
}
.rpt-mask {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: flex-end;
}
.rpt {
  width: 100%;
  background: var(--md-surface);
  border-radius: 18px 18px 0 0;
  padding: 16px 16px calc(16px + var(--safe-bottom));
}
.rpt h3 {
  font-size: 15.5px;
  font-weight: 700;
}
.rpt-desc {
  margin: 6px 0 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.rpt-btn {
  width: 100%;
  height: 42px;
  border-radius: 11px;
  border: 1px solid var(--md-outline);
  background: transparent;
  font-size: 13.5px;
  color: var(--md-on-surface);
}
.rpt-btn.primary {
  border: 0;
  background: var(--md-primary);
  color: #fff;
  font-weight: 600;
}
.rpt-btn:disabled {
  opacity: 0.55;
}
.rpt-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.rpt-field span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.rpt-field input {
  height: 38px;
  border: 1px solid var(--md-outline);
  border-radius: 10px;
  background: transparent;
  padding: 0 10px;
  font-size: 13px;
  color: var(--md-on-surface);
}
.rpt-coord {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.rpt-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 8px;
}
.rpt-field span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.rpt-field input {
  height: 38px;
  border: 1px solid var(--md-outline);
  border-radius: 10px;
  background: transparent;
  padding: 0 10px;
  font-size: 13px;
  color: var(--md-on-surface);
}
.rpt-coord {
  margin: 0 0 8px;
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.rpt-em {
  margin: 14px 0 0;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--md-error) 32%, var(--md-outline));
  background: color-mix(in srgb, var(--md-error) 7%, transparent);
}
.rpt-em b {
  font-size: 12.5px;
  color: var(--md-error);
}
.rpt-em p {
  margin: 4px 0 8px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.rpt-row {
  display: flex;
  gap: 8px;
}
.rpt-btn.danger {
  border-color: color-mix(in srgb, var(--md-error) 45%, transparent);
  background: color-mix(in srgb, var(--md-error) 10%, transparent);
  color: var(--md-error);
  font-weight: 600;
}
.rpt-btn.ghost {
  font-size: 12px;
}
.rpt-saved {
  margin: 8px 0 0;
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.rpt-cancel {
  width: 100%;
  height: 38px;
  margin-top: 10px;
  border: 0;
  background: none;
  color: var(--md-on-surface-3);
  font-size: 13px;
}
.withdraw {
  width: 100%;
  margin: 14px 0 4px;
  height: 40px;
  border-radius: 11px;
  border: 1px solid color-mix(in srgb, var(--md-error) 40%, var(--md-outline));
  background: color-mix(in srgb, var(--md-error) 8%, transparent);
  color: var(--md-error);
  font-size: 13px;
  font-weight: 600;
}
.withdraw:disabled {
  opacity: 0.6;
}

.hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(var(--safe-top) + 14px) 16px 6px;
}
.hd h1 {
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.2px;
}
.rf {
  border: 0;
  background: none;
  color: var(--md-primary);
  font-size: 12.5px;
}
.rf:disabled {
  color: var(--md-on-surface-3);
}
.wrap {
  padding: 0 16px calc(var(--tabbar-h) + var(--safe-bottom) + 18px);
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.warn {
  font-size: 12px;
  color: var(--md-error);
  margin: 0;
}
.hero {
  border-radius: 18px;
  padding: 14px;
  background: linear-gradient(160deg, color-mix(in srgb, var(--md-primary) 12%, var(--md-surface)), var(--md-surface) 62%);
  border: 1px solid var(--md-outline);
}
.hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.who {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.who b {
  font-size: 17px;
  font-weight: 700;
}
.who span {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.pill {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 10px;
  border-radius: 999px;
}
.pill.ok {
  background: color-mix(in srgb, var(--md-primary) 16%, transparent);
  color: var(--md-primary);
}
.pill.bad {
  background: color-mix(in srgb, var(--md-error) 14%, transparent);
  color: var(--md-error);
}
.blocked {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-error);
}
.hint {
  margin: 8px 0 0;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}
.cta {
  width: 100%;
  height: 44px;
  margin-top: 12px;
  border: 0;
  border-radius: 13px;
  background: var(--md-primary);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
}
.cta:disabled {
  background: color-mix(in srgb, var(--md-on-surface) 8%, transparent);
  color: var(--md-on-surface-3);
}
.list {
  border-radius: 18px;
  background: var(--md-surface);
  border: 1px solid var(--md-outline);
  padding: 12px 14px;
}
.list-h {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 4px;
}
.list-h h2 {
  font-size: 13.5px;
  font-weight: 700;
}
.list-h span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.item {
  display: flex;
  gap: 10px;
  padding: 11px 0;
  border-top: 1px solid var(--md-outline);
}
.item:first-of-type {
  border-top: 0;
}
.bar {
  width: 3px;
  border-radius: 3px;
  flex: none;
  background: var(--md-outline);
}
.bar.ok {
  background: var(--md-primary);
}
.bar.run {
  background: var(--md-warning);
}
.bar.bad {
  background: var(--md-error);
}
.i-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.i-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.i-top b {
  font-size: 13.5px;
  font-weight: 600;
}
.st {
  flex: none;
  font-size: 10.5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--md-on-surface) 6%, transparent);
  color: var(--md-on-surface-3);
}
.st.ok {
  background: color-mix(in srgb, var(--md-primary) 14%, transparent);
  color: var(--md-primary);
}
.st.run {
  background: color-mix(in srgb, var(--md-warning) 18%, transparent);
  color: var(--md-on-warning-container);
}
.st.bad {
  background: color-mix(in srgb, var(--md-error) 13%, transparent);
  color: var(--md-error);
}
.i-time {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}
.i-reason {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty {
  font-size: 12px;
  color: var(--md-on-surface-3);
  margin: 8px 0 2px;
}
.grab {
  width: 36px;
  height: 4px;
  border-radius: 2px;
  background: var(--md-outline);
  margin: 6px auto 10px;
}
.sh-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
}
.sh-top h3 {
  font-size: 15.5px;
  font-weight: 700;
}
.sh-body {
  padding-bottom: 4px;
}
.kv {
  display: flex;
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px solid var(--md-outline);
  font-size: 12.5px;
}
.kv span {
  width: 56px;
  flex: none;
  color: var(--md-on-surface-3);
}
.kv b {
  font-weight: 500;
  word-break: break-all;
}
.sub-h {
  margin: 14px 0 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-3);
}
.att {
  width: 100%;
  text-align: left;
  border: 1px solid var(--md-outline);
  background: color-mix(in srgb, var(--md-on-surface) 3%, transparent);
  border-radius: 10px;
  padding: 9px 10px;
  font-size: 12.5px;
  margin-bottom: 6px;
  display: flex;
  justify-content: space-between;
  color: var(--md-on-surface);
}
.att span {
  color: var(--md-primary);
  font-size: 12px;
}
.log {
  display: flex;
  gap: 10px;
  padding: 7px 0;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 5px;
  flex: none;
  background: var(--md-outline);
}
.dot.ok {
  background: var(--md-primary);
}
.dot.bad {
  background: var(--md-error);
}
.log-b {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.log-b b {
  font-size: 12.5px;
  font-weight: 500;
}
.log-b span {
  font-size: 11px;
  color: var(--md-on-surface-3);
}
.toast {
  position: fixed;
  left: 50%;
  bottom: calc(var(--tabbar-h) + var(--safe-bottom) + 22px);
  transform: translateX(-50%);
  background: rgba(30, 30, 32, 0.92);
  color: #fff;
  font-size: 12.5px;
  padding: 9px 14px;
  border-radius: 10px;
  max-width: 82vw;
  z-index: 60;
}
.link {
  border: 0;
  background: none;
  color: var(--md-primary);
  font-size: 12px;
  padding: 0 4px;
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity var(--m-icon) var(--ease-standard);
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
}

/* ===== 方向 A 瑞士日程覆盖 ===== */
.lv {
  background: var(--md-surface-1);
}
.lv .hd {
  padding: calc(var(--safe-top) + 18px) 20px 12px;
  border-bottom: 1.5px solid var(--md-on-surface);
  align-items: center;
  gap: 8px;
}
.lv .hd h1 {
  flex: 1;
  margin: 0;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.4px;
}
.lv .back {
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  padding: 0;
}
.lv .rf {
  border: 0;
  background: none;
  padding: 0;
  color: var(--md-on-surface-2);
  font-size: 12.5px;
}
.lv .wrap {
  padding: 0 20px calc(var(--safe-bottom) + 28px);
}
.lv .hero {
  background: transparent;
  border-radius: 0;
  box-shadow: none;
  border: 0;
  border-bottom: 1px solid var(--md-outline);
  padding: 14px 0 16px;
  margin: 0 0 4px;
}
.lv .hero-top .who b {
  font-size: 17px;
  font-weight: 650;
}
.lv .pill {
  border-radius: 4px;
  font-weight: 700;
  padding: 2px 8px;
}
.lv .pill.ok {
  background: var(--md-success-container);
  color: var(--md-on-success-container);
}
.lv .pill.bad {
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
}
.lv .blocked {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--md-on-surface-2);
}
.lv .link {
  color: var(--md-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
  margin-right: 10px;
  font-size: 12px;
}
.lv .cta {
  margin-top: 12px;
  height: 50px;
  border-radius: 8px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.3px;
}
.lv .list-h {
  margin: 14px 0 2px;
}
.lv .list-h h2 {
  font-size: 15px;
  font-weight: 700;
  margin: 0;
}
.lv .item {
  border-radius: 0;
  box-shadow: none;
  background: transparent;
  border-bottom: 1px solid var(--md-outline);
  padding: 13px 0;
  margin: 0;
}
.lv .item .bar {
  border-radius: 2px;
  width: 3px;
}
.lv .rpt {
  border-radius: 14px 14px 0 0;
}
</style>
