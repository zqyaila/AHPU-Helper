/**
 * 主题模块：内置主题包 + 设置页「外观」分区（模式切换 / 主题包选择 / 导入 GPT 主题）。
 * 主题引擎在内核 core/theme，这里只往里注册数据包。
 */
import { defineModule } from '@/core/module/types'
import { registerPack, setPack, themeState } from '@/core/theme/engine'
import { moduleEnabled } from '@/core/module/prefs'
import defaultPack from './packs/default.json'
import swissPack from './packs/a-swiss.json'
import mistPack from './packs/b-mist.json'
import nightPack from './packs/c-night.json'
import campusPack from './packs/d-campus.json'

/** 内置主题：青岚校园（默认）、A 瑞士日程、B 雾光桌面、C 夜航看板、D 校园画报 */
export const BUILTIN_PACKS = [defaultPack, swissPack, mistPack, nightPack, campusPack] as const

export default defineModule({
  id: 'theme',
  name: '主题',
  version: '1.0.0',
  enabled: () => moduleEnabled('theme'),
  settings: [
    {
      id: 'appearance',
      title: '外观',
      order: 10,
      component: () => import('./ThemeSection.vue')
    }
  ],
  setup() {
    for (const p of BUILTIN_PACKS) registerPack(p, { builtin: true })
    // 上次选的是已被删除/校验不通过的主题包时，回到默认包，避免停在无主题状态
    if (!setPack(themeState.packId)) setPack('default')
  }
})
