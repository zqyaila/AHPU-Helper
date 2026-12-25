/**
 * 首页的栏目与列表缓存。
 *
 * 必须放在模块级而不是组件内：从首页点进活动详情时 Home 组件会被卸载，
 * 组件内的 ref / reactive 全部销毁，返回时栏目就回到了默认的「可报名」，
 * 列表还得重新请求一遍（还会闪一次骨架屏）。
 * 放到模块级后，返回首页能原样恢复栏目、数据和滚动位置。
 */
import { reactive, ref } from 'vue'
import type { Activity } from '@/api/types'

export type TabKey = 0 | 1 | 2 | 3 | 5 | 'fav' | 'soon'

export const activeType = ref<TabKey>(3)

/**
 * 当前缓存属于哪个账号。
 * 列表缓存放模块级是为了从详情页返回不用重新拉，但账号一换就必须作废——
 * 否则帮朋友切过去，看到的是上一个人的「我的关注」。
 */
export const cacheOwner = ref('')

/** 服务端分页列表缓存，按 type 分桶 */
export const lists = reactive<Record<number, Activity[]>>({ 3: [], 0: [], 5: [] })
export const pages = reactive<Record<number, number>>({ 3: 0, 0: 0, 5: 0 })
export const states = reactive<Record<number, 'idle' | 'loading' | 'nomore'>>({
  3: 'idle',
  0: 'idle',
  5: 'idle'
})

/** 「临时忽略筛选」是页面级状态，但用户切走再回来时应该还在，所以也放这里 */
export const ignoreFilter = ref(false)

/** 离开首页时的滚动位置（px），返回后还原 */
export const savedScroll = ref(0)
