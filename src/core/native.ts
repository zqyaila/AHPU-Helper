import { registerPlugin } from '@capacitor/core'

// 多个页面和服务共享同一个原生代理，避免每次加载路由时重复注册。
export const CasLogin = registerPlugin<any>('CasLogin')
export const AutoEnrol = registerPlugin<any>('AutoEnrol')
export const AppUpdate = registerPlugin<any>('AppUpdate')
export const QrScan = registerPlugin<any>('QrScan')
