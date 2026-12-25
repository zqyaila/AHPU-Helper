/**
 * 按账号隔离的本地存储。
 *
 * 一个 App 里可能同时存着好几个人的登录态（自己 + 帮朋友抢）。
 * 收藏、筛选条件、提醒、我的活动缓存都是「某个人的东西」，
 * 共用一份会出现两个问题：切过去看到的是别人的收藏；
 * 自动报名拿别人的收藏去报名（用错身份，白抢）。
 *
 * 做法不改存储结构，只给 key 加账号后缀 `base.u.<uid>`。
 * 读不到时回落到旧的全局 key —— v3.15 之前只有一份数据，
 * 升级后第一次读把它挪给当时的当前账号，老用户不会觉得数据丢了。
 */
import { accountState } from './account'

/** 当前账号的隔离 key */
export function uidKey(base: string, uid?: string): string {
  const id = uid ?? accountState.currentId
  return id ? `${base}.u.${id}` : base
}

/**
 * 读一个按账号隔离的值。
 * 只有「当前账号」才认领旧的全局数据：把全局数据迁给非当前账号会把
 * 别人的收藏搬到错的账号名下。
 */
export function readScoped(base: string, uid?: string): string | null {
  const id = uid ?? accountState.currentId
  if (!id) return localStorage.getItem(base)
  const key = uidKey(base, id)
  const v = localStorage.getItem(key)
  if (v !== null) return v
  if (id !== accountState.currentId) return null
  const legacy = localStorage.getItem(base)
  if (legacy === null) return null
  try {
    localStorage.setItem(key, legacy)
    localStorage.removeItem(base)
  } catch {
    /* 配额满了就先不动旧数据，下次再试 */
  }
  return legacy
}

/**
 * 写一个按账号隔离的值。
 *
 * 返回 false 表示没写进去（几乎只有一种原因：localStorage 配额满）。
 * 调用方必须看一眼这个返回值 —— 以前它静默吞掉异常，收藏看起来存上了，
 * 重启后却没了，用户只会觉得「收藏莫名其妙消失」。
 */
export function writeScoped(base: string, value: string, uid?: string): boolean {
  try {
    localStorage.setItem(uidKey(base, uid), value)
    return true
  } catch {
    return false
  }
}

/** 删除某账号的全部数据（删账号时清理） */
export function clearScoped(base: string, uid: string) {
  try {
    localStorage.removeItem(uidKey(base, uid))
  } catch {
    /* 忽略 */
  }
}
