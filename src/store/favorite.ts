/**
 * 活动收藏 —— 按账号各存一份。
 *
 * 存的是活动快照（整个 Activity），不是只存 acid：
 * 收藏列表要能离线渲染卡片，也要能在不请求接口的情况下判断"还没到报名时间"。
 * 快照会在每次进详情页、以及自动报名成功后刷新。
 *
 * 多账号：key 带账号后缀（见 ns.ts）。帮朋友抢时，他的收藏放在他的名下，
 * 自动报名用他自己的 cookie 去打；切换账号看到的就是他自己那份收藏。
 */
import type { Activity } from '@/api/types'
import { parseTime } from '@/api'
import { accountState } from './account'
import { readScoped, writeScoped } from './ns'
import { freeCacheSpace } from './space'

export interface AutoEnrolResult {
  at: number
  ok: boolean
  msg: string
  /** 由后台闹钟执行（区别于 App 前台定时器执行） */
  background?: boolean
  /** 已尝试次数 */
  attempts?: number
  /**
   * enrol = 终态结果（成功或不再重试的失败）
   * warm = 开抢前会话预热/续期的结果（不参与报名状态判断，v3.15 起不再写入，仅兼容旧数据）
   * retry = 可重试的临时失败，轮询会继续（如「服务器繁忙」），界面显示"正在重试"
   * fatal = 明确失败且重试无用（名额已满、参数错、登录失效），已停止
   */
  kind?: 'enrol' | 'warm' | 'retry' | 'fatal'
}

export interface Favorite {
  acid: string
  /** 收藏者（账号 uid）。帮朋友收藏时这里不是当前账号 */
  uid: string
  name: string
  /** 报名开始/结束时间，原样保存接口字符串 */
  enrolStart?: string
  enrolEnd?: string
  actStart?: string
  /** 活动快照，用于离线渲染卡片 */
  snap: Activity
  /** 开抢时自动报名 */
  autoEnrol: boolean
  createdAt: number
  /** 最近一次自动报名的结果；有值且 at >= 报名开始时间表示已处理过 */
  result?: AutoEnrolResult
}

const KEY = 'erke.favorites.v1'
/** 收藏无上限会撑爆 localStorage（每条含 body 等长字段，先剥掉再存） */
const MAX = 200

type Map_ = Record<string, Favorite>

/**
 * 上一次写入有没有真的落盘。
 *
 * 配额满时 localStorage.setItem 会抛异常，以前这里 catch 掉就当没发生，
 * 收藏在内存里是「已收藏」，重启后又没了 —— 用户看到的就是「莫名消失」。
 * 现在写失败会置这个标志，界面据此提示，别再假装成功。
 */
let saveFailed = false

export function favoriteSaveFailed(): boolean {
  return saveFailed
}

export function clearFavoriteSaveError() {
  saveFailed = false
}

/**
 * 这个账号的数据解析不出来（写坏了 / 被截断）。
 * 标记后禁止「用空集合覆盖原文」，否则一次读失败就会把剩下能救的数据一起抹掉。
 */
const broken = new Set<string>()

function curUid(): string {
  return accountState.currentId || ''
}

/** 坏数据先备份，再当空处理；只留最近两份，别让备份本身撑爆配额 */
function backupCorrupt(id: string, raw: string) {
  try {
    const prefix = `${KEY}.corrupt.${id}.`
    const k = `${prefix}${Date.now()}`
    localStorage.setItem(k, raw.slice(0, 120_000))
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(prefix)) keys.push(key)
    }
    keys.sort()
    while (keys.length > 2) {
      const old = keys.shift()
      if (old) localStorage.removeItem(old)
    }
  } catch {
    /* 备份失败也要继续，不能因此卡住读写 */
  }
}

function readAll(uid?: string): Map_ {
  const id = uid ?? curUid()
  let raw: string | null = null
  try {
    raw = readScoped(KEY, id)
  } catch {
    return {}
  }
  if (!raw) return {}
  try {
    const map = JSON.parse(raw) || {}
    // 收藏者一律归位到「这条数据所在的目录」：历史数据里可能留着旧 uid，
    // 照它去删/去报名会跑偏（删错目录、拿别人的身份发请求）。
    for (const k of Object.keys(map)) {
      if (map[k]) map[k].uid = id
    }
    return map
  } catch {
    backupCorrupt(id, raw)
    broken.add(id)
    return {}
  }
}

/**
 * 写回。返回是否真的写进去了。
 *
 * 配额满时**先回收可再生的缓存**（签到码、我的活动、坏数据备份），
 * 绝不砍收藏本身 —— 收藏是用户手动攒的，删了就找不回来。
 */
function writeAll(map: Map_, uid?: string): boolean {
  const id = uid ?? curUid()
  const sorted = Object.values(map)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX)

  // 原文坏了、这次又是空集合：别覆盖，留着等用户下次正常写入
  if (broken.has(id) && sorted.length === 0) {
    saveFailed = true
    return false
  }

  const next: Map_ = {}
  for (const f of sorted) next[f.acid] = f
  const payload = JSON.stringify(next)

  if (writeScoped(KEY, payload, id)) {
    saveFailed = false
    broken.delete(id)
    return true
  }

  // 第一次失败：先回收随时能重建的缓存
  freeCacheSpace(1)
  if (writeScoped(KEY, payload, id)) {
    saveFailed = false
    broken.delete(id)
    return true
  }

  // 还不够：连成绩单累积也回收（下次进成绩单会重新拉）
  freeCacheSpace(2)
  if (writeScoped(KEY, payload, id)) {
    saveFailed = false
    broken.delete(id)
    return true
  }

  saveFailed = true
  return false
}

/**
 * 详情页的 ac 字段很多很长（body 可能是整段 HTML），收藏只需要卡片要用的那些。
 * 不裁剪的话，收藏几十个活动就能把 localStorage 顶到配额。
 */
function slim(a: any): Activity {
  const pick = [
    'acid', 'name', 'zzmc', 'sqdw', 'hdjbmc', 'hdlx', 'ekey', 'hdxs', 'mxdx',
    'xq', 'location', 'logo', 'hb', 'startdatetime', 'enddatetime',
    'enrolstartdatetime', 'enrolenddatetime', 'pubdatetime', 'bmcount', 'bmrs'
  ]
  const out: any = {}
  for (const k of pick) {
    if (a[k] !== undefined && a[k] !== null) out[k] = a[k]
  }
  // 详情页返回的是大写字段，统一转小写键
  for (const k of pick) {
    const up = k.toUpperCase()
    if (a[up] !== undefined && a[up] !== null && out[k] === undefined) out[k] = a[up]
  }
  return out as Activity
}

/** 某个账号的收藏（默认当前账号），按收藏时间倒序 */
export function allFavorites(uid?: string): Favorite[] {
  return Object.values(readAll(uid)).sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * 所有账号的收藏，用于「多账号同时自动报名」。
 * 只返回还开着自动报名的，省得轮询时把无关收藏也带上。
 */
export function autoEnrolFavorites(): Favorite[] {
  const out: Favorite[] = []
  for (const acc of accountState.accounts) {
    for (const f of allFavorites(acc.uid)) {
      if (f.autoEnrol) out.push(f)
    }
  }
  return out
}

/** 某个账号当前有几个活动开着自动报名（切换面板上显示） */
export function autoEnrolCount(uid: string): number {
  return allFavorites(uid).filter((f) => f.autoEnrol).length
}

/**
 * 把「同一个人的另一条账号记录」下的收藏认领过来。
 *
 * 认证中心偶尔会给同一个人换一个 yb_uid（或者历史上串过一次号），
 * 收藏是按 uid 分目录存的，换了 uid 就读不到旧目录 —— 用户看到的就是
 * 「收藏莫名其妙全没了」，而且他多半还会把多出来的旧账号删掉，数据就此彻底丢失。
 *
 * 只在当前账号收藏为空、且存在**学号完全相同**的另一条记录时才认领；
 * 学号是唯一身份，不同 uid 同学号只可能是同一个人。源数据不删，认领失败也无损。
 *
 * @returns 认领到的条数
 */
export function adoptFavorites(xh: string, uid?: string): number {
  const id = uid ?? curUid()
  const realXh = String(xh || '').trim()
  if (!id || !realXh) return 0
  if (Object.keys(readAll(id)).length) return 0

  for (const acc of accountState.accounts) {
    if (acc.uid === id) continue
    if (String(acc.xh || '').trim() !== realXh) continue
    const other = readAll(acc.uid)
    const keys = Object.keys(other)
    if (!keys.length) continue
    const map: Map_ = {}
    for (const k of keys) map[k] = { ...other[k], uid: id }
    if (writeAll(map, id)) return keys.length
    return 0
  }
  return 0
}

export function getFavorite(acid: string, uid?: string): Favorite | null {
  return readAll(uid)[acid] || null
}

export function isFavorite(acid: string, uid?: string): boolean {
  return !!readAll(uid)[acid]
}

/** 收藏/取消收藏，返回操作后是否处于收藏状态 */
export function toggleFavorite(a: any, autoEnrol = false, uid?: string): boolean {
  const id = uid ?? curUid()
  const all = readAll(id)
  if (all[a.acid]) {
    delete all[a.acid]
    writeAll(all, id)
    return false
  }
  all[a.acid] = {
    acid: a.acid,
    uid: id,
    // 列表接口是小写 name，详情接口是大写 NAME，两个都要认
    name: a.name || a.NAME || '',
    enrolStart: a.enrolstartdatetime || a.ENROLSTARTDATETIME,
    enrolEnd: a.enrolenddatetime || a.ENROLENDDATETIME,
    actStart: a.startdatetime || a.STARTDATETIME,
    snap: slim(a),
    autoEnrol,
    createdAt: Date.now()
  }
  writeAll(all, id)
  return true
}

/** 用最新的活动数据刷新快照与时间（进详情时调用，避免报名时间改了还按旧的排闹钟） */
export function refreshSnapshot(a: any, uid?: string) {
  const id = uid ?? curUid()
  const all = readAll(id)
  const cur = all[a.acid]
  if (!cur) return
  all[a.acid] = {
    ...cur,
    uid: id,
    name: a.name || a.NAME || cur.name,
    enrolStart: a.enrolstartdatetime || a.ENROLSTARTDATETIME || cur.enrolStart,
    enrolEnd: a.enrolenddatetime || a.ENROLENDDATETIME || cur.enrolEnd,
    actStart: a.startdatetime || a.STARTDATETIME || cur.actStart,
    snap: slim({ ...cur.snap, ...a })
  }
  writeAll(all, id)
}

export function removeFavorite(acid: string, uid?: string) {
  const id = uid ?? curUid()
  const all = readAll(id)
  delete all[acid]
  writeAll(all, id)
}

export function setAutoEnrol(acid: string, on: boolean, uid?: string) {
  const id = uid ?? curUid()
  const all = readAll(id)
  const cur = all[acid]
  if (!cur) return
  all[acid] = { ...cur, uid: id, autoEnrol: on }
  writeAll(all, id)
}

export function setResult(acid: string, r: AutoEnrolResult, uid?: string) {
  const id = uid ?? curUid()
  const all = readAll(id)
  const cur = all[acid]
  if (!cur) return
  all[acid] = { ...cur, uid: id, result: r }
  writeAll(all, id)
}

/** 清掉某账号的全部收藏（删账号时用） */
export function dropFavoritesOf(uid: string) {
  try {
    localStorage.removeItem(`${KEY}.u.${uid}`)
  } catch {
    /* 忽略 */
  }
}

/** 报名开始时间（毫秒）；没有或解析不了返回 null */
export function enrolStartOf(f: Favorite): number | null {
  const d = parseTime(f.enrolStart)
  return d ? d.getTime() : null
}

/**
 * 即将报名：报名开始时间还没到、且报名还没结束。
 * 按开始时间升序——最近要抢的排最前。
 */
export function upcomingFavorites(now = Date.now(), uid?: string): Favorite[] {
  return allFavorites(uid)
    .filter((f) => {
      const s = enrolStartOf(f)
      if (s === null || s <= now) return false
      const e = parseTime(f.enrolEnd)
      return !e || e.getTime() > now
    })
    .sort((a, b) => (enrolStartOf(a) || 0) - (enrolStartOf(b) || 0))
}
