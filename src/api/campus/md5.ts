/**
 * 纯 JS 的 MD5。
 *
 * 为什么要自己写：教务接口的 sign 是 MD5，但 WebView 里没有 node:crypto，
 * 也不想为这一个函数引依赖。实现遵循 RFC 1321，对 UTF-8 字节做运算。
 *
 * 自测：`md5('abc') === '900150983cd24fb0d6963f7d28e17f72'`
 */

const S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
]

const K = new Uint32Array(64)
for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s)
}

export function md5(input: string): string {
  const bytes = utf8(input)
  const len = bytes.length
  // 补位：0x80 + 若干 0x00，末尾 8 字节放原始比特长度（小端）
  const withPad = new Uint8Array((((len + 8) >>> 6) + 1) * 64)
  withPad.set(bytes)
  withPad[len] = 0x80
  const bitLen = len * 8
  const dv = new DataView(withPad.buffer)
  dv.setUint32(withPad.length - 8, bitLen >>> 0, true)
  dv.setUint32(withPad.length - 4, Math.floor(bitLen / 0x100000000), true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476

  const M = new Uint32Array(16)
  for (let off = 0; off < withPad.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true)

    let A = a0
    let B = b0
    let C = c0
    let D = d0

    for (let i = 0; i < 64; i++) {
      let F: number
      let g: number
      if (i < 16) {
        F = (B & C) | (~B & D)
        g = i
      } else if (i < 32) {
        F = (D & B) | (~D & C)
        g = (5 * i + 1) & 15
      } else if (i < 48) {
        F = B ^ C ^ D
        g = (3 * i + 5) & 15
      } else {
        F = C ^ (B | ~D)
        g = (7 * i) & 15
      }
      const tmp = D
      D = C
      C = B
      const sum = (A + F + K[i] + M[g]) >>> 0
      B = (B + ((sum << S[i]) | (sum >>> (32 - S[i])))) >>> 0
      A = tmp
    }

    a0 = (a0 + A) >>> 0
    b0 = (b0 + B) >>> 0
    c0 = (c0 + C) >>> 0
    d0 = (d0 + D) >>> 0
  }

  const out = new Uint8Array(16)
  const odv = new DataView(out.buffer)
  odv.setUint32(0, a0, true)
  odv.setUint32(4, b0, true)
  odv.setUint32(8, c0, true)
  odv.setUint32(12, d0, true)
  return [...out].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function md5Upper(s: string): string {
  return md5(s).toUpperCase()
}
