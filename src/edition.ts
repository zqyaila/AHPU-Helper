/**
 * 构建版本标识（VITE_EDITION）：
 *  - dev：调试 / 多用户 dev 包（包名 cn.ahpu.erke），更新只读 latest-dev.json
 *  - standard：正常正式包（包名 cn.ahpu.erke），更新只读 latest.json
 *  - release：AHPU-Helper 精简版（包名后缀 .release），更新只读 latest-release.json
 */
export type EditionName = 'dev' | 'standard' | 'release'
const raw = String(import.meta.env.VITE_EDITION || 'standard')
export const EDITION: EditionName = raw === 'dev' || raw === 'release' ? raw : 'standard'
export const IS_DEV_EDITION = EDITION === 'dev'
export const IS_RELEASE_EDITION = EDITION === 'release'
export const EDITION_NAME = EDITION
/** 各版本独立更新清单，互不串包 */
export const UPDATE_MANIFEST = IS_DEV_EDITION
  ? 'latest-dev.json'
  : IS_RELEASE_EDITION
    ? 'latest-release.json'
    : 'latest.json'
