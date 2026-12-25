<script setup lang="ts">
/**
 * 教务系统入口页（底栏「教务」栏目）。
 * 把教务模块的几个页面（课表/考试/成绩/计划/选课/评教）和请假收拢到一处。
 */
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { getHome } from './cache'
import { moduleEnabled } from '@/core/module/prefs'
import { currentAccount } from '@/store/account'
import { campus } from '@/store/campus'

const router = useRouter()
const loading = ref(true)
const err = ref('')
const semText = ref('')
const weekNo = ref(0)
const reloading = ref(false)

const acc = computed(() => currentAccount.value)

const entries = computed(() => {
  const list = [
    { no: '01', title: '我的课表', desc: semText.value ? `${semText.value} · 整学期一次看完` : '整学期课表，按周查看', to: '/timetable' },
    { no: '02', title: '我的考试', desc: '考试时间、地点、座位号与倒计时', to: '/exams' },
    { no: '03', title: '我的成绩', desc: '各学期成绩、绩点与历年汇总', to: '/grades' },
    { no: '04', title: '计划完成情况', desc: '培养方案学分要求与已修/在读明细', to: '/plan' },
    { no: '05', title: '选课', desc: '选课轮次、课程余量与选课 / 退选', to: '/elect' },
    { no: '06', title: '量化评教', desc: '教学任务评教问卷，逐门填写提交', to: '/eval' }
  ]
  if (moduleEnabled('leave')) {
    list.push({ no: '07', title: '请假', desc: '请假申请、记录、销假与撤销', to: '/leave' })
  }
  return list
})

async function load(force = false) {
  loading.value = true
  err.value = ''
  try {
    const { home } = await getHome(force)
    semText.value = home.semesterName
    weekNo.value = home.weekNo
  } catch (e: any) {
    err.value = String(e?.message || e)
  }
  loading.value = false
}

async function reload() {
  if (reloading.value) return
  reloading.value = true
  await load(true)
  reloading.value = false
}

onMounted(() => load())
</script>

<template>
  <div class="page edu">
    <header class="hd">
      <div class="hd-l">
        <h1>教务系统</h1>
        <p v-if="acc?.name || campus.name" class="who">
          {{ acc?.name || campus.name }}
          <template v-if="acc?.xh || campus.no"> · {{ acc?.xh || campus.no }}</template>
        </p>
      </div>
      <button class="icon-btn" :disabled="reloading" aria-label="刷新" @click="reload">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: reloading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <!-- 当前学期 -->
      <section class="sem">
        <template v-if="loading && !semText">
          <span class="sk" />
        </template>
        <template v-else-if="err">
          <p class="err">{{ err }}</p>
          <button class="retry" @click="load(true)">重试</button>
        </template>
        <template v-else>
          <div class="sem-l">
            <span class="k">当前学期</span>
            <b>{{ semText || '—' }}</b>
          </div>
          <div class="sem-r">
            <span class="k">教学周</span>
            <b>{{ weekNo ? `第 ${weekNo} 周` : '—' }}</b>
          </div>
        </template>
      </section>

      <!-- 功能入口 -->
      <section class="list">
        <button v-for="it in entries" :key="it.to" class="row" @click="router.push(it.to)">
          <span class="no">{{ it.no }}</span>
          <span class="txt">
            <b>{{ it.title }}</b>
            <small>{{ it.desc }}</small>
          </span>
          <span class="arrow">›</span>
        </button>
      </section>

      <p class="note">数据来自学校教务系统（xjwxt.ahpu.edu.cn），仅供个人查询。</p>
    </div>
  </div>
</template>

<style scoped>
.edu {
  background: var(--md-surface-1);
  padding: calc(var(--safe-top) + 18px) 20px calc(var(--tabbar-h) + var(--safe-bottom) + 24px);
}
.hd {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}
.hd h1 {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.4px;
  color: var(--md-on-surface);
}
.who {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.icon-btn {
  width: 34px;
  height: 34px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--md-on-surface-2);
  border-radius: 8px;
}
.spin {
  animation: spin 0.9s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.sem {
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0 14px;
  border-top: 1.5px solid var(--md-on-surface);
  border-bottom: 1px solid var(--md-outline);
  margin-bottom: 6px;
}
.sem-l,
.sem-r {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.sem-r {
  text-align: right;
}
.k {
  font-size: 11px;
  color: var(--md-on-surface-3);
  letter-spacing: 0.3px;
}
.sem b {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.sk {
  display: inline-block;
  width: 140px;
  height: 18px;
  border-radius: 4px;
  background: var(--md-surface-2);
}
.err {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--md-error);
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.retry {
  flex: none;
  border: 1px solid var(--md-outline);
  background: transparent;
  color: var(--md-on-surface);
  border-radius: 6px;
  padding: 4px 12px;
  font-size: 12px;
}
.list {
  display: flex;
  flex-direction: column;
}
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 15px 0;
  border: 0;
  border-bottom: 1px solid var(--md-outline);
  background: transparent;
  text-align: left;
  color: inherit;
}
.row:active {
  opacity: 0.65;
}
.no {
  flex: none;
  width: 26px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--md-outline);
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--md-on-surface-3);
  font-variant-numeric: tabular-nums;
}
.txt {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.txt b {
  font-size: 15.5px;
  font-weight: 650;
  color: var(--md-on-surface);
}
.txt small {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--md-on-surface-3);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.arrow {
  flex: none;
  font-size: 20px;
  line-height: 1;
  color: var(--md-on-surface-3);
}
.note {
  margin: 18px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
  text-align: center;
  overflow-wrap: anywhere;
  word-break: break-word;
}
</style>
