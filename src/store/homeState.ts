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
import type { ListType } from '@/api'
import { mergePage } from '@/features/activities/list'

export type TabKey = 0 | 3 | 'fav' | 'soon'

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

export const errors = reactive<Record<number, string>>({})
let generation = 0

export function resetFeed(uid: string) {
  generation++
  cacheOwner.value = uid
  for (const key of Object.keys(lists).map(Number)) {
    lists[key] = []
    pages[key] = 0
    states[key] = 'idle'
    errors[key] = ''
  }
  ignoreFilter.value = false
  savedScroll.value = 0
  activeType.value = 3
}

export async function fetchPage(type: ListType, reset: boolean, read: (page: number) => Promise<Activity[]>) {
  if (states[type] === 'loading' || (!reset && states[type] === 'nomore')) return
  const token = generation
  const page = reset ? 0 : pages[type] || 0
  states[type] = 'loading'
  errors[type] = ''
  try {
    const data = await read(page)
    if (generation !== token) return
    lists[type] = mergePage(reset ? [] : lists[type] || [], data)
    pages[type] = page + 1
    states[type] = data.length ? 'idle' : 'nomore'
    return data
  } catch (e) {
    if (generation !== token) return
    states[type] = 'idle'
    errors[type] = e instanceof Error ? e.message || '加载失败' : '加载失败'
    throw e
  }
}
