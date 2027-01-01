<script setup lang="ts">
/**
 * 教务系统入口页（底栏「教务」栏目）。
 * 把教务模块的几个页面（课表/考试/成绩/计划/选课/评教）和请假收拢到一处。
 */
import Glyph from '@/components/Glyph.vue'
import { useResource } from '@/core/useResource'
import { watch, computed } from 'vue'
import { useRouter } from 'vue-router'
import { getHome } from './cache'
import { moduleEnabled } from '@/core/module/prefs'
import { currentAccount, currentUid } from '@/store/account'
import { campus, jwReady } from '@/store/campus'

const router = useRouter()
const source = useResource<Awaited<ReturnType<typeof getHome>> | null>(null)
const { data, loading, error: err } = source
const semText = computed(() => data.value?.home.semesterName)
const weekNo = computed(() => data.value?.home.weekNo)
const icons = ['calendar', 'test', 'score', 'plan', 'plus', 'star', 'plane'] as const
function reload() {
  if (!loading.value) source.load(() => getHome(true))
}
watch(currentUid, () => source.load(() => getHome(), true), { immediate: true })

const acc = computed(() => currentAccount.value)

const entries = computed(() => {
  const list = [
    { title: '我的课表', desc: '按周查看课程与教室', to: '/timetable' },
    { title: '我的考试', desc: '考试时间、地点、座位号与倒计时', to: '/exams' },
    { title: '我的成绩', desc: '各学期成绩、绩点与历年汇总', to: '/grades' },
    { title: '计划完成情况', desc: '培养方案学分要求与已修/在读明细', to: '/plan' },
    { title: '选课', desc: '选课轮次、课程余量与选课 / 退选', to: '/elect' },
    { title: '量化评教', desc: '教学任务评教问卷，逐门填写提交', to: '/eval' }
  ]
  if (moduleEnabled('leave')) {
    list.push({ title: '请假', desc: '请假申请、记录、销假与撤销', to: '/leave' })
  }
  return list
})

</script>

<template>
  <div class="page edu campus-page">
    <header class="hd campus-head">
      <div class="hd-l">
        <h1>教务系统</h1>
        <p v-if="acc" class="who">
          {{ acc.name || '当前账号' }} · {{ jwReady() ? '教务已核验 ' + campus.jwXh : '教务身份待核验' }}
        </p>
      </div>
      <button class="icon-btn" :disabled="loading" aria-label="刷新" @click="reload">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" :class="{ spin: loading }">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      </button>
    </header>

    <div class="wrap">
      <!-- 当前学期 -->
      <section class="sem">
        <template v-if="loading && !semText">
          <span class="skeleton sk" />
        </template>
        <template v-else-if="err">
          <p class="err">{{ err }}</p>
          <button class="retry" @click="reload">重试</button>
        </template>
        <template v-else>
          <div class="sem-l">
            <span class="k">当前学期{{ data?.stale ? ' · 缓存' : '' }}</span>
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
        <button v-for="(it,i) in entries" :key="it.to" class="row" @click="router.push(it.to)">
          <span class="no"><Glyph :name="icons[i]" /></span>
          <span class="txt">
            <b>{{ it.title }}</b>
            <small>{{ it.desc }}</small>
          </span>
          <span class="arrow"><Glyph name="arrow" :size="16" /></span>
        </button>
      </section>

      <p class="note">数据来自学校教务系统，仅供个人查询。</p>
    </div>
  </div>
</template>

<style scoped>
.who {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--md-on-surface-2);
  overflow-wrap: anywhere;
  word-break: break-word;
}
.sem {
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:22px 18px;border-radius:var(--radius-lg);margin-bottom:16px;
  color:var(--md-on-primary-container);
  background:linear-gradient(117deg,var(--md-primary-container) 24%,var(--md-secondary-container));
}
.sem-r {flex:none}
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
  padding:0 16px;
  border-radius:var(--radius-lg);
  box-shadow:var(--shadow-1);
  background:var(--md-surface);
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
  transition:
    transform var(--m-press) var(--ease-standard),
    opacity var(--m-release) var(--ease-standard);
}
.row:active {
  opacity: 0.7;
  transform: scale(0.985);
}
@media (prefers-reduced-motion: reduce) {
  .row:active { transform: none; }
}
.row:last-child {border:none}
.no {flex:none;width:40px;height:40px;display:grid;place-items:center;border-radius:12px;background:var(--md-primary-container);color:var(--md-on-primary-container)}
.row:nth-child(3n+2) .no {background:var(--md-accent-container);color:var(--md-on-accent-container)}
.row:nth-child(3n) .no {background:var(--md-tertiary-container);color:var(--md-on-tertiary-container)}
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
  font-size: 12px;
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
