import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate, setTimeout } from 'node:timers/promises'
import { createServer, transformWithEsbuild } from 'vite'
import { createRenderer, nextTick } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'

// 编译真实表单与选择器。网络、定位、导航和存储全部隔离，绝不使用设备账号。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  ssr: { noExternal: ['@capacitor/core', 'vue-router'] },
  plugins: [{
    name: 'offline-leave', enforce: 'pre',
    resolveId(id) {
      if (['@capacitor/core', 'vue-router', 'virtual:offline-leave'].includes(id) || id.endsWith('/src/nav')) return '\0offline-leave'
    },
    load(id) {
      if (id === '\0offline-leave') return `
        export const Capacitor = { isNativePlatform: () => true }, CapacitorHttp = {}, geo = {}, router = {}
        export const registerPlugin = name => name === 'GeoFix' ? geo : {}, useRouter = () => router, goBack = () => {}
        const data = new Map()
        export const localStorage = { getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,String(v)), removeItem:k=>data.delete(k) }`
    },
    async transform(code, id) {
      if (id.endsWith('.vue')) {
        const { descriptor } = parse(code, { filename: id })
        const script = compileScript(descriptor, { id: 'leave-test', inlineTemplate: true })
        return transformWithEsbuild(script.content, id, { loader: 'ts' })
      }
      if (id.endsWith('.ts') && code.includes('localStorage')) return `import { localStorage } from 'virtual:offline-leave';\n` + code
    }
  }],
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const { CapacitorHttp, geo, router } = await server.ssrLoadModule('virtual:offline-leave')
const { default: Form } = await server.ssrLoadModule('/src/modules/leave/LeaveApply.vue')
const { upsertAccount } = await server.ssrLoadModule('/src/store/account.ts')
const { saveCampus } = await server.ssrLoadModule('/src/store/campus.ts')
const { registerTicketProvider } = await server.ssrLoadModule('/src/core/auth/tickets.ts')
const { normalizePhone, textEvents } = await server.ssrLoadModule('/src/modules/leave/form.ts')
const { canReportLeave, isReportDone, reportPayload, statusText } = await server.ssrLoadModule('/src/modules/leave/api.ts')
const geoMath = await server.ssrLoadModule('/src/modules/leave/geoMath.ts')
await server.close()

// 内存渲染器只需保存表单属性与子节点；scrollTop 不自动吸附，便于发现主动抢滚动的代码。
class TestDocument { activeElement = null }
const node = tag => ({
  tag, props: {}, children: [], scrollTop: 0,
  getRootNode() { return new TestDocument() },
  addEventListener(k, fn) { this[k] = fn }
})
const renderer = createRenderer({
  createElement: node, createText: node, createComment: node,
  setText(el, text) { el.text = text }, setElementText(el, text) { el.text = text },
  parentNode: el => el.parent, nextSibling: el => el.parent?.children[el.parent.children.indexOf(el) + 1],
  patchProp(el, k, _, v) { el.props[k] = v },
  insert(el, parent, before) {
    el.parent = parent
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, el)
  },
  remove(el) { el.parent.children.splice(el.parent.children.indexOf(el), 1) }
})
const all = el => [el, ...el.children.flatMap(all)]
const byClass = (el, name) => all(el).filter(n => n.props.class?.split(' ').includes(name))
const teacher = { userWid:'wid', userId:'id', userName:'示例老师', extra:'keep' }
const flow = [[{ nodeWid:'test' }]]
function login(uid) {
  upsertAccount({ uid, xh:uid, cookie:'demo' })
  saveCampus({ owner:uid, ownerXh:uid })
}

const flowError = { code: '2210990000', message: '系统错误', datas: null }
const flowQueries = requests => requests.filter(r => r.path === 'obtainApproveFlow').map(r => r.body)

async function mount(t, { location = 0, failure, onFlow, onCheck, flowReply, expectPreview = true } = {}) {
  // v-model 根据根节点的 activeElement 判断是否跳过聚焦中的输入框。
  globalThis.Document = TestDocument
  t.after(() => { delete globalThis.Document })
  login('test-student')
  registerTicketProvider({ id:'leave', ready:()=>true, get:()=>({cookie:'example-only'}) })
  const requests = [], routes = [], fixes = []
  router.replace = path => routes.push(path)
  geo.get = async options => {
    fixes.push(options)
    return { lat:30, lng:110, model:'demo', systemVersion:'14', at:Date.now() }
  }
  CapacitorHttp.request = async ({ url, data }) => {
    const path = new URL(url).pathname.split('/').pop()
    const body = JSON.parse(data)
    requests.push({ path, body })
    const results = {
      checkApplyCondition: { allowLeave:0, uploadlocation:location },
      queryLeaveTypes: { leaveType:[{code:1, name:'事假'}] },
      queryLeaveTypeCfg: { reasonWordLimit:10, mustOut:0 },
      obtainApproveFlow: { approvers:[teacher], approveFlow:flow },
      checkOnceLeave: true, apply: 'saved'
    }
    assert.ok(Object.hasOwn(results, path), path)
    if (path === 'checkOnceLeave' && onCheck) await onCheck()
    if (path === 'obtainApproveFlow') {
      if (requests.some(r => r.path === 'checkOnceLeave')) onFlow?.()
      // 模拟新申请带了尚不存在的编号时，审批服务返回通用系统错误。
      const error = body.leaveId ? flowError : flowReply?.(body)
      if (error) return { status:200, headers:{}, data:error }
    }
    if (path === 'apply' && failure) return failure()
    return { status:200, headers:{}, data:{code:'0', datas:results[path]} }
  }
  const root = node('root')
  const app = renderer.createApp(Form)
  app.mount(root)
  t.after(() => app.unmount())
  await setImmediate()
  const find = name => byClass(root, name)[0]
  if (expectPreview) assert.equal(find('ap-name')?.text, teacher.userName, find('warn')?.text)
  const reason = all(root).find(n => n.tag === 'textarea')
  const submit = () => find('cta').props.onClick()
  return { root, find, reason, requests, routes, fixes, submit }
}

test('请假：手机号清理裸 86 前缀与零宽字符，输入框失焦也同步', () => {
  assert.equal(normalizePhone('8613800000000'), '13800000000')
  assert.equal(normalizePhone('＋８６ １３８-0000-0000'), '13800000000')
  assert.equal(normalizePhone('008613800000000'), '13800000000')
  assert.equal(normalizePhone('\u200e138 0000\u200f 0000'), '13800000000')
  // 超过 11 位不能被截成看似有效的号码
  assert.equal(normalizePhone('86138000000000'), '86138000000000')
  const model = { value: '' }
  textEvents(model).blur({ target: { value: ' 失焦同步 ' } })
  assert.equal(model.value, ' 失焦同步 ')
})

test('请假：粘贴无 input 回调、输入法继续编辑、离校电话与三级地址实际提交', async t => {
  const { root, find, reason, requests, routes, fixes, submit } = await mount(t, { location:'1' })
  assert.equal(reason.props.maxlength, undefined)
  reason.props.onPaste({target:reason})
  reason.value = '  一二三四五六七八九十甲乙'
  await setTimeout(0)
  assert.match(find('cnt').text, /已填 12 字/)
  reason.value += '丙 '
  reason.props.onInput({target:reason, isComposing:true})
  await nextTick()
  assert.match(find('cnt').text, /已填 13 字/)
  const toggle = all(root).find(n => n.props.type === 'checkbox')
  toggle.props['onUpdate:modelValue'](true)
  await nextTick()
  const phone = all(root).find(n => n.props.type === 'tel')
  assert.equal(phone.props.maxlength, undefined)
  phone.props.onPaste({ target:phone })
  phone.value = '+86 １３８-0000 000'
  await setTimeout(0)
  phone.value += '1'
  phone.props.onInput({ target:phone })
  find('pick').props.onClick()
  await nextTick()
  const cols = () => byClass(root, 'col')
  const options = i => byClass(cols()[i], 'opt')
  options(0).find(n => n.text === '安徽省').props.onClick()
  await nextTick()
  for (const i of [1, 2]) {
    const col = cols()[i]
    col.scrollTop = 42
    col.props.onScrollPassive({currentTarget:col})
    await nextTick()
    assert.equal(cols()[i], col)
    assert.equal(col.scrollTop, 42)
    assert.ok(options(i)[1].props.class.includes('on'))
  }
  const area = [0, 1, 2].map(i => byClass(cols()[i], 'on')[0].text).join('/')
  find('ok').props.onClick()
  await nextTick()
  find('pick').props.onClick()
  await nextTick()
  assert.equal(find('cur').text, area)
  assert.deepEqual(cols().slice(1).map(el => el.scrollTop), [36, 36])
  options(1)[0].props.onClick()
  await nextTick()
  assert.equal(cols()[2].scrollTop, 0)
  find('cancel').props.onClick()
  await nextTick()
  assert.equal(fixes.length, 0)
  assert.equal(find('cta').props.disabled, false)
  await Promise.all([submit(), submit()])
  assert.deepEqual(routes, ['/leave'])
  assert.deepEqual(fixes, [{forApply:true}])
  const [{body}] = requests.filter(r => r.path === 'apply')
  assert.equal(requests.filter(r => r.path === 'apply').length, 1)
  assert.match(body.leaveId, /^[0-9a-f]{32}$/)
  const query = {leaveType:body.leaveType, startTime:body.startTime, endTime:body.endTime, leaveId:''}
  assert.deepEqual(flowQueries(requests), [query, query])
  assert.equal(body.address, area)
  assert.equal(body.destination, area)
  assert.equal(body.urgencyMobile, '13800000001')
  assert.equal(body.leaveReason, reason.value.trim())
  assert.deepEqual(body.approvers, [teacher])
  assert.deepEqual(body.approveFlow, flow)
  assert.deepEqual([body.approverWid,body.approverId,body.approverName], ['wid','id','示例老师'])
  assert.equal(body.location.deviceId, body.deviceId)
  assert.deepEqual([body.location.latitude, body.location.longitude, body.location.model], [30,110,'demo'])
})

test('请假：审批查询遇 2210990000 只兼容一次省略编号，预览和提交前都不传随机编号', async t => {
  const { reason, submit, requests, routes } = await mount(t, {
    flowReply: body => Object.hasOwn(body, 'leaveId') ? flowError : null
  })
  reason.props.onInput({target:{value:'一个足够长的事由用于测试'}})
  await submit()
  const queries = flowQueries(requests)
  const { leaveType, startTime, endTime } = queries[0]
  const plain = { leaveType, startTime, endTime }
  const empty = { ...plain, leaveId:'' }
  assert.deepEqual(queries, [empty, plain, empty, plain])
  assert.deepEqual(routes, ['/leave'])
  assert.equal(requests.filter(r => r.path === 'apply').length, 1)
})

test('请假：两种新申请查询均失败时保留业务码，不可提交，可手动重新查询', async t => {
  let fail = true
  const { reason, submit, find, requests } = await mount(t, {
    flowReply: () => fail ? flowError : null, expectPreview:false
  })
  reason.props.onInput({target:{value:'一个足够长的事由用于测试'}})
  await nextTick()
  assert.match(byClass(find('ap-row'), 'warn')[0].text, /obtainApproveFlow.*2210990000/)
  assert.equal(find('cta').props.disabled, true)
  await submit()
  assert.equal(flowQueries(requests).length, 2)
  assert.ok(!requests.some(r => r.path === 'apply' || r.path === 'checkOnceLeave'))
  fail = false
  await find('retry-flow').props.onClick()
  await nextTick()
  assert.equal(find('ap-name').text, teacher.userName)
  assert.equal(find('cta').props.disabled, false)
  assert.equal(flowQueries(requests).length, 3)
})

test('请假：提交检查期间修改时间，不能把旧审批人用于新申请', async t => {
  let release
  const gate = new Promise(r => { release = r })
  const { root, reason, submit, requests, routes } = await mount(t, { onCheck: () => gate })
  reason.props.onInput({target:{value:'一个足够长的事由用于测试'}})
  const pending = submit()
  await setImmediate()
  assert.equal(requests.filter(r => r.path === 'checkOnceLeave').length, 1)
  // checkOnceLeave 挂起时用户改了结束时间：旧审批人不能用于新时间段的申请
  try {
    const endInput = all(root).filter(n => n.props.type === 'datetime-local')[1]
    assert.ok(endInput, '未找到结束时间输入框')
    assert.equal(typeof endInput.props['onUpdate:modelValue'], 'function', JSON.stringify(Object.keys(endInput.props)))
    endInput.props['onUpdate:modelValue']('2027-01-01T02:00')
    await nextTick()
  } finally {
    release()
  }
  await pending
  assert.ok(!requests.some(r => r.path === 'apply'))
  assert.deepEqual(routes, [])
  assert.match(byClass(root, 'warn').map(n => n.text).join(' '), /请假类型或时间已变更/)
})

test('请假：审批明确拒绝时不切换参数或提交', async t => {
  const { requests, find } = await mount(t, {
    flowReply: () => ({code:'2210070011', message:'有未结束的假期'}), expectPreview:false
  })
  assert.equal(flowQueries(requests).length, 1)
  assert.match(byClass(find('ap-row'), 'warn')[0].text, /有未结束的假期/)
  assert.equal(find('cta').props.disabled, true)
})

test('请假：关闭离校不发送隐藏字段；系统错误保留接口和业务码，不换版本重发', async t => {
  const { root, find, reason, submit, requests, routes, fixes } = await mount(t, {
    failure: () => ({status:200, headers:{}, data:{code:'9001', message:'系统错误'}})
  })
  reason.props.onInput({target:{value:'一个足够长的事由用于测试'}})
  const toggle = all(root).find(n => n.props.type === 'checkbox')
  toggle.props['onUpdate:modelValue'](true)
  await nextTick()
  const phone = all(root).find(n => n.props.type === 'tel')
  phone.props.onInput({target:{value:'138000000012'}})
  find('pick').props.onClick()
  await nextTick()
  find('ok').props.onClick()
  await nextTick()
  assert.equal(find('cta').props.disabled, true)
  toggle.props['onUpdate:modelValue'](false)
  await nextTick()
  await submit()
  assert.deepEqual([fixes, routes], [[], []])
  const posts = requests.filter(r => r.path === 'apply')
  assert.equal(posts.length, 1)
  const { address, destination, urgencyMobile, location } = posts[0].body
  assert.deepEqual([address, destination, urgencyMobile, location], ['', '', '', null])
  assert.match(find('warn').text, /系统错误.*\/apply.*9001/)
})

test('请假：证书链异常给出明确提示，不泄露原始错误或重发请求', async t => {
  const { reason, find, submit, requests } = await mount(t, {
    failure: () => { throw Error('java.security.cert.CertPathValidatorException: Trust anchor for certification path not found. private-data') }
  })
  reason.props.onInput({target:{value:'一个足够长的事由用于测试'}})
  await submit()
  assert.match(find('warn').text, /\/apply.*证书链不受信任/)
  assert.doesNotMatch(find('warn').text, /private-data/)
  assert.equal(requests.filter(r => r.path === 'apply').length, 1)
})

test('请假：定位失败或审批流获取期间切换账号，均不能发出申请', async t => {
  const { reason, submit, requests, find } = await mount(t, {location:1, onFlow:()=>login('another')})
  reason.props.onInput({target:{value:'一个足够长的事由用于测试'}})
  geo.get = async () => ({lat:0, lng:0, at:Date.now()})
  await submit()
  assert.match(find('warn').text, /坐标/)
  geo.get = async () => ({lat:31, lng:110, at:Date.now()})
  await submit()
  assert.match(find('warn').text, /账号已切换/)
  assert.ok(!requests.some(r => r.path === 'apply'))
})

test('请假：用户 CA 仅在 Android 调试资源的请假域名生效', () => {
  const config = variant => readFileSync(`android/app/src/${variant}/res/xml/network_security_config.xml`, 'utf8')
  assert.doesNotMatch(config('main'), /src="user"/)
  const debug = config('debug')
  const domains = debug.match(/<domain-config\b[\s\S]*?<\/domain-config>/g).filter(d => d.includes('src="user"'))
  assert.equal(domains.length, 1)
  assert.match(domains[0], /cleartextTrafficPermitted="false"/)
  assert.match(domains[0], /<domain includeSubdomains="false">ahpu\.campusphere\.net<\/domain>/)
})

test('请假销假资格：审批通过/正在休假中可销假，已销假/待审批/驳回/未开始不可，历史已完成限 14 天', () => {
  const now = new Date('2027-01-01T12:00:00').getTime()
  assert.equal(isReportDone(0), false)
  assert.equal(isReportDone('0'), false)
  assert.equal(isReportDone(null), false)
  assert.equal(isReportDone(1), true)
  // 审批通过(2) 且进行阶段为正在休假中(dstStatus=6)，reportStatus=0 仍应可销假
  assert.equal(canReportLeave({ status: 2, actStatus: 6, reportStatus: 0, start: '2027-01-01 08:00', end: '2027-01-03 08:00', now }), true)
  // 列表 status=6 / actStatus=6
  assert.equal(canReportLeave({ status: 6, actStatus: 6, reportStatus: null, start: '2027-01-01 08:00', end: '2027-01-03 08:00', now }), true)
  // 已销假后不再显示
  assert.equal(canReportLeave({ status: 6, actStatus: 6, reportStatus: 1, start: '2027-01-01 08:00', end: '2027-01-03 08:00', now }), false)
  // 待审批 / 驳回 / 已过期不可销假
  assert.equal(canReportLeave({ status: 1, actStatus: 5, start: '2027-01-01 08:00', end: '2027-01-03 08:00', now }), false)
  assert.equal(canReportLeave({ status: 3, actStatus: 4, start: '2027-01-01 08:00', end: '2027-01-03 08:00', now }), false)
  assert.equal(canReportLeave({ status: 2, actStatus: 100, start: '2027-01-01 08:00', end: '2027-01-03 08:00', now }), false)
  // 未到开始时间不可提前销假
  assert.equal(canReportLeave({ status: 2, actStatus: 5, start: '2027-01-05 08:00', end: '2027-01-06 08:00', now }), false)
  // 已完成/审批通过：14 天内可销假，超期不给按钮
  assert.equal(canReportLeave({ status: 4, actStatus: 8, start: '2026-12-28 08:00', end: '2026-12-30 08:00', now }), true)
  assert.equal(canReportLeave({ status: 4, actStatus: 8, start: '2026-11-01 08:00', end: '2026-11-02 08:00', now }), false)
})

test('请假状态文案：待审批优先，其余看进行阶段（详情 dstStatus / 列表 actStatus），不再把休假中显示成审批通过', () => {
  assert.equal(statusText({ status: 1, actStatus: 5 }), '待审批')
  assert.equal(statusText({ status: 2, dstStatus: 6 }), '正在休假中')
  assert.equal(statusText({ status: 2, dstStatus: 5 }), '即将休假')
  assert.equal(statusText({ status: 2, dstStatus: 7 }), '销假逾期')
  assert.equal(statusText({ status: 4, actStatus: 8 }), '已完成')
  assert.equal(statusText({ status: 3, actStatus: 4 }), '已驳回')
  assert.equal(statusText({ status: 99, actStatus: 99 }), '未知状态')
})

test('请假销假位置：WGS-84→BD-09 换算后落在学校范围，范围外给出距离且不提交', () => {
  const wgs = { lat: 31.341, lng: 118.412 }
  const bd = geoMath.wgs84ToBd09(wgs.lat, wgs.lng)
  // 安徽工程大学周边：BD-09 相对 WGS-84 有约 0.002/0.011 度的偏移
  assert.ok(bd.lat - wgs.lat > 0.0005 && bd.lat - wgs.lat < 0.01)
  assert.ok(bd.lng - wgs.lng > 0.004 && bd.lng - wgs.lng < 0.02)

  // 学校配置的销假范围坐标是百度坐标：用换算后的坐标构造范围（370 米）
  const place = { address: '安徽工程大学', longitude: bd.lng, latitude: bd.lat, radius: 370 }
  const inside = geoMath.locateInReportPlaces(wgs, [place])
  assert.equal(inside.inScope, true)
  assert.equal(inside.place.address, '安徽工程大学')
  assert.ok(Math.abs(inside.latitude - bd.lat) < 1e-6 && Math.abs(inside.longitude - bd.lng) < 1e-6)
  // 若原始定位本身已是百度坐标，直接可用
  const rawBd = geoMath.locateInReportPlaces({ lat: bd.lat, lng: bd.lng }, [place])
  assert.equal(rawBd.inScope, true)

  // 范围外：不通过，返回最近地点与距离供提示
  const farPlace = { address: '校本部', longitude: bd.lng + 0.05, latitude: bd.lat + 0.05, radius: 300 }
  const outside = geoMath.locateInReportPlaces(wgs, [farPlace])
  assert.equal(outside.inScope, false)
  assert.ok(outside.distance > 300)
  assert.equal(outside.place.address, '校本部')

  // 没有配置范围时不限制，但仍换算成 BD-09
  const noPlace = geoMath.locateInReportPlaces(wgs, [])
  assert.equal(noPlace.inScope, true)
  assert.ok(Math.abs(noPlace.latitude - bd.lat) < 1e-6)
})

test('销假请求体：对齐官方明文分支，经纬度为数字（BD-09），不触发加密桥的设备绑定校验', () => {
  const b = reportPayload({
    id: 'abc', needApproval: 0, leaveType: 1, reportLocation: '安徽省芜湖市鸠江区北京中路',
    approverWid: '', lat: 31.3468384, lng: 118.4235261, explain: ''
  })
  assert.deepEqual(b, {
    id: 'abc', needApproval: 0, leaveType: '1', reportLocation: '安徽省芜湖市鸠江区北京中路',
    approverWid: '', reportApplyExplain: '', reportAttach: [], uaIsCpadaily: false,
    latitude: 31.3468384, longitude: 118.4235261
  })
  assert.equal(typeof b.latitude, 'number')
  assert.equal(typeof b.longitude, 'number')
  const need = reportPayload({
    id: 'x', needApproval: 1, leaveType: 2, reportLocation: 'a', approverWid: '916115840',
    lat: 31.346834549008143, lng: 118.4235211828541
  })
  assert.equal(need.needApproval, 1)
  assert.equal(need.approverWid, '916115840')
  assert.equal(need.leaveType, '2')
})
