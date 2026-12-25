# 徽程小助手（cn.ahpu.erke）

安徽工程大学第二课堂（2ndc.ahpu.edu.cn）的非官方移动客户端。
Vue 3 + Vite 前端，Capacitor 6 打包 Android，同一份代码可输出网页版。

本轮基于 v4.0.7 重构，见 [重构说明](docs/重构说明.md)。只想看界面，可以在 `npm ci` 后执行 `npm run preview:offline`，双击打开 `preview/index.html`。

## 功能

| 模块 | 说明 |
|---|---|
| 首页 | 课程与个人活动合并日程、周览、时间冲突提示、考试倒计时 |
| 活动列表 | 可报名、全部活动、我的收藏、即将报名 |
| 筛选 | 学院专业关键词、校区、面向对象，设置页配置，列表自动生效 |
| 搜索 | 按活动名称搜索，带历史记录 |
| 详情 | 海报、时间、学时、名额、报名对象、报名名单、倒计时 |
| 报名 | 手动提交 `POST /wxController/forEnrolAc`，成功后自动刷新状态 |
| 通知 | 报名开始 / 活动开始两路提醒，提前量任意设置并按活动独立保存 |
| 个人中心 | 活动数、成绩明细去重后累计的学时、待评价与最近参与 |
| 活动日历 | 月视图，按活动开始日期分布 |
| 多账号 | 调试版支持切换账号，正式版使用单账号 |

## 目录结构

```
src/
  api/          # 接口层：client 双模式 HTTP、types、业务封装
  core/         # 原生桥、主题、模块、认证、日历与异步状态
  features/     # agenda 日程模型与视图、activities 列表与名额
  modules/      # 教务、请假、主题等可配置功能
  store/        # account（多账号）、settings、reminder、myActivity
  views/        # Login / Home / Detail / Search / Calendar / Mine / Settings / Accounts
  components/   # TabBar、ActivityCard
  styles/       # Material 3 令牌与全局样式
  notify.ts     # 本地通知调度
android/
  app/src/main/java/cn/ahpu/erke/
    CasLoginActivity.java   # CAS 登录 WebView 容器
    CasLoginPlugin.java     # Capacitor 插件桥
deploy/nginx.conf           # 网页版反代配置
```

## 开发

```bash
npm ci
npm test             # 不连接学校服务的回归测试
npm run typecheck    # Vue / TypeScript 项目检查
npm run preview:offline  # 生成示例数据预览页面
npm run dev          # 本地开发，/api 已代理到 2ndc，无跨域问题
npm run build        # 产出 dist/
npm run sync         # 构建并同步到 android/
npm run apk          # 调试包 -> android/app/build/outputs/apk/debug/app-debug.apk
npm run apk:preview  # 独立包名的 Android 体验版，输出路径同调试包
npm run apk:release  # 发布包 -> android/app/build/outputs/apk/release/app-release.apk（需本机密钥）
```

环境要求：JDK 17、Android SDK（platform 34、build-tools 34.0.0）。

### 发布包构建（需要本机密钥）

`npm run apk:release` 会用仓库之外的密钥给包签名，密钥路径和口令登记在
`android/local.properties`（该文件不入库）：

```
erke.storeFile=<仓库外的 .jks 路径>
erke.storePassword=…
erke.keyAlias=…
erke.keyPassword=…
```

没有这四行时，`assembleRelease` 会在任务执行前直接报「缺少发布签名密钥，无法构建 release 包」
并中止；`assembleDebug` 与日常开发不受影响。这是刻意的：源码可以公开，但能覆盖安装、
能当更新发出去的包只能在一台持有密钥的机器上产出。

## iOS 构建（云端，无需 Mac）

iOS 编译必须用 Xcode，Windows 上无法完成，因此走 GitHub Actions 的 macOS runner。

```bash
# 1. 推送到 GitHub（私有仓库也可以）
git init && git add . && git commit -m "init"
git remote add origin <你的仓库地址>
git push -u origin main

# 2. 打开仓库 Actions 页 -> Build iOS IPA -> Run workflow
# 3. 等待约 10-15 分钟，在 Artifacts 下载 ErkeApp-unsigned-ipa
```

产物是**未签名**的 ipa，需要用 Sideloadly / AltStore 用你自己的 Apple ID 签名后安装：

- Sideloadly（Windows 可用）：拖入 ipa + 填 Apple ID，签完自动装到连接的 iPhone
- 免费 Apple ID 签名有效期 7 天，到期需重签（AltStore 可自动续签）

iOS 端与 Android 端的差异：

| 项 | Android | iOS |
|---|---|---|
| 登录插件 | `CasLoginActivity.java` + `CasLoginPlugin.java` | `CasLogin.swift`（WKWebView，同逻辑） |
| 明文 HTTP | `network_security_config.xml` | `Info.plist` → `NSAppTransportSecurity` 例外 |
| 通知 | 精确闹钟权限 | 无精确闹钟概念，本地通知本身准点 |
| 图标 | mipmap 五档 + 自适应 | 1024×1024 单图（无 alpha） |

GitHub Actions 额度提示：私有仓库每月 2000 分钟，macOS runner **按 10 倍计费**，单次构建约 10-15 分钟 → 实际扣 100-150 分钟，每月约 13-20 次。公开仓库免费无限量。

## 关键实现说明

### 1. 登录为什么必须用原生 WebView

学校 CAS（ids.ahpu.edu.cn）有**滑块拼图验证码**，`sign` 是加密轨迹，无法程序绕过。
`CasLoginActivity` 用 WebView 加载 `login_ahpu.jsp`，用户手动完成登录（含滑块），
监听跳转到 `/yb/#/?yb_uid=xxx` 的瞬间，取回 `yb_uid` 与 `JSESSIONID` 交回 JS。

### 2. 接口为什么用 CapacitorHttp

业务接口 `2ndc.ahpu.edu.cn` 响应头**不含 `Access-Control-Allow-Origin`**，
WebView 里直接 `fetch` 会被同源策略拦截。开启 `CapacitorHttp` 后请求走原生层，
同时允许手动设置 `Cookie` 头。

网页版没有这个能力，必须用 `deploy/nginx.conf` 做同源反代（`/api/` → 源站）。

### 3. 明文 HTTP

源站是 `http://`。Android 侧通过 `network_security_config.xml` 只对 `ahpu.edu.cn`
放行明文流量，其余域名保持默认安全策略。

### 4. 通知的现实边界

`LocalNotifications` + `SCHEDULE_EXACT_ALARM` 能做到准点，但国产 ROM 的省电策略
可能延迟几分钟到几十分钟。抢名额类提醒建议提前 10~15 分钟设置。

## 已知限制

- **登录态会过期**：`JSESSIONID` 是会话级，失效后需重新登录（CAS 有 SSO 时可能免密）
- **列表层筛选是粗筛**：列表接口不返回 `target`，精确的"能否报名"要进详情看 `canEnroll`
- **学时统计依赖浏览记录**：只有打开过详情且你已在名单中的活动才会被累计
- **取消报名 / 候补 / 材料上传**未接入（接口路径尚未实测确认）

## 免责

非官方客户端，仅用于个人查询自己的第二课堂信息。
不使用任何自动化抢课、批量报名逻辑。
