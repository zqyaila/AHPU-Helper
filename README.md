# AHPU-Helper · 徽程小助手 Release 框架代码

这是「徽程小助手」重构版（release 精简变体）的框架代码与安装包，基于 Codex 重构后的 v4.0.7 源码合并最新改动。
包名：`cn.ahpu.erke.release`，与正式版 `cn.ahpu.erke` 可同时安装。

## 本版本移除的功能

- 开抢自动报名（含开关、后台闹钟排程、保活引导弹窗）
- 宿舍定位 / 应急销假
- 设置中的「后台保活」「数据刷新」与「使用帮助」

## 已包含的功能

- 今日安排 / 周课表；今日安排里的跨日二课折叠到「查看更多」
- 二课活动列表（可报名 / 全部活动 / 我的收藏 / 即将报名），支持上滑刷新
- 活动筛选、搜索、日历、扫码签到、问题反馈
- 教务系统（课表、考试、成绩、计划完成情况、选课、评教）
- 请假（不含宿舍定位应急销假）
- 主题系统、模块管理
- 应用内下载更新（Cloudflare R2）：dev / 正常 / release 三个版本各读各的更新清单（latest-dev.json / latest.json / latest-release.json），互不串包
- 考试页「时间 · 地点 · 座位 N 号」分隔展示

## 安装包

- `erke-v4.1.1-release.apk`（本仓库根目录，release 后缀精简版，versionCode 134）

## 目录说明

- `src/core/`：内核（模块注册、换票、主题引擎、日历、通用弹窗等）
- `src/features/`：日程模型、活动列表等特性模块
- `src/modules/`：业务模块（教务 jw / 请假 leave / 主题 theme）
- `src/views/`、`src/components/`：页面与通用组件
- `src/api/`、`src/store/`：请求封装与本地状态
- `android/`：Capacitor Android 壳与原生插件

## 未包含的内容

抓包/接口文档、开发日志、`release/` 服务端与发布脚本、部署配置、iOS 工程、项目交接书等未上传；
签名密钥与发布凭据不入库。

## 构建

```bash
npm ci
VITE_EDITION=release npm run build
npx cap sync android
cd android && ./gradlew.bat assembleRelease
```

签名密钥需自行配置在 `android/local.properties`（`erke.storeFile` 等），否则 Gradle 会拒绝打包 release。
