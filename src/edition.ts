/**
 * 构建版本标识：
 *  - standard：正常版 / dev 版（包名 cn.ahpu.erke）
 *  - release：AHPU-Helper 精简版（包名后缀 .release），构建时传 VITE_EDITION=release
 */
export const IS_RELEASE_EDITION = String(import.meta.env.VITE_EDITION || 'standard') === 'release'
export const EDITION_NAME = IS_RELEASE_EDITION ? 'release' : 'standard'
