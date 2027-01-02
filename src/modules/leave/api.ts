/**
 * 请假（辅导员猫）。
 *
 * 鉴权：请假系统自己不接 CAS，而是挂在门户 IAP 后面（文档 4.1）：
 *   首页 → /iap/login?service=… → ids CAS（带 CASTGC）→ /iap/loginSuccess?ticket=…
 *   → 下发 MOD_AUTH_CAS，之后所有 /wec-counselor-leave-apps/** 带它就行。
 *
 * ⚠️ UA 必须是普通浏览器：带 cpdaily 的 UA 会被导去今日校园自己的 OAuth，拿不到 CAS 页面。
 */
import { CookieJar, request, CPDAILY_UA } from '@/api/campus/http'
import { campus, saveCampus } from '@/store/campus'
import { accountGuard } from '@/store/account'
import type { ApplyLocation } from './geo'

const BASE = 'https://ahpu.campusphere.net'
const APP = BASE + '/wec-counselor-leave-apps'
const HOME = APP + '/leave/home/index.html'

export interface LeaveCred {
  /** MOD_AUTH_CAS 的值 */
  cookie: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 用 CASTGC 走 IAP 单点，拿 MOD_AUTH_CAS。
 *
 * 这条链穿过 4 个域（campusphere → iap → ids → iap/loginSuccess），
 * 中间任何一跳 5xx 都会断；断了要整条重来（CAS 的 ticket 也是一次性的）。
 */
export async function leaveLogin(castgc: string): Promise<LeaveCred> {
  let lastErr: any
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await leaveLoginOnce(castgc)
    } catch (e: any) {
      lastErr = e
      const msg = String(e?.message || e)
      const retryable = /5\d\d|网络|超时|timeout|ECONN/.test(msg)
      if (!retryable || attempt === 3) throw e
      await sleep(attempt === 1 ? 600 : 1800)
    }
  }
  throw lastErr
}

async function leaveLoginOnce(castgc: string): Promise<LeaveCred> {
  const jar = new CookieJar()
  jar.seed('https://ids.ahpu.edu.cn', { CASTGC: castgc })

  let url = HOME
  let last = ''
  for (let hop = 0; hop < 12; hop++) {
    const r = await request({ url, jar, follow: false })
    last = url
    if (r.status >= 500) throw new Error(`请假服务 HTTP ${r.status}（${new URL(url).host}）`)

    // 关键一跳：命中 loginSuccess 并下发 MOD_AUTH_CAS 就可以停了
    if (jar.get(BASE + '/', 'MOD_AUTH_CAS')) break

    const loc = r.headers.location || ''
    if (!loc) break
    url = new URL(loc, url).toString()
  }

  const cookie = jar.get(BASE + '/', 'MOD_AUTH_CAS')
  if (!cookie) {
    // 停在认证中心的登录页 = CASTGC 已经过期，带不上这个说法上层就没法判断该去续票
    if (/ids\.ahpu\.edu\.cn/.test(last)) {
      throw new Error('CASTGC 已失效，需要重新登录统一认证')
    }
    throw new Error(`请假单点登录失败：最后一跳 ${last} 没有下发 MOD_AUTH_CAS`)
  }
  return { cookie }
}

function headers(cred: LeaveCred): Record<string, string> {
  return {
    'Content-Type': 'application/json;charset=UTF-8',
    // 业务接口按 12-23 抓包（#5/#7/#9/#10）使用今日校园 UA；只有 IAP 登录那几步需要普通浏览器 UA
    'User-Agent': CPDAILY_UA,
    Origin: BASE,
    Referer: HOME,
    'X-Requested-With': 'XMLHttpRequest',
    Cookie: `MOD_AUTH_CAS=${cred.cookie}`
  }
}

/**
 * 服务端几乎每个请假响应都会 Set-Cookie 续期 MOD_AUTH_CAS（抓包 #5/#7/#9），
 * 以前丢掉了续期值，3 天后旧值过期就会突然「会话失效」。这里把新值写回凭据。
 */
function absorbCookie(cred: LeaveCred, res: { headers: Record<string, string> }) {
  const raw = res.headers['set-cookie'] || ''
  const m = /MOD_AUTH_CAS=([^;,\s]+)/.exec(raw)
  const v = m ? m[1].trim() : ''
  if (v && v !== cred.cookie && campus.leaveCookie === cred.cookie) {
    cred.cookie = v
    try {
      saveCampus({ leaveCookie: v })
    } catch {
      /* 存不下时本次内存里的 cred 仍已更新 */
    }
  }
}

/**
 * 调一个请假接口。
 *
 * 注意 4.2 的坑：会话失效时返回 code 仍然是 "0"，必须额外看 datas.WEC-HASLOGIN。
 */
/**
 * 原始调用：code 不为 "0" 时**不抛错**，把 code/message/datas 原样返回。
 *
 * 为什么需要：checkApplyCondition 传错参数会返回 2210990000 + datas:null，
 * 如果按"抛错"处理就被读成"不可请假"；而它其实是参数错误。
 * 这两种要分开说，不能混成一句"服务端返回不允许"。
 */
export async function leaveCallRaw(cred: LeaveCred, path: string, body: any = {}) {
  const res = await request({
    url: `${APP}/leave${path}`,
    method: 'POST',
    headers: headers(cred),
    body: JSON.stringify(body ?? {})
  }).catch((error) => {
    if (/CertPathValidatorException|Trust anchor for certification path not found/i.test(String(error?.message || error))) {
      throw new Error(`请假 ${path}：证书链不受信任，请检查代理证书或关闭代理后重试`)
    }
    throw error
  })
  absorbCookie(cred, res)
  if (res.status === 401 || res.status === 403) throw new Error('请假会话已失效，请重新登录')
  let o: any
  try {
    o = JSON.parse(res.data)
  } catch {
    throw new Error(`请假 ${path} 返回异常（HTTP ${res.status}）`)
  }
  if (o?.datas && o.datas['WEC-HASLOGIN'] === false) throw new Error('请假会话已失效，请重新登录')
  return { code: String(o?.code ?? ''), message: String(o?.message || ''), datas: o?.datas ?? null }
}

// 只补接口和业务码，不打印请求体、凭据、附件链接或定位数据。
function businessMessage(path: string, r: { code: string; message: string }) {
  return `${r.message || '请假请求失败'}（${path}，业务码 ${r.code || '缺失'}）`
}

export async function leaveCall<T = any>(cred: LeaveCred, path: string, body: any = {}): Promise<T> {
  const r = await leaveCallRaw(cred, path, body)
  if (r.code !== '0') throw new Error(businessMessage(path, r))
  return r.datas as T
}

/* ---------------- 业务封装（对应文档 4.3） ---------------- */

/**
 * 把服务端的开关字段读成三态。
 *
 * 同一个字段实测有数字、字符串、布尔三种写法（1 / "1" / true），只认其中一种
 * 就会把「可以」读成「不可以」。null 表示服务端没给明确答案。
 */
function flag(v: any): boolean | null {
  if (v === true || v === 1 || v === '1' || v === 'true') return true
  if (v === false || v === 0 || v === '0' || v === 'false') return false
  return null
}

/**
 * 请假模块对这个人是否开放。
 *
 * 只有服务端**明确**说关闭才算未启用；读不出来（字段换了写法 / 结构不同）
 * 一律按开放处理——真正的拦截在提交时的 checkOnceLeave，那边会给出准确原因。
 */
export async function isEnabled(cred: LeaveCred): Promise<boolean> {
  const d = await leaveCall(cred, '/stu/isUse', {})
  const v = flag(d && typeof d === 'object' ? (d as any).isUse : d)
  return v === null ? true : v
}

export interface LeaveBasic {
  name: string
  no: string
  depart: string
  school: string
  sex: string
}

export async function basicInfo(cred: LeaveCred): Promise<LeaveBasic> {
  const d = await leaveCall<any>(cred, '/stu/getStuBasicInfo', {})
  return {
    name: String(d?.userName || ''),
    no: String(d?.userId || ''),
    depart: String(d?.departName || ''),
    school: String(d?.schoolName || ''),
    sex: String(d?.sex || '')
  }
}

export interface ApplyCondition {
  /** 调用失败时的原始 message（参数错误/服务异常），和"不允许"区分开 */
  error: string;
  allow: boolean
  /** 服务端是否给出了明确结论 */
  known: boolean
  limitDays: number
  reason: string
  reasonUrl: string
  disclaimers: string
  raw: any
}

/**
 * 是否能请假。
 *
 * 「请假未结束不能再请」就是这里 allowLeave=0 —— 服务端还会给一句
 * notAllowTitle（如"为何不能请假？"）和 notAllowUrl 说明，直接展示给用户，
 * 比自己编一句"还有未结束的请假"准确。
 *
 * 同样只有**明确**的 0 / false 才算不能请。字段缺失或换写法时不能反过来当成「不可请假」：
 * 入口被误拦，明明能请假的人连表单都进不去，比多试一次糟得多。
 */
/**
 * 这个类型现在能不能请假。
 *
 * 三条实测结论（2026-12-13 真机验证）：
 *   - `type` 必须是 1（1=请假，2=续假）；传 0/空/3 会返回 2210990000「请求对象不能为空」且 datas 为 null
 *   - `notAllowTitle`（"为何不能请假？"）**每次都有**，它是页面顶部帮助链接，不是拒绝原因
 *   - `allowLeave=1` 只说明类型开放，最终能不能提还要看 checkOnceLeave
 */
export async function applyCondition(cred: LeaveCred, type = 1): Promise<ApplyCondition> {
  const r = await leaveCallRaw(cred, '/checkApplyCondition', { type })
  const d = (r.datas || {}) as any

  if (r.code !== '0') {
    // 参数/服务异常：这不是"不允许"，界面上要分开说
    return {
      allow: true,
      known: false,
      error: businessMessage('/checkApplyCondition', r),
      limitDays: 0,
      reason: '',
      reasonUrl: '',
      disclaimers: '',
      raw: null
    }
  }

  return {
    allow: Number(d?.allowLeave) === 1,
    known: true,
    error: '',
    limitDays: Number(d?.limitDays) || 0,
    // 不再拿 notAllowTitle 当原因：它恒存在，是帮助链接
    reason: '',
    reasonUrl: String(d?.notAllowUrl || ''),
    disclaimers: String(d?.disclaimers || ''),
    raw: d
  }
}

export function needsApplyLocation(condition: ApplyCondition): boolean {
  return flag(condition.raw?.uploadlocation ?? condition.raw?.uploadLocation) === true
}

export interface LeaveType {
  id: string
  code: number
  name: string
  reasonLimit: number
  attachLimit: number
}

export async function leaveTypes(cred: LeaveCred): Promise<LeaveType[]> {
  const d = await leaveCall<any>(cred, '/queryLeaveTypes', {})
  const list = d?.leaveType || []
  return list.map((t: any) => ({
    id: String(t.id),
    code: Number(t.code),
    name: String(t.name || ''),
    reasonLimit: Number(t.reasonWordLimit) || 0,
    attachLimit: Number(t.attachmentNumberLimit) || 0
  }))
}

/** 该类型是否允许销假 / 续假 / 附件 */
export async function typeCfg(cred: LeaveCred, code: number) {
  const d = await leaveCall<any>(cred, '/stu/queryLeaveTypeCfg', { code })
  return {
    /** 必须离校（1 时提交要带 outStatus=true + 目的地） */
    mustOut: Number(d?.mustOut) || 0,
    /** 事由最少字数，不是输入框 maxlength；成功申请的事由可以超过该值 */
    reasonLimit: Number(d?.reasonWordLimit) || 0,
    /** 附件数量上限 */
    attachLimit: Number(d?.attachmentNumberLimit) || 0,
    /** 销假是否需要审批（提交体的 needApproval） */
    reportApply: Number(d?.reportApply) || 0,
    allowCancel: Number(d?.allowCancelLeave ?? d?.canCancel ?? 0) === 1,
    allowContinue: Number(d?.allowContinueLeave ?? d?.canContinue ?? 0) === 1,
    raw: d
  }
}

/**
 * 从列表/详情原始数据里取请假类型 code。
 * 优先用服务端返回的 code 字段，取不到返回 null（上层再去类型表按名称匹配，仍查不到就报错，不能默认 1）。
 */
export function parseLeaveTypeCode(x: any): number | null {
  if (!x || typeof x !== 'object') return null
  const raw =
    x.leaveTypeCode ??
    x.typeCode ??
    x.leaveTypeId ??
    (x.leaveType && typeof x.leaveType === 'object' ? x.leaveType.code : null) ??
    null
  if (raw == null || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
}

export interface LeaveItem {
  id: string
  typeName: string
  /** 请假类型 code（服务端给了就直达，没给由页面按名称解析） */
  typeCode: number | null
  start: string
  end: string
  reason: string
  status: number
  actStatus: number
  statusText: string
  /** 提前结束过（isEarlyEnd=1） */
  earlyEnd?: boolean
  /** 列表里没有；详情才有 */
  duration?: string
  createTime?: string
  /** 销假状态（原始值，空/0 视为未销假） */
  reportStatus?: unknown
  /** 列表里的离校标记（out=1 表示离校，离校假返校后需要销假） */
  outSchool: boolean
  raw: any
}

/** 文档 4.4 的状态映射：status==1 优先显示"审批中"，否则看 actStatus */
/**
 * 状态文案。
 *
 * 以抓包里的前端枚举为准（05-前端关键片段/请假-状态枚举与文案）：
 *   status（列表/详情用的审批码）
 *     1 待审批 / 2 审批通过 / 3 已驳回 / 4 已完成 / 5 即将休假
 *     6 正在休假中 / 7 销假逾期 / 9 审批通过(自动) / 10 逾期自动驳回
 *   actStatus（进行阶段，详情里叫 dstStatus）
 *     -1 未开始 / 4 已驳回 / 5 即将休假 / 6 正在休假中 / 7 销假逾期 / 8 已完成 / 100 已过期
 *
 * 之前把 2 当成"已撤销"，于是所有历史假条点进去都是已撤销——这里是唯一的真相源。
 */
const STATUS_TEXT: Record<number, string> = {
  0: '待提交',
  1: '待审批',
  2: '审批通过',
  3: '已驳回',
  4: '已完成',
  5: '即将休假',
  6: '正在休假中',
  7: '销假逾期',
  9: '审批通过',
  10: '逾期未审批'
}

const ACT_TEXT: Record<number, string> = {
  '-1': '未开始',
  4: '已驳回',
  5: '即将休假',
  6: '正在休假中',
  7: '销假逾期',
  8: '已完成',
  10: '已驳回',
  100: '已过期'
}

export function statusText(item: any): string {
  const st = Number(item?.status)
  // 待审批(1) 优先显示审批中；其余以进行阶段为准（详情 dstStatus，列表 actStatus）
  if (st === 1) return STATUS_TEXT[1]
  const act = Number(item?.actStatus ?? item?.dstStatus)
  if (!Number.isNaN(act) && ACT_TEXT[act]) return ACT_TEXT[act]
  if (!Number.isNaN(st) && STATUS_TEXT[st]) return STATUS_TEXT[st]
  return '未知状态'
}

/** "12-09 19:00" 或 "2026-12-09 19:00" → 时间戳；解析不了返回 0 */
export function leaveTime(s?: string): number {
  const str = String(s || '').trim()
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(str)
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime()
  m = /^(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(str)
  if (m) {
    const now = new Date()
    let d = new Date(now.getFullYear(), +m[1] - 1, +m[2], +m[3], +m[4])
    // 跨年：比现在晚半年以上，说明是去年的
    if (d.getTime() - now.getTime() > 183 * 864e5) d = new Date(now.getFullYear() - 1, +m[1] - 1, +m[2], +m[3], +m[4])
    return d.getTime()
  }
  return 0
}

/**
 * 这条假是不是"还没结束"——没结束就不能再请。
 *
 * 不能只看 status：审批通过(2) 会一直留在记录上，连去年请完的假也是 2。
 * 所以先排掉终态（驳回/已完成/已过期），再看结束时间是否还没过；
 * 即将休假(5)/正在休假中(6)/销假逾期(7) 无论时间如何都算没结束。
 */
export function isActiveLeave(item: any, now = Date.now()): boolean {
  const st = Number(item?.status)
  if ([3, 4, 10].includes(st)) return false

  const act = Number(item?.actStatus ?? item?.dstStatus)
  if ([4, 8, 10, 100].includes(act)) return false
  if ([5, 6, 7].includes(act)) return true

  const end = leaveTime(item?.endTime || item?.endDate)
  if (end) return end >= now - 3600_000

  return [1, 5, 6, 7].includes(st)
}

/** 这条假还能不能撤销：已完成的当然不能，驳回/过期/已撤销也不行 */
export function canWithdraw(item: any): boolean {
  const st = Number(item?.status)
  if ([3, 4, 10].includes(st)) return false
  const act = Number(item?.actStatus ?? item?.dstStatus)
  if ([4, 8, 10, 100].includes(act)) return false
  return true
}

export async function listLeaves(cred: LeaveCred, page = 1, size = 20): Promise<{ allowApply: boolean; rows: LeaveItem[] }> {
  const d = await leaveCall<any>(cred, '/stu/listOther', {
    pageNumber: page,
    pageSize: size,
    needApproval: 1
  })
  const rows = d?.rows || d?.list || d?.records || []
  // 真实返回：rows 而不是 list；allowApply=1 才是"现在能不能请假"
  // （checkApplyCondition 的 allowLeave 在这时仍然是 0，不能拿它当闸门）
  return {
    allowApply: Number(d?.allowApply) === 1,
    rows: rows.map((x: any) => ({
      id: String(x.id ?? x.wid ?? ''),
      typeName: String(x.leaveTypeName || (typeof x.leaveType === 'string' ? x.leaveType : '') || '请假'),
      typeCode: parseLeaveTypeCode(x),
      start: String(x.startTime || ''),
      end: String(x.endTime || ''),
      duration: String(x.leaveTime || ''),
      reason: String(x.leaveReason || ''),
      createTime: String(x.createTime || ''),
      status: Number(x.status),
      actStatus: Number(x.actStatus),
      /** 提前结束过 */
      earlyEnd: String(x.isEarlyEnd) === '1',
      statusText: statusText(x),
      reportStatus: x.reportStatus,
      outSchool: String(x.out ?? x.outStatus ?? '') === '1' || x.out === true || x.outStatus === true,
      raw: x
    }))
  }
}

/**
 * 提前结束请假（还在休假中时用）。
 * 抓包实测：{"leaveIds":"<id>","needApproval":1,"terminationReason":"二课结束"}
 */
export async function terminateLeave(cred: LeaveCred, ids: string[], reason: string) {
  return leaveCall<any>(cred, '/terminate', {
    leaveIds: ids.join(','),
    needApproval: 1,
    terminationReason: reason || '提前结束'
  })
}

export interface LeaveDetail {
  id: string
  typeName: string
  /** 请假类型 code（没有则由页面按名称解析，解析不到就报错） */
  typeCode: number | null
  userName: string
  dorm: string
  start: string
  end: string
  duration: string
  reason: string
  approver: string
  statusText: string
  /** 服务端标了"已逾期"：审批没在假期结束前完成 */
  overdue: boolean
  /** 销假状态：null 未销假（兼容服务端返回 0 也视为未销假） */
  reportStatus: number | null
  /** 审批码与进行阶段原始值（销假资格判断用） */
  status: number
  actStatus: number
  /** 服务端是否允许/需要销假（detailOther.isReport === '1'） */
  reportEnabled: boolean
  /** 销假范围（百度 BD-09 坐标与半径） */
  reportPlaces: { address: string; longitude: number; latitude: number; radius: number }[]
  /** 销假类型 code 与是否需销假审批 */
  leaveCode: number | null
  reportApply: number
  reportApplyExplain: string
  withdrawable: boolean
  attaches: { url: string; type: number }[]
  logs: { time: string; text: string; status: number }[]
  raw: any
}

/** 详情：真实结构在 datas.detail（含审批流水 logInfos 与附件 applyAttach） */
export async function detailLeave(cred: LeaveCred, id: string, device: string): Promise<LeaveDetail> {
  const d = await leaveCall<any>(cred, '/stu/detailOther', {
    id,
    needApproval: 1,
    deviceId: device,
    appVersion: '9.9.28',
    uaIsCpadaily: true
  })
  const x = d?.detail || {}
  const topType = (d as any)?.leaveType
  const typeName = String(
    x.leaveName ||
    (typeof x.leaveType === 'string' ? x.leaveType : '') ||
    (topType && typeof topType === 'object' ? topType.name : '') ||
    '请假'
  )
  const typeCode = parseLeaveTypeCode(x) ?? parseLeaveTypeCode(d)
  const logs = (x.logInfos || []).map((l: any) => ({
    time: String(l.createTime || ''),
    text: [l.nodeName, l.approverName, l.approveOption].filter(Boolean).join(' · ') || '提交',
    status: Number(l.status) || 0
  }))
  return {
    id: String(x.id || id),
    typeName,
    typeCode,
    userName: String(x.userName || ''),
    dorm: String(x.dormitoryInfo || ''),
    start: String(x.startDate || x.startTime || ''),
    end: String(x.endDate || x.endTime || ''),
    duration: String(x.totalDays || (x.leaveHour ? `${x.leaveHour} 小时` : '')),
    reason: String(x.leaveReason || ''),
    approver: String(x.approverName || ''),
    statusText: statusText({ status: Number(x.status), actStatus: Number(x.dstStatus) }),
    overdue: x.isOverdue === true,
    reportStatus: x.reportStatus == null || x.reportStatus === '' ? null : Number(x.reportStatus),
    status: Number(x.status),
    actStatus: Number(x.dstStatus),
    reportEnabled: String(d?.isReport ?? '') === '1' || d?.isReport === true,
    reportPlaces: (Array.isArray(d?.reportPlaces) ? d.reportPlaces : []).map((p: any) => ({
      address: String(p?.address || ''),
      longitude: Number(p?.longitude),
      latitude: Number(p?.latitude),
      radius: Number(p?.radius)
    })).filter((p: any) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude)),
    leaveCode: Number.isFinite(Number(d?.leaveType?.code)) && Number(d?.leaveType?.code) > 0
      ? Number(d.leaveType.code)
      : (parseLeaveTypeCode(x) ?? parseLeaveTypeCode(d)),
    reportApply: Number(d?.leaveType?.reportApply) || 0,
    reportApplyExplain: String(d?.leaveType?.reportApplyExplain || ''),
    // 服务端 allowWithdraw 只管"流程上允许"，已完成的假它也给 1，所以要再按状态排除
    withdrawable: Number(d?.condition?.allowWithdraw) === 1 && canWithdraw({ status: Number(x.status), dstStatus: Number(x.dstStatus) }),
    attaches: (x.applyAttach || []).map((a: any) => ({ url: String(a.url || ''), type: Number(a.type) || 1 })),
    logs,
    raw: d
  }
}

/** 仅查询新申请的审批流。已有假单的 leaveId 不能用本地随机编号替代。 */
export async function approveFlow(cred: LeaveCred, leaveType: number, startTime: string, endTime: string) {
  const assertCurrent = accountGuard()
  const path = '/stu/obtainApproveFlow'
  const query = { leaveType, startTime, endTime }
  let result = await leaveCallRaw(cred, path, { ...query, leaveId: '' })
  // 只对只读审批查询的通用系统错误兼容一次省略字段。明确拒绝、网络错误和 /apply 都不重放。
  if (result.code === '2210990000' && /^系统错误[！!。]?$/.test(result.message.trim())) {
    assertCurrent()
    result = await leaveCallRaw(cred, path, query)
  }
  assertCurrent()
  if (result.code !== '0') throw new Error(businessMessage(path, result))
  const d = result.datas
  const approvers = Array.isArray(d?.approvers) ? d.approvers : []
  const first = approvers[0]
  if (!first?.userWid) throw new Error('没有取到审批人，检查时间段或类型')
  return {
    approveFlow: d?.approveFlow || [],
    approvers,
    first: {
      userWid: String(first.userWid),
      userId: String(first.userId ?? ''),
      userName: String(first.userName ?? '')
    }
  }
}

/** 提交前的"还能不能请"检查：被拦截时给中文原因（code 2210070011） */
export async function checkOnceLeave(cred: LeaveCred) {
  // 抓包里这个请求体就是 {}：服务端按"当前账号状态"判断
  const r = await leaveCallRaw(cred, '/stu/checkOnceLeave', {})
  if (r.code === '0') return { ok: true, msg: '' }
  return { ok: false, code: r.code, msg: businessMessage('/stu/checkOnceLeave', r) }
}

export interface ApplyInput {
  leaveId: string
  leaveType: number
  leaveName: string
  mustOut: number
  startTime: string
  endTime: string
  reason: string
  outStatus: boolean
  address: string
  deviceId: string
  urgencyMobile: string
  location: ApplyLocation | null
  attaches?: { url: string; type: number }[]
}

/** 保留 v2 审批流，同时补齐成功样本里单独提交的审批人字段。不切换版本重发。 */
export async function applyLeave(cred: LeaveCred, p: ApplyInput) {
  const assertCurrent = accountGuard()
  const flow = await approveFlow(cred, p.leaveType, p.startTime, p.endTime)
  assertCurrent()

  // 离校表单只有一个省/市/区选择器；切回不离校时不要把隐藏的填写内容发给服务端。
  const area = p.outStatus ? p.address.trim() : ''
  return leaveCall<string>(cred, '/apply', {
    type: 1,
    leaveType: p.leaveType,
    leaveName: p.leaveName,
    mustOut: p.mustOut,
    startTime: p.startTime,
    endTime: p.endTime,
    outStatus: p.outStatus,
    urgencyMobile: p.outStatus ? p.urgencyMobile.trim() : '',
    leaveReason: p.reason,
    isOtherReason: false,
    applyAttach: p.attaches || [],
    approveFlow: flow.approveFlow,
    approvers: flow.approvers,
    holidayAutoDefineVos: [],
    leaveId: p.leaveId,
    ccInfo: { teachers: [], students: [] },
    disclaimers: null,
    destination: area,
    chooseAttendance: 0,
    isAttendance: null,
    address: area,
    detailAddress: '',
    approverWid: flow.first.userWid,
    approverId: flow.first.userId,
    approverName: flow.first.userName,
    appVersion: '9.9.28',
    deviceId: p.deviceId,
    cheatType: null,
    source: 1,
    location: p.location ? { ...p.location, deviceId: p.deviceId } : null,
    locationType: 0,
    uaIsCpadaily: 'true',
    leaveApplyExplain: null
  })
}

/**
 * 销假（校外回来报到）。
 *
 * 请求体照官方请假页 `home.9f952b1f.js` 的 `doSubmit` 明文分支（非今日校园容器、
 * 没有 `window.mamp` 桥时走这里）逐个字段对齐：
 *   { id, needApproval, leaveType: String(leaveCode), reportLocation,
 *     approverWid, reportApplyExplain, reportAttach,
 *     uaIsCpadaily: false, latitude, longitude }
 *
 * 关键点（2027-01-02 官方 JS + 抓包核对）：
 * - `latitude` / `longitude` 是数字，来自百度定位（BD-09，和 reportPlaces 同一坐标系），
 *   原样放进 JSON；不要转成字符串，也不要传 WGS-84 原始值。
 * - `uaIsCpadaily: true` 时官方会把地址换成加密桥（bodyString），但服务端原生通道会做
 *   账号↔设备绑定校验（抓包里官方 App 自己就因此被拒 2210990000「设备更换」），
 *   所以这里固定走 `false` 的明文分支，靠经纬度落在 school reportPlaces 内通过校验。
 * - `reportLocation` 必须是定位得到的地址文本，为空会被判「销假位置信息为空」。
 */
export function reportPayload(p: {
  id: string
  needApproval: number
  leaveType: number
  reportLocation: string
  approverWid: string
  lat: number
  lng: number
  explain?: string
  attaches?: { url: string; type: number }[]
}) {
  return {
    id: p.id,
    needApproval: p.needApproval ? 1 : 0,
    leaveType: String(p.leaveType),
    reportLocation: p.reportLocation,
    approverWid: p.approverWid,
    reportApplyExplain: p.explain || '',
    reportAttach: p.attaches || [],
    uaIsCpadaily: false,
    latitude: Number(p.lat),
    longitude: Number(p.lng)
  }
}

export async function reportLeave(
  cred: LeaveCred,
  p: {
    id: string
    needApproval: number
    leaveType: number
    reportLocation: string
    approverWid: string
    lat: number
    lng: number
    explain?: string
    attaches?: { url: string; type: number }[]
  }
) {
  return leaveCall<any>(cred, '/report', reportPayload(p))
}

/**
 * 服务端销假状态是否表示"已经销过假"。
 * 兼容 null/undefined/'' 与 0/-1 等未销假标记：只有大于 0 或明确的真值才算出已销假。
 */
export function isReportDone(v: unknown): boolean {
  if (v == null || v === '') return false
  if (typeof v === 'boolean') return v
  const n = Number(v)
  if (Number.isFinite(n)) return n > 0
  const t = String(v).trim().toLowerCase()
  return !!t && t !== 'false' && t !== 'null' && t !== '0'
}

/**
 * 这条请假现在能不能销假（离校返校报到）。
 *
 * 不能只看 statusText：审批通过(2) 的假在休假期间可能仍显示「审批通过」，
 * 而进行阶段在详情是 dstStatus、列表是 actStatus（6 正在休假中 / 7 销假逾期 / 8 已完成）。
 * - 已销过假（reportStatus > 0）不给按钮；
 * - 待审批/待提交/已驳回/撤销/过期不给按钮；
 * - 正在休假中/销假逾期始终可销假；已完成或审批通过已开始的，仅保留最近 14 天内可销假，避免历史记录都出现按钮；
 * - 未到开始时间不显示。
 */
export function canReportLeave(s: {
  status?: number
  actStatus?: number
  reportStatus?: unknown
  start?: string
  end?: string
  now?: number
}): boolean {
  const now = s.now ?? Date.now()
  if (isReportDone(s.reportStatus)) return false
  const st = Number(s.status)
  const act = Number(s.actStatus)
  if ([0, 1, 3, 10].includes(st)) return false
  if ([4, 10, 100].includes(act)) return false
  if ([6, 7].includes(st) || [6, 7].includes(act)) return true
  if (st === 2 || st === 9 || st === 4 || act === 8) {
    const start = leaveTime(s.start)
    const end = leaveTime(s.end)
    if (start && now < start - 3600_000) return false
    if (end && now - end > 14 * 864e5) return false
    return !!(start || end) || act === 8
  }
  return false
}

/** 撤销请假：{id, type, operType:2}，operType=2 就是撤销 */
export async function withdrawLeave(cred: LeaveCred, id: string, type: number) {
  return leaveCall<any>(cred, '/withdraw', { id, type, operType: 2 })
}

export function newLeaveId(): string {
  try {
    return crypto.randomUUID().replace(/-/g, '')
  } catch {
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
    return hex
  }
}
