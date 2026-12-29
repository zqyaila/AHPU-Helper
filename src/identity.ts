/**
 * 登录成功后的身份核验。
 *
 * 为什么要单独做一步核验：判断「刚登进来的是谁」有三个候选来源，前两个都不可靠——
 *
 *   1. yb_uid（认证中心回跳参数）：只是业务侧的用户标识，账号列表里存的可能是旧值，
 *      也可能在历史上某次串号时被写成了别人。uid 相等不代表同一个人，
 *      uid 不等也不代表不是同一个人。
 *   2. 登录窗口里抓到的学工号：那只是「表单上写着什么」，页面残留值、被 CAS 直接放行
 *      （用户根本没提交）都会让它是错的。
 *   3. **服务端 userDetail 返回的学号 + 姓名**：会话 Cookie 决定它是谁，
 *      问谁答谁，唯一可信。
 *
 * 所以登录一拿到新 Cookie，先拿它问一次 userDetail，再决定这次登录算不算成功。
 * 只在原生端用（网页版会话由浏览器负责，没有跨域问题也就不需要这层）。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { accountOf, normalizeCookie } from '@/store/account'

const HOST = 'http://2ndc.ahpu.edu.cn'
const UA =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

export interface Identity {
  /** 学号，服务端为准 */
  xh: string
  /** 姓名（接口 xm） */
  name: string
  major?: string
  avatar?: string
  phone?: string
}

/** 旧的 UID 绑定不是身份证明，列表以真正显示的学号匹配。 */
export function savedAccount<T extends { uid: string; xh?: string }>(accounts: T[], user: string) {
  const xh = user.trim()
  return xh ? accounts.find(a => a.xh?.trim() === xh) : undefined
}

export class IdentityError extends Error {}

/** 不从 UID、姓名或表单推断学号。已绑定的另一人也绝不能被自动合并。 */
export function checkedIdentity(uid: string, who: Identity | null, expected = '', target = ''): Identity {
  const xh = who?.xh.trim()
  if (!uid || !who || !xh) throw new IdentityError('暂时无法核实二课学号，未切换账号，请稍后重试')
  if (expected.trim() ? expected.trim() !== xh : target && target !== uid) {
    throw new IdentityError('学校返回的账号与所选账号不符，未切换。请点「用其他学号登录」，核对学号后再提交')
  }
  const known = accountOf(uid)?.xh?.trim()
  if (known && known !== xh) throw new IdentityError('本机记录与学校返回的学号冲突，未覆盖原账号')
  return { ...who, xh }
}

function looksLikeHtml(s: unknown): boolean {
  if (typeof s !== 'string') return false
  const t = s.trim().slice(0, 300).toLowerCase()
  return t.startsWith('<!doctype') || t.startsWith('<html') || t.includes('login_ahpu')
}

/**
 * 用某个会话查「现在这个 Cookie 是谁」。
 *
 * @param uid    回跳带来的 yb_uid（只作为查询参数，不参与判断）
 * @param cookie 刚拿到的 JSESSIONID
 * @returns 查不到（网络问题 / 会话还没生效 / 返回非 JSON）时为 null，
 *          调用方必须把 null 当作「无法确认」，退回更保守的判断，不能当成「不是本人」。
 */
export async function whoami(uid: string, cookie: string): Promise<Identity | null> {
  if (!Capacitor.isNativePlatform()) return null
  const ck = normalizeCookie(cookie)
  if (!ck) return null
  try {
    const res = await CapacitorHttp.request({
      url: HOST + '/userService/userDetail',
      method: 'POST',
      headers: {
        'User-Agent': UA,
        Accept: '*/*',
        Referer: `${HOST}/yb/`,
        Origin: HOST,
        Cookie: ck,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
      },
      data: `userId=${encodeURIComponent(uid || '')}&orgInfo=2`,
      connectTimeout: 6000,
      readTimeout: 7000
    })
    if (res.status !== 200 || looksLikeHtml(res.data)) return null
    const d: any = typeof res.data === 'string' ? JSON.parse(res.data) : res.data
    if (!d || Number(d.code) !== 200 || !d.data) return null
    const xh = String(d.data.xh || '').trim()
    const name = String(d.data.xm || '').trim()
    if (!xh) return null
    return { xh, name, major: String(d.data.zy || ''), avatar: d.data.avatar || '', phone: d.data.phone || '' }
  } catch {
    return null
  }
}
