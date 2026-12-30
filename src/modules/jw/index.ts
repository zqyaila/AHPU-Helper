/**
 * 教务系统模块：底栏「教务」栏目（入口页 EduHub）+ 课表 / 考试 / 成绩 /
 * 计划完成情况 / 选课 / 量化评教，以及首页课表的周数据服务。
 * 请假模块的页面入口也收进 EduHub（请假本身仍是独立模块）。
 */
import { defineModule } from '@/core/module/types'
import { registerService } from '@/core/services'
import { registerTicketProvider } from '@/core/auth/tickets'
import { moduleEnabled } from '@/core/module/prefs'
import type { JwHomeService } from '@/core/contracts/jw'
import { campus, jwReady, saveCampus } from '@/store/campus'
import { accountGuard, currentAccount } from '@/store/account'
import { IdentityError } from '@/identity'
import { getJwStudentNo, xjwLogin, type JwCred } from './api'
import { getWeek, mondayOf } from './cache'

async function verifiedJw(castgc: string) {
  const assertCurrent = accountGuard()
  const xh = currentAccount.value?.xh?.trim()
  if (!xh) throw new IdentityError('二课学号未确认，请先登录二课')
  // 只复用已核验账号的通道偏好，不复用旧会话；换网后另一通道仍可兜底。
  const directFirst = campus.jwXh === xh && campus.xjwVia === 'direct'
  const cred = await xjwLogin(castgc, directFirst)
  assertCurrent()
  const actual = await getJwStudentNo(cred)
  assertCurrent()
  if (!actual) throw new IdentityError('无法从教务核实学号，暂不显示教务数据')
  if (actual !== xh || actual !== currentAccount.value?.xh?.trim()) {
    throw new IdentityError('教务学号与二课不一致，已停止加载。请重新选择账号登录')
  }
  return { ...cred, xh: actual }
}

function currentCred(): JwCred & { xh: string } {
  return { cookie: campus.xjwSess, via: campus.xjwVia === 'webvpn' ? 'webvpn' : undefined, xh: campus.jwXh }
}

export default defineModule({
  id: 'jw',
  name: '教务系统',
  version: '2.0.0',
  enabled: () => moduleEnabled('jw'),
  routes: [
    { path: '/edu', component: () => import('./EduHub.vue'), meta: { tab: 'edu' } },
    { path: '/timetable', component: () => import('./Timetable.vue'), meta: { tab: false } },
    { path: '/exams', component: () => import('./Exams.vue'), meta: { tab: false } },
    { path: '/grades', component: () => import('./Grades.vue'), meta: { tab: false } },
    { path: '/plan', component: () => import('./Plan.vue'), meta: { tab: false } },
    { path: '/elect', component: () => import('./Elect.vue'), meta: { tab: false } },
    // 抢课设置只在 dev 版存在：正式包连路由和页面代码都不打包（构建期常量，便于剔除）
    ...(import.meta.env.VITE_EDITION === 'dev'
      ? [{ path: '/elect/grab', component: () => import('./ElectGrab.vue'), meta: { tab: false, devOnly: true } }]
      : []),
    { path: '/eval', component: () => import('./Evaluate.vue'), meta: { tab: false } },
    { path: '/eval/answer', component: () => import('./EvaluateAnswer.vue'), meta: { tab: false } }
  ],
  tabs: [{ key: 'edu', label: '教务', icon: 'edu', to: '/edu', order: 30 }],
  setup() {
    registerTicketProvider({
      id: 'jw',
      label: '教务',
      ready: jwReady,
      get: currentCred,
      exchange: verifiedJw,
      commit: (cred, castgc) => {
        saveCampus({ castgc, jwXh: cred.xh, xjwSess: cred.cookie, xjwVia: cred.via || 'direct', jwError: '' })
      },
      reportError: (message, castgc) => saveCampus({ castgc, jwError: message })
    })

    // 首页/登录页是内核页面：通过服务取周数据，不 import 教务模块
    const svc: JwHomeService = { getWeek, mondayOf }
    registerService('jw', svc)
  }
})
