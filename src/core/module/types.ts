/**
 * 模块契约：业务模块往内核声明「我有哪些页面、占哪个底栏、占设置页哪一块」。
 *
 * 内核不认识任何具体模块，只按这份契约合并贡献项；模块之间不互相 import，
 * 需要共享能力时走 core/services 或内核提供的 auth/storage。
 */
import type { Component } from 'vue'
import type { RouteRecordRaw } from 'vue-router'

export interface TabContribution {
  key: string
  label: string
  /** TabBar.vue 内置图标名：home / grid / leave / mine / calendar */
  icon: string
  to: string
  /** 数值小的排前面；内核自带的三栏是 0 / 10 / 40 */
  order?: number
}

export interface SettingsSectionContribution {
  id: string
  title: string
  order?: number
  /** 懒加载，页面组件自身负责内容与样式（放 setting 分区容器里） */
  component: () => Promise<Component>
}

export interface ModuleContext {
  log: (msg: string) => void
}

export interface AppModule {
  /** 全局唯一：theme / jw / leave ... */
  id: string
  name: string
  version: string
  /** 依赖的模块 id，初始化时保证在前（缺失则本模块禁用） */
  requires?: string[]
  /** 返回 false 时整个模块不生效：路由、底栏、设置分区都不注册 */
  enabled?: () => boolean
  routes?: RouteRecordRaw[]
  tabs?: TabContribution[]
  settings?: SettingsSectionContribution[]
  /** 挂载前执行一次：注册换票提供者、跨模块服务、事件订阅；抛错则整个模块禁用 */
  setup?: (ctx: ModuleContext) => void | Promise<void>
}

export function defineModule(m: AppModule): AppModule {
  if (!m.id || !m.name) throw new Error('模块必须声明 id 与 name')
  return { ...m, version: m.version || '1.0.0' }
}
