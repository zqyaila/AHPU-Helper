import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'vite'
import { effectScope } from 'vue'

// 沿用构建用的 TS 转换及路径映射。只导入纯逻辑和状态，不启动应用或学校接口。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const load = file => server.ssrLoadModule(`/src/${file}.ts`)
const { agendaFor, status, pendingExams } = await load('features/agenda/model')
const { parseTime, dateKey, shiftDate } = await load('core/calendar')
const { mergePage, quota } = await load('features/activities/list')
const { useResource } = await load('core/useResource')
const { validateTheme } = await load('core/theme/validate')
const feed = await load('store/homeState')
// 使用内存存储、虚构账号和延迟返回的服务，不接触本机账号或学校系统。
const memory = new Map()
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: key => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: key => memory.delete(key)
}})
const accounts = await load('store/account')
const { campus, saveCampus, clearAllCampus } = await load('store/campus')
const tickets = await load('core/auth/tickets')
const { getSemesterTable, getWeek } = await load('modules/jw/cache')
await server.close()

const day = new Date(2026, 11, 31)
const activity = (id, start, end) => ({
  acid: id, startdatetime: `2026-12-31 ${start}`, enddatetime: end && `2026-12-31 ${end}`
})
test('本地日期、ISO 时区、跨年和非法日期', () => {
  assert.equal(dateKey(shiftDate(day, 1)), '2027-01-01')
  assert.equal(dateKey(parseTime('2026-12-31')), '2026-12-31')
  assert.equal(parseTime('2026-12-31T23:59:00+08:00').toISOString(), '2026-12-31T15:59:00.000Z')
  assert.equal(parseTime('2026-02-29'), null)
})
test('相邻时段不冲突，嵌套区间和同一活动重复返回', () => {
  const a = activity('a', '08:00','12:00')
  const rows = agendaFor(day, [], [a, activity('b','09:00','10:00'), a,
    activity('c','10:00','11:00'), activity('d','12:00','13:00')])
  assert.deepEqual(rows.map(r => r.conflict), [true,true,true,false])
  assert.equal(status(rows[0], 0, 720), 'past')
  assert.equal(status(rows[3], 0, 720), 'ongoing')
})
test('跨日、零点结束和时间不全的活动', () => {
  const list = ['00:00','01:00'].map(t => ({ ...activity(t,'22:00'), enddatetime:`2027-01-01 ${t}` }))
  const rows = agendaFor(shiftDate(day, 1), [], list)
  assert.deepEqual(rows.map(r => [r.start, r.end]), [[0,60]])
  assert.equal(status(agendaFor(day, [], [activity('x','09:00')])[0], 0, 900), 'unknown')
})
test('超过一天的活动不参与时间冲突，也不影响其他安排', () => {
  // 26 小时：12-30 08:00 ~ 12-31 10:00，在 12-31 占 [00:00, 10:00]
  const long = { acid: 'long', startdatetime: '2026-12-30 08:00', enddatetime: '2026-12-31 10:00' }
  const rows = agendaFor(day, [], [long, activity('s', '09:00', '11:00')])
  assert.deepEqual(rows.map(r => r.long), [true, false])
  assert.deepEqual(rows.map(r => r.conflict), [false, false])
  // 刚好一天不算超过一天，照常参与冲突判定
  const exactly = { acid: 'e', startdatetime: '2026-12-30 09:00', enddatetime: '2026-12-31 09:00' }
  const rows2 = agendaFor(day, [], [exactly, activity('x', '08:00', '10:00')])
  assert.deepEqual(rows2.map(r => r.long), [false, false])
  assert.deepEqual(rows2.map(r => r.conflict), [true, true])
})
test('缺省节次按教务作息推算，不根据猜测的时间判定冲突', () => {
  const rows = agendaFor(day, [{ date:dateKey(day), startUnit:6, endUnit:7 }], [activity('x','14:45','16:00')])
  assert.equal(rows[0].start, 870)
  assert.equal(rows[0].endText, '约 16:05')
  assert.equal(rows[1].conflict, false)
})
test('考试跨年排序、排除已完成和过期，日期待定排在最后', () => {
  const list = [{},{date:'2027-01-01'},{date:'2026-12-01'},{date:'2026-12-31',finished:true},{date:'2026-12-31'}]
  assert.deepEqual(pendingExams(list, day).map(x => x.days), [0,1,null])
})
test('页边界重复、名额未知、字符串数值与超额报名', () => {
  assert.equal(mergePage([{acid:'a'}],[{acid:'a',bmrs:10}])[0].bmrs, 10)
  assert.equal(quota({bmrs:'0'}).text,'名额不限')
  assert.equal(quota({bmrs:'',bmcount:null}).text,'名额待定')
  assert.equal(quota({bmrs:'5',bmcount:8}).text,'名额已满')
})
test('先发后至的旧请求和旧错误均不覆盖新结果', async () => {
  const scope = effectScope()
  const resource = scope.run(() => useResource(null))
  let resolve, reject
  const a = resource.load(() => new Promise(r => { resolve = r }))
  const b = resource.load(() => new Promise((_, r) => { reject = r }))
  await resource.load(async () => 'current')
  resolve('old')
  reject(new Error('late error'))
  await Promise.all([a,b])
  assert.equal(resource.data.value, 'current')
  assert.equal(resource.error.value, '')
  scope.stop()
})
test('切换后旧列表不能回写；加载更多失败保留原结果与页码', async () => {
  let finish
  feed.resetFeed('a')
  const old = feed.fetchPage(3, true, () => new Promise(r => { finish = r }))
  feed.resetFeed('b')
  await feed.fetchPage(3, true, async () => [{ acid:'b' }])
  finish([{ acid:'a' }])
  await old
  await assert.rejects(feed.fetchPage(3, false, async () => { throw Error('offline') }))
  assert.equal(feed.lists[3][0].acid, 'b')
  assert.equal(feed.pages[3], 1)
  assert.equal(feed.errors[3], 'offline')
})
test('所有内置主题通过运行时校验', () => {
  const dir = 'src/modules/theme/packs/'
  for (const file of readdirSync(dir)) {
    const result = validateTheme(JSON.parse(readFileSync(dir + file, 'utf8')))
    assert.ok(result.ok, file + ': ' + result.errors.join('; '))
  }
})

const signIn = uid => accounts.upsertAccount({ uid, cookie: 'demo' })
test('删除当前账号时不能把它的教务凭据交给下一人；本人改绑仍能迁移', () => {
  signIn('A')
  saveCampus({ xjwSess: 'table-A' })
  signIn('B')
  saveCampus({ xjwSess: 'table-B' })
  accounts.removeAccount('B')
  assert.equal(campus.xjwSess, 'table-A')
  assert.equal(accounts.rebindUid('A','A2','demo'), true)
  assert.equal(campus.owner, 'A2')
  assert.equal(campus.xjwSess, 'table-A')
  accounts.removeAccount('A2')
  assert.equal(campus.xjwSess, '')
})
test('跨账号并发换票、切回原账号与乱序返回均不会串号', async () => {
  const calls = []
  const writes = []
  tickets.registerTicketProvider({
    id: 'test', ready: () => false,
    exchange: key => new Promise(resolve => calls.push({ key, resolve })),
    commit: cred => writes.push(cred),
    reportError: err => writes.push(err)
  })
  const start = async uid => {
    signIn(uid)
    saveCampus({ castgc: uid })
    const pending = tickets.ensureTicket('test')
    await new Promise(resolve => setImmediate(resolve))
    return { pending }
  }
  const first = await start('first')
  const second = await start('second')
  const latest = await start('first')
  assert.deepEqual(calls.map(c => c.key), ['first','second','first'])
  calls[0].resolve('old')
  await assert.rejects(first.pending, /账号已切换/)
  const same = tickets.ensureTicket('test')
  calls[1].resolve('other')
  await assert.rejects(second.pending, /账号已切换/)
  calls[2].resolve('new')
  assert.deepEqual(await Promise.all([latest.pending, same]), ['new','new'])
  assert.deepEqual(writes, ['new'])
})
test('命中教务缓存后合并连续节次、保留间隔，跨周时不复用旧周次', async () => {
  signIn('course')
  const record = {
    at: Date.now(), home:{ weekNo:3,semesterId:'term' },
    table:{courses:[{ name:'示例', byWeek:{ 3:[[1,2],[1,1],[1,2],[1,4]] } }]},
    examAt: Date.now(), exams:[{ name:'期末', past:false }]
  }
  const save = () => localStorage.setItem('erke.jw.xjw.v1', JSON.stringify({ course:record }))
  save()
  const week = await getWeek()
  assert.deepEqual(week.courses.map(c => [c.startTime,c.endTime]), [['08:00','09:35'],['10:45','11:30']])
  assert.equal(week.exams[0].name, '期末')
  const offline = await Promise.all([getSemesterTable(true), getSemesterTable(true)])
  assert.deepEqual(offline.map(r => r.stale), [true,true])
  record.at -= 7 * 86400000
  save()
  await assert.rejects(getSemesterTable(), /模块未就绪/)
})

test('退出登录清掉教务课表、请假与宿舍定位缓存', () => {
  localStorage.setItem('erke.jw.xjw.v1', '{"a":1}')
  localStorage.setItem('erke.dorm.v1', '{"b":2}')
  localStorage.setItem('erke.leave.cache.v1', '{"c":3}')
  clearAllCampus()
  assert.equal(localStorage.getItem('erke.jw.xjw.v1'), null)
  assert.equal(localStorage.getItem('erke.dorm.v1'), null)
  assert.equal(localStorage.getItem('erke.leave.cache.v1'), null)
})

test('请假状态未知时显示未知状态，类型 code 解析不默认成 1', async () => {
  const { statusText, parseLeaveTypeCode } = await load('modules/leave/api')
  assert.equal(statusText({ status: 99, actStatus: 99 }), '未知状态')
  assert.equal(parseLeaveTypeCode({ leaveTypeCode: 3 }), 3)
  assert.equal(parseLeaveTypeCode({ leaveType: { code: 2 } }), 2)
  assert.equal(parseLeaveTypeCode({ leaveType: '事假' }), null)
})

test('评教选择题未作答不会自动补第一个选项，必答题未答直接报错', async () => {
  const { submitEvaluate } = await load('modules/jw/api')
  const page = {
    teacherId: 't', semesterId: 's', evaluationLessonId: 'l', evaluationType: '学生评教',
    questions: [
      { type: 'question', id: 1, name: '教学态度', questionType: '单选', required: true, proportion: 1,
        options: [{ index: 0, name: '满意', proportion: 1 }, { index: 1, name: '不满意', proportion: 0 }] }
    ]
  }
  await assert.rejects(() => submitEvaluate({}, page, {}, {}, 'storage'), /必答题/)
  await assert.rejects(() => submitEvaluate({}, page, { 1: 99 }, {}, 'storage'), /必答题/)
})
