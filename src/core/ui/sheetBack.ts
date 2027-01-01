/**
 * 底部弹层的物理返回键注册表：后打开的弹层在栈顶，返回键先交给最上层可关闭弹层处理；
 * 弹层关闭/卸载时自动出栈，不会重复消费返回事件，也不会影响没有弹层时的导航返回。
 */
type SheetCloser = () => void

const stack: Array<{ id: number; close: SheetCloser }> = []
let seq = 0

/** 注册一个已打开弹层的返回处理，返回注销函数 */
export function pushSheetBack(close: SheetCloser): () => void {
  const id = ++seq
  stack.push({ id, close })
  return () => {
    const i = stack.findIndex((x) => x.id === id)
    if (i >= 0) stack.splice(i, 1)
  }
}

/** 交给最上层弹层处理并返回 true；栈为空返回 false（由调用方继续原有返回逻辑） */
export function handleTopSheetBack(): boolean {
  const top = stack[stack.length - 1]
  if (!top) return false
  try {
    top.close()
  } catch {
    /* 单个弹层异常不影响返回键消费 */
  }
  return true
}

export function hasOpenSheet(): boolean {
  return stack.length > 0
}
