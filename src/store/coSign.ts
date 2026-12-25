/**
 * 共同签到：自己扫一次签到码，这台手机上其他已登录的账号一起签。
 *
 * 场景很具体：一个寝室互相帮忙，一个人到现场扫码，其他人懒得再切三次账号。
 *
 * 几个刻意为之的决定：
 * - **默认复用「共同报名」的勾选**：报名和签到通常是同一批人，两套名单容易记不清。
 *   但签到经常是「一个人扫码、全寝室都蹭」，所以另给一个开关
 *   `coSign.all`：打开后绕开勾选，除自己外所有已登录账号一律带上。
 * - **并发**：自己的和别人的请求同时发，谁先回来算谁。串行发一遍等于让人多等三倍。
 * - **每个账号必须用自己的 cookie + userno**：串号就是替别人签到别人身上。
 * - 别人会话过期时**不做**静默重登（CAS 里那份会话属于当前账号），
 *   只把那一条标成「登录已失效」，提醒切过去刷新登录。
 * - 别人没报名这个活动、或二维码对别的账号无效时，那一条单独失败，不影响其余人。
 */
import { computed, reactive, watch } from 'vue'
import { accountState } from '@/store/account'
import { activePartners, partnerAccounts } from '@/store/coEnrol'
import { activitySignInOut } from '@/api'

const CFG_KEY = 'erke.cosign.v1'

interface SignConfig {
  /**
   * true：签到时带上**这台手机上所有**已登录账号，无视共同报名里的勾选与总开关。
   * false：沿用共同报名勾选的那几个（默认，和以前一致）。
   *
   * 设备级配置，不跟账号走——「扫一次全都签」是这台手机的使用习惯。
   */
  all: boolean
}

function readCfg(): SignConfig {
  try {
    const raw = localStorage.getItem(CFG_KEY)
    if (!raw) return { all: false }
    const o = JSON.parse(raw) || {}
    return { all: o.all === true }
  } catch {
    return { all: false }
  }
}

export const coSign = reactive<SignConfig>(readCfg())

watch(
  coSign,
  (v) => {
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify({ all: v.all }))
    } catch {
      /* 存不上最多下次回到默认值 */
    }
  },
  { deep: true }
)

export function setCoSignAll(v: boolean) {
  coSign.all = v
}

/** 这次真正会跟着一起签的账号 */
export const signTargets = computed(() =>
  coSign.all ? partnerAccounts.value : activePartners.value
)

export interface CoSignResult {
  uid: string
  name: string
  ok: boolean
  /** 服务端说「已经签过了」，也算达成目的 */
  already: boolean
  msg: string
}

/** 签到类文案：学校没给统一错误码，宁可认宽 */
const ALREADY = /已签到|已经签到|重复签到|请勿重复|签过/

/** 服务端的「已经签过了」也当成成功，页面据此决定要不要提示失败 */
export function isAlreadySigned(msg: string): boolean {
  return ALREADY.test(String(msg || ''))
}

/** 单人超时：宁可标「超时」，也不能让扫码后的提示框一直不来 */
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
 * 用其他账号把这张签到码签一遍（并发）。
 * 调用方负责自己的那次请求；这里只处理「帮别人」的部分。
 */
export async function coSignIn(content: string): Promise<CoSignResult[]> {
  const list = signTargets.value
  if (!list.length || !content) return []

  const tasks = list.map(async (a): Promise<CoSignResult> => {
    const base = { uid: a.uid, name: a.name || String(a.xh || a.uid).slice(-4) }
    const fail = (msg: string): CoSignResult => ({ ...base, ok: false, already: false, msg })
    const run = (async (): Promise<CoSignResult> => {
      try {
        const r = await activitySignInOut(content, { uid: a.uid, cookie: a.cookie })
        const already = ALREADY.test(r.msg)
        return { ...base, ok: r.ok || already, already, msg: r.msg }
      } catch (e: any) {
        return fail(pickMsg(e))
      }
    })()
    return withTimeout(run, 9000, fail('请求超时'))
  })

  return Promise.all(tasks)
}

/** 把结果拼成一句能直接丢给提示框的话 */
export function summarizeSignResults(res: CoSignResult[]): string {
  if (!res.length) return ''
  const okN = res.filter((r) => r.ok).length
  if (okN === res.length) {
    const again = res.every((r) => r.already)
    return again ? `另 ${okN} 个账号本来就已经签过` : `另 ${okN} 个账号也签到了`
  }
  const bad = res.filter((r) => !r.ok)
  const head = okN ? `另 ${okN} 个账号签到了` : '其他账号都没签上'
  // 只列前两个失败，太长看不完
  const detail = bad
    .slice(0, 2)
    .map((r) => `${r.name}：${r.msg}`)
    .join('；')
  return `${head}；${detail}${bad.length > 2 ? ` 等 ${bad.length} 个失败` : ''}`
}

/** 现在这张手机上会有几个人跟着一起签（给设置页做提示用） */
export function coSignCount(): number {
  return accountState.accounts.length > 0 ? signTargets.value.length : 0
}

/** 一共登录了几个其他账号（用于说明「全部」到底几个） */
export function otherAccountCount(): number {
  return accountState.accounts.length > 1 ? accountState.accounts.length - 1 : 0
}
