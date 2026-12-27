<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { pad, weekdays } from '@/core/calendar'
import { isTabVisible } from '@/core/module/prefs'
import { useAgenda } from '@/features/agenda/useAgenda'
import WeekGrid from '@/features/agenda/WeekGrid.vue'
import CampusScene from '@/components/CampusScene.vue'
import ActivityCard from '@/components/ActivityCard.vue'
import Glyph from '@/components/Glyph.vue'
import PullRefreshTip from '@/components/PullRefreshTip.vue'
import { usePullRefresh } from '@/core/ui/pullRefresh'

const router = useRouter()
const {
  selected, offset, week, days, rows, busy, settled, exams, activities, tomorrow, tomorrowFirst,
  loadWeek, loadTomorrow, loadMine, loadDiscover, weekError, mineError, discoverError,
  discoverLoading, tomorrowError, tomorrowLoading, tomorrowWeek
} = useAgenda()
const weekly = ref(false)
const exam = computed(() => exams.value[0])
/** 跨日二课默认折叠：今日安排只显示当天起止的二课，点「查看更多」才展开跨日安排 */
const showCrossDay = ref(false)
const mainRows = computed(() => rows.value.filter((r) => !r.crossDay))
const crossRows = computed(() => rows.value.filter((r) => r.crossDay))
watch([offset, weekly], () => {
  showCrossDay.value = false
})
function selectDay(n: number) {
  offset.value = n
  weekly.value = false
}
function step(n: number) {
  offset.value += n * (weekly.value ? 7 : 1)
}
let origin: Touch | undefined
/** 上滑刷新：重新拉课表、个人活动、发现活动（周日还要重拉明日预告） */
async function refreshAgenda() {
  await Promise.allSettled([
    Promise.resolve(loadWeek(true)),
    Promise.resolve(loadMine()),
    Promise.resolve(loadDiscover()),
    ...(new Date().getDay() === 0 ? [Promise.resolve(loadTomorrow(true))] : [])
  ])
}
const {
  state: pullState,
  text: pullText,
  style: pullStyle,
  snap: pullSnap,
  onStart: onPullStart,
  onMove: onPullMove,
  onEnd: onPullEnd
} = usePullRefresh(refreshAgenda)

/* 下拉刷新（覆盖整页根节点手势：到顶下拉 + 到底上滑两套互不干扰） */
const {
  state: pullDownState,
  text: pullDownText,
  style: pullDownStyle,
  snap: pullDownSnap,
  onStart: onPullDownStart,
  onMove: onPullDownMove,
  onEnd: onPullDownEnd
} = usePullRefresh(refreshAgenda, { direction: 'down' })

function handleTouchStart(e: TouchEvent) {
  onPullStart(e)
  onPullDownStart(e)
}
function handleTouchMove(e: TouchEvent) {
  onPullMove(e)
  onPullDownMove(e)
}
function handleTouchEnd() {
  onPullEnd()
  onPullDownEnd()
}

function swipe(event: TouchEvent) {
  const touch = event.changedTouches[0]
  if (!origin || !touch) return
  const dx = touch.clientX - origin.clientX
  const dy = touch.clientY - origin.clientY
  origin = undefined
  if (Math.abs(dx) > Math.max(46, Math.abs(dy) * 1.5)) step(dx < 0 ? 1 : -1)
}
</script>

<template>
  <main
    class="page idx campus-page"
    :class="{ 'pull-snap': pullSnap && pullDownSnap }"
    :style="[pullStyle, pullDownStyle]"
    @touchstart.passive="handleTouchStart"
    @touchmove.passive="handleTouchMove"
    @touchend.passive="handleTouchEnd"
    @touchcancel.passive="handleTouchEnd"
  >
    <header class="campus-head">
      <h1 class="a-app">徽程小助手</h1>
      <div class="mode">
        <button v-for="(label, i) in ['日程', '周览']" :key="label" class="a-switch"
          :aria-pressed="weekly === !!i" :class="{ on: weekly === !!i }" @click="weekly = !!i">{{ label }}</button>
      </div>
    </header>
    <div class="a-top">
      <CampusScene />
      <div class="stamp">
        <div class="a-big">{{ selected.getMonth() + 1 }}<span> / </span>{{ pad(selected.getDate()) }}</div>
        <b>星期{{ weekdays[selected.getDay()] }}</b>
        <span v-if="week?.weekNo > 0"> · 第 {{ week.weekNo }} 周</span>
      </div>
    </div>
    <section class="agenda" @touchstart.passive="origin = $event.touches.length === 1 ? $event.touches[0] : undefined"
      @touchend.passive="swipe" @touchcancel="origin = undefined">
      <div class="week-days">
        <button v-for="d in days" :key="d.key" :aria-label="d.key" :aria-pressed="d.selected"
          :class="{ today: d.today, selected: d.selected }" @click="selectDay(d.offset)">
          {{ d.label }}<b>{{ d.day.getDate() }}</b><i :class="{ mark: d.rows.length }" />
        </button>
      </div>
      <div class="a-bar">
        <h2>{{ weekly ? '一周安排' : !offset ? '今日安排' : offset === 1 ? '明日安排' : '当日安排' }}</h2>
        <span v-if="!weekly && rows.length" class="num">{{ rows.length }}</span>
        <button v-if="offset" class="link" @click="offset = 0">回到今天</button>
        <button class="step" :aria-label="weekly ? '上一周' : '前一天'" @click="step(-1)"><Glyph name="back" :size="17"/></button>
        <button class="step" :aria-label="weekly ? '下一周' : '后一天'" @click="step(1)"><Glyph name="arrow" :size="17"/></button>
      </div>
      <p v-if="weekError || week?.stale" class="notice" role="status">
        {{ weekError ? '课表加载失败' : '当前显示的是缓存课表' }} <button @click="loadWeek(true)">重新加载</button>
      </p>
      <p v-if="mineError" class="notice" role="status">个人活动加载失败 <button @click="loadMine">重试</button></p>
      <WeekGrid v-if="weekly" :days="days" @select="selectDay" />
      <template v-else>
        <div v-if="busy && !rows.length" class="skeleton" aria-label="正在加载日程" />
        <button v-for="r in mainRows" :key="r.key" class="a-row"
          :class="{ past: r.state === 'past', live: r.next || r.state === 'ongoing' }"
          :disabled="!r.to" @click="router.push(r.to)">
          <span class="a-time">{{ r.startText }}<small>{{ r.endText }}</small></span>
          <span class="a-axis"><i /></span>
          <span class="a-body">
            <span class="flags">
              <em v-if="r.state === 'ongoing'">进行中</em>
              <em v-else-if="r.next">下一项</em>
              <em v-if="r.kind === 'act'" class="activity">二课</em>
              <em v-if="r.conflict" class="warning">时间冲突</em>
              <em v-if="!r.exact && r.start >= 0" class="warning">时间待确认</em>
            </span>
            <b>{{ r.title }}</b>
            <span class="place"><Glyph name="pin" :size="14" />{{ r.place }}{{ r.sub ? ' · ' + r.sub : '' }}</span>
          </span>
          <Glyph v-if="r.to" name="arrow" :size="15" />
        </button>
        <!-- 跨日二课活动：默认折叠，查看更多才展开 -->
        <div v-if="crossRows.length" class="cross-box">
          <button class="cross-btn" @click="showCrossDay = !showCrossDay">
            {{ showCrossDay ? '收起跨日二课安排' : `查看更多 · 跨日二课安排 ${crossRows.length} 项` }}
          </button>
          <template v-if="showCrossDay">
            <button v-for="r in crossRows" :key="r.key" class="a-row"
              :class="{ past: r.state === 'past', live: r.next || r.state === 'ongoing' }"
              :disabled="!r.to" @click="router.push(r.to)">
              <span class="a-time">{{ r.startText }}<small>{{ r.endText }}</small></span>
              <span class="a-axis"><i /></span>
              <span class="a-body">
                <span class="flags">
                  <em v-if="r.state === 'ongoing'">进行中</em>
                  <em v-else-if="r.next">下一项</em>
                  <em v-if="r.kind === 'act'" class="activity">二课</em>
                  <em class="activity">跨日</em>
                  <em v-if="r.conflict" class="warning">时间冲突</em>
                  <em v-if="!r.exact && r.start >= 0" class="warning">时间待确认</em>
                </span>
                <b>{{ r.title }}</b>
                <span class="place"><Glyph name="pin" :size="14" />{{ r.place }}{{ r.sub ? ' · ' + r.sub : '' }}</span>
              </span>
              <Glyph v-if="r.to" name="arrow" :size="15" />
            </button>
          </template>
        </div>
        <p v-if="!busy && !rows.length && !weekError && !mineError && !settled && !week?.stale" class="muted">这天没有安排</p>
        <div v-if="settled" class="tomorrow">
          <strong>{{ rows.length ? '今天的安排已结束' : '今天没有安排' }}</strong>
          <p v-if="tomorrowLoading">正在读取明天的安排…</p>
          <p v-else-if="tomorrowError || tomorrowWeek?.stale" class="notice">明日课表暂时不可用 <button @click="loadTomorrow(true)">重试</button></p>
          <button v-else @click="selectDay(1)">
            明天 · 周{{ weekdays[tomorrow.getDay()] }}　
            {{ tomorrowFirst ? `${tomorrowFirst.startText} ${tomorrowFirst.title}` : '暂无安排' }}
            <Glyph name="arrow" :size="14"/>
          </button>
        </div>
      </template>
    </section>
    <button v-if="exam" class="a-count" @click="router.push('/exams')">
      <span>
        <span class="a-count-k"><Glyph name="test" :size="16"/>近期考试 · {{ exams.length }} 场待考</span>
        <b class="a-count-name">{{ exam.name || '考试' }}</b>
        <small v-if="exam.time || exam.place">{{ [exam.time, exam.place].filter(Boolean).join(' · ') }}</small>
      </span>
      <span class="a-count-r">
        <span v-if="exam.days == null">时间待定</span>
        <span v-else-if="exam.days < 2">{{ exam.days === 0 ? '今天' : '明天' }}</span>
        <span v-else class="a-count-d"><strong>{{ exam.days }}</strong> 天后</span>
      </span>
    </button>
    <section>
      <div class="a-sec-h">
        <h2>发现活动</h2>
        <button v-if="isTabVisible('home')" class="link" @click="router.push('/home')">查看全部 <Glyph name="arrow" :size="13" /></button>
      </div>
      <p v-if="discoverError" class="notice">活动加载失败 <button @click="loadDiscover">重试</button></p>
      <div v-else-if="discoverLoading" class="skeleton" aria-label="正在加载活动" />
      <p v-else-if="!activities.length" class="muted">暂无符合条件的活动</p>
      <div v-else class="activity-list">
        <ActivityCard v-for="a in activities" :key="a.acid" :a="a" @open="router.push('/detail/' + a.acid)" />
      </div>
    </section>
    <PullRefreshTip :state="pullDownState" :text="pullDownText" placement="top" />
    <PullRefreshTip :state="pullState" :text="pullText" />
  </main>
</template>

<style scoped src="../features/agenda/agenda.css"></style>
