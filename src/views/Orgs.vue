<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { goBack } from '@/nav'
import { getMyOrgs, type MyOrg } from '@/api'

const router = useRouter()
const list = ref<MyOrg[]>([])
const loading = ref(true)
const errorMsg = ref('')

async function load() {
  loading.value = true
  errorMsg.value = ''
  try {
    list.value = await getMyOrgs()
  } catch (e: any) {
    errorMsg.value = e?.message || '加载失败'
    if (e?.name === 'SessionExpiredError') {
      router.replace({ path: '/login', query: { auto: '1', redirect: '/orgs' } }).catch(() => {})
    }
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="page-plain orgs">
    <header class="hd">
      <button class="back" @click="goBack()">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m14.5 5-7 7 7 7"/></svg>
      </button>
      <h1>我的组织</h1>
    </header>

    <div class="wrap">
      <div v-if="loading" class="tip-line">加载中…</div>

      <div v-else-if="errorMsg" class="empty">
        <span class="emoji">😕</span>
        <p>{{ errorMsg }}</p>
        <button class="btn btn-tonal btn-sm" @click="load">重试</button>
      </div>

      <div v-else-if="!list.length" class="empty">
        <span class="emoji">🏫</span>
        <p>还没有加入任何组织</p>
      </div>

      <template v-else>
        <div v-for="o in list" :key="o.zzbh" class="org-card" @click="router.push(`/org/${o.zzbh}`)">
          <img v-if="o.zzlogo" :src="o.zzlogo" class="org-logo" alt="" />
          <span v-else class="org-logo ph">{{ o.zzmc.slice(-2) }}</span>
          <div class="org-main">
            <strong>{{ o.zzmc }}</strong>
            <span>点击查看成员与成绩单</span>
          </div>
          <span class="arrow">›</span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.orgs {
  padding-bottom: 30px;
}

.hd {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px 10px;
}

.hd h1 {
  font-size: 19px;
  font-weight: 700;
}

.back {
  width: 34px;
  height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-full);
  color: var(--md-on-surface-2);
}

.wrap {
  padding: 4px 16px;
}

.tip-line {
  padding: 24px 0;
  text-align: center;
  font-size: 12.5px;
  color: var(--md-on-surface-3);
}

.org-card {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 13px;
  margin-bottom: 10px;
  border-radius: var(--radius-md);
  background: var(--md-surface);
  box-shadow: var(--shadow-1);
  text-align: left;
}

.org-card:active {
  background: var(--md-surface-1);
}

.org-logo {
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-sm);
  object-fit: cover;
  background: var(--md-surface-2);
}

.org-logo.ph {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 700;
  color: var(--md-on-surface-3);
}

.org-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.org-main strong {
  font-size: 14.5px;
  font-weight: 650;
}

.org-main span {
  font-size: 11.5px;
  color: var(--md-on-surface-3);
}

.arrow {
  flex: none;
  font-size: 18px;
  color: var(--md-on-surface-3);
}

.empty {
  padding: 60px 0;
  text-align: center;
  color: var(--md-on-surface-3);
}

.empty .emoji {
  font-size: 30px;
  display: block;
  margin-bottom: 8px;
}

.empty p {
  font-size: 13px;
  margin-bottom: 12px;
}
</style>
