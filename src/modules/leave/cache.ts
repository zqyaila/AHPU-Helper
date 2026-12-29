import { accountGuard, currentAccount, currentUid } from '@/store/account'
import { campus, LEAVE_CACHE_KEY, ownsCampus } from '@/store/campus'
import type { ApplyCondition, LeaveBasic, LeaveItem } from './api'

interface LeaveSnapshot {
  info: LeaveBasic
  cond: ApplyCondition | null
  rows: LeaveItem[]
}

function readAll(): Record<string, LeaveSnapshot & { xh: string; at: number }> {
  try {
    const all = JSON.parse(localStorage.getItem(LEAVE_CACHE_KEY) || '{}')
    if (all && typeof all === 'object' && !Array.isArray(all)) return all
  } catch { /* 旧记录不可读，按无缓存处理 */ }
  return {}
}

/** 绑定到创建页面时的账号和切换次数。即使 A→B→A，也不能接受旧页面的结果。 */
export function leavePageScope() {
  const assertCurrent = accountGuard()
  const uid = currentUid.value
  const xh = currentAccount.value?.xh?.trim()
  // 只有两边的标识明确相等才缓存。请假系统若返回内部 ID，宁可不缓存。
  function matches(info?: LeaveBasic) {
    return !!uid && !!xh && ownsCampus() && xh === campus.ownerXh &&
      typeof info?.no === 'string' && info.no.trim() === xh
  }
  return {
    assertCurrent,
    read(): LeaveSnapshot | null {
      assertCurrent()
      const hit = readAll()[uid]
      return hit && hit.xh === xh && matches(hit.info) && Array.isArray(hit.rows) ? hit : null
    },
    write(value: LeaveSnapshot) {
      assertCurrent()
      if (!matches(value.info)) return
      const all = readAll()
      all[uid] = { ...value, xh, at: Date.now() }
      try { localStorage.setItem(LEAVE_CACHE_KEY, JSON.stringify(all)) } catch { /* 缓存失败不影响显示 */ }
    }
  }
}
