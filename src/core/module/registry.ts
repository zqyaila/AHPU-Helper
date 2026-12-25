/**
 * 模块加载器：启用过滤 → 依赖校验/排序 → 逐个 setup（失败隔离）→ 合并贡献项。
 *
 * setup 失败只把该模块标成 failed，不阻断其它模块与内核启动：
 * 之前教务/请假任一出错都不能让首页白屏。
 */
import type { AppModule, SettingsSectionContribution, TabContribution } from './types'
import { modules } from '@/modules'

export interface ModuleFailure {
  id: string
  message: string
}

export const runtime = {
  active: [] as AppModule[],
  failed: [] as ModuleFailure[],
  booted: false
}

function orderModules(list: AppModule[]): { ordered: AppModule[]; failed: ModuleFailure[] } {
  const failed: ModuleFailure[] = []
  const seen = new Set<string>()
  const unique = list.filter((m) => {
    if (seen.has(m.id)) {
      failed.push({ id: m.id, message: '模块 id 重复，已忽略后一个' })
      return false
    }
    seen.add(m.id)
    return true
  })

  const ids = new Set(unique.map((m) => m.id))
  const valid = unique.filter((m) => {
    const miss = (m.requires || []).filter((r) => !ids.has(r))
    if (miss.length) {
      failed.push({ id: m.id, message: `缺少依赖模块：${miss.join('、')}` })
      return false
    }
    return true
  })

  const byId = new Map(valid.map((m) => [m.id, m]))
  const out: AppModule[] = []
  const done = new Set<string>()
  const visiting = new Set<string>()
  const visit = (m: AppModule) => {
    if (done.has(m.id)) return
    if (visiting.has(m.id)) {
      failed.push({ id: m.id, message: '模块依赖成环' })
      return
    }
    visiting.add(m.id)
    for (const dep of m.requires || []) {
      const d = byId.get(dep)
      if (d) visit(d)
    }
    visiting.delete(m.id)
    if (!done.has(m.id)) {
      done.add(m.id)
      out.push(m)
    }
  }
  valid.forEach(visit)
  return { ordered: out, failed }
}

export async function bootModules(): Promise<void> {
  runtime.active = []
  runtime.failed = []
  runtime.booted = true

  const enabled = modules.filter((m) => {
    try {
      return m.enabled ? m.enabled() !== false : true
    } catch {
      return false
    }
  })
  const { ordered, failed } = orderModules(enabled)
  runtime.failed.push(...failed)

  for (const m of ordered) {
    try {
      await m.setup?.({
        log: (msg) => console.log(`[module:${m.id}] ${msg}`)
      })
      runtime.active.push(m)
    } catch (e: any) {
      runtime.failed.push({ id: m.id, message: String(e?.message || e) })
      console.error(`[module:${m.id}] 初始化失败，已禁用该模块`, e)
    }
  }
}

export function activeModules(): AppModule[] {
  return runtime.active
}

export function moduleTabs(): TabContribution[] {
  return runtime.active.flatMap((m) => m.tabs || [])
}

export function collectSettings(): SettingsSectionContribution[] {
  const all = runtime.active.flatMap((m) => m.settings || [])
  const seen = new Set<string>()
  return all
    .filter((s) => {
      if (seen.has(s.id)) return false
      seen.add(s.id)
      return true
    })
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
}
