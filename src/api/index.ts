import { req } from './client'
import { rememberFilterMeta } from '@/store/filterMeta'
export { filterActivities, levelFilterCount, emptyFilters, emptyLevelFilter, LEVEL_LABELS, groupOfLevel } from './filter'
import { currentCookie, currentUid } from '@/store/account'
import type { Activity, ActivityDetail, ApiResp, AppSettings } from './types'

/* ---------------- 活动列表 ---------------- */
export type ListType = 0 | 1 | 2 | 3 | 5

export const TAB_META: { key: ListType; label: string }[] = [
  { key: 3, label: '可报名' },
  { key: 0, label: '最新活动' },
  { key: 2, label: '报名中' },
  { key: 1, label: '最热活动' },
  { key: 5, label: '我的关注' }
]

/** 与网页端一致：仅"报名中"Tab 传当前时间 */
function edtFor(type: ListType): string {
  if (type !== 2) return ''
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export async function getActivities(type: ListType, pageIndex = 0, hdxs = 10): Promise<Activity[]> {
  const resp = await req<ApiResp<Activity[]>>('/wxController/ActivityForStu', {
    params: {
      edt: edtFor(type),
      hdxs,
      type,
      pageIndex,
      userId: currentUid.value
    },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '获取活动失败')
  const list = resp.data || []
  // 顺手收集筛选选项：校级主办单位（高级筛选的排除名单选项）
  rememberFilterMeta(list)
  return list
}

/* ---------------- 活动详情 ---------------- */
export async function getDetail(acid: string): Promise<ActivityDetail> {
  const resp = await req<ApiResp<ActivityDetail>>('/wxController/getActivity', {
    params: { acid, openId: currentUid.value },
    cookie: currentCookie.value
  })
  if (resp.code !== 200 || !resp.data) throw new Error(resp.msg || '获取详情失败')
  return resp.data
}

/* ---------------- 报名 ---------------- */
export interface EnrolResult {
  ok: boolean
  /** 报名后应显示的按钮文案 */
  status: string
  /** 服务端 code：用来区分「服务器繁忙」这类可重试错误和真失败 */
  code?: number
  raw: any
}

/** 以某个账号的身份发请求（多账号自动报名用） */
export interface Actor {
  uid: string
  cookie: string
}

export async function enrol(acid: string, cy: string[] = [], actor?: Actor): Promise<EnrolResult> {
  const uid = actor?.uid || currentUid.value
  const cookie = actor?.cookie || currentCookie.value
  const form: Record<string, string> = {
    userno: uid,
    relativeID: acid
  }
  if (cy.length) {
    const uniq = Array.from(new Set(cy))
    form.cyStr = uniq.join(',')
  }
  const resp = await req<ApiResp<string>>('/wxController/forEnrolAc', {
    method: 'POST',
    form,
    cookie,
    uid
  })
  if (resp.code !== 200) {
    return { ok: false, status: resp.msg || '报名失败', code: resp.code, raw: resp }
  }
  return { ok: true, status: resp.data || '报名成功', code: resp.code, raw: resp }
}

/**
 * 取消报名。
 * 注意与报名接口的参数名不同：报名用 userno + relativeID，取消用 openid + hdbh。
 */
export async function cancelEnrol(acid: string): Promise<{ ok: boolean; msg: string }> {
  const resp = await req<ApiResp<string>>('/wxController/cancelEnrol', {
    method: 'POST',
    form: { openid: currentUid.value, hdbh: acid },
    cookie: currentCookie.value
  })
  if (resp.code === 200) return { ok: true, msg: resp.data || '取消成功' }
  return { ok: false, msg: resp.msg || '取消失败' }
}

/* ---------------- 搜索 ---------------- */
export async function searchByName(name: string, page = 0, lb = '', mk = '', submk = ''): Promise<Activity[]> {
  const resp = await req<ApiResp<Activity[]>>('/acinfoService/searchAcByName', {
    method: 'POST',
    form: { lb, page, mk, submk, name },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '搜索失败')
  // 搜索接口返回大写字段，统一转小写
  return (resp.data || []).map((it: any) => lowerKeys(it)) as Activity[]
}

function lowerKeys(o: any) {
  const out: any = {}
  for (const k of Object.keys(o)) out[k.toLowerCase()] = o[k]
  return out
}

/* ---------------- 首页其它 ---------------- */
export async function getWeekAcInfo(): Promise<any> {
  const resp = await req<ApiResp<any>>('/acinfoService/getWeekAcInfo', {
    method: 'POST',
    form: { userId: currentUid.value },
    cookie: currentCookie.value
  })
  return resp.data
}

export async function getBanner(): Promise<any[]> {
  const resp = await req<ApiResp<any[]>>('/acinfoService/getBanner', {
    method: 'POST',
    form: {},
    cookie: currentCookie.value
  })
  return resp.data || []
}

/**
 * 当前登录者是谁。
 *
 * 传 uid/cookie 可以查「这张票是谁的」，不必先把账号切成当前账号——
 * 登录收尾就靠它核对身份：确认是本人了再切，避免登成别人时把首页、收藏
 * 一起切到一个空账号上。
 */
export async function getUserDetail(uid?: string, cookie?: string): Promise<any> {
  const who = uid || currentUid.value
  const resp = await req<ApiResp<any>>('/userService/userDetail', {
    method: 'POST',
    form: { userId: who, orgInfo: 2 },
    cookie: cookie || currentCookie.value,
    uid: who
  })
  return resp.data
}

export async function getMessageList(page = 0, rows = 20): Promise<any> {
  const resp = await req<ApiResp<any>>('/wxController/messageList', {
    params: { page, rows, openId: currentUid.value, isxt: 1 },
    cookie: currentCookie.value
  })
  return resp.data
}

export async function isUserBind(): Promise<any> {
  const resp = await req<ApiResp<any>>('/wxController/isUserBind', {
    params: { userno: '', userId: currentUid.value, verify_request: '' },
    cookie: currentCookie.value
  })
  return resp.data
}

export async function getKcnr(): Promise<{ LABEL: string; VALUE: string }[]> {
  const resp = await req<ApiResp<any[]>>('/CylEnumService/getKcnr', {
    params: { flag: 1 },
    cookie: currentCookie.value
  })
  return resp.data || []
}

/* ---------------- 本地筛选 ---------------- */
/* filterActivities 已迁到 ./filter.ts（按校级/院级/班级三套配置 + 5 个维度），
   并从本文件顶部 re-export，旧调用方 import { filterActivities } from '@/api' 不变。 */

/* ---------------- 时间工具 ---------------- */
import { parseTime } from '@/core/calendar'
export { parseTime }

export function fmtTime(s?: string | null, withTime = true): string {
  const d = parseTime(s)
  if (!d) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getMonth() + 1}月${d.getDate()}日`
  return withTime ? `${date} ${p(d.getHours())}:${p(d.getMinutes())}` : date
}

/** 活动阶段：未开始 / 报名中 / 进行中 / 已结束 */
export function activityPhase(a: Activity | Record<string, any>): {
  key: 'upcoming' | 'enrolling' | 'ongoing' | 'ended'
  label: string
} {
  const now = Date.now()
  const o = a as Record<string, any>
  const es = parseTime(o.enrolstartdatetime ?? o.ENROLSTARTDATETIME)
  const ee = parseTime(o.enrolenddatetime ?? o.ENROLENDDATETIME)
  const as = parseTime(o.startdatetime ?? o.STARTDATETIME)
  const ae = parseTime(o.enddatetime ?? o.ENDDATETIME)

  if (ee && now > ee.getTime()) {
    if (ae && now > ae.getTime()) return { key: 'ended', label: '已结束' }
    return { key: 'ongoing', label: '已截止报名' }
  }
  if (es && now < es.getTime()) return { key: 'upcoming', label: '未开始报名' }
  return { key: 'enrolling', label: '报名中' }
}

/** 人可读的剩余时间 */
export function relativeFromNow(target: Date | null): string {
  if (!target) return ''
  const diff = target.getTime() - Date.now()
  if (diff <= 0) return '已到时间'
  const m = Math.floor(diff / 60000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  if (d > 0) return `${d} 天 ${h} 小时`
  if (h > 0) return `${h} 小时 ${mm} 分`
  return `${mm} 分钟`
}

/* ---------------- 我的活动 / 学时（第二批抓包实测） ---------------- */

/**
 * 学时总览。data: { xh, xzb, hdnum, xm, zjf, jf, nj, avatar, hdrc[] }
 * hdnum=参与活动数，jf=积分，hdrc=活动日程（含 SPZT 审核状态）
 */
/* ---------------- 组织 ---------------- */

export interface MyOrg {
  zzbh: string
  zzmc: string
  zzlogo?: string
}

/** 我加入的组织。接口末尾会带一个全 null 的占位对象，要过滤掉 */
export async function getMyOrgs(): Promise<MyOrg[]> {
  const resp = await req<ApiResp<any[]>>('/wxController/userOrg', {
    params: { userId: currentUid.value, hasRole: 1, type: 1 },
    cookie: currentCookie.value
  })
  const arr = Array.isArray(resp.data) ? resp.data : []
  return arr
    .filter((o: any) => o && o.zzbh && o.zzmc)
    .map((o: any) => ({
      zzbh: String(o.zzbh),
      zzmc: String(o.zzmc),
      zzlogo: o.zzlogo || ''
    }))
}

/** 组织详情。isAdmin 由服务端判定，决定能否看全班成绩单 */
export async function getOrgDetail(zzbh: string): Promise<any | null> {
  const resp = await req<ApiResp<any>>('/zzglNewService/orgDetail', {
    params: { zzbh, token: currentUid.value },
    cookie: currentCookie.value
  })
  return resp.data || null
}

/** 组织成员：mem 里 JSMC 是职务（班长/团支书/辅导员/学生） */
export async function getOrgMembers(
  zzbh: string,
  pageIndex = 0
): Promise<{ mem: any[]; auth: any[] }> {
  const resp = await req<ApiResp<{ mem: any[]; auth: any[] }>>('/wxController/orgMem', {
    params: { userId: currentUid.value, zzbh, pageIndex },
    cookie: currentCookie.value
  })
  return {
    mem: Array.isArray(resp.data?.mem) ? resp.data!.mem : [],
    auth: Array.isArray(resp.data?.auth) ? resp.data!.auth : []
  }
}

/**
 * 班级二课成绩单。
 * 返回项无排名字段，需要前端按 ALLXS（总学时）排序。
 * 字段：XH 学号 / XM 姓名 / SUMXS 基础 / SUMFZXS 发展 / ALLXS 总计
 */
export async function getOrgScores(zzbh: string, page = 0): Promise<any[]> {
  const resp = await req<ApiResp<any[]>>('/stuInfoService/getOrgCj', {
    method: 'POST',
    form: { page: String(page), zzbh, userId: currentUid.value },
    cookie: currentCookie.value
  })
  return Array.isArray(resp.data) ? resp.data : []
}

export async function getMem(): Promise<any> {
  const resp = await req<ApiResp<any>>('/userService/getMem', {
    method: 'POST',
    form: { userId: currentUid.value },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '获取学时失败')
  return resp.data
}

/** 我的活动。isTeam: 0=个人 1=组队 */
export async function getMyActivities(pageIndex = 0, isTeam = 0): Promise<any[]> {
  const resp = await req<ApiResp<any[]>>('/acinfoService/MyActivity', {
    method: 'POST',
    form: { pageIndex, isTeam, userId: currentUid.value },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '获取我的活动失败')
  return resp.data || []
}

/** 已报名但还没评价的活动 */
export async function getMyPendingEval(pageIndex = 0): Promise<any[]> {
  const resp = await req<ApiResp<any[]>>('/acinfoService/MyActivityByPj', {
    method: 'POST',
    form: { pageIndex, userId: currentUid.value },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '获取待评价活动失败')
  return resp.data || []
}

/** 按学时数筛选我的活动，hdxs 为学时值 */
export async function getMyByHdxs(hdxs: number, pageIndex = 0): Promise<any[]> {
  const resp = await req<ApiResp<any[]>>('/acinfoService/MyActivityByHdxs', {
    method: 'POST',
    form: { pageIndex, hdxs, userId: currentUid.value },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '查询失败')
  return resp.data || []
}

/**
 * 个人成绩明细（已认定学时的活动）
 * data: [{ hdmc, xnxq, id, xs, jx, fzxs, zxlx, px }]  xs=学时，jx=参与/参与奖
 */
export async function getGradeList(type = 0): Promise<any[]> {
  const resp = await req<ApiResp<any[]>>('/wxController/getGrcjList', {
    params: { openId: currentUid.value, type },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '获取成绩失败')
  return resp.data || []
}

/* ---------------- 评价（第四批抓包实测） ---------------- */

export interface PjTag {
  value: string
  key: string
}

/** 评价标签字典，全站通用 */
export async function getPjTags(): Promise<PjTag[]> {
  const resp = await req<ApiResp<PjTag[]>>('/acinfoService/getPjBq', {
    method: 'POST',
    form: { userId: currentUid.value },
    cookie: currentCookie.value
  })
  return resp.data || []
}

/** 课程标签（多数活动为 null） */
export async function getKcBq(hdbh: string): Promise<any> {
  const resp = await req<ApiResp<any>>('/acinfoService/getKcBq', {
    method: 'POST',
    form: { hdbh },
    cookie: currentCookie.value
  })
  return resp.data
}

/**
 * 活动签到记录。
 * qdcs = 签到次数，qddata = 明细（CYRXM 姓名 / CYR 学号 / CYSJ 签到时间 / QTSJ 签退时间 / REMARK）
 * 注意 page 从 1 开始，不是 0。
 */
export async function getPersonQdJl(
  hdbh: string,
  page = 1
): Promise<{ count: number; list: any[] }> {
  const resp = await req<ApiResp<{ qdcs: number; qddata: any[] }>>(
    '/acinfoService/getPersonQdJl',
    {
      method: 'POST',
      form: { hdbh, page: String(page), zzbh: '', userId: currentUid.value },
      cookie: currentCookie.value
    }
  )
  return {
    count: Number(resp.data?.qdcs || 0),
    list: Array.isArray(resp.data?.qddata) ? resp.data!.qddata : []
  }
}

/** 关注 / 取消关注活动：optype 1=关注，0=取消 */
export async function subscribeActivity(hdbh: string, on: boolean): Promise<boolean> {
  const resp = await req<ApiResp<string>>('/hdinfo/subcribeHd', {
    method: 'POST',
    form: { openid: currentUid.value, hdbh, optype: on ? '1' : '0' },
    cookie: currentCookie.value
  })
  return resp.code === 200
}

/**
 * 扫码签到 / 签退。
 * 注意 userno 在 **URL query**，content 在 body，与其它接口的传参位置不同。
 * content 直接取自签到二维码里的 URL query，服务端会校验有效期。
 *
 * 传 uid/cookie 时代表「替别的账号签」：同一张码、不同的 userno，
 * 多账号一起签就靠这个。
 */
export async function activitySignInOut(
  content: string,
  opts?: { uid?: string; cookie?: string }
): Promise<{ ok: boolean; msg: string }> {
  const resp = await req<ApiResp<string>>('/wxController/activitySignInorOut', {
    method: 'POST',
    params: { userno: opts?.uid || currentUid.value },
    form: { content },
    cookie: opts?.cookie ?? currentCookie.value,
    uid: opts?.uid
  })
  if (resp.code === 200) return { ok: true, msg: resp.msg || '签到成功' }
  return { ok: false, msg: resp.msg || '签到失败' }
}

/**
 * content 里编码了过期时间（与学校前端同一套算法）：
 * 尾部 [-3,]=起点 t，[-6,-3]=长度 e，[t,t+e]=毫秒偏移，[t+e+1,t+e+3]=单位秒，
 * 过期时刻 = 2018-01-01 + 偏移 + 单位*1000。
 */
export function signContentExpireAt(content: string): Date | null {
  try {
    const len = content.length
    const t = parseInt(content.substring(len - 3, len), 10)
    const e = parseInt(content.substring(len - 6, len - 3), 10)
    if (Number.isNaN(t) || Number.isNaN(e)) return null
    const offset = parseInt(content.substring(t, e + t), 10)
    const unit = parseInt(content.substring(t + e + 1, t + e + 3), 10)
    if (Number.isNaN(offset)) return null
    const base = Date.parse('2018/01/01 00:00:00'.replace(/-/g, '/'))
    return new Date(base + offset + (Number.isNaN(unit) ? 0 : unit) * 1000)
  } catch {
    return null
  }
}

/**
 * 查询我对某活动的评价。
 * data 为 null 表示尚未评价；为数组表示已评价（含 star / evaluate / pjbq）
 */
export async function getMyEvaluate(acid: string): Promise<any | null> {
  const resp = await req<ApiResp<any[]>>('/wxController/getAEvaluate', {
    method: 'POST',
    form: { openid: currentUid.value, acid, type: 3 },
    cookie: currentCookie.value
  })
  if (resp.code !== 200) throw new Error(resp.msg || '查询评价失败')
  const list = resp.data
  return Array.isArray(list) && list.length ? list[0] : null
}

export interface SubmitEvalParams {
  acid: string
  star: number
  evaluate: string
  /** 标签 key 数组，逗号拼接后提交 */
  pjbq?: string[]
  bq?: string
}

/** 提交评价。注意：活动未进行"结果认定"时服务端会返回 500 */
export async function submitEvaluate(p: SubmitEvalParams): Promise<{ ok: boolean; msg: string }> {
  const form: Record<string, string> = {
    evaluate: p.evaluate,
    star: String(p.star),
    openid: currentUid.value,
    acid: p.acid,
    bq: p.bq || '',
    pjbq: (p.pjbq || []).join(',')
  }
  const resp = await req<ApiResp<any>>('/wxController/submitEvaluate', {
    method: 'POST',
    form,
    cookie: currentCookie.value
  })
  if (resp.code === 200) return { ok: true, msg: '评价成功' }
  return { ok: false, msg: resp.msg || '评价失败' }
}
