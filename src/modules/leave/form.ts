import type { Ref } from 'vue'

/** 保留浏览器原生粘贴、光标和输入法行为，不依赖 v-model 的 composing 标志。 */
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
      // paste 先于浏览器插入文本。少数 WebView 不再派发 input，下个任务读最终值，不能重复插入。
      const field = event.target as HTMLTextAreaElement | HTMLInputElement
      setTimeout(() => { model.value = field.value }, 0)
    }
  }
}

export function reasonLength(text: string) {
  return Array.from(text.trim()).length
}

/** 先清理通讯录格式，再校验；绝不将超长号码截成另一个看似有效的号码。 */
export function normalizePhone(text: string) {
  return text.normalize('NFKC')
    .replace(/[\s\u200B\u200E\u200F\uFEFF()‐‑–—-]/g, '')
    .replace(/^(?:\+86|0086|86(?=\d{11}$))/, '')
}
