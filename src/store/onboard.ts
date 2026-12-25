/**
 * 新人指引：首次进入时把"这软件能干什么"讲一遍。
 *
 * 不做元素高亮式的引导（那种一旦布局改了就得天天维护），
 * 改成一张卡片一步、点空白处继续——用户想跳也能跳。
 */
import { reactive } from 'vue'

const KEY = 'erke.onboard.v1'

export interface Step {
  icon: string
  title: string
  desc: string
  /** 小提示，最多两条 */
  tips?: string[]
}

export const STEPS: Step[] = [
  {
    icon: '📚',
    title: '课表和二课，一屏看完',
    desc: '首页左边是课程、右边是你报名的二课活动，同一天的事按时间对齐；下方还有考试安排。',
    tips: ['左右滑动可切换前后天/前后周', '点「本周」在卡片里看整周']
  },
  {
    icon: '📝',
    title: '教务和请假也在里面',
    desc: '课表、考试、成绩、选课、评教和请假入口都收在底栏「教务」里。',
    tips: ['活动支持按班级 / 学院 / 校区筛选']
  },
  {
    icon: '⭐',
    title: '一键评价',
    desc: '待评价的活动可以批量打分，一次填完所有活动，学时才会被认定。',
    tips: ['我的 → 我的活动 → 待评价']
  },
  {
    icon: '📷',
    title: '扫码即存',
    desc: '扫活动签到码会自动保存到该活动的详情页，走开了也能回头找。',
    tips: ['详情页的签到码可长按复制']
  },
  {
    icon: '🗓️',
    title: '日历看全局',
    desc: '二课栏目里能按日历看哪天有活动，报名截止和开始时间都在上面。'
  },
  {
    icon: '🎯',
    title: '按你的口味筛',
    desc: '设置里可以只留本院、指定学期和学时类型，列表只显示跟你有关的活动。',
    tips: ['首页的新活动也走同一套筛选']
  }
]

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === 'done'
  } catch {
    return true
  }
}

export const onboard = reactive({ done: read() })

export function markOnboardDone() {
  onboard.done = true
  try {
    localStorage.setItem(KEY, 'done')
  } catch {
    /* 存不下就本次不显示 */
  }
}

/** 设置里"再看一次" */
export function replayOnboard() {
  onboard.done = false
}
