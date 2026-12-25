<script setup lang="ts">
import { computed } from 'vue'
import type { CourseItem } from '@/core/contracts/jw'
import { courseColor } from '@/core/theme/engine'

const props = defineProps<{ days: {
  key: string; offset: number; today: boolean; actCount: number; courses: CourseItem[]
}[] }>()
defineEmits<{ select: [offset: number] }>()
const units = computed(() => Math.max(10, ...props.days.flatMap(d => d.courses.map(c => c.endUnit || c.startUnit))))
function cell(course: CourseItem) {
  const { bg, fg, bar } = courseColor(course.name)
  return {
    gridRow: `${course.startUnit} / ${1 + (course.endUnit || course.startUnit)}`,
    gridColumn: '1', color: fg, background: bg, borderLeftColor: bar
  }
}
</script>
<template>
  <div class="grid" :style="{ '--units': units }">
    <div class="column labels"><span v-for="n in units" :key="n">{{ n }}</span></div>
    <button class="column" v-for="d in days" :key="d.key" :aria-label="d.key + ' 查看日程'"
      :class="{ today: d.today }" @click="$emit('select', d.offset)">
      <b v-if="d.actCount">二课 {{ d.actCount }}</b>
      <span v-for="(c,i) in d.courses" :key="i" :style="cell(c)">{{ c.name }}</span>
    </button>
  </div>
</template>
<style scoped>
.grid {display:grid;grid-template-columns:16px repeat(7,minmax(0,1fr));max-height:48vh;overflow-y:auto}
.column {position:relative;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:repeat(var(--units),34px);padding:23px 0 0;font-size:10px;border-left:1px solid var(--md-outline)}
.labels {border:0;color:var(--md-on-surface-3)}
.labels span {padding-top:7px}
.today {background:var(--md-surface-2)}
b {position:absolute;top:2px;left:0;width:100%;font-size:9px;color:var(--md-primary)}
button span {margin:1px;padding:3px 1px;border-radius:5px;border-left:2px solid;overflow:hidden;line-height:1.3;overflow-wrap:anywhere}
</style>
