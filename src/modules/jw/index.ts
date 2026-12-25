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
import { currentAccount } from '@/store/account'
import { xjwLogin, type JwCred } from './api'
import { getWeek, mondayOf } from './cache'

function owner(): string {
  return currentAccount.value?.uid || campus.owner || ''
}

function currentCred(): JwCred {
  return { cookie: campus.xjwSess || '', via: campus.xjwVia === 'webvpn' ? 'webvpn' : undefined }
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
      exchange: xjwLogin,
      commit: (cred, castgc) => {
        saveCampus({ owner: owner(), castgc, xjwSess: cred.cookie, xjwVia: cred.via || 'direct', jwError: '' })
      },
      reportError: (message, castgc) => saveCampus({ castgc, jwError: message })
    })

    // 首页/登录页是内核页面：通过服务取周数据，不 import 教务模块
    const svc: JwHomeService = { getWeek, mondayOf }
    registerService('jw', svc)
  }
})
