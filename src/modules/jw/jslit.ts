/**
 * 极小的 JS 字面量解析器。
 *
 * 新教务（xjwxt）把数据直接写在页面里：`var lessonJSONs = [{id:1,no:'...',...}]`、
 * `window.lessonId2Counts = {'524657':{sc:86,lc:87}}`、评教 `new Questions(eval('[...]'))`。
 * 这些不是 JSON：键没有引号、字符串用单引号、带尾逗号/undefined。这里按 JS 字面量语法
 * 解析出普通对象（不执行任何脚本）。
 */

export function parseJsLiteral(text: string, start = 0): any {
  let i = start
  const n = text.length

  function skipWs() {
    while (i < n) {
      const c = text[i]
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\ufeff') {
        i++
        continue
      }
      if (c === '/' && text[i + 1] === '/') {
        while (i < n && text[i] !== '\n') i++
        continue
      }
      if (c === '/' && text[i + 1] === '*') {
        const e = text.indexOf('*/', i + 2)
        i = e < 0 ? n : e + 2
        continue
      }
      break
    }
  }

  function parseString(quote: string): string {
    let out = ''
    i++ // 跳过引号
    while (i < n) {
      const c = text[i]
      if (c === '\\') {
        const nx = text[i + 1]
        i += 2
        if (nx === 'n') out += '\n'
        else if (nx === 't') out += '\t'
        else if (nx === 'r') out += '\r'
        else if (nx === 'b') out += '\b'
        else if (nx === 'f') out += '\f'
        else if (nx === 'u') {
          out += String.fromCharCode(parseInt(text.slice(i, i + 4), 16) || 0)
          i += 4
        } else if (nx === 'x') {
          out += String.fromCharCode(parseInt(text.slice(i, i + 2), 16) || 0)
          i += 2
        } else if (nx === undefined) {
          break
        } else out += nx
        continue
      }
      if (c === quote) {
        i++
        return out
      }
      out += c
      i++
    }
    return out
  }

  function parseValue(): any {
    skipWs()
    if (i >= n) throw new Error('JS 字面量提前结束')
    const c = text[i]
    if (c === '"' || c === "'") return parseString(c)

    if (c === '[') {
      i++
      const arr: any[] = []
      // eslint-disable-next-line no-constant-condition
      while (true) {
        skipWs()
        if (i >= n) throw new Error('数组未闭合')
        if (text[i] === ']') {
          i++
          return arr
        }
        if (text[i] === ',') {
          i++
          continue
        }
        arr.push(parseValue())
        skipWs()
        if (text[i] === ',') i++
      }
    }

    if (c === '{') {
      i++
      const obj: Record<string, any> = {}
      // eslint-disable-next-line no-constant-condition
      while (true) {
        skipWs()
        if (i >= n) throw new Error('对象未闭合')
        if (text[i] === '}') {
          i++
          return obj
        }
        if (text[i] === ',') {
          i++
          continue
        }
        let key: string
        if (text[i] === '"' || text[i] === "'") key = parseString(text[i])
        else {
          const m = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))
          if (!m) throw new Error(`对象键无法解析 @${i}: ${text.slice(i, i + 24)}`)
          key = m[0]
          i += key.length
        }
        skipWs()
        if (text[i] === ':') i++
        obj[key] = parseValue()
        skipWs()
        if (text[i] === ',') i++
      }
    }

    const m = /^(?:true|false|null|undefined|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|NaN)/.exec(text.slice(i))
    if (!m) throw new Error(`值无法解析 @${i}: ${text.slice(i, i + 32)}`)
    i += m[0].length
    const t = m[0]
    if (t === 'true') return true
    if (t === 'false') return false
    if (t === 'null' || t === 'undefined' || t === 'NaN') return null
    return Number(t)
  }

  return parseValue()
}

/** 在文本里找到 marker 后，从它后面第一个 `[` 或 `{` 开始解析一个字面量 */
export function parseAfter(text: string, marker: string): any {
  const at = text.indexOf(marker)
  if (at < 0) throw new Error(`页面里没有 ${marker}`)
  let i = at + marker.length
  while (i < text.length && !'[{'.includes(text[i])) i++
  if (i >= text.length) throw new Error(`${marker} 后没有找到数据`)
  return parseJsLiteral(text, i)
}
