export { textEvents } from '@/core/ui/textInput'

export function reasonLength(text: string) {
  return Array.from(text.trim()).length
}

/** 先清理通讯录格式，再校验；绝不将超长号码截成另一个看似有效的号码。 */
export function normalizePhone(text: string) {
  return text.normalize('NFKC')
    .replace(/[\s\u200B\u200E\u200F\uFEFF()‐‑–—-]/g, '')
    .replace(/^(?:\+86|0086|86(?=\d{11}$))/, '')
}
