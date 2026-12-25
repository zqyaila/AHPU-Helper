# AHPU-Helper · 二课助手 Release 框架代码

这是「二课助手」的精简版（release 变体）框架代码与安装包。
包名：`cn.ahpu.erke.release`，与正常版 `cn.ahpu.erke` 可同时安装。

## 本版本移除的功能

- 开抢自动报名（含自动报名开关、后台闹钟排程、保活引导弹窗）
- 宿舍定位 / 应急销假
- 设置里的「后台保活」「数据刷新」与「使用帮助」

## 保留的功能

- 首页今日安排 / 周课表（今日安排里的跨日二课折叠到「查看更多」）
- 二课活动列表（可报名 / 全部活动 / 我的收藏 / 即将报名，支持上滑刷新）
- 活动筛选（普通：所在班级；高级：校级排除 / 院级学院 / 班级 + 校区）
- 教务系统（课表、考试、成绩、计划完成情况、选课、评教）
- 请假（不含宿舍定位应急销假）
- 主题系统、模块管理、扫码签到、问题反馈
- 应用内下载更新（更新源为 Cloudflare R2）

## 安装包

- `erke-v4.1.0-release.apk`（本仓库根目录，release 后缀精简版）

## 目录说明

- `src/core/`：内核（模块注册、换票、主题引擎、通用弹窗等）
- `src/modules/`：业务模块（教务 jw / 请假 leave / 主题 theme）
- `src/views/`、`src/components/`：页面与通用组件
- `src/api/`、`src/store/`：请求封装与本地状态（接口地址/逻辑随源码提供用于编译）
- `android/`：Capacitor Android 壳与原生插件

## 未包含的内容

抓包/接口文档、开发日志、`release/` 服务端与发布脚本、部署配置、iOS 工程等均未上传；
签名密钥与发布凭据不入库。

## 构建

```bash
npm install
VITE_EDITION=release npm run build
# 将 dist 复制到 android/app/src/main/assets/public 后：
cd android && ./gradlew.bat assembleRelease
```

签名密钥需自行配置在 `android/local.properties`（`erke.storeFile` 等），否则 Gradle 会拒绝打包 release。
