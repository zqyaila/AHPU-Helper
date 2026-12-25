/**
 * localStorage 空间回收。
 *
 * 配额满时 setItem 会直接抛异常。以前的写法是「先砍掉最旧的收藏再重试」——
 * 那是把用户手动攒的东西当成垃圾扔掉，越存越少，看起来就是收藏被清空。
 * 正确顺序是：先回收**删了会自动重新生成**的缓存，收藏、设置、提醒一律不动。
 */

/** 可回收的缓存（level 越小越先删） */
const RECLAIM: { base: string; level: 1 | 2 }[] = [
  // 签到码：过期就没用，重新扫一次即可
  { base: 'erke.signcodes.v1', level: 1 },
  // 我的活动：进详情页/接口拉取会重建
  { base: 'erke.myacts.v1', level: 1 },
  // 班级成绩单的本地累积：删了会重新累积，只是少了历史补全
  { base: 'erke.orgscores.v1', level: 2 }
]

/** 坏数据备份：只在排查时有用，随时可以丢 */
const CORRUPT_PREFIX = 'erke.favorites.v1.corrupt.'

function allKeys(): string[] {
  const out: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k) out.push(k)
    }
  } catch {
    /* 读不到就当作没有 */
  }
  return out
}

function drop(k: string): number {
  try {
    const v = localStorage.getItem(k)
    localStorage.removeItem(k)
    // UTF-16，按字符数 ×2 粗估字节
    return (v?.length || 0) * 2
  } catch {
    return 0
  }
}

/**
 * 回收缓存腾空间。
 *
 * @param level 1 = 只删随时能重建的（默认）；2 = 连成绩单累积也删
 * @returns 释放的字节数（粗估）
 */
export function freeCacheSpace(level: 1 | 2 = 1): number {
  let freed = 0
  for (const k of allKeys()) {
    if (k.startsWith(CORRUPT_PREFIX)) freed += drop(k)
  }
  for (const item of RECLAIM) {
    if (item.level > level) continue
    for (const k of allKeys()) {
      if (k === item.base || k.startsWith(item.base + '.')) freed += drop(k)
    }
  }
  return freed
}

/** 当前 localStorage 占用（粗估字节），设置页可以展示 */
export function storageUsage(): number {
  let n = 0
  for (const k of allKeys()) {
    try {
      n += (k.length + (localStorage.getItem(k)?.length || 0)) * 2
    } catch {
      /* 忽略 */
    }
  }
  return n
}
