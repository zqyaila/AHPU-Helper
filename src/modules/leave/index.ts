/**
 * 请假模块：请假列表/申请/销假/撤销、请假换票。
 * 底栏不再单独占栏目，入口收进「教务系统」首页。
 */
import { defineModule } from '@/core/module/types'
import { registerTicketProvider } from '@/core/auth/tickets'
import { moduleEnabled } from '@/core/module/prefs'
import { campus, leaveReady, saveCampus } from '@/store/campus'
import { currentAccount } from '@/store/account'
import { leaveLogin } from './api'

function owner(): string {
  return currentAccount.value?.uid || campus.owner || ''
}

export default defineModule({
  id: 'leave',
  name: '请假',
  version: '1.0.0',
  enabled: () => moduleEnabled('leave'),
  routes: [
    // 请假不再是底栏栏目：入口在「教务系统」里，/leave 与 /leave/apply 作为二级页
    { path: '/leave', component: () => import('./Leave.vue'), meta: { tab: false } },
    { path: '/leave/apply', component: () => import('./LeaveApply.vue'), meta: { tab: false } }
  ],
  setup() {
    registerTicketProvider({
      id: 'leave',
      label: '请假',
      ready: leaveReady,
      get: () => ({ cookie: campus.leaveCookie }),
      exchange: async (castgc) => {
        const cred = await leaveLogin(castgc)
        saveCampus({ owner: owner(), castgc, leaveCookie: cred.cookie, leaveError: '' })
        return cred
      },
      reportError: (message, castgc) => saveCampus({ castgc, leaveError: message })
    })
  }
})
