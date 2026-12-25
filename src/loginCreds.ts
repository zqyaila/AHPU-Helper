/**
 * 登录页的「选账号自动填充」。
 *
 * 密码本身不经手网页层：原生把它存在应用私有的 SharedPreferences 里，
 * 这里只拿得到「有哪些学工号、绑在哪个 uid 上」，点一下再让原生去填。
 * 这样即使有人打开调试工具，也翻不到任何一条密码。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

const CasLogin = registerPlugin<any>('CasLogin')

export const credSupported = Capacitor.isNativePlatform()

export interface CredEntry {
  /** 学校认证页里输入的学工号 */
  user: string
  /** 登录成功后绑定的账号 uid（没绑定过为空） */
  uid: string
  /** 最后一次使用时间 */
  at: number
}

export interface CredState {
  items: CredEntry[]
  remember: boolean
}

/** 读已保存的学工号列表与「记住密码」开关状态 */
export async function readCreds(): Promise<CredState> {
  if (!credSupported) return { items: [], remember: false }
  try {
    const r = await CasLogin.creds()
    const items: CredEntry[] = Array.isArray(r?.items)
      ? r.items
          .map((x: any) => ({
            user: String(x?.user || ''),
            uid: String(x?.uid || ''),
            at: Number(x?.at) || 0
          }))
          .filter((x: CredEntry) => !!x.user)
      : []
    return { items, remember: r?.remember !== false }
  } catch {
    return { items: [], remember: false }
  }
}

export async function setRememberCred(on: boolean): Promise<void> {
  if (!credSupported) return
  try {
    await CasLogin.setRemember({ on })
  } catch {
    /* 开关写不进就维持原状 */
  }
}

/** 忘掉某个学工号的密码 */
export async function forgetCred(user: string): Promise<void> {
  if (!credSupported || !user) return
  try {
    await CasLogin.forget({ user })
  } catch {
    /* 忽略 */
  }
}

/** 删除账号时调用，连 uid 绑定一起清掉 */
export async function forgetCredOfUid(uid: string): Promise<void> {
  if (!credSupported || !uid) return
  try {
    await CasLogin.forgetUid({ uid })
  } catch {
    /* 忽略 */
  }
}

export async function clearAllCreds(): Promise<void> {
  if (!credSupported) return
  try {
    await CasLogin.clearCreds()
  } catch {
    /* 忽略 */
  }
}

/**
 * 打开登录窗口；传 uid 或 user 时原生会顺手把学工号密码填好。
 *
 * `expectXh` 是这个账号已知的学工号，优先级高于本机保存的 uid→学号 绑定：
 * 绑定可能是旧换新的残留、也可能曾绑错人，照它填密码就会用别人的账号登录。
 */
export async function openCasLogin(
  opts: {
    uid?: string
    user?: string
    expectXh?: string
    /** 账号姓名，只用于窗口顶部提示条，让人一眼看出登的是谁 */
    expectName?: string
    forceClear?: boolean
  } = {}
): Promise<{
  uid: string
  cookie: string
}> {
  return CasLogin.login({
    uid: opts.uid || '',
    user: opts.user || '',
    expectXh: opts.expectXh || '',
    expectName: opts.expectName || '',
    forceClear: !!opts.forceClear
  })
}
