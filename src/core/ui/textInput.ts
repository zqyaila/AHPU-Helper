import { onBeforeUnmount, ref, type Ref } from 'vue'

/**
 * 文本输入框的原生事件绑定（替代 v-model）。
 *
 * 部分 Android WebView 在输入法组合态里粘贴后不会再发 compositionend，
 * v-model 会一直忽略后续 input，表现为「要多打一个字再删掉才更新」。
 * 这里每个事件都直接读取控件的完整 value，不拼接 event.data，也不碰输入选区；
 * paste 先于浏览器插入文本，延后一个任务再读，兼容只发 paste 的输入法。
 */
/** 输入框绑定：原生事件 + 聚焦期间 120ms 轮询兜底（个别输入法不派发 input / compositionend） */
export function useTextInput(model: Ref<string>, initial?: () => string) {
  const el = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
  let poll: number | undefined
  function startPoll() {
    stopPoll()
    poll = window.setInterval(() => {
      const node = el.value
      if (node && node.value !== model.value) model.value = node.value
    }, 120)
  }
  function stopPoll() {
    if (poll) {
      clearInterval(poll)
      poll = undefined
    }
  }
  function reset(v = '') {
    model.value = v
    if (el.value) el.value.value = v
  }
  if (initial) model.value = initial()
  onBeforeUnmount(stopPoll)
  return { el, events: textEvents(model), startPoll, stopPoll, reset }
}

export function textEvents(model: Ref<string>) {
  function sync(event: Event) {
    const field = event.target as HTMLTextAreaElement | HTMLInputElement
    model.value = field.value
  }
  return {
    input: sync,
    compositionend: sync,
    change: sync,
    blur: sync,
    paste(event: Event) {
      const field = event.target as HTMLTextAreaElement | HTMLInputElement
      setTimeout(() => {
        model.value = field.value
      }, 0)
    }
  }
}
