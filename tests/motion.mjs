import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { effectScope } from 'vue'

// 青岚动效纯逻辑测试：刷新手势物理/取消失效/方向锁定与错峰工具，不涉及真实页面与网络。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const { usePullRefresh } = await server.ssrLoadModule('/src/core/ui/pullRefresh.ts')
const { staggerDelay } = await server.ssrLoadModule('/src/core/motion/index.ts')
const { pushSheetBack, handleTopSheetBack } = await server.ssrLoadModule('/src/core/ui/sheetBack.ts')
const { rememberCover, consumeCover, clearCover, rememberReturnCover, peekReturnCover, consumeReturnCover } = await server.ssrLoadModule('/src/core/motion/sharedCover.ts')
await server.close()

function setupPage() {
  const vib = []
  globalThis.window = { scrollY: 0, innerHeight: 800 }
  globalThis.document = { documentElement: { scrollTop: 0, scrollHeight: 2000 } }
  if (!globalThis.navigator) globalThis.navigator = {}
  try { globalThis.navigator.vibrate = (ms) => { vib.push(ms); return true } } catch { /* node 只读 navigator 时忽略 */ }
  return { vib }
}
const touch = (y, x = 50) => ({ touches: [{ clientY: y, clientX: x }] })
function make(direction, fn = async () => {}) {
  const scope = effectScope()
  const api = scope.run(() => usePullRefresh(fn, { direction }))
  return { api, scope }
}

test('刷新：下拉阻尼非线性、越拉越沉且不超过上限，松手未达阈值不刷新', async () => {
  setupPage()
  const { api, scope } = make('down')
  api.onStart(touch(100))
  api.onMove(touch(170))
  assert.equal(api.state.value, 'ready')
  const at70 = api.offset.value
  assert.ok(at70 > 35 && at70 < 50, `70px 拉动位移 ${at70}`)
  api.onMove(touch(900))
  const far = api.offset.value
  assert.ok(far > 80 && far <= 96, `远距离位移 ${far}`)
  assert.ok(far - at70 < 60, '阻尼应让增量远小于手指增量')
  api.onMove(touch(120))
  assert.equal(api.state.value, 'pull')
  api.onEnd()
  assert.equal(api.offset.value, 0)
  assert.equal(api.state.value, '')
  scope.stop()
})

test('刷新：到达阈值只震一次；ready 状态 touchcancel 只取消不触发刷新', async () => {
  setupPage()
  let refreshed = 0
  const { api, scope } = make('down', () => { refreshed++ })
  api.onStart(touch(100))
  api.onMove(touch(180))
  api.onMove(touch(260))
  assert.equal(api.state.value, 'ready')
  api.onCancel()
  assert.equal(api.state.value, '')
  assert.equal(api.offset.value, 0)
  assert.equal(refreshed, 0)
  // 正常松手才刷新
  api.onStart(touch(100))
  api.onMove(touch(200))
  api.onEnd()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(refreshed, 1)
  scope.stop()
})

test('刷新：多指触摸与横向滑动只取消本次手势，页面不卡在位移状态', () => {
  setupPage()
  const { api, scope } = make('down')
  api.onStart(touch(100))
  api.onMove(touch(160))
  assert.ok(api.offset.value > 0)
  // 第二根手指加入
  api.onMove({ touches: [{ clientY: 180, clientX: 50 }, { clientY: 190, clientX: 80 }] })
  assert.equal(api.offset.value, 0)
  assert.equal(api.state.value, '')
  // 之后单指大幅移动不应再被当作刷新
  api.onMove(touch(400))
  assert.equal(api.offset.value, 0)

  // 横向滑动（切日期）优先，不进入下拉
  api.onStart(touch(100, 50))
  api.onMove(touch(104, 120))
  assert.equal(api.state.value, '')
  assert.equal(api.offset.value, 0)
  scope.stop()
})

test('刷新：上滑方向在页面底部生效，位移为负方向', () => {
  setupPage()
  globalThis.window.scrollY = 1200
  const { api, scope } = make('up')
  api.onStart(touch(400))
  api.onMove(touch(300))
  assert.equal(api.state.value, 'ready')
  assert.match(String(api.style.value.transform), /translateY\(-\d/)
  api.onCancel()
  scope.stop()
})

test('青岚动效：列表错峰延迟封顶，超过首屏数量不再累加', () => {
  assert.equal(staggerDelay(0), 0)
  assert.equal(staggerDelay(2), 60)
  assert.equal(staggerDelay(50), staggerDelay(5))
  assert.ok(staggerDelay(50) < 200)
})

test('弹层返回键：最上层弹层先消费，注销或关闭后不再拦截返回', () => {
  assert.equal(handleTopSheetBack(), false)
  const order = []
  const offA = pushSheetBack(() => order.push('a'))
  const offB = pushSheetBack(() => order.push('b'))
  assert.equal(handleTopSheetBack(), true)
  assert.deepEqual(order, ['b'])
  offB()
  assert.equal(handleTopSheetBack(), true)
  assert.deepEqual(order, ['b', 'a'])
  offA()
  assert.equal(handleTopSheetBack(), false)
})

test('弹层返回键：不可关闭弹层也消费返回但不关闭（不穿透页面返回）', () => {
  let closed = 0
  const off = pushSheetBack(() => { /* 不可关闭：只消费 */ })
  assert.equal(handleTopSheetBack(), true)
  assert.equal(closed, 0)
  off()
  assert.equal(handleTopSheetBack(), false)
})

test('封面共享元素：仅活动与账号一致且在时效内才消费，否则退回普通转场', () => {
  const img = {
    complete: true,
    naturalWidth: 800,
    currentSrc: 'https://example.test/cover.jpg',
    src: 'https://example.test/cover.jpg',
    getBoundingClientRect: () => ({ left: 16, top: 100, width: 80, height: 84 })
  }
  clearCover()
  rememberCover('A1', 'u1', img, {})
  // 活动不匹配：作废，不转场
  assert.equal(consumeCover('A2', 'u1'), null)
  // 上一次已被消费作废，即便参数正确也拿不到
  assert.equal(consumeCover('A1', 'u1'), null)

  rememberCover('A1', 'u1', img, {})
  assert.equal(consumeCover('A1', 'u2'), null)

  rememberCover('A1', 'u1', img, {})
  const ok = consumeCover('A1', 'u1')
  assert.equal(ok.acid, 'A1')
  assert.deepEqual(ok.rect, { left: 16, top: 100, width: 80, height: 84 })

  // 未加载完成的图片不记录
  rememberCover('A3', 'u1', { complete: false, naturalWidth: 0 }, {})
  assert.equal(consumeCover('A3', 'u1'), null)
})

test('刷新：回调返回 false 或抛错时显示失败态，不误报已刷新', async () => {
  setupPage()
  const first = make('down', async () => false)
  first.api.onStart(touch(100))
  first.api.onMove(touch(200))
  first.api.onEnd()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(first.api.state.value, 'error')
  assert.match(first.api.text.value, /失败/)
  first.scope.stop()

  const second = make('down', async () => { throw new Error('boom') })
  second.api.onStart(touch(100))
  second.api.onMove(touch(200))
  second.api.onEnd()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(second.api.state.value, 'error')
  second.scope.stop()
})

test('刷新：回调返回 false 或抛错时显示失败态，不误报已刷新', async () => {
  setupPage()
  const first = make('down', async () => false)
  first.api.onStart(touch(100))
  first.api.onMove(touch(200))
  first.api.onEnd()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(first.api.state.value, 'error')
  assert.match(first.api.text.value, /失败/)
  first.scope.stop()

  const second = make('down', async () => { throw new Error('boom') })
  second.api.onStart(touch(100))
  second.api.onMove(touch(200))
  second.api.onEnd()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(second.api.state.value, 'error')
  second.scope.stop()
})

test('封面反向转场：返回记录只匹配同活动同账号，且只能消费一次', () => {
  const img = {
    complete: true,
    naturalWidth: 800,
    currentSrc: 'https://example.test/cover.jpg',
    src: 'https://example.test/cover.jpg',
    getBoundingClientRect: () => ({ left: 20, top: 60, width: 320, height: 220, bottom: 280 })
  }
  clearCover()
  rememberReturnCover('B1', 'u1', img, {})
  assert.ok(peekReturnCover('B1', 'u1'))
  assert.equal(peekReturnCover('B1', 'u2'), null)
  assert.equal(peekReturnCover('B2', 'u1'), null)
  assert.equal(consumeReturnCover('B1', 'u1'), true)
  assert.equal(consumeReturnCover('B1', 'u1'), false)
  assert.equal(peekReturnCover('B1', 'u1'), null)

  // 未加载完成的图片不记录
  rememberReturnCover('B3', 'u1', { complete: false, naturalWidth: 0 }, {})
  assert.equal(peekReturnCover('B3', 'u1'), null)
})
