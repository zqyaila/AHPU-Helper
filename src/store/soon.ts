/**
 * 「即将报名」= 全校还没到报名开始时间的活动。
 *
 * 服务端没有现成的列表类型（type=3 是"报名中"，0 是"全部按发布时间"），
 * 所以只能从「全部活动」里逐页扫，按 `enrolstartdatetime` 筛出未开始报名的。
 * 活动通常在开放报名前一两天才发布，按发布时间倒序扫最近几页就能覆盖绝大多数；
 * 再往前翻的多半是早就结束的老活动，没有继续扫的意义，因此设了页数上限。
 */
import { ref } from 'vue'
import { getActivities, activityPhase, parseTime } from '@/api'
import type { Activity } from '@/api/types'

/** 最多扫多少页（后端每页实际返回 50 条），约 400 个活动 */
const MAX_PAGES = 8
/** 缓存多久算过期：换栏目时超过这个时间就重扫一遍 */
const STALE_MS = 5 * 60 * 1000

export const soonList = ref<Activity[]>([])
export const soonState = ref<'idle' | 'loading' | 'done'>('idle')
/** 已扫过的页数 / 已看过的活动条数（界面上要如实告诉用户扫描范围） */
export const soonPages = ref(0)
export const soonScanned = ref(0)
/** 已经翻到底或到了页数上限，没有更多可扫 */
export const soonExhausted = ref(false)
export const soonAt = ref(0)
export const soonError = ref('')
let generation = 0

export function resetSoon() {
  generation++
  soonState.value = 'idle'
  soonList.value = []
  soonPages.value = 0
  soonScanned.value = 0
  soonAt.value = 0
  soonExhausted.value = false
  soonError.value = ''
}

export function soonStale(): boolean {
  return Date.now() - soonAt.value > STALE_MS
}

function enrolStartMs(a: Activity): number {
  return parseTime(a.enrolstartdatetime ?? (a as any).ENROLSTARTDATETIME)?.getTime() || 0
}

/** 把一页数据里符合"未开始报名"的挑出来，去重后按开抢时间升序重排 */
function absorb(data: Activity[]) {
  const seen = new Set(soonList.value.map((a) => a.acid))
  const fresh: Activity[] = []
  for (const a of data) {
    if (!a || !a.acid || seen.has(a.acid)) continue
    // upcoming 就是"报名开始时间还没到"，与详情页的判断同源，避免两处口径不一致
    if (activityPhase(a).key !== 'upcoming') continue
    seen.add(a.acid)
    fresh.push(a)
  }
  if (!fresh.length) return
  soonList.value = [...soonList.value, ...fresh].sort((a, b) => enrolStartMs(a) - enrolStartMs(b))
}

/**
 * 扫描即将报名的活动。
 * @param reset 清空重扫（下拉刷新、进入栏目时缓存过期）
 * @param pages 本次最多再扫几页
 */
export async function scanSoon(opts: { reset?: boolean; pages?: number } = {}) {
  const { reset = false, pages = 3 } = opts
  if (soonState.value === 'loading') return
  if (!reset && soonExhausted.value) return

  if (reset) resetSoon()
  const token = generation
  soonError.value = ''
  soonState.value = 'loading'
  try {
    for (let i = 0; i < pages; i++) {
      if (soonPages.value >= MAX_PAGES) {
        soonExhausted.value = true
        break
      }
      const data = await getActivities(0, soonPages.value, 10)
      if (generation !== token) return
      soonPages.value++
      soonScanned.value += data.length
      absorb(data)
      // 返回空数组才是真正的到底（后端不返回总数）
      if (!data.length || soonPages.value >= MAX_PAGES) {
        soonExhausted.value = true
        break
      }
    }
    soonAt.value = Date.now()
  } catch (e: any) {
    if (generation === token) soonError.value = e?.message || '查找失败'
  } finally {
    if (generation === token) soonState.value = 'done'
  }
}
