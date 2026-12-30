import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

// 抢课运行器离线测试：全部网络/存储替换为假实现，不访问学校系统。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const { GrabRunner } = await server.ssrLoadModule('/src/modules/jw/electGrab.ts')
await server.close()

const target = (id, no) => ({ id, no, name: `课程${id}`, teacher: '许明思', code: no.split('.')[0] })
const cfg = (targets, extra = {}) => ({
  profileId: '3144', targets, intervalMs: 120, retryFull: true, stopOnOtherClassSameCourse: true,
  scheduled: false, startAtMs: 0, deadlineAtMs: 0, preStartMs: 0, preHeatMs: 0, ...extra
})
function deps({ electOne, verify, now }) {
  const events = []
  const calls = []
  return {
    events,
    calls,
    d: {
      now: now || (() => Date.now()),
      init: async () => {},
      electOne: async (t) => {
        calls.push(t.id)
        return { message: await electOne(t, calls.length) }
      },
      verify: async () => verify ? verify(calls.length) : { ids: new Set(), nos: new Set(), codes: new Set() },
      keepalive: async () => {},
      emit: (ev) => events.push(ev)
    }
  }
}
const finishOf = (events) => events.find((e) => e.type === 'finish')?.finish

test('抢课：A 班已满继续尝试备选 B，B 提示成功后回查已选列表确认', async () => {
  const { events, calls, d } = deps({
    electOne: (t) => (t.id === 1 ? '操作 失败:教学班人数已满' : '选课成功'),
    verify: (n) => ({ ids: new Set(calls.includes(2) ? [2] : []), nos: new Set(), codes: new Set() })
  })
  const runner = new GrabRunner()
  await runner.start(cfg([target(1, '100.A1'), target(2, '100.A2')]), d)
  const f = finishOf(events)
  assert.equal(f.status, 'success')
  assert.equal(f.target.id, 2)
  assert.equal(f.attempts, 2)
  assert.deepEqual(calls, [1, 2])
})

test('抢课：目标班都遇到规则限制时暂停并结束，不会无限刷', async () => {
  const { events, d } = deps({ electOne: () => '操作 失败:与已选课程时间冲突' })
  const runner = new GrabRunner()
  await runner.start(cfg([target(1, '100.B1'), target(2, '100.B2')]), d)
  const f = finishOf(events)
  assert.equal(f.status, 'all_paused')
  assert.equal(f.attempts, 2)
})

test('抢课：定时模式等到开抢时间才发第一个请求', async () => {
  const started = Date.now()
  const firstAt = []
  const { events, d } = deps({
    electOne: () => {
      firstAt.push(Date.now())
      return '选课成功'
    },
    verify: (n) => ({ ids: new Set(n > 0 ? [1] : []), nos: new Set(), codes: new Set() })
  })
  const runner = new GrabRunner()
  await runner.start(cfg([target(1, '100.C1')], { scheduled: true, startAtMs: started + 180, preStartMs: 0, preHeatMs: 0 }), d)
  const f = finishOf(events)
  assert.equal(f.status, 'success')
  assert.ok(firstAt[0] - started >= 120, `提前了 ${firstAt[0] - started}ms`)
})

test('抢课：手动停止与登录失效都能及时结束', async () => {
  const a = deps({ electOne: () => '操作 失败:当前选课不开放' })
  const r1 = new GrabRunner()
  const p1 = r1.start(cfg([target(1, '100.D1')]), a.d)
  setTimeout(() => r1.stop('手动停止'), 60)
  await p1
  assert.equal(finishOf(a.events).status, 'stopped')
  assert.ok(a.calls.length >= 1)

  const b = deps({ electOne: () => '教务会话已过期，请重新登录' })
  const r2 = new GrabRunner()
  await r2.start(cfg([target(1, '100.D2')]), b.d)
  assert.equal(finishOf(b.events).status, 'auth_error')
  assert.equal(b.calls.length, 1)
})

test('抢课：提示已选过但回查暂未匹配时暂停该班；同课程其他班已选可自动停止', async () => {
  const other = deps({
    electOne: () => '操作 失败:教学班人数已满',
    verify: () => ({ ids: new Set([99]), nos: new Set(['100.E2']), codes: new Set(['100']) })
  })
  const r1 = new GrabRunner()
  await r1.start(cfg([target(1, '100.E1')]), other.d)
  assert.equal(finishOf(other.events).status, 'already_other_class')

  const run = deps({
    electOne: () => '操作 失败:已经选过该教学班',
    verify: () => ({ ids: new Set(), nos: new Set(), codes: new Set() })
  })
  const r2 = new GrabRunner()
  const p2 = r2.start(cfg([target(1, '100.F1')]), run.d)
  await new Promise((r) => setTimeout(r, 80))
  r2.stop()
  await p2
  assert.equal(finishOf(run.events).status, 'stopped')
})
