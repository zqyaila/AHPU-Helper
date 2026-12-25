/**
 * 构建环境。多用户功能（账号切换、共同报名、共同签到）只在 dev 包里保留：
 * 正式包一律单用户。判断依据来自原生 BuildConfig.DEBUG，不在 JS 里猜。
 */
import { reactive } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'

const AppUpdate = registerPlugin<any>('AppUpdate')

export const env = reactive({ debug: false, ready: false, versionName: '' })

export async function loadEnv() {
  if (Capacitor.isNativePlatform()) {
    try {
      const r = await AppUpdate.env()
      env.debug = !!r?.debug
      env.versionName = String(r?.versionName || '')
    } catch {
      // 老版本没有这个接口：按正式包处理，宁可少开功能
      env.debug = false
    }
  }
  env.ready = true
}

/** 多用户相关 UI 是否显示 */
export function multiUser(): boolean {
  return env.debug
}
