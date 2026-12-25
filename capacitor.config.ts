import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'cn.ahpu.erke.release',
  appName: '徽程小助手 Release',
  webDir: 'dist',
  android: {
    // 业务站点是 http 明文，WebView 内需要允许混合内容
    allowMixedContent: true,
    captureInput: true,
    webContentsDebuggingEnabled: true
  },
  server: {
    androidScheme: 'https'
  },
  plugins: {
    // 开启后 fetch/XHR 走原生 HTTP，绕过 WebView 同源策略并允许手动设置 Cookie
    CapacitorHttp: {
      enabled: true
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_erke',
      iconColor: '#2563EB'
    }
  }
}

export default config
