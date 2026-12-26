import { boot } from '@/core/boot'

// 启动失败也要接住，不能变成未捕获的 Promise 拒绝
void boot().catch((e) => {
  console.error('[boot] 启动失败', e)
  const el = document.getElementById('app')
  if (el && !el.childElementCount) {
    el.textContent = `启动失败：${String((e as any)?.message || e)}，请重启应用重试`
  }
})
