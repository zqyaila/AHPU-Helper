/**
 * 会话自愈。
 *
 * 学校业务会话是空闲超时制（JSESSIONID 没有 Max-Age），放着不管就会失效，
 * 失效后所有接口统一返回 `{"code":500,"msg":"操作受限，请联系管理员"}`。
 * 但认证中心的 CASTGC 往往还在——把登录入口再走一遍，CAS 直接 302 放行，
 * 换一张新的 JSESSIONID，用户不用输密码。
 *
 * v3.20 起改成「三级降级」，一路自动走到底，不再让用户点第二次：
 *   1. 静默 WebView（透明窗口）—— 完全无感
 *   2. 稍等再静默一次 —— 第一次经常败在 Activity 冷启动/首帧还没出来
 *   3. 可见登录窗口（只有 1~2 秒，CAS 在的话会一闪而过）—— 用户不用点
 * 只有 CAS 里真的没会话时，第 3 步才会停在登录页要密码，那才是物理上必须人工的一次。
 *
 * 四条硬约束：
 *   1. 并发合并：一屏内多个请求同时失效只发起一次，否则会连开好几个 Activity
 *   2. 账号校验：认证中心里可能留着别人的会话（一台设备只有一份 CASTGC）。
 *      谁登录就把**谁**的 cookie 存回**谁**名下，绝不悄悄替换当前账号；
 *      目标账号对不上时如实失败，由页面提示切过去重登
 *   3. 后台不弹窗：App 不可见时只尝试静默，不启动 Activity（系统也会拦）
 *   4. 失败退避：避免「失败→到处触发→又失败」的雪崩
 */
import { Capacitor } from '@capacitor/core'
import { AutoEnrol, CasLogin } from '@/core/native'
import {
  accountOf,
  currentAccount,
  rebindUid,
  setAccountProfile,
  updateCookie,
  upsertAccount
} from '@/store/account'
import { whoami } from '@/identity'

const NATIVE = Capacitor.isNativePlatform()
/** 认证中心也没会话时，这么久内不再自动重试（用户主动点仍可强制）
 *
 * 原来 20 秒太长：用户连着点几下刷新，前两下都被自己的冷却拦住，
 * 看到的永远是同一句「操作受限」。短一点，重试的机会就多一点。 */
const FAIL_COOLDOWN_MS = 6_000
/** 两次静默之间的间隔：给 Activity 启动和首帧留点时间 */
const RETRY_GAP_MS = 700
/** 自动弹可见登录窗口的最小间隔，避免一屏请求轮番弹窗 */
const VISIBLE_COOLDOWN_MS = 15_000
/** 最近一次失败原因，供「保活设置」页展示 */
const DIAG_KEY = 'erke.session.diag'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface ReloginResult {
  ok: boolean
  /** 这次真正登录成功的 uid（可能不是目标账号） */
  uid: string
  reason: string
  /**
   * 失败原因是「别的账号正在登录 / 刚失败过还在冷却」，而不是「这个账号的会话确认死了」。
   *
   * 这两种要区别对待：会话真死了才值得把用户领到登录页；只是暂时占不到窗口
   * （比如收藏页一屏十几个请求同时失效，替别人发的那几条抢不到窗口）时
   * 把界面跳走，用户看到的就是「莫名其妙蹦到选账号的登录页」。
   */
  busy?: boolean
}

/**
 * 进行中的救援**按账号分开**。
 *
 * 不能只留一个全局 inflight：收藏页自动报名会在同一瞬间替好几个账号发请求，
 * 若替 B 的那条先失效、先进来救援，静默换出来的却是当前账号 A 的会话，
 * 于是 B 判定失败并把失败时间写进全局冷却；紧接着 A 自己的请求进来，
 * 拿到的是同一个失败结果 —— **本该救活的当前账号反被别人的失败拖下水**，
 * 页面还会跳到登录页。按 target 分开后各救各的，互不污染。
 */
const inflightByTarget = new Map<string, Promise<ReloginResult>>()
/**
 * 正在进行的可见登录窗口**只属于一个账号**。
 *
 * 以前这里只是一个裸 Promise：替 B 的请求在 A 的窗口开着时进来会直接拿到 A 的结果，
 * 而 `ok:true` 会让请求层以为「B 也续上了」，拿 B 的旧 cookie 重放、再失败，
 * 真正的失败原因反而被抹平。现在记住窗口是给谁开的：
 * 同账号复用，别的账号等它结束、并明确告诉调用方「这次窗口不是给你的」。
 */
let visibleBusy: { target: string; job: Promise<ReloginResult> } | null = null
let lastVisibleAt = 0
/** 每个账号自己的失败冷却与原因（同上：别人的失败不该挡住你） */
const failAtByTarget = new Map<string, number>()
const failReasonByTarget = new Map<string, string>()
/** 供界面展示"已自动续上登录" */
let lastSuccessAt = 0

export function silentReloginSucceeded(): boolean {
  return Date.now() - lastSuccessAt < 3000
}

export interface SessionFailure {
  at: number
  reason: string
}

export function lastSessionFailure(): SessionFailure | null {
  try {
    const raw = localStorage.getItem(DIAG_KEY)
    if (!raw) return null
    const o = JSON.parse(raw)
    if (!o || typeof o.at !== 'number') return null
    return { at: o.at, reason: String(o.reason || '') }
  } catch {
    return null
  }
}

/**
 * 记一次失败。
 *
 * @param quiet 后台请求（App 不可见）走这里：不写冷却、不写诊断。
 *              以前后台定时刷新失败也会写进全局冷却和诊断，结果用户切回前台
 *              点「刷新登录」被拦住 20 秒，设置页里看到的还是「后台不处理重新登录」，
 *              真正该显示的原因反而被覆盖了。
 */
function fail(target: string, reason: string, quiet = false): ReloginResult {
  if (quiet) return { ok: false, uid: '', reason }
  // 只冷却出问题的那一个账号
  failAtByTarget.set(target, Date.now())
  failReasonByTarget.set(target, reason)
  try {
    localStorage.setItem(DIAG_KEY, JSON.stringify({ at: Date.now(), reason, uid: target }))
  } catch {
    /* 记不上就只是少一条诊断信息 */
  }
  return { ok: false, uid: '', reason }
}

/**
 * 登录成功后的订阅。
 *
 * 教务和请假的凭据都要用认证中心的票据去换，而票据只在这个时候才是最新的，
 * 所以校园模块在这里挂一个回调，登录成功就顺手把教务、请假也登了。
 */
type SuccessHandler = (uid: string) => void
const successHandlers = new Set<SuccessHandler>()

export function onReloginSuccess(fn: SuccessHandler) {
  successHandlers.add(fn)
  return () => successHandlers.delete(fn)
}

/**
 * 记一次成功。
 *
 * @param target 原本要救的账号。uid 与它不同时（同一个人换了 uid 已被迁移），
 *               旧 target 的失败冷却也要一起清，否则迁移后马上又点重登会被拦住。
 */
function succeed(uid: string, target?: string): ReloginResult {
  try {
    localStorage.removeItem(DIAG_KEY)
  } catch {
    /* 忽略 */
  }
  lastSuccessAt = Date.now()
  failAtByTarget.delete(uid)
  failReasonByTarget.delete(uid)
  if (target && target !== uid) {
    failAtByTarget.delete(target)
    failReasonByTarget.delete(target)
  }
  for (const fn of successHandlers) {
    try {
      fn(uid)
    } catch {
      /* 订阅方出错不影响登录本身 */
    }
  }
  return { ok: true, uid, reason: '' }
}

const shortId = (uid: string) => (uid.length > 8 ? `…${uid.slice(-6)}` : uid)

/**
 * 把拿到的会话存回它自己的账号名下。
 *
 * 关键：**永远不切换当前账号**。
 * - 拿到的是当前账号 → 正常更新（cookie 换了）
 * - 拿到的是别的账号 → 只更新那个账号的 cookie，让它下次切过去能直接用
 *   （一台设备只有一份 CASTGC，静默换来换去都是同一个人，顺手救活它）
 * - 账号还没添加过 → 什么都不做，不能凭空把陌生人加进账号列表
 */
function storeSession(uid: string, cookie: string) {
  if (currentAccount.value?.uid === uid) {
    upsertAccount({ uid, cookie })
  } else {
    updateCookie(uid, cookie)
  }
  // 后台闹钟里存的是排闹钟那一刻的 cookie，不同步会「前台刚续上，后台照样用旧会话」
  AutoEnrol.updateCookie({ uid, cookie }).catch(() => {
    /* 同步失败不影响本次请求重放 */
  })
}

/** 静默登录的原始结果 */
interface SilentOut {
  uid: string
  cookie: string
  /** 认证中心已经停在登录表单上：再静默多少次都没用，必须人工登录 */
  needHuman: boolean
  /** 网络/窗口超时等暂时性失败：不能当成原有登录态真的失效，更不能清理认证状态 */
  transient: boolean
}

/** 跑一次静默登录，拿到原始结果（不判断账号）
 *
 * 带上 uid 与 expectXh：原生端据此取出本机存的那份学号密码。
 * 认证中心会话过期时它会自己把表单填好、提交，用户同样无感——
 * 账号密码正确时 CAS 不会出滑块，这条路基本都能过。
 */
async function silentRaw(target: string, expectXh: string): Promise<SilentOut> {
  try {
    const r = await CasLogin.silent({ uid: target, expectXh })
    const uid = r?.uid ? String(r.uid).trim() : ''
    const cookie = r?.cookie ? String(r.cookie).trim() : ''
    if (!uid || !cookie) return { uid: '', cookie: '', needHuman: false, transient: false }
    return { uid, cookie, needHuman: false, transient: false }
  } catch (e: any) {
    const m = String(e?.message || '')
    // 原生侧的这几种结论再跑一次静默也不会有别的结果，直接交给可见窗口：
    //   认证中心需要重新登录 / 要滑块验证 / 保存的密码不正确 / 自动登录没有成功
    const needHuman = /需要重新登录|需要人工|密码|滑块|自动登录/.test(m)
    // 网络/超时/窗口没响应不等于登录态失效：保留原认证状态，不清理、不弹窗口
    const transient = !needHuman && /连不上|网络|超时|timeout|无法启动|没有响应|已有登录窗口|未响应/i.test(m)
    return { uid: '', cookie: '', needHuman, transient }
  }
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible'
}

/**
 * 第三步：开一次可见登录窗口。
 *
 * 走到这一步只有两种可能：认证中心里没有会话了，或者里面是**别人**的会话。
 * 两种都先把 WebView 里的 CASTGC 抹掉再开窗口：
 *
 * - 是别人时不清，CAS 会直接放行成那个人，用户连输账号的机会都没有；
 * - 「没有会话」的判断也可能只是静默超时（Activity 冷启动被拦），
 *   桶里其实还留着上一个人的票，窗口同样会被放行成别人。
 *
 * 清干净后窗口一定会问账号，学工号已经按账号列表预填好（密码只在确认
 * 是同一个学号时才填），用户拖个滑块就回来。代价是这类窗口不再「一闪而过」，
 * 但这正是之前「怎么登都进别人账号」的根源。
 */
function visibleLogin(target: string, clear = true, ignoreCooldown = false): Promise<ReloginResult> {
  if (visibleBusy) {
    // 同一个账号：窗口本来就归你，等它的结果就行
    if (visibleBusy.target === target) return visibleBusy.job
    // 别的账号正在开窗口：等它关掉，再如实说「刚才那次不是给你的」。
    // 绝不能把它的成功当成你的成功 —— 那样请求层会拿旧 cookie 重放，
    // 失败被吞掉，界面还要再错一次。
    const notMine: ReloginResult = {
      ok: false,
      uid: '',
      reason: '刚为另一个账号开过登录窗口，等它结束后再点一次',
      busy: true
    }
    return visibleBusy.job.then(
      () => notMine,
      () => notMine
    )
  }
  if (!ignoreCooldown && Date.now() - lastVisibleAt < VISIBLE_COOLDOWN_MS) {
    return Promise.resolve({
      ok: false,
      uid: '',
      reason: failReasonByTarget.get(target) || '刚试过登录窗口，稍后再试',
      busy: true
    })
  }
  lastVisibleAt = Date.now()

  const acc = accountOf(target)
  const expectXh = acc?.xh || ''

  const job = (async (): Promise<ReloginResult> => {
    try {
      if (clear) {
        try {
          await CasLogin.clearSession()
        } catch {
          // 清不掉也照样开窗口：Activity 里还会再清一次
        }
      }
      // 带上 uid 与 expectXh：原生按账号列表里的学号预填，
      // 密码只在这个 uid 记住的学号与它一致时才填——避免用别人的密码登进别人。
      // autoSubmit：这条路是「会话失效后的自愈」，窗口一开就自己登进去，
      // 用户不用再点一次「登录」；用户自己点「换个学号」时不会带这个开关。
      const r = await CasLogin.login({
        uid: target,
        expectXh,
        expectName: acc?.name || '',
        forceClear: clear,
        autoSubmit: true
      })
      const uid = r?.uid ? String(r.uid).trim() : ''
      const cookie = r?.cookie ? String(r.cookie).trim() : ''
      if (!uid || !cookie) return fail(target, '登录窗口没有返回会话')

      // 拿到票先问一句「现在这个会话是谁」。
      // uid 可能是列表里的旧值，窗口里抓到的学号可能是页面残留，
      // 只有 userDetail 按会话答出来的学号/姓名能当身份依据。
      const who = await whoami(uid, cookie)
      const realXh = String(who?.xh || '').trim()
      const realName = String(who?.name || '').trim()
      const subUser = String(r?.user || '').trim()

      if (uid === target) {
        storeSession(uid, cookie)
        if (who && (!acc?.xh || !acc?.name)) {
          setAccountProfile(uid, { xh: realXh || acc?.xh || '', name: realName || acc?.name || '' })
        }
        return succeed(uid, target)
      }

      // 学号对上了 = 同一个人，只是 yb_uid 与列表里记的不一样（旧值 / 曾串号）。
      // 这时不能判失败：迁到新 uid 上继续用，否则每次登录都会「登成别人」。
      //
      // 注意这里**只认服务端答出来的学号**，不用窗口里抓到的那个：
      // 页面残留/被 CAS 放行都可能让它停留在上一个账号的学号上，
      // 拿它当依据就会把别人的会话迁进这个账号（比「登错人」严重得多）。
      if (realXh && realXh === expectXh) {
        if (rebindUid(target, uid, cookie)) {
          // 账号已改到新 uid 上，后台闹钟里那份旧凭据也要跟着换口径
          AutoEnrol.updateCookie({ uid, cookie }).catch(() => {
            /* 同步失败不影响这次登录 */
          })
          try {
            await CasLogin.bindUid({ uid, user: expectXh })
          } catch {
            /* 绑定失败只影响下次预填，不影响这次登录 */
          }
          return succeed(uid, target)
        }
      }

      // 服务端答不出身份（网络 / 会话尚未生效）时不敢下结论：
      // 宁可让用户再点一次，也不能把别人的会话写进这个账号。
      if (!realXh && !realName) {
        storeSession(uid, cookie)
        return fail(
          target,
          '这次的会话没能确认是谁（可能是网络问题）。再点一次「重新登录」；' +
            '反复不行就点「换个学号」自己输一次密码'
        )
      }

      // 到这里才是真的登成了别人（或说不清）：票先存回它自己名下，别浪费
      storeSession(uid, cookie)
      const whoText = realName
        ? `「${realName}」${realXh ? `（学号 ${realXh}）` : ''}`
        : realXh
          ? `学号 ${realXh}`
          : subUser
            ? `学号 ${subUser}`
            : shortId(uid)
      const want = acc?.name ? `「${acc.name}」` : '当前账号'
      const wantXh = expectXh ? `学号 ${expectXh}` : '你自己的学号'
      return fail(
        target,
        `窗口里登录的是${whoText}，不是${want}（${wantXh}）。` +
          `点「换个学号」重新输一次密码；直接再点「重新登录」还会被同一个会话放行`
      )
    } catch (e: any) {
      const m = String(e?.message || '')
      // 用户自己关掉窗口不算异常，说得直白点
      if (/关闭|cancel|取消/i.test(m)) return fail(target, '登录窗口被关掉了')
      return fail(target, m || '登录失败')
    }
  })()

  visibleBusy = { target, job }
  job.finally(() => {
    // 只清自己这一份：期间若已被别的账号接管，不能把别人的引用抹掉
    if (visibleBusy && visibleBusy.job === job) visibleBusy = null
  }).catch(() => {
    /* job 自己已经兜过异常，这里只防 finally 产生的未处理拒绝 */
  })
  return job
}

export interface ReloginOptions {
  /** 跳过失败冷却（请求层已确证会话失效时用） */
  force?: boolean
  /** 允许自动弹一次可见登录窗口（一般都要开，这就是"免点击"的关键） */
  interactive?: boolean
}

/**
 * 把指定账号的会话救回来。
 *
 * @param targetUid 需要恢复的账号，默认当前账号。
 *                  共同报名/签到时传别人的 uid，拿到的票若恰好是他就一并生效。
 */
export async function reloginFor(
  targetUid?: string,
  opts: ReloginOptions = {}
): Promise<ReloginResult> {
  if (!NATIVE) return { ok: false, uid: '', reason: '网页版由浏览器会话负责' }
  const acc = currentAccount.value
  if (!acc?.uid) return { ok: false, uid: '', reason: '还没有登录' }
  const target = targetUid || acc.uid

  // 后台不启动 Activity：系统会拦，而且这时也没人在看。
  // quiet=true：后台失败不能写冷却/诊断，否则用户切回前台点「刷新登录」
  // 会先被这条后台失败拦住 20 秒，看到的原因也变成「后台不处理重新登录」。
  if (!visible()) return fail(target, '后台不处理重新登录', true)

  // 同一个账号才复用同一次救援；不同账号各救各的
  const running = inflightByTarget.get(target)
  if (running) return running

  if (!opts.force) {
    const at = failAtByTarget.get(target) || 0
    if (Date.now() - at < FAIL_COOLDOWN_MS) {
      return {
        ok: false,
        uid: '',
        reason: failReasonByTarget.get(target) || '刚刚失败过，稍后再试',
        // 冷却不是「确认死了」：上一次尝试刚结束不久，页面先别跳走
        busy: true
      }
    }
  }

  const job = (async (): Promise<ReloginResult> => {
    try {
      const expectXh = accountOf(target)?.xh || ''
      // ① 静默
      let got = await silentRaw(target, expectXh)
      if (got.uid) {
        storeSession(got.uid, got.cookie)
        if (got.uid === target) return succeed(got.uid, target)
      }

      // ② 冷启动常见失败（Activity 首帧还没出来），隔一会儿再来一次。
      // 只在第一次**真的没拿到**时才重试：
      //   - 拿到了别人：一台设备只有一份 CASTGC，第二次必然还是同一个人，白等；
      //   - 认证中心已经停在登录表单（needHuman）：第二次同样必然失败，
      //     而且要多等十几秒，用户会以为卡死了。
      if (!got.uid && !got.needHuman) {
        await sleep(RETRY_GAP_MS)
        const second = await silentRaw(target, expectXh)
        if (second.uid) {
          storeSession(second.uid, second.cookie)
          if (second.uid === target) return succeed(second.uid, target)
          got = second
        } else if (second.needHuman) {
          got = second
        }
      }

      // ③ 静默这条路到头了：认证中心里是别人（got 有值但不同），或者压根没会话。
      //
      // 这里**绝不能就此收工**：一旦直接判失败返回，用户点「去登录」也只是
      // 重跑同一段逻辑、撞回同一条提示，界面永远动不了——这正是「点了都不行」
      // 的成因。唯一出路是抹掉认证中心那份 CASTGC，再开窗口让它重新问账号；
      // 学工号密码已预填，用户拖个滑块就回来了。
      //
      // 两种情形都先清一遍再开窗：「没会话」也可能只是静默超时误判，
      // 桶里其实还留着上一个人的票，窗口同样会被放行成别人。
      if (!opts.interactive) {
        return fail(
          target,
          got.uid
            ? `认证中心里是另一个账号（${shortId(got.uid)}）的会话，当前账号需要单独登录一次`
            : got.needHuman
              ? '认证中心的会话已过期，需要手动登录一次'
              : got.transient
                ? '登录服务暂时没有响应（网络或登录窗口暂未就绪），已保留原登录状态，请稍后重试'
                : '静默登录没有拿到会话'
        )
      }
      // 暂时性失败（网络/超时/窗口未响应）：不清理认证状态、不弹登录窗口，让用户稍后重试
      if (got.transient) {
        return fail(target, '登录服务暂时没有响应（网络或登录窗口暂未就绪），已保留原登录状态，请稍后重试')
      }
      // 只有确实看到「另一个账号的会话」时才清认证状态；
      // needHuman/未知情况先不清，避免把还能用的 CASTGC 清掉。
      return await visibleLogin(target, !!got.uid, opts.force === true)
    } finally {
      inflightByTarget.delete(target)
    }
  })()

  inflightByTarget.set(target, job)
  return job
}

/** 兼容旧调用：只要一个布尔值 */
export async function silentRelogin(force = false): Promise<boolean> {
  const r = await reloginFor(undefined, { force, interactive: false })
  return r.ok
}

/**
 * 界面上的「刷新登录」用它：静默不成会自动把可见窗口也走完，
 * 用户点一次就够了，不用先点刷新再点去登录。
 */
export async function ensureSession(force = true): Promise<ReloginResult> {
  return reloginFor(undefined, { force, interactive: true })
}
