/**
 * 班级二课成绩单的本地累积。
 *
 * 学校 `getOrgCj` 经常一次性给不全人：翻到某页突然空、或者只回一部分，
 * 而成绩单是按「班级总人数」分档算二课成绩的（前 20% 得 95 分…），
 * 少几个人整张表的名次和分数都是错的。
 *
 * 所以每次拉到的人都并进本地，下次再拉时：
 *   · 拉到的人 —— 覆盖旧记录（学时是会变的，必须用新的）
 *   · 没拉到的人 —— 从本地补回来，不让他们从表里消失
 *   · 连续好几次都没再出现的人 —— 才当成退班/转专业清掉
 *
 * 存的是同班同学的学时，必须按账号隔离：不同账号能看的组织不一样，
 * 混在一起等于把 A 管理员抓到的名单漏给 B。
 *
 * 这只是一份「回归修正」，不会替服务器下判断 —— 有缓存的天数提示，
 * 用户点「重新拉取」就能再试一次，凑齐为止。
 */
import { readScoped, writeScoped } from './ns'

const BASE = 'erke.orgscores.v1'

/** 连续这么多次拉取都没见到，才认为这个人真的不在班里了 */
const MISS_DROP = 5
/** 兜底：超过这个天数没被服务端确认过，也清掉（防止 miss 计数存不下时无限留着） */
const STALE_DAYS = 45
/** 最多留几个组织，避免换着看几十个组织把配额撑爆 */
const MAX_ORGS = 8

/** 一个人的成绩行；除接口字段外，额外记三个本地元数据 */
export interface ScoreRow {
  XH: string
  XM?: string
  SUMXS?: number | string
  SUMFZXS?: number | string
  ALLXS?: number | string
  [k: string]: any
  /** 最后一次被服务端确认的时间 */
  at: number
  /** 连续多少次拉取没见到这个人 */
  miss: number
}

interface OrgBucket {
  rows: Record<string, ScoreRow>
  at: number
}

interface Store {
  orgs: Record<string, OrgBucket>
}

export interface MergeResult {
  /** 合并后的名单，直接拿去算名次 */
  list: ScoreRow[]
  /** 本次服务端真正返回的人数 */
  fetched: number
  /** 本次首次出现、以前没见过的人 */
  added: number
  /** 本次没拉到、从本地补回来的人 */
  kept: number
  /** 学时/姓名等被本次数据更新的人 */
  updated: number
  /** 长期没出现、被清掉的人 */
  dropped: number
  /** 本次没被服务端确认、靠本地记录补上的人（学号），页面上标一下更可信 */
  stale: string[]
}

function readStore(): Store {
  const raw = readScoped(BASE)
  if (!raw) return { orgs: {} }
  try {
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && v.orgs && typeof v.orgs === 'object') {
      return v as Store
    }
  } catch {
    /* 坏数据直接当空，下面会重建 */
  }
  return { orgs: {} }
}

function writeStore(s: Store) {
  // 只保留最近用过的几个组织
  const keys = Object.keys(s.orgs).sort((a, b) => (s.orgs[b].at || 0) - (s.orgs[a].at || 0))
  for (const k of keys.slice(MAX_ORGS)) delete s.orgs[k]
  try {
    writeScoped(BASE, JSON.stringify(s))
  } catch {
    /* 配额满了就放弃这次写入，下次拉取还能重新攒 */
  }
}

/** 哪些字段变化需要提示用户（学时是核心，姓名改了也要刷新） */
function changed(a: ScoreRow, b: ScoreRow): boolean {
  const num = (v: any) => (v === null || v === undefined || v === '' ? null : Number(v))
  if (num(a.SUMXS) !== num(b.SUMXS)) return true
  if (num(a.SUMFZXS) !== num(b.SUMFZXS)) return true
  if (num(a.ALLXS) !== num(b.ALLXS)) return true
  if (String(a.XM || '') !== String(b.XM || '')) return true
  return false
}

/**
 * 把本次拉到的成绩并进本地，返回可以展示的完整名单。
 * 本次一条都没拉到（网络或会话问题）时不动缓存，免得误伤人。
 */
export function mergeOrgScores(zzbh: string, fresh: ScoreRow[]): MergeResult {
  const now = Date.now()
  const store = readStore()
  const bucket: OrgBucket = store.orgs[zzbh] || { rows: {}, at: 0 }
  const rows = bucket.rows || {}

  const got = new Map<string, ScoreRow>()
  for (const r of fresh) {
    const xh = String(r?.XH || '').trim()
    if (!xh) continue
    got.set(xh, r)
  }

  // 一条都没拿到：原样返回缓存，一个字都不改
  if (!got.size) {
    const list = Object.values(rows)
    return {
      list,
      fetched: 0,
      added: 0,
      kept: list.length,
      updated: 0,
      dropped: 0,
      stale: list.map((r) => r.XH)
    }
  }

  let added = 0
  let updated = 0
  for (const [xh, r] of got) {
    const prev = rows[xh]
    if (!prev) {
      added++
    } else if (changed(prev, r)) {
      updated++
    }
    rows[xh] = { ...r, XH: xh, at: now, miss: 0 }
  }

  let kept = 0
  let dropped = 0
  const stale: string[] = []
  for (const [xh, row] of Object.entries(rows)) {
    if (got.has(xh)) continue
    const miss = (row.miss || 0) + 1
    const tooOld = now - (row.at || 0) > STALE_DAYS * 864e5
    if (miss >= MISS_DROP || tooOld) {
      delete rows[xh]
      dropped++
    } else {
      rows[xh] = { ...row, miss }
      kept++
      stale.push(xh)
    }
  }

  bucket.rows = rows
  bucket.at = now
  store.orgs[zzbh] = bucket
  writeStore(store)

  return {
    list: Object.values(rows),
    fetched: got.size,
    added,
    kept,
    updated,
    dropped,
    stale
  }
}

/** 只读缓存（接口彻底失败时拿来兜底展示） */
export function cachedOrgScores(zzbh: string): ScoreRow[] {
  return Object.values(readStore().orgs[zzbh]?.rows || {})
}

/** 清掉某个组织的本地记录，下次从零开始攒 */
export function clearOrgScores(zzbh: string) {
  const s = readStore()
  if (!s.orgs[zzbh]) return
  delete s.orgs[zzbh]
  writeStore(s)
}

/** 拼一句人话：本次拉到多少人、补齐几个、更新几个 */
export function describeMerge(m: MergeResult): string {
  const parts: string[] = []
  parts.push(`本次拉到 ${m.fetched} 人`)
  if (m.kept > 0) parts.push(`补齐 ${m.kept} 人`)
  if (m.added > 0) parts.push(`新记录 ${m.added} 人`)
  if (m.updated > 0) parts.push(`更新 ${m.updated} 人学时`)
  if (m.dropped > 0) parts.push(`清掉 ${m.dropped} 人`)
  return parts.join(' · ')
}
