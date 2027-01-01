<script setup lang="ts">
/**
 * 账号快捷切换：点头像，头像下面垂下来一列其他人的头像，点谁就切谁。
 *
 * 位置按头像的实时位置算（fixed 定位），所以不用管 header 的层级和 overflow；
 * 页面一滚动就收起，避免跟着滚走对不上。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { accountState, currentAccount, switchAccount } from '@/store/account'
import { canQuickSwitch } from '@/store/campus'
import { multiUser } from '@/env'
import { pushSheetBack } from '@/core/ui/sheetBack'

const props = defineProps<{ open: boolean; anchor?: HTMLElement | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const router = useRouter()

/** 面板左上角相对视口的坐标（右边距对齐头像右边） */
const pos = ref({ top: 64, right: 12 })

/** 最近用过的排前面；当前账号不在下拉里（它就在头像上） */
const others = computed(() => {
  // 正式版单账号：永远没有"其他账号"
  if (!multiUser()) return []
  return accountState.accounts
    .filter((a) => a.id !== currentAccount.value?.id)
    .sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0))
})

function measure() {
  const el = props.anchor
  if (!el) {
    pos.value = { top: 64, right: 12 }
    return
  }
  const r = el.getBoundingClientRect()
  pos.value = {
    top: r.bottom + 8,
    // 头像右边到屏幕右边的距离，让面板右边缘和头像右边缘对齐
    right: Math.max(8, Math.round(window.innerWidth - r.right))
  }
}

function close() {
  emit('close')
}

function pick(id: string) {
  if (!multiUser()) {
    close()
    return
  }
  if (!canQuickSwitch(id)) {
    close()
    router.push({ path: '/login', query: { expired: '1', selectUid: id } })
    return
  }
  // switchAccount 会同步通知各 store 重载，首页自己会刷新，这里只管收面板
  switchAccount(id)
  close()
}

function go(path: string) {
  close()
  router.push(path)
}

let unregisterBack: (() => void) | null = null

watch(
  () => props.open,
  (v) => {
    if (v) {
      measure()
      window.addEventListener('scroll', close, true)
      window.addEventListener('resize', measure)
      unregisterBack?.()
      unregisterBack = pushSheetBack(close)
    } else {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', measure)
      unregisterBack?.()
      unregisterBack = null
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('scroll', close, true)
  window.removeEventListener('resize', measure)
  unregisterBack?.()
  unregisterBack = null
})
</script>

<template>
  <teleport to="body">
    <transition name="as-mask">
      <div v-if="open" class="mask" @click="close" @touchmove.prevent />
    </transition>

    <transition name="as-drop">
      <div
        v-if="open"
        class="drop"
        :style="{ top: pos.top + 'px', right: pos.right + 'px' }"
        @click.stop
      >
        <div class="cur">
          <span class="cn">{{ currentAccount?.name || '未命名账号' }}</span>
          <em>当前</em>
        </div>

        <div v-if="others.length" class="list">
          <button
            v-for="a in others"
            :key="a.id"
            class="row"
            :aria-label="'切换到 ' + (a.name || '未命名账号')"
            @click="pick(a.id)"
          >
            <span class="ava">
              <img v-if="a.avatar" :src="a.avatar" alt="" />
              <i v-else>{{ (a.name || '同').slice(-1) }}</i>
            </span>
            <span class="txt">
              <span class="n">{{ a.name || '未命名账号' }}</span>
              <span class="s">
                {{ a.xh || String(a.uid).slice(0, 8) }}
              </span>
            </span>
          </button>
        </div>

        <p v-else class="empty">还没有其他账号</p>

        <div v-if="multiUser()" class="foot">
          <button class="f" @click="go('/login?add=1')">＋ 添加</button>
          <button class="f" @click="go('/accounts')">管理</button>
        </div>
      </div>
    </transition>
  </teleport>
</template>

<style scoped>
/* 透明遮罩：只为接住"点别处收起"，不压暗，下拉才有"从头像里长出来"的感觉 */
.mask {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(0, 0, 0, 0.06);
}
.as-mask-enter-active,
.as-mask-leave-active {
  transition: opacity var(--motion-fast) var(--ease-standard);
}
.as-mask-enter-from,
.as-mask-leave-to {
  opacity: 0;
}

.drop {
  position: fixed;
  z-index: 201;
  width: 178px;
  padding: 8px;
  border-radius: 18px;
  background: var(--md-surface);
  border: 1px solid var(--md-outline);
  box-shadow: var(--shadow-3);
  transform-origin: top right;
  transition:
    transform var(--motion-base) var(--ease-emphasized),
    opacity var(--motion-fast) var(--ease-standard);
}

/* 关闭也要有动画：更快地缩回并淡出 */
.as-drop-enter-from,
.as-drop-leave-to {
  opacity: 0;
  transform: scale(0.86) translateY(-10px);
}
.as-drop-leave-active {
  transition-duration: var(--motion-leave);
}

.cur {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px 7px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--md-outline);
}

.cn {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--md-on-surface);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cur em {
  flex: none;
  font-style: normal;
  font-size: 9px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: var(--radius-full);
  background: var(--md-primary-container);
  color: var(--md-primary);
  margin-left: auto;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.row {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 5px 6px;
  border-radius: 12px;
  text-align: left;
  background: transparent;
}

.row:active {
  background: var(--md-surface-2);
}

.ava {
  position: relative;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-full);
  overflow: visible;
  flex: none;
  background: linear-gradient(135deg, var(--md-primary), var(--md-tertiary));
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 13px;
}

.ava img {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-full);
  object-fit: cover;
  display: block;
}

.ava i {
  font-style: normal;
}

.dot {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 9px;
  height: 9px;
  border-radius: var(--radius-full);
  background: var(--md-success);
  border: 1.5px solid var(--md-surface);
}

.txt {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.n {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--md-on-surface);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.s {
  font-size: 10px;
  color: var(--md-on-surface-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.empty {
  margin: 4px 6px 6px;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--md-on-surface-3);
}

.foot {
  display: flex;
  gap: 6px;
  margin-top: 6px;
  padding-top: 7px;
  border-top: 1px solid var(--md-outline);
}

.f {
  flex: 1;
  height: 28px;
  border-radius: 10px;
  background: var(--md-surface-2);
  color: var(--md-on-surface-2);
  font-size: 11px;
  font-weight: 700;
}

.f:active {
  background: var(--md-primary-container);
  color: var(--md-primary);
}
</style>
