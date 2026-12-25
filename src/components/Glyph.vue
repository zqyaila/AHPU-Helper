<script setup lang="ts">
const paths = {
  arrow: 'm9 5 7 7-7 7',
  back: 'm15 5-7 7 7 7',
  calendar: 'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM3 10h18M8 3v4m8-4v4M8 15h2m4 0h2',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  pin: 'M19 10c0 5-7 11-7 11s-7-6-7-11a7 7 0 1 1 14 0Zm-4.5 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6Zm0 0v14',
  test: 'M7 5H5q-1 0-1 2v12q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-1M9 3h6v4H9zM8 14l3 3 5-6',
  score: 'M4 20h16M6 16v-5m6 5V4m6 12V8',
  plan: 'M12 3a9 9 0 1 0 9 9h-9ZM16 3a7 7 0 0 1 5 5h-5Z',
  plus: 'M3 7l9-4 9 4-9 4zM3 12l9 4 3-1M3 17l9 4 2-1m5-6v7m-3.5-3.5h7',
  star: 'm12 3 2.8 5.8 6.5.9-4.7 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.7-4.5 6.5-.9Z',
  plane: 'M21 3 3 10l8 3 3 8 7-18Zm0 0L11 13',
  group: 'M15 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM5 20q0-5 6.5-5t6.5 5m0-15q5 3 0 6m2 4q2 1 2 4M5 5q-5 3 0 6m-2 4q-2 1-2 4',
  tune: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  refresh: 'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
  chat: 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-5 3v-3q-1 0-1-2V6q0-2 2-2ZM8 9h8m-8 4h5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  inbox: 'M3 14l4-9h10l4 9v5H3zM3 14h6l1 2h4l1-2h6',
  alert: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v6m0 3v.2'
}
withDefaults(defineProps<{ name: keyof typeof paths; size?: number }>(), { size: 20 })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">
    <path :d="paths[name]" />
  </svg>
</template>
