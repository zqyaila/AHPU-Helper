<script setup lang="ts">
import { computed } from 'vue'
const props = defineProps<{ title: string }>()
const theme = computed(() => {
  if (/运动|球|跑|体育/.test(props.title)) return 'sport'
  if (/讲|科技|学术|创新|编程/.test(props.title)) return 'science'
  if (/阅读|共读|读书|书法|写作|文学/.test(props.title)) return 'book'
  return 'nature'
})
</script>
<template>
  <svg viewBox="0 0 96 96" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <g v-if="theme === 'sport'">
      <path fill="#f8bd79" d="M0 0h96v96H0z"/>
      <path fill="#d95638" d="M-5 48Q64 85 64 0H96V96H0Z"/>
      <path stroke="#ffe6ba" stroke-width="2" fill="none" d="M0 68Q79 88 75 0M0 77Q88 96 86 0M0 86Q99 104 97 0"/>
      <g transform="rotate(-26 34 37)">
        <circle cx="34" cy="37" r="25" fill="#204e4d"/>
        <path d="M9 37h50M34 12v50M15 21q24 16 0 32M53 21q-24 16 0 32" stroke="#ffdda4" stroke-width="2" fill="none"/>
      </g>
    </g>
    <g v-else-if="theme === 'science'">
      <path fill="#233e72" d="M0 0h96v96H0z"/>
      <circle cx="78" cy="15" r="39" fill="#39548c"/>
      <circle cx="48" cy="48" r="19" fill="#ffbb80"/>
      <g stroke="#b8eddf" stroke-width="1.8" fill="none">
        <ellipse cx="48" cy="48" rx="46" ry="12" transform="rotate(-35 48 48)"/>
        <ellipse cx="48" cy="48" rx="40" ry="15" transform="rotate(49 48 48)"/>
      </g>
      <path fill="#fff7df" d="m19 9 2 7 6 2-6 2-2 7-2-7-6-2 6-2Zm55 55 2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"/>
    </g>
    <g v-else-if="theme === 'book'">
      <path fill="#ebb4a1" d="M0 0h96v96H0z"/>
      <circle cx="57" cy="29" r="19" fill="#ffdc8a"/>
      <path fill="#95472e" d="M0 40l46 15 50-24v65H0Z"/>
      <path fill="#fff2d9" d="M9 31q26-3 39 21 14-21 39-25v41L48 84 9 69Z"/>
      <path fill="#efcbad" d="M48 52q16-22 39-25v41L48 84Z"/>
      <path fill="#245852" d="M48 52q1-22-20-34 0 26 20 34Zm0 0q-6-26 19-37-2 28-19 37Z"/>
    </g>
    <g v-else>
      <path fill="#bedfce" d="M0 0h96v96H0z"/>
      <circle cx="63" cy="32" r="20" fill="#ffac65"/>
      <path fill="#76b19c" d="M0 33q18 2 47 25l49-27v65H0Z"/>
      <path fill="#348779" d="M0 62q30-15 59 1l37-10v43H0Z"/>
      <path fill="#fff2ce" d="M15 96q70-25 36-38 52 6 2 38Z"/>
      <path fill="#154f4a" d="M0 96V69l13-38 10 26-4-2 11 20 5-14 7 16ZM71 96l14-45 11 24v21Z"/>
    </g>
  </svg>
</template>
<style scoped>svg {width:100%;height:100%;display:block;filter:var(--cover-filter,none)}</style>
