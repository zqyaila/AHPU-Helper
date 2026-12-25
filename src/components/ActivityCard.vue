<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Activity } from '@/api/types'
import { parseTime, clockText } from '@/core/calendar'
import { quota } from '@/features/activities/list'
import Glyph from './Glyph.vue'
import ActivityArt from './ActivityArt.vue'

const props = defineProps<{ a: Activity }>()
defineEmits<{ open: [item: Activity] }>()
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
  <button type="button" class="card-item" @click="$emit('open', a)">
    <span class="thumb">
      <img v-if="cover && !failed" :key="cover" :src="cover" alt="" loading="lazy" @error="failed = true" />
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
