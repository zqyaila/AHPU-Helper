/**
 * 校园凭据（CASTGC / 新教务 xjwxt 会话 Cookie / 请假 cookie），**按账号分开存**。
 *
 * 为什么按账号存：认证中心的 CASTGC 一台设备只有一份，切到别人那儿票据就变了；
 * 但只要票据还在有效期内，切回来时应该能直接用，而不是每次都让用户重新登录。
 * 所以这里以 uid 为键各存一份，切账号时换成那个人的那份；真过期了，
 * ensureJw / ensureLeave 换票失败会走「静默续登」或提示重登。
 *
 * 存 localStorage：都是会话凭据不是密码；清 App 数据即失效。
 */
import { reactive } from 'vue'
import { accountState, currentAccount, currentUid, onAccountSwitch } from './account'
import { bucket, persistCampus as persist, verifiedRecord, CAMPUS_CACHE_KEYS } from './campusRecords'
export { LEAVE_CACHE_KEY } from './campusRecords'

export interface CampusCred {
  /** 这份凭据属于哪个二课账号 */
  owner: string
  ownerXh: string
  jwXh: string
  castgc: string
  /** 旧教务（app-ws）token/secret，仅历史数据保留 */
  jwToken: string
  jwSecret: string
  /** 旧教务 WebVPN Cookie（历史数据） */
  jwCookies: string
  /** 新教务系统（xjwxt.ahpu.edu.cn）的会话 Cookie 字符串；WebVPN 模式下是网关 Cookie */
  xjwSess: string
  /** 新教务会话走的通道：'webvpn' = WebVPN 网关；'direct' / 空 = 校园网直连 */
  xjwVia: string
  leaveCookie: string
  name: string
  no: string
  depart: string
  jwError: string
  leaveError: string
  /** 各凭据的取得时间，用来判断"还没过期" */
  jwAt: number
  leaveAt: number
  updatedAt: number
}

const EMPTY: CampusCred = {
  owner: '',
  ownerXh: '',
  jwXh: '',
  castgc: '',
  jwToken: '',
  jwSecret: '',
  jwCookies: '',
  xjwSess: '',
  xjwVia: '',
  leaveCookie: '',
  name: '',
  no: '',
  depart: '',
  jwError: '',
  leaveError: '',
  jwAt: 0,
  leaveAt: 0,
  updatedAt: 0
}

/** 请假 MOD_AUTH_CAS 有效期 3 天，留 1 小时余量 */
const LEAVE_TTL = 3 * 24 * 3600_000 - 3600_000
/** 教务 token 实测 12 小时以上仍可用，按 12 小时算保守值 */
const JW_TTL = 12 * 3600_000

export const campus = reactive<CampusCred>({ ...EMPTY })

/** 只有曾在修复版核实过二课身份的账号才可本地快切。旧记录必须先由本人确认。 */
export function canQuickSwitch(uid: string): boolean {
  return verifiedRecord(accountState.accounts.find(a => a.uid === uid))
}

/** 把某人的凭据搬进响应式对象 */
function hydrate(uid: string) {
  Object.assign(campus, EMPTY, canQuickSwitch(uid) ? bucket[uid] : {})
}

export function ownsCampus(): boolean {
  return !!campus.ownerXh && !!currentUid.value && campus.owner === currentUid.value &&
    campus.ownerXh === currentAccount.value?.xh?.trim()
}

/** 首次载入：用当前账号那份 */
hydrate(currentUid.value)

export function saveCampus(patch: Partial<CampusCred>) {
  const uid = patch.owner || campus.owner || currentUid.value
  if (patch.jwToken || patch.jwSecret || patch.xjwSess) {
    if (!('jwAt' in patch)) patch = { ...patch, jwAt: Date.now() }
  }
  if (patch.leaveCookie) {
    if (!('leaveAt' in patch)) patch = { ...patch, leaveAt: Date.now() }
  }
  if (!uid || uid !== currentUid.value) return
  if (patch.ownerXh && patch.ownerXh !== currentAccount.value?.xh?.trim()) return
  if (patch.ownerXh && patch.ownerXh !== campus.ownerXh) Object.assign(campus, EMPTY)
  Object.assign(campus, patch, { owner: uid, updatedAt: Date.now() })
  if (uid) bucket[uid] = { ...campus, owner: uid }
  persist()
}

/** 只清当前账号这份 */
export function clearCampus() {
  const uid = campus.owner || currentUid.value
  if (uid) delete bucket[uid]
  Object.assign(campus, EMPTY)
  persist()
}

/** 退出登录：所有账号的凭据一起清 */
export function clearAllCampus() {
  for (const k of Object.keys(bucket)) delete bucket[k]
  Object.assign(campus, EMPTY)
  persist()
  try {
    for (const k of CAMPUS_CACHE_KEYS) localStorage.removeItem(k)
  } catch {
    /* 忽略 */
  }
}

/**
 * 换账号：换上那个人的凭据（不是清空）。
 *
 * 凭证还在有效期内就直接可用；过期了 ensure* 会自己续，续不上才提示重登。
 * 同一个人只是换了 uid（rebindUid）时，把那份记录改名即可。
 */
onAccountSwitch((uid, prev, rebound) => {
  // 删除 A 后自动切到 B 与 A 本人改绑 UID 不同，只有显式改绑才能迁移凭据。
  if (prev && bucket[prev] && (rebound || !accountState.accounts.some(a => a.id === prev))) {
    if (rebound && uid) bucket[uid] = { ...bucket[prev], owner: uid }
    delete bucket[prev]
    persist()
  }

  hydrate(uid)
})

/** 教务凭据（xjwxt 会话 Cookie）是否还在有效期 */
export function jwReady(): boolean {
  return ownsCampus() && campus.jwXh === campus.ownerXh && !!campus.xjwSess &&
    campus.jwAt > 0 && Date.now() - campus.jwAt < JW_TTL
}

/** 请假凭据是否还在有效期 */
export function leaveReady(): boolean {
  return ownsCampus() && !!campus.leaveCookie && (!campus.leaveAt || Date.now() - campus.leaveAt < LEAVE_TTL)
}

/** 设备标识：请假详情/提交都要带，同一设备保持一致即可 */
const DEV_KEY = 'erke.deviceId'

export function deviceId(): string {
  let v = ''
  try {
    v = localStorage.getItem(DEV_KEY) || ''
  } catch {
    v = ''
  }
  if (!v) {
    const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
    v = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    try {
      localStorage.setItem(DEV_KEY, v)
    } catch {
      /* 忽略 */
    }
  }
  return v
}
