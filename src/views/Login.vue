<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { Capacitor } from '@capacitor/core'
import { accountGuard, accountState, currentAccount, rebindUid, upsertAccount } from '@/store/account'
import { checkedIdentity, savedAccount } from '@/identity'
import { acceptNativeLogin, withLoginWindow } from '@/core/auth/verified'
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
const isNative = Capacitor.isNativePlatform()
const error = ref('')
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
  }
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
    // 不能先按旧绑定取姓名，再展示另一条记录的学号。没有匹配时按未绑定处理。
    const user = c.user.trim()
    if (!user) continue
    const acc = savedAccount(accountState.accounts, user)
    const key = acc?.uid || `saved:${user}`
    if (seen.has(key)) continue
    seen.add(key)
    const name = acc?.name || c.user
    rows.push({
      key,
      uid: acc?.uid || '',
      user,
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
  return selectedUid.value ? rows.filter(row => row.uid === selectedUid.value) : rows
})

const selectedUid = computed(() => multiUser() ? String(route.query.selectUid || '') : '')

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
  if (uid && !isNative) {
    history.replaceState(null, '', location.pathname + location.hash)
    finishWebLogin(uid)
    return
  }

  // 会话过期被踢回登录页。
  //
  // 这里**不再**自动跑一遍重登：请求层在抛错之前已经走过完整的一轮
  // （静默 → 需要时清会话开窗口），再到这儿说明那一轮没成。
  // 此时再自动弹一次窗口，只会变成「刚关掉又被弹一次」；
  // 直接把账号列表摆出来，由用户选择。
  if (route.query.auto === '1' && Capacitor.isNativePlatform()) {
    error.value = '自动重新登录没成功，点下面你自己的账号登录一次'
  }
})

const WEB_TARGET = 'erke.web.loginTarget'
async function finishWebLogin(uid: string) {
  loading.value = true
  const assertCurrent = accountGuard()
  try {
    const target = JSON.parse(sessionStorage.getItem(WEB_TARGET) || '{}')
    sessionStorage.removeItem(WEB_TARGET)
    const u = await getUserDetail(uid, 'web')
    assertCurrent()
    const who = checkedIdentity(uid, { xh: String(u?.xh || ''), name: String(u?.xm || '') }, target.xh, target.uid)
    const same = savedAccount(accountState.accounts, who.xh)
    if (same && same.uid !== uid && !rebindUid(same.uid, uid, 'web')) throw new Error('账号冲突，未切换')
    const major = u?.zy || ''
    upsertAccount({
      uid, cookie: 'web', name: who.name, xh: who.xh, avatar: u?.avatar, phone: u?.phone,
      major, colleges: inferCollege(major) ? [inferCollege(major)] : []
    })
    afterLogin()
  } catch (e: any) {
    error.value = e?.message || '登录身份核验失败，未切换账号'
  } finally {
    loading.value = false
  }
}

/** 点选的学号就是核验目标。由原生窗口等待旧登录状态清理完成，不在页面挂载时提前清理。 */
async function loginAs(row?: PickRow) {
  if (loading.value) return
  error.value = ''
  campusStatus.value = null
  const target = row?.uid || ''
  const expected = row?.user.trim() || ''
  if (!isNative) {
    sessionStorage.setItem(WEB_TARGET, JSON.stringify({ uid: target, xh: expected }))
    location.href = '/api/login_ahpu.jsp'
    return
  }
  loading.value = true
  try {
    await withLoginWindow(async assertCurrent => {
      const result = await openCasLogin({
        user: expected, expectXh: expected, expectName: row?.name || '', forceClear: true
      })
      await acceptNativeLogin(result, target, expected, assertCurrent)
    })
    const assertCurrent = accountGuard()
    await syncCampus()
    assertCurrent()
    afterLogin()
  } catch (e: any) {
    error.value = e?.message || '登录未完成，请重试'
  } finally {
    loading.value = false
  }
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

</script>

<template>
  <div class="login">
    <div class="hero">
      <div class="logo">二课</div>
      <h1>徽程小助手</h1>
      <p>安徽工程大学 · 第二课堂</p>
    </div>

    <div class="panel">
      <div class="tip">
        <span class="dot" />
        <span v-if="selectedUid">该账号还需核实身份。请点下方账号完成认证；取消不会切换。</span>
        <span v-else-if="addingMode()">登录时请核对新账号的学号，确认后再提交。</span>
        <span v-else-if="route.query.auto === '1'">请点选自己的账号并完成学校认证。</span>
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
            :disabled="loading"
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
          <button class="btn btn-ghost btn-sm" :disabled="loading" @click="loginAs()">
            用其他学号登录
          </button>
          <span class="pick-note">拖完滑块点「登录」即可，账号密码已经填好</span>
        </div>
      </div>

      <button v-else class="btn primary-btn" :disabled="loading" @click="loginAs()">
        <span v-if="!loading">学号密码登录</span>
        <span v-else class="spin">登录中…</span>
      </button>

      <p v-if="error" class="err">{{ error }}</p>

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
  transition:
    background var(--m-icon) var(--ease-standard),
    border-color var(--m-icon) var(--ease-standard),
    transform var(--m-press) var(--ease-standard);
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
.login .pick {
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
