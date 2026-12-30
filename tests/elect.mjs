import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

// 选课纯逻辑测试：多轮次解析与抢课提示分类，不访问网络或界面。
const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd().replaceAll('\\', '/') + '/src' } },
  optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null }
})
const { parseElectProfiles, classifyElectMessage } = await server.ssrLoadModule('/src/modules/jw/elect.ts')
await server.close()

test('选课：页面有两个轮次时都能解析出来，不再只取第一个', () => {
  const html = `
    <div class="elect-list">
      <div class="item"><a href="stdElectCourse!defaultPage.action?electionProfile.id=3144">2026-2027-2 正常选课</a></div>
      <div class="item"><a href="/ahpu/stdElectCourse!defaultPage.action?electionProfile.id=3210&amp;from=list">2026-2027-2 重修选课</a></div>
    </div>`
  assert.deepEqual(parseElectProfiles(html), [
    { id: '3144', name: '2026-2027-2 正常选课' },
    { id: '3210', name: '2026-2027-2 重修选课' }
  ])
  // 同一轮次出现多次只保留一个
  assert.equal(parseElectProfiles(html + html).length, 2)
})

test('选课：轮次入口写在按钮/选项或脚本里时也能识别', () => {
  assert.deepEqual(
    parseElectProfiles(`<button onclick="go('stdElectCourse!defaultPage.action?electionProfile.id=4001')">毕业补选</button>`),
    [{ id: '4001', name: '毕业补选' }]
  )
  assert.deepEqual(
    parseElectProfiles('<select><option value="electionProfile.id=4100">体育专项选课</option></select>'),
    [{ id: '4100', name: '体育专项选课' }]
  )
  // 没有任何轮次入口时返回空数组（页面显示“当前没有开放的选课轮次”）
  assert.deepEqual(parseElectProfiles('<p>当前没有开放的选课轮次</p>'), [])
})

test('抢课：提示分类区分成功、可重试与明确失败', () => {
  // 抓包里的真实提示：选课未开放，应继续等开放后重试
  assert.equal(classifyElectMessage('操作 失败:当前选课不开放'), 'retry')
  assert.equal(classifyElectMessage('操作 失败:教学班人数已满'), 'retry')
  assert.equal(classifyElectMessage('操作 失败:系统繁忙，请稍后再试'), 'retry')
  assert.equal(classifyElectMessage('选课成功'), 'success')
  assert.equal(classifyElectMessage('操作 失败:与已选课程时间冲突'), 'fatal')
  assert.equal(classifyElectMessage('操作 失败:超过学分上限'), 'fatal')
  assert.equal(classifyElectMessage('操作 失败:该课程已结束选课'), 'fatal')
  assert.equal(classifyElectMessage('一些没见过的提示'), 'unknown')
})
