import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

// 选课纯逻辑测试：多轮次解析、抢课提示分类、目标匹配，不访问网络或界面。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const { parseElectProfiles, classifyGrabMessage, findSelectedMatch, parseLocalTimeMs } = await server.ssrLoadModule('/src/modules/jw/elect.ts')
await server.close()

test('选课：页面有两个轮次时都解析出来，标题取 h2、开放时间取选课开放时间', () => {
  const round = (id, title, open) => `
    <div class="elect-profile">
      <h2>${title}</h2>
      <p>选课轮次 1 开放于 2026-12-30 08:00</p>
      <p>选课开放时间: ${open}</p>
      <p>退课开放时间: 2026-12-30 13:00 - 2026-12-31 07:00</p>
      <p>选课限制：选课限制校区规则 , 不开放重修 , 抢选（限制授课对象） , 选课时间冲突检查</p>
      <a class="btn" href="/ahpu/stdElectCourse!defaultPage.action?electionProfile.id=${id}">进入选课</a>
    </div>`
  const html = round('3144', '2026-2027学年2学期 学生选课（第1轮次）-交叉平台、跨学期课程', '2026-12-30 13:00 - 2026-12-31 07:00') +
    round('3146', '2026-2027学年2学期 学生选课（第1轮次）-培养方案规定课程', '2026-12-30 13:00 - 2026-12-31 07:00')
  const profiles = parseElectProfiles(html)
  assert.deepEqual(profiles.map((p) => p.id), ['3144', '3146'])
  assert.equal(profiles[0].name, '2026-2027学年2学期 学生选课（第1轮次）-交叉平台、跨学期课程')
  assert.equal(profiles[1].name, '2026-2027学年2学期 学生选课（第1轮次）-培养方案规定课程')
  assert.deepEqual([profiles[0].beginText, profiles[0].endText], ['2026-12-30 13:00', '2026-12-31 07:00'])
  // 同一轮次出现多次只保留一个
  assert.equal(parseElectProfiles(html + html).length, 2)
})

test('选课：轮次块末尾有「注意事项」小标题时，轮次名仍取课程标题而不是注意事项', () => {
  const block = (id, title) => `
    <div class="elect-item">
      <h2>${title}</h2>
      <p>选课轮次 1 开放于 2026-12-30 08:00</p>
      <p>选课开放时间: 2026-12-30 13:00 - 2026-12-31 07:00</p>
      <p>选课限制：选课限制校区规则 , 不开放重修（不要和只开放重修一起使用） , 抢选（限制授课对象） , 选课时间冲突检查</p>
      <h3>注意事项</h3>
      <p>选课过程中如有疑问，请咨询所在学院教学办公室。</p>
      <a href="stdElectCourse!defaultPage.action?electionProfile.id=${id}">进入选课</a>
    </div>`
  const html = block('3144', '2026-2027学年2学期 学生选课（第1轮次）-交叉平台、跨学期课程') +
    block('3146', '2026-2027学年2学期 学生选课（第1轮次）-培养方案规定课程')
  const ps = parseElectProfiles(html)
  assert.deepEqual(ps.map((p) => p.id), ['3144', '3146'])
  assert.equal(ps[0].name, '2026-2027学年2学期 学生选课（第1轮次）-交叉平台、跨学期课程')
  assert.equal(ps[1].name, '2026-2027学年2学期 学生选课（第1轮次）-培养方案规定课程')
  assert.deepEqual([ps[1].beginText, ps[1].endText], ['2026-12-30 13:00', '2026-12-31 07:00'])
})

test('选课：第二轮次入口写在按钮/选项/脚本里也能识别，不因找到第一个就停止', () => {
  const html = `
    <h2>第一轮</h2>
    <a href="stdElectCourse!defaultPage.action?electionProfile.id=3144">轮次一</a>
    <button onclick="go('stdElectCourse!defaultPage.action?electionProfile.id=4001')">毕业补选</button>
    <select><option value="electionProfile.id=4100">体育专项选课</option></select>`
  const ids = parseElectProfiles(html).map((p) => p.id)
  assert.deepEqual(ids, ['3144', '4001', '4100'])
  assert.deepEqual(parseElectProfiles('<p>当前没有开放的选课轮次</p>'), [])
})

test('抢课：提示分类覆盖成功/已选/未开放/已满/规则/限流/登录失效', () => {
  assert.equal(classifyGrabMessage('操作 失败:当前选课不开放'), 'not_open')
  assert.equal(classifyGrabMessage('操作 失败:教学班人数已满'), 'full')
  assert.equal(classifyGrabMessage('选课成功'), 'success')
  assert.equal(classifyGrabMessage('操作 失败:与已选课程时间冲突'), 'rule_blocked')
  assert.equal(classifyGrabMessage('操作 失败:只开放给2024级学生'), 'rule_blocked')
  assert.equal(classifyGrabMessage('请不要过快点击'), 'ratelimit')
  assert.equal(classifyGrabMessage('操作 失败:已经选过该教学班'), 'already')
  assert.equal(classifyGrabMessage('教务会话已过期，请重新登录'), 'auth')
  assert.equal(classifyGrabMessage(''), 'state_invalid')
  assert.equal(classifyGrabMessage('操作 失败:请联系管理员'), 'retry')
})

test('抢课：已选列表匹配目标班，同课程其他班单列', () => {
  const target = { id: 531441, no: '13311012.B1', name: '乒乓球', teacher: '许明思', code: '13311012' }
  assert.deepEqual(findSelectedMatch([target], { ids: new Set([531441]), nos: new Set(), codes: new Set() }), { kind: 'target', target })
  assert.equal(findSelectedMatch([target], { ids: new Set(), nos: new Set(['13311012.B1']), codes: new Set() })?.kind, 'target')
  const other = findSelectedMatch([target], { ids: new Set([999]), nos: new Set(['13311012.B2']), codes: new Set(['13311012']) })
  assert.equal(other?.kind, 'other')
})

test('抢课：轮次开放时间文本能解析成本地时间', () => {
  const ms = parseLocalTimeMs('2026-12-30 13:00')
  assert.equal(ms, new Date(2026, 11, 30, 13, 0, 0).getTime())
  assert.equal(parseLocalTimeMs(''), 0)
})
