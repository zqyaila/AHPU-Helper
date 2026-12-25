<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { CasLogin } from '@/core/native'
import { accountState, currentAccount, rebindUid, setAccountProfile, upsertAccount } from '@/store/account'
import { reloginFor } from '@/session'
import { getUserDetail } from '@/api'
import { inferCollege } from '@/data/colleges'
import { loginCampus, type CampusStatus } from '@/core/auth/tickets'
import { showConfirm } from '@/core/ui/dialog'
import { getService } from '@/core/services'
import type { JwHomeService } from '@/core/contracts/jw'
import { firstTabPath } from '@/store/tabOrder'
import { multiUser } from '@/env'
import {
  credSupported,
  readCreds,
  openCasLogin,
  forgetCred
} from '@/loginCreds'
import type { CredEntry } from '@/loginCreds'


const router = useRouter()
const route = useRoute()
const loading = ref(false)
const clearing = ref(false)
const isNative = Capacitor.isNativePlatform()
const error = ref('')
const manualCookie = ref('')
const showManual = ref(false)
const tapCount = ref(0)

/**
 * 教务 / 请假的登录状态。
 *
 * 二课登录只是第一步：教务和请假不认二课的会话，要拿认证中心的票据（CASTGC）
 * 再各换一张票。以前这里登完就跳走，教务和请假要等进对应页面才换票，
 * 看起来就像「登录只登了二课」。现在登录成功就顺手把两张票一起换好。
 */
const campusBusy = ref(false)
const campusStatus = ref<CampusStatus | null>(null)

async function syncCampus() {
  if (!isNative) return
  campusBusy.value = true
  try {
    campusStatus.value = await loginCampus()
  } catch {
    /* 单个模块的失败已经记在 campusStatus 里 */
  }
  campusBusy.value = false

  /**
   * 教务票换好之后顺手把本周课表拉一次存本地。
   * 这样首页和课表页首屏直接读缓存，不用等 3 跳换票 + 1 次业务请求；
   * 后续要更新，用课表页右上角的「重新拉取」。
   */
  if (campusStatus.value?.jw) {
    getService<JwHomeService>('jw')
      ?.getWeek(0, true)
      .catch(() => {
        /* 拉不到就算了，进课表页还会再试 */
      })
  } else {
    retryOnce()
  }
}

/**
 * 教务没登上时自动再试一次。
 *
 * 登录刚结束那一两秒，WebView 的 Cookie 可能还没落盘，第一次换票容易扑空；
 * 等 1.5 秒再试通常就成了，不必让用户自己点。
 */
let retried = false
function retryOnce() {
  if (retried) return
  retried = true
  setTimeout(async () => {
    campusBusy.value = true
    try {
      campusStatus.value = await loginCampus(12000)
    } catch {
      /* 忽略，保留第一次的失败原因 */
    }
    campusBusy.value = false
  }, 1500)
}

/** 登录页上的一句话进度：三件套各自登没登上 */
const campusNote = computed(() => {
  const s = campusStatus.value
  if (!s) return campusBusy.value ? '第二课堂已登录，正在登录教务与请假…' : ''
  if (s.jw && s.leave) return '已登录：第二课堂 · 教务 · 请假'
  const on = (ok: boolean) => (ok ? '已登录' : '未登录')
  const why = !s.jw && s.jwError ? `（教务：${s.jwError}）` : !s.leave && s.leaveError ? `（请假：${s.leaveError}）` : ''
  return `第二课堂已登录 · 教务${on(s.jw)} · 请假${on(s.leave)}${why}。未登录的那项进入对应页面时会自动重试`
})

/**
 * 旧版自动重登的计数键。
 *
 * 现在不再「跳登录页 → 自动重登 → 再被踢回」循环重试，这个键只用于在
 * 登录成功时清掉历史残留，避免老版本留下的计数影响下一次。
 */
const AUTO_KEY = 'erke.login.autoTries'

/* ---------- 已保存的学工号（密码在原生，不在网页层） ---------- */
const creds = ref<CredEntry[]>([])

interface PickRow {
  key: string
  uid: string
  user: string
  name: string
  avatar: string
  initial: string
  saved: boolean
}

/**
 * 把「原生记下的学工号」和「本机账号」拼成一张列表：
 * 一个账号一行，优先用账号里的姓名/头像；只存了密码还没绑上账号的，
 * 就用学工号当标题，下次登录成功后会自动绑上。
 */
const credRows = computed<PickRow[]>(() => {
  const rows: PickRow[] = []
  const seen = new Set<string>()

  for (const c of creds.value) {
    const acc =
      accountState.accounts.find((a) => c.uid && a.uid === c.uid) ||
      accountState.accounts.find((a) => a.xh && a.xh === c.user)
    const key = acc?.uid || c.uid || c.user
    if (seen.has(key)) continue
    seen.add(key)
    const name = acc?.name || c.user
    rows.push({
      key,
      uid: acc?.uid || c.uid || '',
      user: c.user,
      name,
      avatar: acc?.avatar || '',
      initial: (name || '?').slice(0, 1).toUpperCase(),
      saved: true
    })
  }

  // 已登录但没存过密码的账号也给一行，点开就是空白登录页（只填学号）
  for (const a of accountState.accounts) {
    if (seen.has(a.uid)) continue
    seen.add(a.uid)
    const name = a.name || '未命名'
    rows.push({
      key: a.uid,
      uid: a.uid,
      user: a.xh || '',
      name,
      avatar: a.avatar || '',
      initial: (name || '?').slice(0, 1).toUpperCase(),
      saved: false
    })
  }
  return rows
})

/** 是否「添加账号」模式：正式版单账号一律按普通登录处理 */
function addingMode(): boolean {
  return route.query.add === '1' && multiUser()
}

/** 登录成功后的去向：添加账号则回账号列表，否则按 redirect 走 */
function afterLogin() {
  sessionStorage.removeItem(AUTO_KEY)
  if (addingMode()) {
    router.replace('/accounts')
    return
  }
  router.replace(String(route.query.redirect || firstTabPath()))
}

onMounted(async () => {
  if (credSupported) {
    readCreds().then((r) => (creds.value = r.items))
  }

  // 网页版走代理登录，完成后 server.js 会跳回 /?yb_uid=xxx#/home
  const q = new URLSearchParams(location.search)
  const uid = q.get('yb_uid')
  if (uid) {
    history.replaceState(null, '', location.pathname + location.hash)
    finishWebLogin(uid)
    return
  }

  // 添加账号：先清掉上一位用户留在认证中心的单点登录会话，
  // 否则 WebView 打开登录页会被直接放行成同一个人
  if (addingMode() && Capacitor.isNativePlatform()) {
    clearing.value = true
    try {
      await CasLogin.clearSession()
    } catch {
      /* 清不掉也继续，用户仍可尝试登录 */
    } finally {
      clearing.value = false
    }
    return
  }

  // 会话过期被踢回登录页。
  //
  // 这里**不再**自动跑一遍重登：请求层在抛错之前已经走过完整的一轮
  // （静默 → 需要时清会话开窗口），再到这儿说明那一轮没成。
  // 此时再自动弹一次窗口，只会变成「刚关掉又被弹一次」；
  // 直接把账号列表摆出来，用户点一下即可（点当前账号会再走一次自愈）。
  if (route.query.auto === '1' && Capacitor.isNativePlatform()) {
    error.value = '自动重新登录没成功，点下面你自己的账号登录一次'
  }
})

/** 网页版登录收尾：会话已在同源 Cookie 里，这里只需拿 uid 与资料 */
async function finishWebLogin(uid: string) {
  loading.value = true
  try {
    const u = await getUserDetail(uid, 'web')
    const realXh = String(u?.xh || '').trim()
    // 同一个人换了 uid：先把旧账号整条迁过来（收藏/设置跟着走）
    if (realXh) {
      const same = accountState.accounts.find((a) => a.uid !== uid && a.xh === realXh)
      if (same) rebindUid(same.uid, uid, 'web')
    }
    const major = u?.zy || ''
    upsertAccount({
      uid,
      cookie: 'web',
      name: u?.xm,
      xh: realXh,
      avatar: u?.avatar,
      phone: u?.phone,
      major,
      colleges: inferCollege(major) ? [inferCollege(major)] : []
    })
  } catch (e) {
    /* 会话可能尚未生效，进首页后会再补 */
    upsertAccount({ uid, cookie: 'web' })
  } finally {
    loading.value = false
    afterLogin()
  }
}

/**
 * 打开登录窗口并收尾。
 * 传 uid 或 user 时原生会把学工号、密码直接填进表单，
 * 用户只需要拖滑块 + 点「登录」。
 */
async function startLogin(uid?: string, user?: string) {
  if (loading.value) return
  error.value = ''
  if (!Capacitor.isNativePlatform()) {
    // 网页版：整条 CAS 链路经本地代理，登录后回到本域
    location.href = '/api/login_ahpu.jsp'
    return
  }
  loading.value = true
  try {
    // expectXh：按账号列表里的学号预填，密码只在同一个学号下才填
    const acc = uid ? accountState.accounts.find((a) => a.uid === uid) : undefined
    const res = await openCasLogin({
      uid,
      user,
      expectXh: acc?.xh || user || '',
      expectName: acc?.name || ''
    })
    if (!res || !res.uid || !res.cookie) {
      error.value = '未获取到登录信息，请重试'
      return
    }
    const newUid = String(res.uid)
    const newCookie = String(res.cookie)
    const expectXh = String(acc?.xh || user || '').trim()

    // 先核对再落盘：单账号模式下即使只是临时登记，也会提前清理旧账号。
    let u: any = null
    try {
      // 明确用这张票去问：不依赖「当前账号」是谁
      u = await getUserDetail(newUid, newCookie)
    } catch {
      /* 拉不到资料：身份无从核对，按用户自己的操作继续 */
    }

    const realXh = String(u?.xh || '').trim()
    const realName = String(u?.xm || '').trim()

    // 学号对不上本机这条账号记录 = 真的登成别人了。不切号、不覆盖资料。
    if (expectXh && realXh && realXh !== expectXh) {
      error.value =
        `这次登录进的是「${realName || '另一个账号'}」（学号 ${realXh}），` +
        `不是本机记的账号（学号 ${expectXh}）。点「用其他学号登录」自己输一次密码`
      return
    }

    if (u) {
      // 同一个人换了 yb_uid（旧记录 / 曾经串号）：把老账号整体迁到新 uid 上。
      // 收藏、设置、提醒都按 uid 分目录存，不迁就永远读不到，旧账号一删更是彻底没了。
      if (realXh) {
        const same = accountState.accounts.find(
          (a) => a.uid !== newUid && a.xh && a.xh === realXh
        )
        if (same) rebindUid(same.uid, newUid, newCookie)
      }
      const major = u.zy || ''
      const college = inferCollege(major)
      upsertAccount({
        uid: newUid,
        cookie: newCookie,
        name: realName,
        xh: realXh,
        avatar: u.avatar || '',
        phone: u.phone || '',
        major,
        colleges: college ? [college] : []
      })
    } else {
      // 查不到资料（网络问题）：会话照存，按正常登录处理
      upsertAccount({ uid: newUid, cookie: newCookie })
    }
    await syncCampus()
    afterLogin()
  } catch (e: any) {
    error.value = e?.message || '登录失败'
  } finally {
    loading.value = false
  }
}

/** 主按钮：没有可填的账号时用它，当前账号存过密码就顺手填上 */
async function doLogin() {
  const cur = currentAccount.value
  if (addingMode() || !cur) {
    openBlank()
    return
  }
  if (!Capacitor.isNativePlatform()) {
    startLogin(cur.uid)
    return
  }
  // 有当前账号时同样交给会话自愈：静默 → 需要时清会话开窗口，
  // 避免直接开窗口被 CAS 放行成别人、把当前账号切走
  if (loading.value || clearing.value) return
  error.value = ''
  loading.value = true
  try {
    const r = await reloginFor(cur.uid, { force: true, interactive: true })
    if (!r.ok) {
      error.value = r.reason || '登录没完成'
      return
    }
    await fillProfile(r.uid)
    await syncCampus()
    afterLogin()
  } finally {
    loading.value = false
  }
}

/** 换一个没在本机登录过的学号：先退掉 CAS 会话，再开空白登录页 */
async function openBlank() {
  if (loading.value || clearing.value) return
  error.value = ''
  if (!Capacitor.isNativePlatform()) {
    location.href = '/api/login_ahpu.jsp'
    return
  }
  clearing.value = true
  try {
    await CasLogin.clearSession()
  } catch {
    /* 清不掉也能继续 */
  } finally {
    clearing.value = false
  }
  await startLogin()
}

/**
 * 拉一次资料补到账号上。
 * 会话此时已经写好，`getUserDetail` 用的是当前账号的 cookie；
 * 失败只影响姓名头像，不影响登录本身。
 */
async function fillProfile(uid: string) {
  const acc = accountState.accounts.find((a) => a.uid === uid)
  if (!acc) return
  try {
    const u = await getUserDetail(uid, acc.cookie)
    const major = u?.zy || ''
    const college = inferCollege(major)
    setAccountProfile(uid, {
      name: u?.xm || acc.name,
      xh: u?.xh || acc.xh,
      avatar: u?.avatar || acc.avatar,
      phone: u?.phone || '',
      major,
      colleges: college ? [college] : []
    })
  } catch {
    /* 拉不到资料不影响登录 */
  }
}

/**
 * 点某一行账号。
 *
 * 两种走法，区别很关键：
 *
 * 1. **点的是当前账号** → 交给 `reloginFor` 统一处理。它会先试静默；
 *    若认证中心里是别人，**先清掉那份会话再开窗口**，让认证中心重新问账号。
 *    这里绝不能用「直接开窗口」那条路：CAS 会把窗口放行成上一个人，
 *    拿回来的是别人的票，还会把当前账号切走（用户以为登的是自己，实际不是）。
 *
 * 2. **点的是别的账号 / 还没绑 uid 的学号** → 必须先清会话再开窗口，
 *    否则同样会被放行成现在这个人，填进去的密码根本用不上。
 */
async function loginAs(row: PickRow) {
  if (loading.value || clearing.value) return
  error.value = ''
  const cur = currentAccount.value

  if (Capacitor.isNativePlatform() && cur && row.uid && row.uid === cur.uid) {
    loading.value = true
    try {
      const r = await reloginFor(row.uid, { force: true, interactive: true })
      if (!r.ok) {
        error.value = r.reason || '没登上，请再试一次'
        return
      }
      await fillProfile(r.uid)
      await syncCampus()
      afterLogin()
    } finally {
      loading.value = false
    }
    return
  }

  const needClear = !row.uid || (!!cur && row.uid !== cur.uid)
  if (needClear && Capacitor.isNativePlatform()) {
    clearing.value = true
    try {
      await CasLogin.clearSession()
    } catch {
      /* 清不掉也能继续 */
    } finally {
      clearing.value = false
    }
  }
  await startLogin(row.uid || undefined, row.user || undefined)
}

async function forget(row: PickRow) {
  if (!row.saved || !row.user) return
  const ok = await showConfirm({
    title: '忘掉保存的密码',
    message: `忘掉「${row.name}」在本机保存的密码？\n下次登录需要手动输入。`,
    icon: 'warning',
    danger: true,
    okText: '忘掉'
  })
  if (!ok) return
  await forgetCred(row.user)
  creds.value = creds.value.filter((c) => c.user !== row.user)
}

function onTitleTap() {
  tapCount.value++
  if (tapCount.value >= 5) {
    showManual.value = true
    tapCount.value = 0
  }
}

function applyManual() {
  const raw = manualCookie.value.trim()
  const m = raw.match(/JSESSIONID=([A-Fa-f0-9]+)/i)
  const uidm = raw.match(/yb_uid=([a-z0-9]+)/i)
  if (!m || !uidm) {
    error.value = '格式不对，需要包含 JSESSIONID 与 yb_uid'
    return
  }
  const uid = uidm[1]
  const cookie = `JSESSIONID=${m[1]}`
  loading.value = true
  getUserDetail(uid, cookie)
    .then((u) => {
      const realXh = String(u?.xh || '').trim()
      if (realXh) {
        const same = accountState.accounts.find((a) => a.uid !== uid && a.xh === realXh)
        if (same) rebindUid(same.uid, uid, cookie)
      }
      const major = u?.zy || ''
      upsertAccount({
        uid,
        cookie,
        name: u?.xm,
        xh: realXh,
        avatar: u?.avatar,
        major,
        colleges: inferCollege(major) ? [inferCollege(major)] : []
      })
    })
    .catch(() => {
      upsertAccount({ uid, cookie })
    })
    .finally(() => {
      loading.value = false
      afterLogin()
    })
}
</script>

<template>
  <div class="login">
    <div class="hero">
      <div class="logo">二课</div>
      <h1 @click="onTitleTap">徽程小助手</h1>
      <p>安徽工程大学 · 第二课堂</p>
    </div>

    <div class="panel">
      <div class="tip">
        <span class="dot" />
        <span v-if="clearing">正在退出上一位账号的登录状态…</span>
        <span v-else-if="addingMode()">
          {{ isNative ? '已退出上一位账号，请使用新学号登录' : '浏览器可能保留上次认证；若自动登录了同一账号，请先在浏览器退出统一认证' }}
        </span>
        <span v-else-if="route.query.auto === '1'">
          登录状态已过期，正在重新登录。认证中心的会话还在时会自动进入；
          需要输密码说明那边的会话也过期了，登录一次即可，不用先退出登录。
        </span>
        <span v-else>使用学校统一身份认证登录，需在跳转页面完成一次滑块验证</span>
      </div>

      <p v-if="campusNote" class="campus" :class="{ bad: campusStatus && !(campusStatus.jw && campusStatus.leave) }">
        {{ campusNote }}
      </p>

      <!-- 本机记住的账号：点一下就把学号密码填进认证页 -->
      <div v-if="credRows.length" class="pick">
        <div class="pick-hd">
          <span>选账号，自动填好学号密码</span>
          <span class="pick-tip">密码只存本机</span>
        </div>

        <div class="pick-list">
          <button
            v-for="row in credRows"
            :key="row.key"
            class="pick-row"
            :disabled="loading || clearing"
            @click="loginAs(row)"
          >
            <span class="ava">
              <img v-if="row.avatar" :src="row.avatar" alt="" />
              <template v-else>{{ row.initial }}</template>
            </span>
            <span class="pick-main">
              <span class="pick-name">
                {{ row.name }}
                <em v-if="row.uid && currentAccount && row.uid === currentAccount.uid" class="pick-cur">当前</em>
              </span>
              <span class="pick-sub">{{ row.user || '未记录学工号' }}</span>
            </span>
            <span class="pick-state" :class="{ off: !row.saved }">{{ row.saved ? '已存密码' : '手动登录' }}</span>
            <span class="pick-go">›</span>
          </button>
        </div>

        <div class="pick-foot">
          <button class="btn btn-ghost btn-sm" :disabled="loading || clearing" @click="openBlank">
            用其他学号登录
          </button>
          <span class="pick-note">拖完滑块点「登录」即可，账号密码已经填好</span>
        </div>
      </div>

      <button v-else class="btn primary-btn" :disabled="loading || clearing" @click="doLogin">
        <span v-if="clearing" class="spin">准备中…</span>
        <span v-else-if="!loading">学号密码登录</span>
        <span v-else class="spin">登录中…</span>
      </button>

      <p v-if="error" class="err">{{ error }}</p>

      <div v-if="showManual" class="manual">
        <label>导入登录信息（粘贴含 JSESSIONID 与 yb_uid 的地址）</label>
        <textarea v-model="manualCookie" rows="3" placeholder="http://2ndc.ahpu.edu.cn/yb/#/?yb_uid=xxxx  JSESSIONID=xxxx" />
        <button class="btn btn-ghost btn-sm" @click="applyManual">确认导入</button>
      </div>

      <p class="foot">
        {{ credSupported ? '登录过一次后，学工号与密码会记在本机，下次点一下就能填好；只存应用私有目录，不上传' : '登录信息仅保存在本机，不会上传任何服务器' }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.login {
  /* 上层现在是「按内容长高」，百分比高度会算成 0，这里必须用 100vh */
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 24px calc(40px + var(--safe-bottom));
  background:
    radial-gradient(120% 60% at 50% 0%, var(--md-primary-container) 0%, transparent 60%),
    var(--md-surface-1);
}

.hero {
  text-align: center;
  margin-bottom: 28px;
}

.logo {
  width: 76px;
  height: 76px;
  margin: 0 auto 16px;
  border-radius: 22px;
  background: linear-gradient(135deg, var(--md-primary), var(--md-tertiary));
  color: #fff;
  font-size: 26px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 10px 30px color-mix(in srgb, var(--md-primary) 35%, transparent);
  letter-spacing: 1px;
}

h1 {
  font-size: 24px;
  margin: 0 0 6px;
  font-weight: 800;
  letter-spacing: 0.5px;
}

.hero p {
  margin: 0;
  color: var(--md-on-surface-2);
  font-size: 13px;
}

.panel {
  background: var(--md-surface);
  border-radius: var(--radius-xl);
  padding: 22px 20px;
  box-shadow: var(--shadow-2);
}

.tip {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 12.5px;
  color: var(--md-on-surface-2);
  line-height: 1.6;
  margin-bottom: 18px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--md-primary);
  margin-top: 7px;
  flex: none;
}

.campus {
  margin: -8px 0 16px;
  padding: 8px 12px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--md-primary) 10%, transparent);
  color: var(--md-primary);
  font-size: 12px;
  line-height: 1.6;
}

.campus.bad {
  background: color-mix(in srgb, var(--md-error) 10%, transparent);
  color: var(--md-error);
}

.primary-btn {
  width: 100%;
  height: 50px;
  font-size: 16px;
}

.err {
  color: var(--md-error);
  font-size: 13px;
  margin: 12px 0 0;
  text-align: center;
}

.foot {
  text-align: center;
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  margin: 18px 0 0;
  line-height: 1.6;
}

/* ---------- 选账号自动填充 ---------- */
.pick-hd {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--md-on-surface-2);
  margin-bottom: 10px;
}

.pick-tip {
  font-size: 11px;
  font-weight: 500;
  color: var(--md-on-surface-3);
}

.pick-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pick-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-md);
  background: var(--md-surface-1);
  text-align: left;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.pick-row:active {
  background: var(--md-primary-container);
  border-color: var(--md-primary);
}

.pick-row:disabled {
  opacity: 0.6;
}

.ava {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: linear-gradient(135deg, var(--md-primary), var(--md-tertiary));
  color: #fff;
  font-size: 15px;
  font-weight: 700;
}

.ava img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.pick-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pick-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--md-on-surface);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pick-cur {
  font-style: normal;
  font-size: 9.5px;
  font-weight: 700;
  padding: 1px 5px;
  margin-left: 4px;
  border-radius: var(--radius-full);
  background: var(--md-primary);
  color: #fff;
  vertical-align: 1px;
}

.pick-sub {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}

.pick-state {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--radius-full);
  background: color-mix(in srgb, var(--md-primary) 12%, transparent);
  color: var(--md-primary);
}

.pick-state.off {
  background: var(--md-surface-2, rgba(128, 128, 128, 0.12));
  color: var(--md-on-surface-3);
}

.pick-go {
  flex: none;
  color: var(--md-on-surface-3);
  font-size: 18px;
  line-height: 1;
}

.pick-foot {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: stretch;
}

.pick-note {
  font-size: 11px;
  color: var(--md-on-surface-3);
  text-align: center;
  line-height: 1.5;
}

.manual {
  margin-top: 16px;
  padding-top: 16px;
  border-top: 1px dashed var(--md-outline);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.manual label {
  font-size: 12px;
  color: var(--md-on-surface-2);
}

.manual textarea {
  width: 100%;
  border: 1px solid var(--md-outline);
  border-radius: var(--radius-sm);
  padding: 10px;
  background: var(--md-surface-1);
  resize: none;
  font-size: 12px;
}

.spin {
  opacity: 0.85;
}

/* ===== 方向 A 瑞士日程：纸面登录页 ===== */
.login {
  background: var(--md-surface-1);
  justify-content: flex-start;
  padding: calc(var(--safe-top) + 96px) 24px calc(40px + var(--safe-bottom));
}
.login .hero {
  text-align: left;
  margin-bottom: 30px;
  padding-bottom: 18px;
  border-bottom: 1.5px solid var(--md-on-surface);
}
.login .logo {
  width: 56px;
  height: 56px;
  margin: 0 0 16px;
  border-radius: 4px;
  background: transparent;
  border: 1.5px solid var(--md-on-surface);
  color: var(--md-on-surface);
  box-shadow: none;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.5px;
}
.login h1 {
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.4px;
  margin: 0 0 4px;
}
.login .hero p {
  font-size: 13px;
  color: var(--md-on-surface-2);
}
.login .panel {
  padding: 0;
  background: transparent;
  box-shadow: none;
  border-radius: 0;
}
.login .tip {
  background: transparent;
  border-radius: 0;
  padding: 0;
  color: var(--md-on-surface-2);
  font-size: 12.5px;
  line-height: 1.7;
}
.login .primary-btn {
  height: 50px;
  border-radius: 8px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.3px;
  box-shadow: none;
}
.login .pick,
.login .manual {
  border-radius: 8px;
  box-shadow: none;
  border: 1px solid var(--md-outline);
  background: var(--md-surface);
}
.login .pick-row {
  border-radius: 0;
}
.login .foot {
  color: var(--md-on-surface-3);
  font-size: 11px;
  line-height: 1.7;
}
</style>
