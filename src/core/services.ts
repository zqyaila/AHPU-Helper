/**
 * 跨模块服务注册表（依赖倒置用）。
 *
 * 典型场景：内核页面（首页、登录页）要拿教务周数据，但内核不能 import 教务模块。
 * 于是契约接口放 core/contracts，教务模块在 setup 时把实现注册进来，
 * 内核页面按 id 取；模块被禁用/初始化失败时取不到，页面自然降级。
 */
const services = new Map<string, unknown>()

export function registerService<T>(id: string, impl: T): void {
  services.set(id, impl)
}

export function getService<T = any>(id: string): T | undefined {
  return services.get(id) as T | undefined
}

export function hasService(id: string): boolean {
  return services.has(id)
}
