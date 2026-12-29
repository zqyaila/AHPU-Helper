import { CasLogin } from '@/core/native'
import { inferCollege } from '@/data/colleges'
import { checkedIdentity, IdentityError, savedAccount, whoami } from '@/identity'
import { accountGuard, accountOf, accountState, currentUid, rebindUid, upsertAccount } from '@/store/account'
import { saveCampus } from '@/store/campus'

// 所有账号共用一个原生认证窗口。手动选择、自动续登和核验必须处于同一个临界区。
let busy = false
export function loginInProgress() { return busy }

export async function withLoginWindow<T>(run: (assertCurrent: () => void) => Promise<T>): Promise<T> {
  if (busy) throw new Error('已有登录正在进行，请稍后再试')
  busy = true
  try {
    return await run(accountGuard())
  } finally {
    busy = false
  }
}

interface LoginResult { uid: string; cookie: string; user?: string }

/** 只接受这次登录的二课身份。不得调用带自动重登、重放逻辑的业务请求。 */
export async function acceptNativeLogin(
  result: LoginResult, target: string, expected: string, assertCurrent: () => void
) {
  assertCurrent()
  const uid = String(result?.uid || '').trim()
  const cookie = String(result?.cookie || '').trim()
  if (!uid || !cookie) throw new IdentityError('没有取得登录结果，未切换账号')
  const who = await whoami(uid, cookie)
  assertCurrent()
  const profile = checkedIdentity(uid, who, expected, target)

  // 仅在本次原生登录成功后读取一次；平时切换本地账号时绝不认领设备上的登录态。
  const sso = await CasLogin.castgc().catch(() => null)
  assertCurrent()
  const selected = accountOf(target)
  if (target && (!selected || (selected.xh && selected.xh.trim() !== profile.xh))) {
    throw new IdentityError('所选账号已变化，请重新选择')
  }
  const same = selected || savedAccount(accountState.accounts, profile.xh)
  if (same && same.uid !== uid && !rebindUid(same.uid, uid, cookie)) {
    throw new IdentityError('无法安全合并账号，请核对学号')
  }
  const college = inferCollege(profile.major || '')
  upsertAccount({
    uid, cookie, xh: profile.xh, name: profile.name || same?.name,
    avatar: profile.avatar || same?.avatar, phone: profile.phone || same?.phone,
    major: profile.major || same?.major, colleges: same?.colleges?.length ? same.colleges : college ? [college] : []
  })
  if (uid !== currentUid.value) throw new IdentityError('账号已切换')
  saveCampus({ owner: uid, ownerXh: profile.xh, castgc: String(sso?.castgc || '') })
  // 必须等服务端核对完才允许更新本机绑定，不能用登录表单覆盖其他人的绑定。
  if (result.user?.trim() === profile.xh) {
    void CasLogin.bindUid({ uid, user: profile.xh }).catch(() => undefined)
  }
  return uid
}
