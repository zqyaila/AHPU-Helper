import { reactive, computed, watch } from 'vue'
import type { Account } from '@/api/types'
import { env } from '@/env'
import { forgetCredOfUid } from '@/loginCreds'
import { dropCampusRecord, verifiedRecord } from './campusRecords'

const K_ACCOUNTS = 'erke.accounts.v1'
const K_CURRENT = 'erke.current.v1'

/** 删账号时要一起清掉的按账号隔离数据（key 前缀见各 store 与 ns.ts） */
const SCOPED_KEYS = [
  'erke.favorites.v1',
  'erke.settings.v1',
  'erke.reminders.v1',
  'erke.myacts.v1',
  'erke.signcodes.v1',
  'erke.homecache.v1',
  // 班级成绩单的本地累积（存的是同班同学的学时，删号必须跟着走）
  'erke.orgscores.v1'
]

/**
 * 正式版（非 debug 包）强制单账号。
 *
 * 以前只在界面上用 multiUser() 藏「添加账号」按钮，数据层并没有限制：
 * 退出 A 再登录 B 会把 B 追加进账号列表，于是设置 → 账号 → 账号管理里又能看到
 * 并切换多个账号，首页头像也会弹出切换面板。这里从数据层兜底：非 debug 包
 * 任何时刻只保留一个账号，其它账号连同按账号隔离的数据一起清掉。
 */
function singleMode(): boolean {
  return env.ready && !env.debug
}

/** 按账号隔离的数据跟着账号一起删（与 removeAccount 同一份清单） */
function dropScopedData(id: string) {
  dropCampusRecord(id)
  for (const base of SCOPED_KEYS) {
    try {
      localStorage.removeItem(`${base}.u.${id}`)
    } catch {
      /* 忽略 */
    }
  }
  // 被清掉的账号也别再留着保存的密码
  void forgetCredOfUid(id).catch(() => undefined)
}

/**
 * 只留下最后一条 JSESSIONID。
 *
 * 登录链路里可能拿到不止一条（不同 path 各建过一次会话），一旦整串带进请求头，
 * 服务端按第一条取，很可能取到已经作废的旧票，接口就统一回「操作受限，请联系管理员」。
 * 新票通常是后写入的那条，所以取最后一条。没有 JSESSIONID 时原样返回（网页版存的是 'web'）。
 */
export function normalizeCookie(raw: string): string {
  const s = String(raw || '').trim()
  if (!s) return s
  const hits = s.match(/JSESSIONID=[^;,\s]+/gi)
  return hits && hits.length ? hits[hits.length - 1] : s
}

function readAccounts(): Account[] {
  try {
    const raw = localStorage.getItem(K_ACCOUNTS)
    if (!raw) return []
    const arr = JSON.parse(raw)
    return Array.isArray(arr)
      ? arr
          .filter((a) => a && a.uid && a.cookie)
          .map((a) => ({ ...a, cookie: normalizeCookie(a.cookie) }))
      : []
  } catch {
    return []
  }
}

const savedId = localStorage.getItem(K_CURRENT) || ''
const initialAccounts = readAccounts()
// 仅保留上次选择的账号资料供登录页使用，未核验的旧账号不自动激活。
const state = reactive({
  accounts: initialAccounts,
  currentId: verifiedRecord(initialAccounts.find(a => a.id === savedId)) ? savedId : ''
})
if (!state.currentId) {
  localStorage.removeItem(K_CURRENT)
  localStorage.removeItem('userId')
  localStorage.removeItem('xh')
}

export const accountState = state

export const currentAccount = computed<Account | null>(() => {
  const hit = state.accounts.find((a) => a.id === state.currentId)
  return hit || null
})

export const isLoggedIn = computed(() => !!currentAccount.value)

export const currentUid = computed(() => currentAccount.value?.uid || '')
export const currentCookie = computed(() => currentAccount.value?.cookie || '')

/* ---------------- 切换通知 ---------------- */

type SwitchHandler = (uid: string, prev: string, rebound: boolean) => void
const switchHandlers = new Set<SwitchHandler>()
let revision = 0

/** 切走后又切回原账号时，旧的异步任务同样失效。 */
export function accountGuard() {
  const started = revision
  const uid = currentUid.value
  return () => {
    if (revision !== started || uid !== currentUid.value) throw new Error('账号已切换')
  }
}

/**
 * 账号切换后要重载自己的数据（设置、收藏视图等）。
 * 各 store 在模块初始化时注册一次；切账号时同步调用，
 * 这样页面上的 computed 立刻按新账号重算，不会先闪一下上一个账号的数据。
 */
export function onAccountSwitch(fn: SwitchHandler) {
  switchHandlers.add(fn)
  return () => switchHandlers.delete(fn)
}

function notifySwitch(prev: string, rebound = false) {
  revision++
  const uid = state.currentId
  for (const fn of switchHandlers) {
    try {
      fn(uid, prev, rebound)
    } catch {
      /* 单个订阅出错不能影响切换本身 */
    }
  }
}

function persist() {
  localStorage.setItem(K_ACCOUNTS, JSON.stringify(state.accounts))
  localStorage.setItem(K_CURRENT, state.currentId)
  // 供原生登录插件与调试读取（原生侧只认当前账号）
  if (currentAccount.value) {
    localStorage.setItem('userId', currentAccount.value.uid)
    localStorage.setItem('xh', currentAccount.value.xh || '')
  } else {
    localStorage.removeItem('userId')
    localStorage.removeItem('xh')
  }
}

watch(() => state.accounts, persist, { deep: true })
watch(() => state.currentId, persist)

/** 登录收尾时写入并激活账号；身份核对在调用方完成，不能用此函数临时存票。 */
export function upsertAccount(patch: Partial<Account> & { uid: string; cookie: string }) {
  // 正式版单账号：登录成新账号时，把之前留下的其它账号连数据一起清掉
  if (singleMode()) {
    const others = state.accounts.filter((a) => a.uid !== patch.uid)
    if (others.length) {
      for (const o of others) dropScopedData(o.id)
      state.accounts = state.accounts.filter((a) => a.uid === patch.uid)
    }
  }
  const idx = state.accounts.findIndex((a) => a.uid === patch.uid)
  const cookie = normalizeCookie(patch.cookie)
  const base: Account = {
    id: patch.uid,
    uid: patch.uid,
    cookie,
    name: '',
    xh: '',
    phone: '',
    avatar: '',
    lastActive: Date.now()
  }
  const prev = state.currentId
  if (idx >= 0) {
    state.accounts[idx] = { ...state.accounts[idx], ...patch, cookie, lastActive: Date.now() }
  } else {
    state.accounts.push({ ...base, ...patch, cookie, lastActive: Date.now() })
  }
  state.currentId = patch.uid
  persist()
  if (prev !== state.currentId) notifySwitch(prev)
}

export function switchAccount(id: string) {
  if (!verifiedRecord(state.accounts.find(a => a.id === id))) return
  if (state.currentId === id) return
  // 正式版不允许切换账号
  if (singleMode()) return
  const prev = state.currentId
  state.currentId = id
  persist()
  notifySwitch(prev)
}

export function removeAccount(id: string) {
  const idx = state.accounts.findIndex((a) => a.id === id)
  if (idx < 0) return
  state.accounts.splice(idx, 1)
  dropScopedData(id)
  const prev = state.currentId
  if (state.currentId === id) {
    state.currentId = state.accounts.find(verifiedRecord)?.id || ''
  }
  persist()
  if (prev !== state.currentId) notifySwitch(prev)
}

/** 启动时调用（loadEnv 之后）：正式版把历史遗留的多余账号清掉，只保留当前账号 */
export function enforceSingleAccount() {
  if (!singleMode()) return
  if (state.accounts.length <= 1) return
  const latest = [...state.accounts].sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))[0]
  const keep = state.accounts.find((a) => a.id === (state.currentId || savedId)) || latest
  if (!keep) return
  const prev = state.currentId
  for (const a of state.accounts) if (a.id !== keep.id) dropScopedData(a.id)
  state.accounts = state.accounts.filter((a) => a.id === keep.id)
  // 收拢账号列表不能把主动退出或尚未核验的账号变成已登录。
  state.currentId = prev === keep.id ? keep.id : ''
  persist()
  if (prev !== state.currentId) notifySwitch(prev)
}

/** 会话可能已失效时更新 cookie */
export function updateCookie(uid: string, cookie: string) {
  const acc = state.accounts.find((a) => a.uid === uid)
  if (acc) {
    acc.cookie = normalizeCookie(cookie)
    acc.lastActive = Date.now()
    persist()
  }
}

/** 更新账号资料（姓名/学号/专业/学院等） */
export function setAccountProfile(uid: string, patch: Partial<Account>) {
  const acc = state.accounts.find((a) => a.uid === uid)
  if (!acc) return
  Object.assign(acc, patch)
  persist()
}

/** 两份收藏字典合并（同 acid 以目标目录那份为准，它更可能是用户最近在用的） */
function mergeFavoriteJson(dstRaw: string, srcRaw: string, to: string): string {
  const pick = (raw: string): Record<string, any> => {
    try {
      const m = JSON.parse(raw)
      return m && typeof m === 'object' ? m : {}
    } catch {
      return {}
    }
  }
  const src = pick(srcRaw)
  const dst = pick(dstRaw)
  const out: Record<string, any> = {}
  for (const k of Object.keys(src)) out[k] = { ...src[k], uid: to }
  for (const k of Object.keys(dst)) out[k] = { ...dst[k], uid: to }
  return JSON.stringify(out)
}

/**
 * 把一个账号从旧 uid 迁到新 uid（同一个人，认证中心换了标识）。
 *
 * 什么时候会用到：登录窗口拿回来的 yb_uid 与账号列表里记的不一样，但服务端
 * userDetail 报的学号与账号列表一致 —— 说明这条记录里的 uid 是旧值
 * （历史上串号留下的、或认证中心换了标识）。不迁的话：
 *   - 新 Cookie 存不进这个账号，下一次请求还是「操作受限」；
 *   - 报名接口的 userno 仍是旧 uid，与当前会话对不上。
 *
 * 迁移范围：账号记录本身（uid/id 必须一起改，id 是索引）、按账号隔离的本地数据、
 * 收藏里记的「收藏者 uid」（自动报名要用它发请求）、原生记住密码的 uid 绑定。
 * 原生闹钟按 uid+acid 排的，迁完会失效——收藏还在，重新点一次自动报名即会重排。
 *
 * @returns 找不到这个账号（或参数不合法）时为 false，调用方应按「登录成别人」处理。
 */
export function rebindUid(oldUid: string, newUid: string, cookie: string): boolean {
  const from = String(oldUid || '').trim()
  const to = String(newUid || '').trim()
  if (!from || !to || from === to) return false
  const idx = state.accounts.findIndex((a) => a.uid === from)
  if (idx < 0) return false

  const ck = normalizeCookie(cookie)
  const keep: Account = { ...state.accounts[idx] }

  // 新 uid 已经有记录时合并，避免同一个人占两行
  const dupIdx = state.accounts.findIndex((a) => a.uid === to)
  if (dupIdx >= 0 && dupIdx !== idx) {
    const dup = state.accounts[dupIdx]
    // 迁移不能把不同学号的收藏、设置或登录状态合在一起。
    if (!keep.xh?.trim() || keep.xh.trim() !== dup.xh?.trim()) return false
    keep.name = keep.name || dup.name
    keep.xh = keep.xh || dup.xh
    keep.avatar = keep.avatar || dup.avatar
    keep.phone = keep.phone || dup.phone
    keep.major = keep.major || dup.major
    if (!keep.colleges?.length && dup.colleges?.length) keep.colleges = dup.colleges
    state.accounts.splice(dupIdx, 1)
  }

  const i = state.accounts.findIndex((a) => a.uid === from)
  if (i < 0) return false
  state.accounts[i] = { ...keep, uid: to, id: to, cookie: ck, lastActive: Date.now() }

  // 按账号隔离的数据整体搬过去
  for (const base of SCOPED_KEYS) {
    try {
      const src = `${base}.u.${from}`
      const dst = `${base}.u.${to}`
      const v = localStorage.getItem(src)
      if (v === null) continue
      const old = localStorage.getItem(dst)
      if (old === null) {
        localStorage.setItem(dst, v)
        localStorage.removeItem(src)
      } else if (base === 'erke.favorites.v1') {
        // 收藏是按 acid 的字典，两边都可能有。以前这里直接删源，
        // 「同一个人两条 uid 记录合并」时旧的那份收藏就被静默丢掉了。
        localStorage.setItem(dst, mergeFavoriteJson(old, v, to))
        localStorage.removeItem(src)
      }
      // 其它类型两边都有时保留目标那份，源数据留着不删——
      // 宁可多占一点空间，也不做静默删除
    } catch {
      /* 配额满等极端情况：旧数据留着不动，不影响登录 */
    }
  }

  // 收藏里每条还记着收藏者 uid，不换掉的话自动报名会拿旧 uid 发请求
  try {
    const base = 'erke.favorites.v1'
    const raw = localStorage.getItem(`${base}.u.${to}`)
    if (raw) {
      const map = JSON.parse(raw)
      let dirty = false
      for (const k of Object.keys(map || {})) {
        if (map[k] && map[k].uid === from) {
          map[k].uid = to
          dirty = true
        }
      }
      if (dirty) localStorage.setItem(`${base}.u.${to}`, JSON.stringify(map))
    }
  } catch {
    /* 收藏结构异常时跳过，不影响登录 */
  }

  const prev = state.currentId
  if (state.currentId === from || !state.currentId) state.currentId = to
  persist()
  if (prev !== state.currentId) notifySwitch(prev, prev === from)
  return true
}

/** 当前账号的学院（无则空串） */
export function collegeOfCurrent(): string {
  return currentAccount.value?.college || ''
}

export function touchCurrent() {
  const acc = currentAccount.value
  if (acc) {
    acc.lastActive = Date.now()
    persist()
  }
}

/** 按 uid 找账号（自动报名要用它取 cookie） */
export function accountOf(uid: string): Account | null {
  return state.accounts.find((a) => a.uid === uid) || null
}
