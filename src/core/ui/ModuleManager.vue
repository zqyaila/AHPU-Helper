<script setup lang="ts">
/**
 * 模块管理（内核自有）：勾选底栏栏目与功能模块。
 *
 * 保存到设备级偏好（core/module/prefs），随后重载界面让模块 loader 与路由
 * 按新配置重建——比运行时动态卸载路由简单可靠，也不会动登录态与本地数据。
 */
import { computed, ref } from 'vue'
import { moduleEnabled, setModuleEnabled, tabHidden, setTabHidden } from '@/core/module/prefs'
import { runtime } from '@/core/module/registry'

const MODULES = [
  { id: 'jw', name: '教务', desc: '教务系统栏目（课表/考试/成绩/计划/选课/评教/请假）与首页课表的周数据来源' },
  { id: 'leave', name: '请假', desc: '请假列表、申请、销假（入口在教务系统内）' },
  { id: 'theme', name: '主题', desc: '外观设置、主题包与「主题导入」' }
]

const TABS = [
  { key: 'index', label: '首页', desc: '首页课表 / 考试卡片与我的二课日程', locked: false },
  { key: 'home', label: '二课', desc: '活动列表、详情与报名', locked: false },
  { key: 'edu', label: '教务', desc: '教务系统栏目（随教务模块开关）', locked: false },
  { key: 'mine', label: '我的', desc: '个人中心（固定保留，设置入口）', locked: true }
]

const msg = ref('')
let timer: number | undefined

function reload(next: string) {
  msg.value = next
  if (timer) clearTimeout(timer)
  timer = window.setTimeout(() => location.reload(), 450)
}

function tabChecked(key: string): boolean {
  if (key === 'mine') return true
  if (key === 'edu') return moduleEnabled('jw') && !tabHidden('edu')
  return !tabHidden(key)
}

function tabLocked(key: string): boolean {
  return key === 'mine' || (key === 'edu' && !moduleEnabled('jw'))
}

function onTab(t: (typeof TABS)[number], checked: boolean) {
  setTabHidden(t.key, !checked)
  reload(`已${checked ? '显示' : '隐藏'}底栏「${t.label}」，重启界面生效…`)
}

function onModule(m: (typeof MODULES)[number], checked: boolean) {
  setModuleEnabled(m.id, checked)
  reload(`已${checked ? '开启' : '关闭'}「${m.name}」模块，重启界面生效…`)
}

const failed = computed(() => runtime.failed)
</script>

<template>
  <section class="card sec mm">
    <div class="sec-hd">
      <h2>模块管理</h2>
    </div>
    <p class="sec-desc">
      取消勾选即可关闭对应模块或底栏栏目，重启界面生效；登录态、收藏、设置等本地数据不受影响。
    </p>

    <div class="grp-t">底栏栏目</div>
    <label v-for="t in TABS" :key="t.key" class="mm-row" :class="{ dis: tabLocked(t.key) }">
      <input
        type="checkbox"
        :checked="tabChecked(t.key)"
        :disabled="tabLocked(t.key)"
        @change="onTab(t, ($event.target as HTMLInputElement).checked)"
      />
      <span class="mm-txt">
        <b>{{ t.label }}</b>
        <small>{{ t.key === 'edu' && !moduleEnabled('jw') ? '教务模块已关闭' : t.desc }}</small>
      </span>
    </label>

    <div class="grp-t">功能模块</div>
    <label v-for="m in MODULES" :key="m.id" class="mm-row">
      <input
        type="checkbox"
        :checked="moduleEnabled(m.id)"
        @change="onModule(m, ($event.target as HTMLInputElement).checked)"
      />
      <span class="mm-txt">
        <b>{{ m.name }}</b>
        <small>{{ m.desc }}</small>
      </span>
    </label>

    <p v-if="failed.length" class="mm-fail">
      加载失败：{{ failed.map((f) => `${f.id}（${f.message}）`).join('；') }}
    </p>
    <p v-if="msg" class="mm-msg">{{ msg }}</p>
  </section>
</template>

<style scoped>
.sec {
  padding: 16px;
  margin-bottom: 12px;
}
.sec-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sec-hd h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}
.sec-desc {
  margin: 4px 0 8px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--md-on-surface-3);
}
.grp-t {
  margin: 12px 0 2px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.4px;
  color: var(--md-on-surface-3);
}
.mm-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--md-outline);
  cursor: pointer;
}
.mm-row:last-of-type {
  border-bottom: none;
}
.mm-row.dis {
  opacity: 0.55;
  cursor: default;
}
.mm-row input[type='checkbox'] {
  flex: none;
  width: 18px;
  height: 18px;
  margin: 1px 0 0;
  accent-color: var(--md-primary);
}
.mm-txt {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mm-txt b {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--md-on-surface);
}
.mm-txt small {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--md-on-surface-2);
}
.mm-fail {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 11.5px;
  line-height: 1.6;
}
.mm-msg {
  margin: 10px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-primary);
}
</style>
