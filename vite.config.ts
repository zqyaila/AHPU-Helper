import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  // Capacitor 从 file:// 或 capacitor:// 加载，必须用相对路径
  base: './',
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) }
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    // 本地开发时模拟生产环境的 Nginx 反代，避免跨域
    proxy: {
      '/api': {
        target: 'http://2ndc.ahpu.edu.cn',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api/, '')
      }
    }
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    target: 'es2019'
  }
})
