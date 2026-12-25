<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { accountState, currentAccount, switchAccount, removeAccount } from '@/store/account'
import { multiUser } from '@/env'
import { allFavorites } from '@/store/favorite'
import { coEnrol } from '@/store/coEnrol'
import { forgetCredOfUid } from '@/loginCreds'
import { showConfirm } from '@/core/ui/dialog'

const router = useRouter()

function isCurrent(id: string) {
  return currentAccount.value?.id === id
}

function choose(id: string) {
  if (isCurrent(id)) return
  // 正式版单账号：不允许切到别的账号
  if (!multiUser()) return
  switchAccount(id)
  router.replace('/home')
}

/** 正式版只展示当前账号（历史遗留的其它账号会被启动时的清理逻辑删掉，这里再兜一层） */
const visible = computed(() =>
  multiUser()
    ? accountState.accounts
    : accountState.accounts.filter((a) => a.id === currentAccount.value?.id)
)

async function del(id: string, name?: string) {
  // 把收藏条数说清楚：删账号会连它名下的收藏一起清掉，
  // 以前只写「收藏」两个字，用户删掉重复账号后才发现收藏没了
  const favs = allFavorites(id).length
  const favText = favs > 0 ? `收藏（${favs} 条）` : '收藏'
  const ok = await showConfirm({
    title: '删除账号',
    message:
      `删除账号「${name || '未命名'}」？\n本地登录信息、${favText}、筛选设置都会一起清除。`,
    danger: true,
    okText: '删除'
  })
  if (!ok) return
  // 共同报名的排除名单里也别留着他的 uid（同名重新登录时会被莫名跳过）
  const i = coEnrol.skip.indexOf(id)
  if (i >= 0) coEnrol.skip.splice(i, 1)
  removeAccount(id)
  // 这个人的学工号密码也别留在本机
  forgetCredOfUid(id)
  if (!accountState.accounts.length) router.replace('/login')
}

function add() {
  // add=1 告诉路由守卫：这是"再加一个账号"，不要因为已登录而弹回首页
  router.push({ path: '/login', query: { add: '1' } })
}

function fmt(ts: number) {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
</script>

<template>
  <div class="page-plain acc">
    <header class="hd">
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>账号管理</h1>
    </header>

    <div class="wrap">
      <div
        v-for="a in visible"
        :key="a.id"
        class="acc-item card"
        :class="{ on: isCurrent(a.id) }"
        @click="choose(a.id)"
      >
        <div class="ava">
          <img v-if="a.avatar" :src="a.avatar" alt="" />
          <span v-else>{{ (a.name || '同').slice(-1) }}</span>
        </div>
        <div class="info">
          <div class="nm">
            {{ a.name || '未命名账号' }}
            <span v-if="isCurrent(a.id)" class="badge">当前</span>
          </div>
          <div class="sub">{{ a.xh || a.uid.slice(0, 10) + '…' }}</div>
          <div class="time">最近使用 {{ fmt(a.lastActive) }}</div>
        </div>
        <button class="del" @click.stop="del(a.id, a.name)">删除</button>
      </div>

      <div v-if="!accountState.accounts.length" class="empty">
        <span class="emoji">👥</span>
        <p>还没有添加账号</p>
      </div>

      <template v-if="multiUser()">
        <button class="btn add" @click="add">+ 添加账号</button>
      </template>
      <p v-else class="single-tip">
        正式版只支持一个账号。切换账号、共同报名、共同签到只在开发版里保留。
      </p>

      <p v-if="multiUser()" class="tip">
        每个账号的收藏、筛选条件、提醒都是独立的，切换后互不影响；
        已经排好的后台报名任务会继续按各自的账号跑，不用停留在那个账号上。
      </p>

      <p v-if="multiUser()" class="tip">
        要注意：学校认证中心在一台设备上只保留一份会话，谁最后登录就是谁。
        非当前账号的登录过期后，要切过去在「我的收藏」点一次「刷新登录」重新登
        （可能会要密码），它的后台报名才会继续。
      </p>
    </div>
  </div>
</template>

<style scoped>
.single-tip {
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}

.acc {
  padding-bottom: 30px;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(var(--safe-top) + 12px) 14px 10px;
}

.back {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--md-surface);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: var(--shadow-1);
}

.hd h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 800;
}

.wrap {
  padding: 0 14px;
}

.acc-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  margin-bottom: 10px;
  border: 1.5px solid transparent;
}

.acc-item.on {
  border-color: var(--md-primary);
}

.ava {
  width: 46px;
  height: 46px;
  border-radius: 15px;
  overflow: hidden;
  flex: none;
  background: linear-gradient(135deg, var(--md-primary), var(--md-tertiary));
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
}

.ava img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.info {
  flex: 1;
  min-width: 0;
}

.nm {
  font-size: 14.5px;
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 6px;
}

.badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.sub {
  font-size: 12px;
  color: var(--md-on-surface-2);
  margin-top: 2px;
}

.time {
  font-size: 10.5px;
  color: var(--md-on-surface-3);
  margin-top: 3px;
}

.del {
  font-size: 12px;
  color: var(--md-error);
  padding: 6px 10px;
  border-radius: var(--radius-full);
  background: var(--md-error-container);
}

.add {
  width: 100%;
  margin-top: 4px;
}

.tip {
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--md-on-surface-3);
  margin: 16px 4px 0;
}
</style>
