/**
 * 金智 eams 的签名：sign = UPPER(MD5(secret + "|" + Σ(sorted 值 + "|") + ts + "|" + rnd))
 *
 * 文档 3.2 给了三组实测向量，实现时逐字对过：
 *   get-semester       657FF398AFEA643E8EF38F631579BC2C
 *   get-course-tables  10EB0E7244D18BE15A5CFABA0C0342B6
 *   jasig/cas/login    F3E708801BF5475F9EAFF1A128B8356A
 */
import { md5Upper } from './md5'

/** 登录前用固定密钥，登录后用服务端下发的 secret */
export const LOGIN_SECRET = 'supwisdom_eams_app_secret'

export interface SignedForm {
  /** 表单体（按 key 字典序，以 & 开头，和抓包一致） */
  body: string
  sign: string
  timestamp: number
  random: number
}

export function sign(secret: string, params: Record<string, string | number>, ts: number, rnd: number): string {
  let s = secret + '|'
  for (const k of Object.keys(params).sort()) s += params[k] + '|'
  return md5Upper(s + ts + '|' + rnd)
}

/** 生成带 sign/timestamp/random 的表单体 */
export function signedForm(secret: string, params: Record<string, string | number>): SignedForm {
  const ts = Date.now()
  const rnd = Math.floor(Math.random() * 1e5)
  const sg = sign(secret, params, ts, rnd)

  const all: Record<string, string> = {}
  for (const [k, v] of Object.entries(params)) all[k] = String(v)
  all.sign = sg
  all.timestamp = String(ts)
  all.random = String(rnd)

  const body =
    '&' +
    Object.keys(all)
      .sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(all[k])}`)
      .join('&')

  return { body, sign: sg, timestamp: ts, random: rnd }
}
