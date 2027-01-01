<script setup lang="ts">
/**
 * 共同报名的账号选择器。
 *
 * 详情页和设置页共用一份配置（`store/coEnrol.ts`），任何一处改了另一处立刻变。
 * 只负责"哪些账号要一起报"，不负责报名本身。
 */
import { computed } from 'vue'
import { currentAccount } from '@/store/account'
import {
  coEnrol,
  partnerAccounts,
  setCoEnrol,
  togglePartner,
  isPartnerOn
} from '@/store/coEnrol'

const props = withDefaults(
  defineProps<{
    title?: string
    desc?: string
    /** 一个其他账号都没有时显示的提示，留空则整块不渲染 */
    emptyText?: string
  }>(),
  {
    title: '',
    desc: '勾上的账号会在你点「报名」时和你同时提交（各用自己的登录态）',
    emptyText: ''
  }
)

const show = computed(() => partnerAccounts.value.length > 0 || !!props.emptyText)

function onSwitch(e: Event) {
  setCoEnrol((e.target as HTMLInputElement).checked)
}
</script>

<template>
  <div v-if="show" class="co">
    <div class="co-hd">
      <div class="co-tt">
        <h2 v-if="title">{{ title }}</h2>
        <p class="co-sub">{{ desc }}</p>
      </div>
      <label class="switch">
        <input type="checkbox" :checked="coEnrol.on" @change="onSwitch" />
        <span class="slider" />
      </label>
    </div>

    <div v-if="partnerAccounts.length" class="co-list" :class="{ dim: !coEnrol.on }">
      <!-- 自己永远参与，放在最前面当锚点，一眼看出"这些人 + 我" -->
      <div class="co-a self" :title="currentAccount?.name || '我'">
        <span class="co-ava">
          <img v-if="currentAccount?.avatar" :src="currentAccount.avatar" alt="" />
          <i v-else>{{ (currentAccount?.name || '我').slice(-1) }}</i>
        </span>
        <span class="co-n">我</span>
      </div>

      <button
        v-for="a in partnerAccounts"
        :key="a.id"
        class="co-a"
        :class="{ on: coEnrol.on && isPartnerOn(a.uid) }"
        :disabled="!coEnrol.on"
        :aria-label="'一起报名：' + (a.name || '未命名账号')"
        @click="togglePartner(a.uid)"
      >
        <span class="co-ava">
          <img v-if="a.avatar" :src="a.avatar" alt="" />
          <i v-else>{{ (a.name || '同').slice(-1) }}</i>
          <b class="co-ck">✓</b>
        </span>
        <span class="co-n">{{ a.name || '未命名' }}</span>
      </button>
    </div>

    <p v-else class="co-empty">{{ emptyText }}</p>
  </div>
</template>

<style scoped>
.co-hd {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.co-tt {
  min-width: 0;
}

.co-hd h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
}

.co-sub {
  margin: 5px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--md-on-surface-3);
}

/* 开关：和设置页其它开关同一套观感 */
.switch {
  position: relative;
  width: 46px;
  height: 27px;
  flex: none;
  margin-top: 2px;
}

.switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.slider {
  position: absolute;
  inset: 0;
  background: var(--md-surface-3);
  border-radius: var(--radius-full);
  transition: background-color var(--m-icon) var(--ease-standard);
  cursor: pointer;
}

.slider::before {
  content: '';
  position: absolute;
  width: 21px;
  height: 21px;
  left: 3px;
  top: 3px;
  background: #fff;
  border-radius: 50%;
  transition: transform var(--m-icon) var(--ease-spring);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}

.switch input:checked + .slider {
  background: var(--md-primary);
}

.switch input:checked + .slider::before {
  transform: translateX(19px);
}

.co-list {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  margin-top: 12px;
  padding-bottom: 2px;
}

.co-list.dim {
  opacity: 0.45;
}

.co-a {
  flex: none;
  width: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  background: transparent;
  padding: 0;
}

.co-ava {
  position: relative;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-full);
  background: var(--md-surface-2);
  color: var(--md-on-surface-3);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 15px;
  border: 2px solid transparent;
  transition:
    transform var(--m-press) var(--ease-standard),
    background var(--m-icon) var(--ease-standard),
    border-color var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard);
}

.co-ava img {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-full);
  object-fit: cover;
  display: block;
}

.co-ava i {
  font-style: normal;
}

/* 勾上的账号：主色描边 + 右下角对勾 */
.co-a.on .co-ava {
  border-color: var(--md-primary);
}

.co-ck {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-full);
  background: var(--md-surface-3);
  color: var(--md-surface);
  border: 1.5px solid var(--md-surface);
  font-size: 9px;
  font-style: normal;
  display: flex;
  align-items: center;
  justify-content: center;
  transition:
    transform var(--m-press) var(--ease-standard),
    background var(--m-icon) var(--ease-standard),
    color var(--m-icon) var(--ease-standard),
    border-color var(--m-icon) var(--ease-standard);
}

.co-a.on .co-ck {
  background: var(--md-primary);
  color: #fff;
}

.co-n {
  font-size: 10.5px;
  max-width: 56px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--md-on-surface-2);
}

.co-a.on .co-n {
  color: var(--md-on-surface);
  font-weight: 700;
}

.co-a.self .co-ava {
  border-color: var(--md-outline);
}

.co-a.self .co-n {
  color: var(--md-primary);
  font-weight: 700;
}

.co-empty {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--md-on-surface-3);
}
</style>
