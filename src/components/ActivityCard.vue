<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { Activity } from '@/api/types'
import { parseTime, clockText } from '@/core/calendar'
import { quota } from '@/features/activities/list'
import Glyph from './Glyph.vue'
import ActivityArt from './ActivityArt.vue'
import { currentUid } from '@/store/account'
import { rememberCover, peekReturnCover, consumeReturnCover, playCoverMorph } from '@/core/motion/sharedCover'

const props = defineProps<{ a: Activity }>()
const emit = defineEmits<{ open: [item: Activity] }>()
const coverEl = ref<HTMLImageElement | null>(null)

function onOpen() {
  const host = coverEl.value?.parentElement || null
  rememberCover(String(props.a.acid), String(currentUid.value || ''), coverEl.value, host)
  emit('open', props.a)
}

/**
 * 详情返回时的反向封面转场：仅当封面已加载、记录匹配且卡片在视口内时播放一次；
 * 条件不满足直接返回，卡片保持正常显示，不阻塞列表渲染。
 */
function tryReturnMorph() {
  const el = coverEl.value
  if (!el || !el.complete || !el.naturalWidth) return
  const uid = String(currentUid.value || '')
  const rec = peekReturnCover(String(props.a.acid), uid)
  if (!rec) return
  const src = el.currentSrc || el.src
  if (!src || src !== rec.src) return
  const r = el.getBoundingClientRect()
  const vh = typeof window !== 'undefined' ? window.innerHeight : 0
  if (r.width < 8 || r.height < 8 || r.bottom <= 0 || (vh && r.top >= vh)) return
  if (!consumeReturnCover(String(props.a.acid), uid)) return
  playCoverMorph(rec, el)
}

onMounted(() => {
  // 图片可能已经命中缓存（complete 为 true 时不会再触发 load）
  requestAnimationFrame(tryReturnMorph)
})
const cover = computed(() => props.a.hb || props.a.logo || '')
const failed = ref(false)
watch([cover, () => props.a.acid], () => { failed.value = false })
const seats = computed(() => quota(props.a))
const when = computed(() => {
  const d = parseTime(props.a.startdatetime)
  if (!d) return '时间待定'
  const time = props.a.startdatetime?.includes(':') ? clockText(d) : ''
  return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`
})
</script>

<template>
  <button type="button" class="card-item" @click="onOpen">
    <span class="thumb">
      <img v-if="cover && !failed" ref="coverEl" :key="cover" :src="cover" alt="" loading="lazy" @error="failed = true" @load="tryReturnMorph" />
      <ActivityArt v-else :title="a.name || ''" />
    </span>
    <span class="body">
      <b class="title clamp-2">{{ a.name || '未命名活动' }}</b>
      <span class="meta"><Glyph name="clock" :size="13"/>{{ when }}</span>
      <span class="meta"><Glyph name="pin" :size="13"/><span class="ellipsis">{{ a.location || '地点待定' }}</span></span>
    </span>
    <span class="quota" :class="{ full: seats.muted }"><b>{{ seats.text }}</b></span>
  </button>
</template>

<style scoped src="../features/activities/card.css"></style>
