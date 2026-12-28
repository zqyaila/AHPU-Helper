/**
 * 应用启动编排：主题 → 模块 → 底栏顺序 → 模块路由 → 后台任务 → 挂载。
 *
 * 顺序不能乱：主题要早于首屏；模块路由与底栏依赖 setup 结果；
 * 兜底路由必须在模块路由之后注册。
 */
import { createApp } from 'vue'
import App from '@/App.vue'
import router, { installModuleRoutes } from '@/router'
import { bootModules } from '@/core/module/registry'
import { initTheme, mountThemeLayers } from '@/core/theme/engine'
import { initTabOrder } from '@/store/tabOrder'
import { ensureChannel } from '@/notify'
import { installNewPush } from '@/newPush'
import { installDeepLink } from '@/deepLink'
import { installPreReminders } from '@/core/preReminder'
import '@/core/theme/tokens.css'
import '@/styles/global.css'

export async function boot(): Promise<void> {
  initTheme()
  await bootModules()
  initTabOrder()
  installModuleRoutes(router)

  // 模块 boot 完成后再挂这些依赖运行环境的后台能力
  ensureChannel().catch(() => {})
  installNewPush()
  installPreReminders()
  installDeepLink()

  createApp(App).use(router).mount('#app')
  // 应用挂载完成后再启用主题的 slots / mounts / js 层（可新增 UI 组件与结构）
  mountThemeLayers()
}
