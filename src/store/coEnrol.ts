/**
 * 共同报名：自己报名时，顺手用其他已登录账号也报一遍。
 *
 * 帮朋友抢的场景里，最常做的是「我点报名，顺便把他一起报上」。
 * 这里只做「一次报名动作的横向扩散」，不涉及排队：
 * - 每个账号必须用自己的 cookie（`enrol(acid, cy, { uid, cookie })`），否则会串号
 * - 非当前账号会话失效时**不做**静默重登（CAS 里那份会话属于当前账号），
 *   只把结果标成「登录已失效」，提示切过去刷新登录
 * - 配置是设备级的（不跟账号），因为"我要带上谁"是这台手机上的使用习惯，
 *   跟当前登录的是谁无关
 */
import { computed, reactive, watch } from 'vue'
import { accountState, currentAccount } from '@/store/account'
import { enrol } from '@/api'
import type { EnrolResult } from '@/api'

const KEY = 'erke.coenrol.v1'

interface CoConfig {
  /** 总开关：关掉后点报名只报自己 */
  on: boolean
  /** 明确排除的账号 uid（开关开着也不带上） */
  skip: string[]
}

function read(): CoConfig {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { on: true, skip: [] }
    const o = JSON.parse(raw) || {}
    return {
      on: o.on !== false,
      skip: Array.isArray(o.skip) ? o.skip.filter((x: any) => typeof x === 'string') : []
    }
  } catch {
    return { on: true, skip: [] }
  }
}

export const coEnrol = reactive<CoConfig>(read())

watch(
  coEnrol,
  (v) => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ on: v.on, skip: v.skip }))
    } catch {
      /* 存不上最多下次回到默认值 */
    }
  },
  { deep: true }
)

/** 除当前账号以外的账号，按最近使用排序 */
export const partnerAccounts = computed(() =>
  accountState.accounts
    .filter((a) => a.id !== currentAccount.value?.id)
    .sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))
)

/** 这次真正会一起报的账号 */
export const activePartners = computed(() =>
  coEnrol.on ? partnerAccounts.value.filter((a) => !coEnrol.skip.includes(a.uid)) : []
)

export function setCoEnrol(on: boolean) {
  coEnrol.on = on
}

export function togglePartner(uid: string) {
  const i = coEnrol.skip.indexOf(uid)
  if (i >= 0) coEnrol.skip.splice(i, 1)
  else coEnrol.skip.push(uid)
}

export function isPartnerOn(uid: string): boolean {
  return !coEnrol.skip.includes(uid)
}

export interface CoResult {
  uid: string
  name: string
  ok: boolean
  /** 服务端说"已经报过了"，也算达成目的 */
  already: boolean
  msg: string
}

const ALREADY = /已报名|已参加|已经报名|重复报名/

/** 单人超时：宁可标"超时"也不能让整个报名按钮一直转 */
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let done = false
    const t = setTimeout(() => {
      if (!done) {
        done = true
        resolve(fallback)
      }
    }, ms)
    p.then((v) => {
      if (!done) {
        done = true
        clearTimeout(t)
        resolve(v)
      }
    }).catch(() => {
      if (!done) {
        done = true
        clearTimeout(t)
        resolve(fallback)
      }
    })
  })
}

function pickMsg(e: any): string {
  const m = String(e?.message || '')
  if (e?.name === 'SessionExpiredError' || /登录|会话|操作受限|联系管理员/.test(m)) {
    return '登录已失效，切过去点「刷新登录」'
  }
  return m || '请求失败'
}

/**
 * 用其他账号把这一个活动报一遍（并发）。
 * 调用方负责先把自己报上；这里只处理"帮别人"的部分。
 */
export async function coEnrolActivity(acid: string, uids?: string[]): Promise<CoResult[]> {
  // 传了 uid 列表时按 uid 找（自动报名扩散时"我"可能是别的账号），
  // 没传就按当前账号的勾选来
  const list = uids
    ? accountState.accounts.filter((a) => uids.includes(a.uid))
    : activePartners.value
  if (!list.length) return []

  const tasks = list.map(async (a): Promise<CoResult> => {
    const base = { uid: a.uid, name: a.name || String(a.xh || a.uid).slice(-4) }
    const fail = (msg: string): CoResult => ({ ...base, ok: false, already: false, msg })
    const run = (async (): Promise<CoResult> => {
      try {
        const r: EnrolResult = await enrol(acid, [], { uid: a.uid, cookie: a.cookie })
        const already = ALREADY.test(r.status)
        return { ...base, ok: r.ok || already, already, msg: r.status }
      } catch (e: any) {
        return fail(pickMsg(e))
      }
    })()
    return withTimeout(run, 9000, fail('请求超时'))
  })

  return Promise.all(tasks)
}

/** 把结果拼成一句能直接丢给 toast 的话 */
export function summarizeCoResults(res: CoResult[]): string {
  if (!res.length) return ''
  const okN = res.filter((r) => r.ok).length
  if (okN === res.length) {
    const again = res.every((r) => r.already)
    return again ? `另 ${okN} 个账号本来就已经报上了` : `另 ${okN} 个账号也已报名`
  }
  const bad = res.filter((r) => !r.ok)
  const head = okN ? `另 ${okN} 个已报上` : '其他账号都没报上'
  // 只列前两个失败，避免 toast 太长看不完
  const detail = bad
    .slice(0, 2)
    .map((r) => `${r.name}：${r.msg}`)
    .join('；')
  return `${head}；${detail}${bad.length > 2 ? ` 等 ${bad.length} 个失败` : ''}`
}
