/**
 * 选课页面的纯逻辑：多轮次解析、抢课提示分类、目标匹配。不依赖网络与界面，便于离线测试。
 */

export interface ElectProfile {
  id: string
  name: string
  /** 选课开放时间（YYYY-MM-DD HH:mm），页面没写时为空 */
  beginText: string
  endText: string
}

function decodeEntities(s: string): string {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)))
}

function stripHtml(s: string): string {
  return decodeEntities(
    String(s || '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 从 /stdElectCourse.action 页面解析所有选课轮次（electionProfile.id）。
 *
 * 页面每个轮次是一块：标题（h2）+ 轮次说明 + 选课开放时间 + 进入选课链接
 * （stdElectCourse!defaultPage.action?electionProfile.id=NNNN）。
 * 以前只取第一个 id，所以第二个轮次（如「培养方案规定课程」）完全不显示。
 * 这里按链接出现顺序全部收齐；名称取它前面最近一个 h2，时间取最近的「选课开放时间」。
 * 兼容：链接/按钮/选项的 href/value/onclick，或直接写在脚本里。
 */
export function parseElectProfiles(html: string): ElectProfile[] {
  const s = String(html || '')
  const out: ElectProfile[] = []
  const seen = new Set<string>()
  const linkRe = /stdElectCourse!defaultPage\.action\?electionProfile\.id=(\d+)/gi
  const anyRe = /electionProfile\.id=(\d+)/gi

  const contextOf = (index: number) => {
    const seg = s.slice(Math.max(0, index - 6000), index)
    const heads = seg.match(/<h[1-4]\b[^>]*>[\s\S]*?<\/h[1-4]>/gi) || []
    let name = heads.length ? stripHtml(heads[heads.length - 1]) : ''
    if (!name) {
      // 没有标题标签时，从前面文字里找「XXXX-XXXX学年…选课…」这类标题
      const plain = stripHtml(seg)
      const tm = /(?:20\d{2}\s*[-–—]\s*20\d{2}\s*学年[^。；]{2,60}选课[^。；]{0,60})/.exec(plain)
      name = tm ? tm[0].trim().slice(0, 80) : ''
    }
    const times = seg.match(/选课开放时间\s*[:：]?\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s*[-–—~至]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)/g) || []
    let beginText = ''
    let endText = ''
    if (times.length) {
      const m = /(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})(?::\d{2})?\s*[-–—~至]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/.exec(times[times.length - 1])
      if (m) {
        beginText = m[1].replace(/\s+/, ' ')
        endText = m[2].replace(/\s+/, ' ')
      }
    }
    return { name, beginText, endText }
  }

  const add = (id: string, index: number, explicitName = '') => {
    const pid = String(id || '').trim()
    if (!/^\d+$/.test(pid) || seen.has(pid)) return
    seen.add(pid)
    const ctx = contextOf(index)
    const name = explicitName || ctx.name || `选课轮次 ${out.length + 1}`
    out.push({ id: pid, name, beginText: ctx.beginText, endText: ctx.endText })
  }

  // 1) 优先按标准入口链接（与页面实际结构一致）
  let m: RegExpExecArray | null
  while ((m = linkRe.exec(s))) add(m[1], m.index)

  // 2) 其余任何 electionProfile.id=数字（别的写法）也收齐，避免漏轮次
  while ((m = anyRe.exec(s))) {
    if (seen.has(m[1])) continue
    const ctx = contextOf(m.index)
    let explicit = ctx.name
    if (!explicit) {
      const before = stripHtml(s.slice(Math.max(0, m.index - 400), m.index))
      explicit = before.split(/进入选课|进入|查看|选择/).pop()?.trim().slice(-40) || ''
    }
    add(m[1], m.index, explicit)
  }
  return out
}

export type GrabKind =
  | 'success'
  | 'already'
  | 'not_open'
  | 'full'
  | 'rule_blocked'
  | 'ratelimit'
  | 'auth'
  | 'state_invalid'
  | 'retry'
  | 'unknown'

/** 把教务 batchOperator 的提示文本（或异常消息）分类，供抢课循环决定继续/暂停/停止 */
export function classifyGrabMessage(message: string): GrabKind {
  const raw = String(message || '').trim()
  const compact = raw.replace(/\s+/g, '')
  if (!compact) return 'state_invalid'
  if (/过快|点击太频繁|操作频繁|请求过于频繁|访问过于频繁|HTTP429|HTTP503|服务器繁忙/i.test(compact)) return 'ratelimit'
  if (/统一身份认证|登录状态已失效|登录已失效|会话已失效|会话已过期|重新登录|HTTP401|HTTP403|教务没有权限/.test(compact)) return 'auth'
  if (/已经选过|已选过|重复选课|重复选择/.test(compact)) return 'already'
  if ((compact.includes('成功') && !compact.includes('失败')) || /elected\s*:\s*true/.test(raw)) return 'success'
  if (/当前选课不开放|当前未开放|不在选课时间|选课尚未开始|选课未开始/.test(compact)) return 'not_open'
  if (/人数已满|名额已满|已满|已达.{0,4}上限|达到.{0,4}人数上限|超过.{0,4}人数上限/.test(compact) && !/学分/.test(compact)) return 'full'
  if (/时间冲突|课程冲突|与.{0,20}冲突|只开放给|授课对象|不符合选课|限选|学分.{0,8}上限|超过.{0,8}学分|先修课程|教材限制|不开放重修|只允许.{0,6}年级/.test(compact)) {
    return 'rule_blocked'
  }
  if (/返回了空内容|未初始化|notReady|session/i.test(compact)) return 'state_invalid'
  if (/失败|错误|异常|稍后|重试/.test(compact)) return 'retry'
  return 'unknown'
}

export interface GrabTarget {
  id: number
  no: string
  name: string
  teacher: string
  code: string
  groupId?: string
}

export interface GrabSelection {
  ids: Set<number>
  nos: Set<string>
  codes: Set<string>
}

export type SelectedMatch =
  | { kind: 'target'; target: GrabTarget }
  | { kind: 'other'; target: GrabTarget; rowNo: string; rowTeacher: string }

/** 在已选课程里找目标教学班（按 id/课程序号），找不到但同课程代码已选则返回 other */
export function findSelectedMatch(targets: GrabTarget[], sel: GrabSelection): SelectedMatch | null {
  for (const t of targets) {
    if (sel.ids.has(Number(t.id)) || (t.no && sel.nos.has(t.no))) return { kind: 'target', target: t }
  }
  for (const t of targets) {
    if (t.code && sel.codes.has(t.code)) return { kind: 'other', target: t, rowNo: t.no, rowTeacher: t.teacher }
  }
  return null
}

/** 解析页面上的时间文本（YYYY-MM-DD HH:mm[:ss] 或 datetime-local）为毫秒时间戳 */
export function parseLocalTimeMs(text: string): number {
  const m = /(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(text || ''))
  if (!m) return 0
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0))
  const t = d.getTime()
  return Number.isFinite(t) ? t : 0
}
