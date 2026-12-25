/**
 * 外部链接唤起：网页版签到码墙上的「前往签到」。
 *
 * 链接长这样：erke://sign?acid=123&content=xxx&raw=http%3A%2F%2F...
 * 内容直接带在链接里，不在跳转时再回服务器取——这样即使换了一台手机、
 * 或者服务器刚好不通，点一下也能签。
 *
 * 没登录时不能直接签：先把码存成本地待办，去登录，登录成功后再继续。
 * 否则用户点完只看到登录页，签到的意图就丢了。
 */
import { App as CapApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { watch } from 'vue'
import router from '@/router'
import { isLoggedIn } from '@/store/account'
import { saveSignCode, getSignCode } from '@/store/signcode'
import { activitySignInOut, signContentExpireAt } from '@/api'
import { coSignIn, summarizeSignResults, isAlreadySigned } from '@/store/coSign'
import { showAlert } from '@/core/ui/dialog'

const PENDING_KEY = 'erke.sign.pending'
/** 待办只留 10 分钟：过期链接再签也会被学校拒，不如让用户重新扫 */
const PENDING_TTL = 10 * 60_000

interface SignTarget {
  acid: string
  content: string
  raw: string
}

interface Pending extends SignTarget {
  at: number
}

function savePending(p: SignTarget) {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ ...p, at: Date.now() }))
  } catch {
    /* 存不上最多登录后不自动签 */
  }
}

function takePending(): Pending | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY)
    if (!raw) return null
    localStorage.removeItem(PENDING_KEY)
    const p = JSON.parse(raw)
    if (!p || !p.content) return null
    if (Date.now() - Number(p.at || 0) > PENDING_TTL) return null
    return p
  } catch {
    return null
  }
}

export function parseSignUrl(url: string): SignTarget | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'erke:' || u.host !== 'sign') return null
    const acid = u.searchParams.get('acid') || ''
    const content = u.searchParams.get('content') || ''
    const raw = u.searchParams.get('raw') || ''
    if (!content && !acid) return null
    return { acid, content, raw }
  } catch {
    return null
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

async function doSign(t: SignTarget) {
  // 链接里没带 content 时（比如只给了 acid）退回本地扫过的码
  let content = t.content
  let raw = t.raw
  if (!content && t.acid) {
    const local = getSignCode(t.acid)
    if (local) {
      content = local.content
      raw = raw || local.raw || ''
    }
  }
  if (!content) {
    await showAlert({ title: '无法签到', message: '这个链接里没有签到码', icon: 'warning' })
    return
  }

  if (t.acid) saveSignCode(t.acid, content, raw || undefined)

  if (!isLoggedIn.value) {
    savePending({ acid: t.acid, content, raw })
    await router
      .replace({ path: '/login', query: { redirect: t.acid ? `/detail/${t.acid}` : '/home' } })
      .catch(() => {})
    return
  }

  const exp = signContentExpireAt(content)
  if (exp && exp.getTime() < Date.now()) {
    await showAlert({
      title: '二维码已过期',
      message: `有效期至 ${exp.getFullYear()}-${pad(exp.getMonth() + 1)}-${pad(exp.getDate())} ${pad(exp.getHours())}:${pad(exp.getMinutes())}`,
      icon: 'warning'
    })
    if (t.acid) router.push(`/detail/${t.acid}`).catch(() => {})
    return
  }

  // 和扫码同一条路径：自己的 + 共同签到的账号一起发
  const [mine, others] = await Promise.all([
    activitySignInOut(content).catch((e: any) => ({
      ok: false,
      msg: e?.name === 'SessionExpiredError' ? '登录已失效，请重新登录' : e?.message || '请求失败'
    })),
    coSignIn(content)
  ])

  const mineOk = mine.ok || isAlreadySigned(mine.msg)
  const lines = [mineOk ? mine.msg || '签到成功' : `签到失败：${mine.msg}`]
  const co = summarizeSignResults(others)
  if (co) lines.push(co)
  await showAlert({
    title: mineOk ? '签到成功' : '签到失败',
    message: lines.join('\n'),
    icon: mineOk ? 'success' : 'warning'
  })

  if (mineOk && t.acid) router.push(`/detail/${t.acid}`).catch(() => {})
}

let handling = false

async function handle(url: string) {
  const t = parseSignUrl(url)
  if (!t) return
  if (handling) return
  handling = true
  try {
    await doSign(t)
  } finally {
    handling = false
  }
}

/** 登录成功后把没签完的那次补上 */
function consumePending() {
  const p = takePending()
  if (p) doSign(p)
}

let installed = false

export function installDeepLink() {
  if (installed) return
  installed = true

  // 网页版没有 appUrlOpen，链接只对 App 有意义
  if (!Capacitor.isNativePlatform()) return

  CapApp.addListener('appUrlOpen', (e) => {
    if (e?.url) handle(e.url)
  })

  // 冷启动：App 没在运行时点链接，事件不会补发，得主动问一次
  CapApp.getLaunchUrl()
    .then((r) => {
      if (r?.url) handle(r.url)
    })
    .catch(() => {})

  // 登录完成：把跳转前存下的那次签到补上
  watch(isLoggedIn, (v) => {
    if (v) setTimeout(consumePending, 400)
  })

  // 冷启动时如果已经是登录状态，也检查一次（上次没签完就杀进程的情况）
  if (isLoggedIn.value) setTimeout(consumePending, 800)
}
