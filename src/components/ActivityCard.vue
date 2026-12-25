<script setup lang="ts">
/**
 * 二课活动列表行（方向 A 瑞士日程）
 *
 * 三段结构：左侧 4:3 封面（坏图/无图退回单字块）| 标题 + 地点/时间两行 | 右侧余量。
 * 名额口径：bmrs 是上限（0=不限），bmcount 是已报名人数；缺失不推断为 0 / 不限。
 * 封面去色由主题变量 --cover-filter 控制：默认主题（瑞士日程）为黑白，
 * 切换为其它主题时该变量消失，图片恢复原色。
 */
import { computed, ref, watch } from 'vue'
import type { Activity } from '@/api/types'
import { parseTime } from '@/api'

const props = defineProps<{ a: Activity }>()

const cover = computed(() => props.a.hb || props.a.logo || '')
const coverErr = ref(false)
watch(() => props.a.acid, () => { coverErr.value = false })
const showCover = computed(() => !!cover.value && !coverErr.value)

/** 图中的时间写法：12.23 15:00 */
function shortTime(s?: string | null): string {
  const d = parseTime(s)
  if (!d) return '时间待定'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
const whenText = computed(() => shortTime(props.a.startdatetime))

const quotaInfo = computed(() => {
  const limit = props.a.bmrs
  const count = props.a.bmcount
  const hasLimit = typeof limit === 'number' && !isNaN(limit)
  const hasCount = typeof count === 'number' && !isNaN(count)

  if (hasLimit && limit! > 0) {
    if (hasCount) {
      const remain = Math.max(0, limit! - count!)
      return { main: remain > 0 ? `余${remain}名` : '名额已满', full: remain <= 0 }
    }
    return { main: `限${limit}人`, full: false }
  }
  if (hasLimit && limit === 0) return { main: '不限名额', full: false }
  if (hasCount) return { main: `已报${count}人`, full: false }
  return { main: '名额待确认', full: true }
})
</script>

<template>
  <article class="card-item" @click="$emit('open', a)">
    <div class="thumb">
      <img v-if="showCover" :src="cover" loading="lazy" alt="" @error="coverErr = true" />
      <span v-else class="thumb-ph">{{ (a.name || '活')[0] }}</span>
    </div>

    <div class="body">
      <h3 class="title clamp-2">{{ a.name }}</h3>
      <div class="meta">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z" />
          <circle cx="12" cy="10" r="2.4" />
        </svg>
        <span class="ellipsis">{{ a.location || '地点待定' }}</span>
      </div>
      <div class="meta">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </svg>
        <span>{{ whenText }}</span>
      </div>
    </div>

    <div class="quota" :class="{ full: quotaInfo.full }">
      <b>{{ quotaInfo.main }}</b>
    </div>
  </article>
</template>

<style scoped>
.card-item {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr) auto;
  column-gap: 13px;
  align-items: center;
  padding: 14px 0;
  background: transparent;
  border-bottom: 1px solid var(--md-outline);
  cursor: pointer;
}
.card-item:active {
  background: color-mix(in srgb, var(--md-on-surface) 3%, transparent);
}

/* 4:3 封面：有图显示照片，坏图/无图退回单字块，尺寸不变 */
.thumb {
  width: 96px;
  height: 72px;
  border-radius: 4px;
  overflow: hidden;
  background: var(--md-surface-2);
  display: flex;
  align-items: center;
  justify-content: center;
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  /* 去色滤镜由主题控制：默认主题为黑白，换主题自动还原 */
  filter: var(--cover-filter, none);
}
.thumb-ph {
  font-size: 24px;
  font-weight: 700;
  color: var(--md-on-surface-3);
  font-family: "Songti SC", "STSong", "SimSun", Georgia, serif;
}

.body {
  min-width: 0;
}
.title {
  margin: 0;
  font-size: 16.5px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.1px;
  color: var(--md-on-surface);
  word-break: break-word;
}
.meta {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  font-size: 12.5px;
  line-height: 1.35;
  color: var(--md-on-surface-2);
  min-width: 0;
}
.meta svg {
  flex: none;
  color: var(--md-on-surface-3);
}

.quota {
  min-width: 56px;
  text-align: right;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.quota b {
  font-size: 14px;
  font-weight: 700;
  color: var(--md-primary);
}
.quota.full b {
  color: var(--md-on-surface-3);
}
</style>
