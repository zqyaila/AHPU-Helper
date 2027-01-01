<script setup lang="ts">
import { usePageVisible, useReducedMotion } from '@/core/motion'

/** 装饰动画：页面不可见或系统开启减少动态效果时暂停（只动 transform/opacity，不重绘 SVG 结构） */
const visible = usePageVisible()
const reduced = useReducedMotion()
</script>

<template>
  <!-- 叠色版画：校舍、钟塔、远山。矢量图不依赖网络，夜间换成月色。 -->
  <svg class="landscape" :class="{ paused: !visible || reduced }" viewBox="0 0 300 150" fill="none" aria-hidden="true">
    <circle class="sun" cx="233" cy="53" r="36" fill="var(--sun)" />
    <g class="cloud"><path fill="var(--haze)" d="M52 43h70q-2-6-13-5-11-14-24-2-10-3-15 3-17-1-18 4Zm143-19h65q-4-4-15-4-6-8-17-2-11-1-14 3-16 0-19 3Z" /></g>
    <path d="M12 122Q69 63 105 74T164 72Q191 57 212 73T270 64Q282 54 300 51V150H12Z" fill="var(--far)" />
    <path d="M49 129q37-53 84-38t78 1q50-31 89-29v87H49Z" fill="var(--mid)" />
    <g class="birds"><path d="m112 23q6-1 10 4 1-6 8-8m-44 7q4-1 7 3 1-4 5-6m161 12q5-2 9 3 1-6 7-8" stroke="var(--ink)" stroke-width="1.6" stroke-linecap="round" /></g>
    <g fill="var(--shade)">
      <path d="M101 89h151v48H101zM193 51h23v82h-23z" />
      <path d="M96 88l10-12h65v14H96zm125-12h27l13 14h-40Z" />
    </g>
    <g fill="var(--paper)">
      <path d="M98 91h151v44H98zM168 52h33v76h-33z" />
      <path d="M162 70h46v4h-46zm1-19h43v4h-43z" />
    </g>
    <g fill="var(--ink)">
      <path d="M99 88h163v3H99zm64-37 21-12 24 12zm20-22h1v12h-1zm-18 26h39v2h-39zm-6 31 25-11 26 11z" />
      <path d="M174 134v-24a10 10 0 1 1 20 0v24Z" />
      <g v-for="x in [104,115,126,137,148,215,226,237]" :key="x" :transform="`translate(${x},96)`">
        <path d="M0 0h6v9H0zm0 15h6v10H0z" />
      </g>
    </g>
    <path class="flag" d="M184 29q6 3 14 0l-3 4 3 3q-8 3-14 0z" fill="#e37349" />
    <circle cx="184" cy="63.5" r="5.8" stroke="var(--ink)" stroke-width="1.5"/>
    <path d="M184 60v4l3 1" stroke="var(--ink)" stroke-width="1.4" />
    <path d="M155 89h6v41h-6zm50 0h6v41h-6zM98 106h57v3H98zm113 0h37v3h-37z" fill="var(--shade)" />
    <g v-for="([x,y,s],i) in [[95,108,1],[123,116,.75],[256,93,1.4],[279,94,1],[66,122,.6],[145,123,.48],[227,122,.6]]"
      :key="i" :transform="`translate(${x} ${y}) scale(${s})`">
      <ellipse ry="24" rx="11" :fill="i%2 ? 'var(--mid)' : 'var(--leaf)'"/>
      <path d="M0 36V-7M0 9l-6-8m6 15 6-9" stroke="var(--ink)" stroke-width="1.5" />
    </g>
    <path d="M1 150q32-32 77-23 21-17 51 1 35-4 47 22zm183 0q28-32 60-23 13-24 38-18 5-25 18-29v70Z" fill="var(--leaf)" />
    <path d="M42 150q35-15 52-11 21-12 47-2 40-6 54 13zm150 0q45-25 73-18 17-13 35-13v31Z" fill="var(--ink)" />
  </svg>
</template>
<style scoped>
.landscape {
  --sun:#ffb16b; --haze:#fff9e4; --far:#b7d9cd; --mid:#87bdb2;
  --paper:#fff3d5; --shade:#d4bb91; --ink:#15564f; --leaf:#338377;
  position:absolute; bottom:0; right:0; width:70%; max-width:310px; pointer-events:none;
}
:global(html[data-theme="dark"] .landscape) {
  --sun:#ffe3a2; --haze:#678582; --far:#345756; --mid:#426f68;
  --paper:#b6cfc1; --shade:#76998d; --ink:#092d30; --leaf:#1b4945;
}

:global(html[data-theme="dark"] .landscape) {
  --sun:#ffe3a2; --haze:#678582; --far:#345756; --mid:#426f68;
  --paper:#b6cfc1; --shade:#76998d; --ink:#092d30; --leaf:#1b4945;
}
/* 轻量场景动效：只动 transform/opacity，暂停时不消耗帧 */
.sun { transform-box: fill-box; transform-origin: center; animation: scene-sun .9s var(--ease-natural) both; }
.cloud { transform-box: fill-box; animation: scene-cloud 24s ease-in-out infinite alternate; }
.birds { transform-box: fill-box; animation: scene-birds 13s ease-in-out infinite alternate; }
.flag { transform-box: fill-box; transform-origin: left center; animation: scene-flag 3.6s ease-in-out infinite alternate; }
.landscape.paused .sun,
.landscape.paused .cloud,
.landscape.paused .birds,
.landscape.paused .flag { animation-play-state: paused; }
@keyframes scene-sun { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
@keyframes scene-cloud { from { transform: translateX(-4px); } to { transform: translateX(4px); } }
@keyframes scene-birds { from { transform: translate(0, 0); } to { transform: translate(7px, -2px); } }
@keyframes scene-flag { from { transform: rotate(-4deg); } to { transform: rotate(4deg); } }
@media (prefers-reduced-motion: reduce) {
  .sun, .cloud, .birds, .flag { animation: none; }
}
</style>
