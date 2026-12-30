import type { Ref } from 'vue'

/**
 * 文本输入框的原生事件绑定（替代 v-model）。
 *
 * 部分 Android WebView 在输入法组合态里粘贴后不会再发 compositionend，
 * v-model 会一直忽略后续 input，表现为「要多打一个字再删掉才更新」。
 * 这里每个事件都直接读取控件的完整 value，不拼接 event.data，也不碰输入选区；
 * paste 先于浏览器插入文本，延后一个任务再读，兼容只发 paste 的输入法。
 */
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
