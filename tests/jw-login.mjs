import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

// 实际执行教务模块与 HTTP 封装，替换原生桥和存储，不连接学校或使用本机账号。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  ssr: { noExternal: ['@capacitor/core'] },
  plugins: [{
    name: 'offline-jw', enforce: 'pre',
    resolveId(id) { if (id === '@capacitor/core' || id === 'virtual:offline-jw') return '\0offline-jw' },
    load(id) {
      if (id === '\0offline-jw') return `
        export const Capacitor = { isNativePlatform: () => true }, CapacitorHttp = {}, registerPlugin = () => ({})
        const data = new Map()
        export const localStorage = { getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,String(v)), removeItem:k=>data.delete(k) }`
    },
    transform(code, id) {
      if (id.endsWith('.ts') && code.includes('localStorage')) return `import { localStorage } from 'virtual:offline-jw';\n` + code
    }
  }],
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const { CapacitorHttp } = await server.ssrLoadModule('virtual:offline-jw')
const { xjwLogin } = await server.ssrLoadModule('/src/modules/jw/api.ts')
const { CookieJar } = await server.ssrLoadModule('/src/api/campus/http.ts')
const { default: jw } = await server.ssrLoadModule('/src/modules/jw/index.ts')
const { upsertAccount } = await server.ssrLoadModule('/src/store/account.ts')
const { campus, saveCampus, jwReady } = await server.ssrLoadModule('/src/store/campus.ts')
const { ensureJw } = await server.ssrLoadModule('/src/core/auth/tickets.ts')
await server.close()

const reply = (status, headers = {}, data = '') => ({ status, headers, data })
const home = () => reply(200, {}, '快捷入口')
const redirect = (Location, headers) => reply(302, { Location, ...headers })
function simulate({ vpn, direct = {}, end = home, sync = 200, start } = {}) {
  const calls = { vpn: 0, direct: 0, services: [], finalHeaders: null }
  CapacitorHttp.request = async ({ url, headers, disableRedirects }) => {
    if (!disableRedirects) throw new Error('自动跳转未关闭')
    const u = new URL(url)
    if (u.hostname === 'ids.ahpu.edu.cn') {
      const service = u.searchParams.get('service')
      calls.services.push(new URL(service).hostname.split('.')[0])
      return redirect(service + '?ticket=ST-test-only')
    }
    if (u.hostname === 'webvpn.ahpu.edu.cn') {
      if (u.pathname === '/') return reply(200)
      if (u.pathname.endsWith('/callback')) return reply(302, { 'Set-Cookie': 'access_token=demo; Path=/' })
      if (u.pathname === '/webvpn/setcookie') return reply(sync)
      calls.vpn++
      return vpn ? vpn(u, calls.vpn) : redirect(url)
    }
    if (u.hostname === 'xjwxt.ahpu.edu.cn') {
      calls.direct++
      if (calls.direct === 1) return start ? start(u) : redirect('/ahpu/homeExt.action', direct)
      calls.finalHeaders = headers
      return end(u, calls.direct)
    }
    throw new Error('非预期的模拟请求')
  }
  return calls
}

test('教务：网关重复 302 + 直连 200 无 Cookie，保留分支诊断，不输出凭据', async () => {
  const calls = simulate({ sync: 503 })
  await assert.rejects(xjwLogin('demo'), e => {
    assert.match(e.message, /重复跳转.*HTTP 302.*网关同步：HTTP 503.*未收到教务 Set-Cookie.*homeExt.*HTTP 200/)
    assert.doesNotMatch(e.message, /HTTP 0|https?:|demo|ST-test-only|webvpn[0-9a-f]{10}/)
    return true
  })
  assert.equal(calls.vpn, 3)
  assert.deepEqual(calls.services, ['webvpn', 'xjwxt'])
})

test('教务：URL 持续变化时仍受 16/12 跳硬上限约束，保留最后真实状态', async () => {
  const next = (u, n) => redirect(u.pathname + '?n=' + n)
  const calls = simulate({ vpn: next, end: next })
  await assert.rejects(xjwLogin('demo'), /16 次上限.*HTTP 302.*12 次上限.*HTTP 302/)
  assert.equal(calls.vpn, 16)
  assert.equal(calls.direct, 12)
})

test('教务：无 Cookie 的 403、缺 Location、空页和登录表单均不误报缺 Cookie', async () => {
  for (const [r, pattern] of [[reply(403), /HTTP 403/], [reply(302), /缺少跳转地址/],
    [reply(200), /未到达有效页面/], [reply(0), /未收到有效状态码/],
    [reply(200, {}, '<input name="pwd">'), /CASTGC 可能已过期/]]) {
    simulate({ end: () => r })
    await assert.rejects(xjwLogin('demo'), pattern)
  }
})

test('教务：合并不同大小写响应头和数组，保留带 Expires 逗号及等号的条目', async () => {
  const direct = { 'Set-Cookie': ['srv_id=a; Expires=Thu, 01 Jan 2099 00:00:00 GMT', 'JSESSIONID=demo==; HttpOnly'],
    'set-cookie': 'route=b; Path=/; Priority=High' }
  const calls = simulate({ direct })
  const cred = await xjwLogin('demo')
  assert.equal(cred.via, 'direct')
  assert.equal(cred.cookie, 'srv_id=a; JSESSIONID=demo==; route=b')
  assert.equal(calls.finalHeaders.Cookie, cred.cookie)
})

test('教务：空值、近似名、已删除和过期的 Cookie 不构成会话', async () => {
  for (const raw of ['JSESSIONID=', 'NOTJSESSIONID=demo', 'JSESSIONID=demo; Max-Age=0',
    'JSESSIONID=demo; Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'GSESSIONID=demo, GSESSIONID=deleted']) {
    simulate({ direct: { 'Set-Cookie': raw } })
    await assert.rejects(xjwLogin('demo'), /有 Set-Cookie，但无有效教务会话/)
  }
  const jar = new CookieJar()
  jar.store('https://example.invalid', 'MOD_AUTH_CAS=leave; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT')
  assert.equal(jar.get('https://example.invalid', 'MOD_AUTH_CAS'), 'leave')
})

test('教务：上次直连成功时先直连，不请求网关；换网后仍可串行回退', async () => {
  const first = simulate({ direct: { 'Set-Cookie': 'GSESSIONID=demo' } })
  assert.equal((await xjwLogin('demo', true)).via, 'direct')
  assert.deepEqual(first.services, ['xjwxt'])
  const second = simulate({ start: () => { throw new Error('timeout') }, vpn: home })
  assert.equal((await xjwLogin('demo', true)).via, 'webvpn')
  assert.deepEqual(second.services, ['xjwxt', 'webvpn'])
})

test('教务：同地址回跳时状态有变化，不应误判死循环', async () => {
  const calls = simulate({ vpn: (u, n) => n === 5 ? home() : redirect(u.href, { 'Set-Cookie': 'step=' + n }) })
  assert.equal((await xjwLogin('demo')).via, 'webvpn')
  assert.equal(calls.vpn, 5)
  assert.equal(calls.direct, 0)
  const changed = simulate({ vpn: (u, n) => n < 3 ? redirect(u.href) : n === 3 ? redirect('/ahpu/homeExt.action') : home() })
  assert.equal((await xjwLogin('demo')).via, 'webvpn')
  assert.equal(changed.vpn, 4)
})

test('教务：只兼容直连站点路径重写，不把查询文本当标识，也不输出原生错误里的参数', async () => {
  simulate({ start: () => redirect('/ahpu/homeExt.action;jsessionid=demo-1.node') })
  assert.equal((await xjwLogin('demo')).cookie, 'JSESSIONID=demo-1.node')
  simulate({ start: () => redirect('/ahpu/homeExt.action?x=;jsessionid=demo') })
  await assert.rejects(xjwLogin('demo'), /未收到教务 Set-Cookie/)
  simulate({ start: u => { throw new Error('timeout: ' + u.href) } })
  await assert.rejects(xjwLogin('demo'), e => e.message.includes('请求超时') && !/ticket=|ST-test-only/.test(e.message))
})

test('教务：真实换票流程核对学号后才保存；换人、切号均不能落盘', async () => {
  jw.setup()
  const select = uid => {
    upsertAccount({ uid, xh: 'student-' + uid, cookie: 'demo' })
    saveCampus({ owner: uid, ownerXh: 'student-' + uid, castgc: 'demo' })
  }
  const plan = (xh, during) => simulate({ direct: { 'Set-Cookie': 'JSESSIONID=demo' }, end: u => {
    if (u.pathname.endsWith('/homeExt.action')) return home()
    if (!u.pathname.endsWith('/myPlanCompl!innerIndex.action')) return reply(404)
    during?.()
    return reply(200, {}, `<table class="infoTable"><tr><td>学号</td><td>${xh}</td></tr></table>`)
  } })
  select('A')
  plan('student-A')
  await ensureJw(true)
  assert.equal(jwReady(), true)
  assert.equal(campus.xjwVia, 'direct')
  const calls = plan('student-B')
  await assert.rejects(ensureJw(true), /不一致/)
  assert.deepEqual(calls.services, ['xjwxt'])
  assert.equal(jwReady(), false)
  assert.equal(campus.xjwSess, '')
  select('A')
  plan('student-A', () => select('B'))
  await assert.rejects(ensureJw(true), /账号已切换/)
  assert.equal(campus.owner, 'B')
  assert.equal(campus.xjwSess, '')
})
