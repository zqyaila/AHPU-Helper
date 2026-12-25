/**
 * 模块与底栏栏目开关（设备级偏好）。
 *
 * 模块的 enabled() 与底栏 availableTabs() 都读这里；在设置页勾选后保存并
 * 立刻重载界面生效（重载会按本文件重新计算模块和栏目，登录态/本地数据不动）。
 * 底栏「我的」固定保留：它是设置入口，隐藏后用户就找不回来了。
 */
import { reactive } from 'vue'

const KEY = 'erke.modules.v1'
/** 固定不可关闭/隐藏的栏目 */
export const LOCKED_TABS = ['mine'] as const

export interface ModulePrefs {
  disabledModules: string[]
  hiddenTabs: string[]
}

function read(): ModulePrefs {
  try {
    const raw = localStorage.getItem(KEY)
    const o = raw ? JSON.parse(raw) : null
    return {
      disabledModules: Array.isArray(o?.disabledModules)
        ? o.disabledModules.filter((x: any) => typeof x === 'string')
        : [],
      hiddenTabs: Array.isArray(o?.hiddenTabs)
        ? o.hiddenTabs.filter((x: any) => typeof x === 'string' && !(LOCKED_TABS as readonly string[]).includes(x))
        : []
    }
  } catch {
    return { disabledModules: [], hiddenTabs: [] }
  }
}

export const modulePrefs = reactive<ModulePrefs>(read())

function persist() {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        disabledModules: [...modulePrefs.disabledModules],
        hiddenTabs: [...modulePrefs.hiddenTabs]
      })
    )
  } catch {
    /* 存不下本次进程仍按内存生效 */
  }
}

export function moduleEnabled(id: string): boolean {
  return !modulePrefs.disabledModules.includes(id)
}

export function setModuleEnabled(id: string, on: boolean): void {
  const set = new Set(modulePrefs.disabledModules)
  if (on) set.delete(id)
  else set.add(id)
  modulePrefs.disabledModules = [...set]
  persist()
}

export function tabHidden(key: string): boolean {
  return modulePrefs.hiddenTabs.includes(key)
}

export function setTabHidden(key: string, hidden: boolean): void {
  if ((LOCKED_TABS as readonly string[]).includes(key)) return
  const set = new Set(modulePrefs.hiddenTabs)
  if (hidden) set.add(key)
  else set.delete(key)
  modulePrefs.hiddenTabs = [...set]
  persist()
}

/** 某底栏栏目当前是否该显示：所属模块被关闭或单独隐藏都不显示 */
export function isTabVisible(key: string): boolean {
  if ((LOCKED_TABS as readonly string[]).includes(key)) return true
  if (key === 'edu' && !moduleEnabled('jw')) return false
  return !modulePrefs.hiddenTabs.includes(key)
}
