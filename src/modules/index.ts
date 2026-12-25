import type { AppModule } from '@/core/module/types'
import themeModule from './theme'
import jwModule from './jw'
import leaveModule from './leave'

/**
 * 全应用模块清单（唯一注册处）。
 * 顺序 = 初始化顺序；登录换票按 ticket provider 注册顺序串行执行，所以 jw 在 leave 前面。
 */
export const modules: AppModule[] = [themeModule, jwModule, leaveModule]
