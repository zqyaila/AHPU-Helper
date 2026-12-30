/**
 * 选课页面的纯逻辑：多轮次解析、抢课响应分类。不依赖网络与界面，便于离线测试。
 */

export interface ElectProfile {
  id: string
  name: string
}

function cleanText(s: string): string {
  return String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 从 /stdElectCourse.action 页面里解析所有选课轮次（electionProfile.id）。
 *
 * 页面可能同时列出多个轮次（例如正常选课 + 重修选课）：以前只取第一个，
 * 第二个轮次在界面上完全不显示。这里把所有带 electionProfile.id 的入口都收齐：
 *   1) <a>/<button>/<option> 的 href/value/onclick 里带 id，文字就是轮次名；
 *   2) 兜底：任何出现 electionProfile.id=数字 的位置，取它前面的文字作名称。
 */
export function parseElectProfiles(html: string): ElectProfile[] {
  const out: ElectProfile[] = []
  const seen = new Set<string>()
  const add = (id: string, rawName: string) => {
    const pid = String(id || '').trim()
    if (!/^\d+$/.test(pid) || seen.has(pid)) return
    seen.add(pid)
    const name = cleanText(rawName) || `选课轮次 ${out.length + 1}`
    out.push({ id: pid, name })
  }
  const tagRe = /<(a|button|option)\b([^>]*)>([\s\S]*?)<\/\1>/gi
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(html))) {
    const attrs = m[2] || ''
    const idm = /electionProfile\.id=(\d+)/i.exec(attrs)
    if (!idm) continue
    add(idm[1], m[3] || '')
  }
  if (out.length) return out
  // 页面把地址写在脚本/onclick 里或文字不在标签内时，按出现位置就近取前面的文字
  const re = /electionProfile\.id=(\d+)/gi
  while ((m = re.exec(html))) {
    const before = html.slice(Math.max(0, m.index - 400), m.index)
    const parts = cleanText(before)
      .split(/(?=选课轮次|进入选课|选课名称|轮次)/)
      .map((s) => s.trim())
      .filter(Boolean)
    const name = (parts.pop() || '').slice(-40)
    add(m[1], name)
  }
  return out
}

export type ElectVerdict = 'success' | 'retry' | 'fatal' | 'unknown'

const SUCCESS_RE = /成功|已选中|选上/
const FATAL_RE =
  /冲突|学分|重复|不允许|不可选|不能选|无权限|不符合|限选|已停|不存在|已过|已结束|未认定|非本专业|非本年级|不在选课|未选中|没有选中|未开放选课/
const RETRY_RE = /不开放|未开放|未开始|尚未|已满|人数|名额|繁忙|稍后|重试|超时|网络|请求失败|服务异常|系统错误/

/** 抢课响应分类：成功 / 可继续重试（未开放、已满等）/ 明确失败（不该再刷）/ 未知 */
export function classifyElectMessage(message: string): ElectVerdict {
  const text = String(message || '').trim()
  if (!text) return 'unknown'
  if (SUCCESS_RE.test(text)) return 'success'
  if (FATAL_RE.test(text)) return 'fatal'
  if (RETRY_RE.test(text)) return 'retry'
  return 'unknown'
}
