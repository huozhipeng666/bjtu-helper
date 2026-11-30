# bjtu-helper 安卓壳（android-shell）

纯 Android 框架实现的 WebView 外壳，用来承载 bjtu-helper 站点（默认 `https://bjtuhelper.bond/app`）。
**零第三方依赖**，只用系统内置 WebView / 日历 / Activity 等框架类，因此离线环境几乎必然能构建成功，极适合长期维护与二次改造。

## 一、它能做什么

1. **承载整个站点**：一个干净的 WebView 全屏加载 `https://bjtuhelper.bond/app`，登录、课表、DDL 等网页功能原样可用。
2. **拍照/选图识别课表**：网页里的 `<input type=file accept=image>` 会弹系统选择器（相机 + 相册），把选中的图片交给站点后端识别。
3. **把 DDL"同步到系统日历"**：站点通过 `window.BjtuCalendar.addEvent(...)` 调用原生桥，把 DDL 写入手机系统日历（本应用专属日历"交大小助手"，按调用方给的提前量提醒），实现离线提醒。
4. **桌面小组件（v1.8 新增，v1.9 三尺寸）**：桌面上常驻「今日课程 + 最近 DDL 倒计时」卡片，有完整（4×3，可滚动列表）/ 标准（4×2）/ 紧凑（2×2）三个尺寸，数据由网页经 `window.BjtuWidget.update(...)` 推送（契约见第五之六节），点卡片打开 App。
5. **手机通知（v1.10 新增）**：上课前与 DDL 截止前直接弹到通知栏，App 不在前台也收得到。数据由网页经 `window.BjtuNotify.sync(...)` 推送（契约见第五之七节），原生只排闹钟与弹通知。
6. **返回键走网页历史**：像浏览器一样，按返回先退回网页上一页，再退才是退出应用。

> **内容实时同步（重点）**：本壳**不打包任何前端资源**，所有界面都是打开时从站点实时拉取的。
> 因此网页一更新，App 里的内容**立即**跟着变，不需要重新发版、也不需要用户去更新 App。
> 只有"壳本身"的能力变化（入口地址、权限、原生桥、UA 标识）才需要重新打包 ——
> 这正是选择 WebView 而不是原生界面的主要理由。
>
> 保证"不陈旧"的三个配套措施（缺一不可）：
> 1. 服务端对 HTML 响应下发 `Cache-Control: no-cache`（每次回源校验，未变则 304）；
> 2. Vite 产物文件名带内容哈希，服务端对 `/assets/*` 下发 `max-age=31536000, immutable`；
> 3. Service Worker 的 `CACHE_NAME` **改缓存策略时必须 +1**，否则老缓存永不清理。

## 二、目录结构

```
android-shell/
├── settings.gradle.kts          # rootProject + :app
├── build.gradle.kts             # 顶层 AGP 9.3.1 apply false
├── gradle.properties
├── local.properties             # sdk.dir（勿提交）
├── gradlew / gradlew.bat        # wrapper 脚本
├── gradle/wrapper/              # wrapper jar + properties（gradle-9.5.0）
└── app/
    ├── build.gradle.kts         # namespace com.bjtu.helper, compileSdk 36, minSdk 24
    └── src/main/
        ├── AndroidManifest.xml  # INTERNET/CALENDAR/CAMERA/NOTIFY/ALARM 权限, usesCleartextTraffic
        ├── java/com/bjtu/helper/
        │   ├── MainActivity.java           # WebView + 日历桥 + 下载桥 + 小组件桥 + 通知桥 + 文件选择 + 返回键 + UA 标识
        │   ├── BaseScheduleWidget.java     # 三个尺寸小组件的公共基类（快照读取/倒计时/点击/刷新）
        │   ├── ScheduleWidgetProvider.java # 小组件 · 完整版 4×3（组件名不能改：老用户的桌面实例绑在它上面）
        │   ├── ScheduleWidgetMediumProvider.java # 小组件 · 标准版 4×2
        │   ├── ScheduleWidgetSmallProvider.java  # 小组件 · 紧凑版 2×2
        │   ├── ScheduleWidgetListService.java    # 课程列表供数（RemoteViewsService，BIND_REMOTEVIEWS）
        │   ├── WidgetDataStore.java        # 小组件快照的 SharedPreferences 存取
        │   ├── NotifyScheduler.java        # 手机通知：把网页推来的计划整包换成 AlarmManager 闹钟
        │   ├── ReminderReceiver.java       # 闹钟到点：建通知渠道 + 发通知（点击回到 App）
        │   ├── BootReceiver.java           # 重启/覆盖安装/改时区后重排已存计划
        │   ├── CalendarHelper.java         # 建/查"交大小助手"专属日历
        │   └── FileUtil.java               # 相机临时图片 Uri + 文件保存（MediaStore）
        └── res/                           # strings/styles/矢量图标 + widget_* 布局与三份 provider info
```

> 打包方式见 [BUILD.md](BUILD.md)：除 Gradle 外，还有一套**不依赖 Gradle 的裸 SDK 工具链**流程
> （服务器内存不足时用），并记录签名密钥信息。

## 三、构建与安装

前置：本机需有 Android SDK 与 JDK 17+。SDK 路径在 `local.properties`（`sdk.dir`），
`platforms`/`build-tools` 缺失时 AGP 会自动下载（需联网一次）。

```bash
cd android-shell
# 方式 A：gradle wrapper（推荐，版本钉在 9.5.0）
./gradlew.bat assembleDebug
# 方式 B：本机已解压的 gradle 9.5.0
"C:/Users/16042/.gradle/wrapper/dists/gradle-9.5.0-bin/<hash>/gradle-9.5.0/bin/gradle.bat" assembleDebug
```

产物：`app/build/outputs/apk/debug/app-debug.apk`。

**发布副本放三处，用途不同**（发版后三处都要更新，缺一处就会出现"页面写着新版、下载到旧包"）：

| 位置 | 用途 |
| --- | --- |
| `web/public/downloads/bjtu-helper-<版本>.apk` | **线上下载的真实来源**。构建时被复制进 `web/dist/downloads/`，由站点提供下载 |
| `web/public/downloads/manifest.json` | 版本清单（版本号 / 大小 / SHA-256 / 更新日志），**首页信息全部由它渲染** |
| `dist/交大小助手-<版本>.apk` | 本地留存与人工分发的交付副本 |

> 当前版本 **v1.11（versionCode 12 / versionName 1.11）** —— **2026-11-02 已打包**（同签名，可直接覆盖 v1.3~v1.10）
> （`/download/bjtu-helper-v1.11.apk`，54589 字节，
> sha256 `f4d735991207aafebc21d17d33bb74d73b3c86a23f1630748d201f7fae0e41e9`）：
>
> - **物理实验站换服务器的跟进**：`BjtuNetBridge.ALLOWED_HOSTS` 新增 `59.64.5.228`
>   （学校 2026-10 换机，旧域名 `wlsy.bjtu.edu.cn` 已 404），`network_security_config.xml`
>   的明文放行名单同步加这一条。不升这一版，App 里的设备通道仍会拒绝直连新站，
>   物理实验只能退回服务端中继（慢，且中继机器走不通时直接失败）。
> - 旧域名继续保留放行，不影响还没升级的网页端与旧安装包。
> - v1.10 的手机通知等全部功能保留。
>
> 上一版 **v1.10（versionCode 11 / versionName 1.10）** —— **2026-10-28 已打包**（同签名，可直接覆盖 v1.3~v1.9）
> （`/download/bjtu-helper-v1.10.apk`，54589 字节，
> sha256 `0aff5007f54ac7343effe352c58b56b5dbd0cd6304808a23c20ee69b40a1ad7b`）：
>
> - **新增「手机通知」**：上课前与 DDL 截止前直接弹到通知栏（App 不在前台也收得到）。
>   数据流与小组件同构：网页算好绝对 epoch → `window.BjtuNotify.sync(json)` → 原生
>   `AlarmManager` → `ReminderReceiver` 弹通知（契约见第五之七节）。原生零业务逻辑，
>   周次/单双周/放假周口径只有网页一份。
> - **权限按需申请**：`POST_NOTIFICATIONS` 只由用户点开关的手势触发（Android 13+ 必须），
>   被永久拒绝时引导去系统设置；Android 12+ 额外检测「闹钟和提醒」并给直达入口。
> - **新权限 3 个**：`POST_NOTIFICATIONS` / `RECEIVE_BOOT_COMPLETED` / `SCHEDULE_EXACT_ALARM`
>   （外加 `WAKE_LOCK`），见第六节；重启、覆盖安装、改时区后由 `BootReceiver` 自动重排。
> - **提醒窗口**：课程未来 8 周、DDL 90 天，一次整包替换（上限 400 条，网页侧同值）。
> - **登出即清空本机提醒**（`cancelAllNotifications`），避免换人登录前的空窗期把
>   上一个账号的课程名弹出来；总开关偏好保留。
> - v1.9 的小组件三尺寸与 v1.8~v1.9 的修复全部保留。
>
> 上一版 **v1.9（versionCode 10 / versionName 1.9）** —— **2026-10-24 已打包并发布**（同签名，可直接覆盖 v1.3~v1.8）
> （`/download/bjtu-helper-v1.9.apk`，50421 字节，
> sha256 `bb641bb7d5855ad159a1edb986d63b3443834d7bb13ecdc9fd7fa68974c07d89`）：
>
> - **小组件三个尺寸**：完整（4×3，可滚动课程列表）、标准（4×2，单行紧凑课程行）、
>   紧凑（2×2，下一节课 + DDL 倒计时）。选择器里是三个独立条目，分别对应
>   `ScheduleWidgetProvider` / `ScheduleWidgetMediumProvider` / `ScheduleWidgetSmallProvider`，
>   共用同一份快照与倒计时算法（`BaseScheduleWidget`）。
> - **课程区改列表**（修掉 v1.8"4×3 只用一半"）：课程行由
>   `ScheduleWidgetListService`（RemoteViewsService，`BIND_REMOTEVIEWS` 权限）供数，
>   几节课显示几节、超出滚动，DDL 行沉底；两行式课程行（时间列 + 课名/教室），
>   正在上的课高亮「现在」；今天没课自动附**明天课程预览**（置灰）。
> - **已添加的 4×3 组件升级后自动获得新排版**：receiver 组件名没变，无需重新添加；
>   网页快照协议 v1 不变（`web/src/lib/widgetBridge.ts`），三个尺寸吃同一份数据。
> - v1.8 的修复全部保留（小组件数据桥 / 导出/更新提示等）。
>
> 上一版 **v1.8（versionCode 9 / versionName 1.8）** —— **2026-10-24 已打包**（同签名，可直接覆盖 v1.3~v1.7）
>
> - **新增桌面小组件「今日课程 + 最近 DDL 倒计时」**：默认 4×3 格、可双向缩放；
>   数据由网页在启动 / 数据变更时经 `window.BjtuWidget.update(json)` 推送（契约见第五之六节），
>   原生只存快照 + 重画，不发网络请求、零新权限；倒计时文案由系统每 30 分钟 + 跨天/换时区
>   本地重算，App 没开天数也始终是对的。卡片点击打开 App；深浅色跟随系统。
>   网页侧配套见 [`web/src/lib/widgetBridge.ts`](../web/src/lib/widgetBridge.ts)（浏览器 / 老壳里自动 no-op）。
> - 依赖网页更新：推送逻辑在网页里，**部署新网页后老用户无需升级 App 也会开始推送**；
>   但要真正把小组件加到桌面，必须升级壳到 v1.8（老壳没有 BjtuWidget 桥与 AppWidget receiver）。
> - v1.7 的修复全部保留（侧滑返回 / 更新提示 / 大文件下载走浏览器）。
>
> 上一版 **v1.7（versionCode 8 / versionName 1.7）** —— **2026-10-22 已打包**（同签名，可直接覆盖 v1.3~v1.6）
> （`/download/bjtu-helper-v1.7.apk`，29230 字节，
> sha256 `8c891b487c3de1a8072c952274599593b04531f7473296f201fbd2c2a6451226`）：
>
> - **修复「侧滑返回直接退出到桌面」**：`targetSdk 36` + Android 13 起系统优先走
>   `OnBackInvoked` 通道，壳没注册回调时系统把返回当成"无人处理"直接 `finish`。
>   现在显式 `enableOnBackInvokedCallback="true"` 并注册回调，侧滑手势与三键返回键
>   统一收敛到 `handleBack()`：先 `webView.goBack()`，退无可退才结束 Activity。
> - **新增版本更新提示**：启动时拉 `/download/manifest.json` 与本地 `versionCode` 比对
>   （6 小时节流），有新版本弹原生对话框列出更新日志，「立即更新」跳浏览器下载安装包；
>   「个人中心 → 关于 → 检查更新」可手动触发。点「稍后」只跳过**这个**版本，下个版本仍会提示。
> - **课件下载改走系统浏览器**：壳里点下载不再把整个文件读成 base64 过原生桥
>   （体积 +33%、几十 MB 卡死 JS 线程、全程无进度），改为先换一张 10 分钟有效的
>   **短命下载票据**（`POST /api/courseware/download-ticket`），再把 `/dl/cw/<票据>`
>   交给系统浏览器 —— 有进度条、通知栏提醒、下完可直接打开。整目录导出 zip 同理
>   （`/api/courseware/export-ticket` + `/dl/cwz/<票据>`）。
> - UA 标识升级为 `BjtuHelperApp/1.7`。v1.6 的修复全部保留（站内跳转 / 登录态 / 下载桥 / 日历按需授权）。
>
> 上一版 **v1.6（versionCode 7 / versionName 1.6）**，2026-10-22 上线：
> 日历权限按需申请、全天 DDL 按全天事件写入、重复添加更新原事件、浅色主题去灰。
>
> 上一版 **v1.5（versionCode 6 / versionName 1.5）** —— **2026-10-20 已打包**（同签名，可直接覆盖 v1.3/v1.4）
> （`/download/bjtu-helper-v1.5.apk`，25053 字节，
> sha256 `3cfb7db84d3f3c24b9d509f6bc0aa2a893b0b01148fa5c4946132a8dfdafb78d`）：
>
> - **DDL 恢复「添加到日历」**：任务行右侧日历图标 → 由 App 自己申请日历权限并写入提醒
>   （定时提前 2 小时 / 全天提前 12 小时）；同一条 DDL 重复添加**更新原事件**而不是新增；
>   全天 DDL 按 `ALL_DAY=1` + UTC 零点写入（以前写成 00:00–23:59 的定时事件，看起来像半夜的日程）。
> - **权限改为按需申请**：不再冷启动弹授权框（被顺手拒绝后 Android 会静默不再弹，
>   之后点加入日历毫无反应）；被永久拒绝时返回 `blocked` 并可 `openSettings()` 跳系统设置。
> - 老版本 v1.4 的修复全部保留（站内跳转 / 登录态 / 学号登录 / 下载桥）。
>
> 上一版 **v1.4（versionCode 5 / versionName 1.4）**，2026-10-20 上线
> （`/download/bjtu-helper-v1.4.apk`，20981 字节，
> sha256 `831d7851977d4064fc2e0340a66b0598a84a695ad9778596c0aa091e33030c73`）：
>
> - 入口从 `http://39.97.225.141/app` 切到 `https://bjtuhelper.bond/app`；
>   `usesCleartextTraffic` 由 `true` 改为 `false`；UA 标识升级为 `BjtuHelperApp/1.4`。
> - **修掉「一打开 App 就跳到系统浏览器」**：v1.3 及更早的壳用 `startsWith("http://IP")`
>   判断站内，而服务器把 `http://IP` 301 到了域名 —— 跳转目标不匹配前缀，站内跳转被当成外链
>   甩给浏览器。现在改成按**主机白名单 + 主域后缀**判断（见第四节），并顺带把
>   `mailto:` / `tel:` / 站外链接统一交给系统处理。
> - **新增首屏加载失败兜底页**：全屏 WebView 没有地址栏，断网 / 证书异常时原本是纯白屏，
>   用户既不知道原因也没有重试入口。现在主文档失败会显示一张带「重新加载」的提示页。
> - 登录态：地址固定为域名后，WebView 的 localStorage 不再随 origin 变化而失效 ——
>   这正是「打开就被强制下线」的根因（旧壳在 `http://IP` 这个 origin 下存的 token，
>   跳到 `https://域名` 后属于另一个 origin，读不到）。
>
> ⚠️ 打包前必须先确认公网 https 真的可用（`bash deploy/switch-https.sh --check`）——
> 安全组没放行 443 时打出来的包会白屏，因为明文已被 `usesCleartextTraffic=false` 禁掉。

> 上一版 **v1.3（versionCode 4 / versionName 1.3）**：
> **新增原生下载桥 `BjtuDownload.saveBase64`** —— 修复课件 / 成绩单 / 邮件附件 / 二维码
> 在 App 里「点了完全没反应」的问题（WebView 没有下载管理器，`<a download>` 会被静默吞掉）。
> 文件真正落到手机「下载/bjtu-helper」目录，API ≥ 29 走 MediaStore 免权限。
> UA 标识升级为 `BjtuHelperApp/1.3`。签名密钥见 [BUILD.md](BUILD.md)。
> ⚠️ v1.2 及更早是 debug 签名，v1.3 换了新 key，**老用户需卸载重装**。

> 上一版 **v1.2（versionCode 3 / versionName 1.2）**：配合站点路由切分
> （`/` = 官网首页，`/app` = 应用本体），把入口从 `/` 改为 `/app`，并追加 UA 标识 `BjtuHelperApp/1.2`。
> WebView 加载的是服务器端最新前端，因此**日常功能改动无需改壳代码**，仅升版本号便于真机覆盖安装与区分。

> 上一版 **v1.1（versionCode 2）**：站点前端升级「切页动画 / 本周 DDL 横幅 / 课表日周月三视图 / 后台识别悬浮球」后重新打包。
> ⚠️ v1.1 的入口写死为 `http://39.97.225.141/`，而该地址现在是官网首页 ——
> 仍在用 v1.1 的用户打开 App 会先看到首页。首页顶部会自动显示一条「直接进入应用」的横幅作为兜底，
> 但要彻底解决请引导用户安装 v1.2。

真机安装（开启 USB 调试后）：
```bash
"C:/Users/16042/AppData/Local/Android/Sdk/platform-tools/adb.exe" install -r \
  app/build/outputs/apk/debug/app-debug.apk
```

## 四、改站点地址

`app/src/main/java/com/bjtu/helper/MainActivity.java` 顶部三个常量：

```java
private static final String HOME_URL = "https://bjtuhelper.bond/app";  // 入口：应用本体
private static final Set<String> APP_HOSTS = ...{"bjtuhelper.bond", "www.bjtuhelper.bond", "39.97.225.141"};
private static final String APP_HOST_SUFFIX = ".bjtuhelper.bond";      // 将来加子域不必改表
private static final String APP_UA_TAG = "1.7";                        // UA 里的版本标记
```

- `HOME_URL`：WebView 加载的地址。**必须指向 `/app`**（`/` 是官网首页）；
  换成别的环境（如本机 RK3566、预览域名）改这一行。
- `APP_HOSTS` / `APP_HOST_SUFFIX`：由 `shouldStayInWebView()` 判定，命中则留在 WebView，
  否则交给系统浏览器。**判断对象是"最终跳转目标"，不是"起始 URL 前缀"** ——
  v1.2/v1.3 用 `startsWith("http://39.97.225.141")`，而服务器 301 到域名后
  目标主机变了，于是站内跳转被误判成外链，表现就是「一打开 App 就跳到浏览器」。
  用集合 + 后缀而不是单个字符串，既兼容过渡期（老安装包仍指向 IP），
  也让将来新增 `m.` / `static.` 这类子域不必再改代码。
  ⚠️ 改这里等于改"哪些链接不出 App"，务必与站点实际使用的域名同步。
- `APP_UA_TAG`：WebView 会在默认 UA 后追加 `BjtuHelperApp/<版本>`。
  ⚠️ 改这里的字符串，必须同步改 `web/src/landing/landing.ts` 里的判定条件
  （那边只匹配前缀 `BjtuHelperApp`，不匹配版本号，所以升版本时通常不用改）。

> **为什么需要自定义 UA 标记**：安卓系统 WebView 的默认 UA 带 `; wv)`，
> 但**微信、QQ 内置浏览器同样带这个标记**，光凭它无法区分"App 里打开"和"微信里点开链接"。
> 追加自家标识后判定是精确的 —— 服务端因此**不需要**按 UA 分流路由，
> 也就不会把微信里点开官网链接的正常访客误送进应用界面。

> 站点已于 2026-10-20 切到 `https://bjtuhelper.bond`，壳的
> `usesCleartextTraffic` 同步改为 `false`（见 `AndroidManifest.xml`）。
> 两者必须一致：只改 `HOME_URL` 不改 manifest，明文仍被允许；
> 只改 manifest 不改 `HOME_URL`，App 会因明文被系统拒绝而白屏。

## 五、原生日历桥契约

站点前端在 `web/src/lib/calendarBridge.ts` 里检测并调用：

```js
window.BjtuCalendar?.addEvent(JSON.stringify({
  title: "作业 · 高数 P45 第1-12题",  // 必填
  description: "课程：高等数学A(上)",  // 可选
  location: "教学楼",                // 可选
  startISO: "2026-09-07T10:00:00",   // 必填，RFC3339，本地时间即可
  endISO:   "2026-09-07T10:30:00",   // 必填
  allDay: false,                     // 可选，默认 false
  reminderMinutes: 120,              // 可选，提前多少分钟提醒；0 = 不提醒；默认 120
  uid: "bjtu-task-123"               // 可选，稳定标识：同一条 DDL 再写会**更新**原事件
}))

window.BjtuCalendar?.permissionState()  // "granted" | "denied" | "blocked"
window.BjtuCalendar?.openSettings()     // 跳到本应用的系统设置页（权限被永久拒绝时用）
```

返回值语义（`MainActivity` 返回给网页）：
| 返回 | 含义 |
|------|------|
| `granted` | 已新建并写入系统日历。网页应视为成功 |
| `updated` | 命中同一条（按 `uid`，或标题+开始时间）并已更新，不会产生重复事件 |
| `pending` | 尚未授权，已弹系统授权框，事件排队；用户点「允许」后自动补写 |
| 含"设置"字样 | 权限被永久拒绝（系统不再弹框），只能引导用户去系统设置里打开 |
| 其它 | 错误信息，网页可直接展示 |

日历账号名 `bjtu-helper`，显示名"交大小助手"。提醒时间由调用方传入的 `reminderMinutes` 决定
（站点：定时 DDL 提前 2 小时、全天 DDL 提前 12 小时）。可到系统"日历"里对该账号隐藏/删除。

> 权限是**按需申请**的（2026-10-20 起）：不再冷启动弹框，改为用户点「加入日历」时才申请。
> 冷启动弹框会被用户顺手拒绝，而 Android 连拒两次后 `requestPermissions` 静默返回，
> 之后"点了加入日历什么都不发生" —— 这是之前最难排查的一个坑。

## 五之二、原生下载桥契约

站点前端在 [`web/src/lib/saveFile.ts`](../web/src/lib/saveFile.ts) 里检测并调用：

```js
window.BjtuDownload?.saveBase64(
  "课件-第3章.pdf",              // 文件名（原生侧会再清洗一次）
  "application/pdf",            // MIME
  "JVBERi0xLjQK..."             // 文件字节的 base64
)
```

返回值语义：
| 返回 | 含义 |
|------|------|
| `""` 或 `"ok"` | 已保存到手机「下载/bjtu-helper」目录 |
| 其它非空字符串 | 给用户看的中文错误说明，网页直接 toast |

> **为什么必须有这个桥**：Android WebView **没有下载管理器**，网页里
> `<a download href="blob:...">` 的点击会被 WebView 自己吞掉 ——
> 表现为「点了完全没反应」，连报错都没有。这是 v1.2 及更早版本里
> 课件 / 成绩单 / 邮件附件下载全部失效的根因。
>
> **为什么用 base64 而不是 blob URL**：blob URL 只活在 WebView 的 JS 上下文里，
> 原生侧读不到。base64 是自包含字符串，跨桥之后直接解码即可。
>
> 网页侧设了 **24MB 上限**（base64 后约 33MB），超限则提示改用浏览器下载。
> 无桥时（普通浏览器）自动回退 `<a download>`；在壳里但无桥（老版本 App）
> 会明确提示「当前 App 版本不支持下载」，不再静默失败。

## 五之三、返回键 / 侧滑返回（v1.7 修的坑）

`targetSdk = 36` 时，Android 13+ 的系统返回事件**优先走 `OnBackInvoked` 通道**。
`AndroidManifest.xml` 里 `android:enableOnBackInvokedCallback="true"` 打开之后：

- `onBackPressed()` 在 API 33+ 上**根本不会被调用**；
- 应用若没注册 `OnBackInvokedCallback`，系统认为"没人处理这次返回"，
  **直接 finish 掉 Activity**。

用户看到的就是「侧滑一下 App 就退到桌面」，而部分机型的三键返回键仍然正常 ——
症状不一致，很容易被误判成"某个页面把返回键吃掉了"。

现在的实现：

| 入口 | API 33+ | API 24~32 |
|------|---------|-----------|
| 侧滑手势 / 返回键 | `OnBackInvokedCallback` → `handleBack()` | `onBackPressed()` → `handleBack()` |

`handleBack()` 的顺序是固定的：兜底错误页 → 直接退出；`webView.canGoBack()` → `goBack()`；
都没有 → `finish()`。**改返回逻辑只改这一处**，不要再往两个入口各写一份。

## 五之四、版本更新提示（v1.7 新增）

启动时（6 小时节流）拉 `https://bjtuhelper.bond/download/manifest.json`，
把 `versionCode` 与本地安装包的 `versionCode` 比对：

- 远端更大 → 弹原生对话框，列出 `changelog`，「立即更新」跳浏览器下载 `url`；
- 点「稍后」把该 `versionCode` 记进 `SharedPreferences`，**同一个版本不再打扰**
  （下个版本来了仍会提示）；
- 「个人中心 → 关于 → 检查更新」走 `BjtuApp.checkUpdate()`，不受节流限制，
  已是最新版本时 Toast 提示。

网页侧可用的桥方法（[`web/src/lib/systemBrowser.ts`](../web/src/lib/systemBrowser.ts)）：

```js
window.BjtuApp.versionName()   // "1.7"
window.BjtuApp.versionCode()   // 8
window.BjtuApp.checkUpdate()   // 手动检查（有新版弹框）
window.BjtuApp.openUrl(url)    // 用系统浏览器打开 http(s)，返回 boolean
window.BjtuApp.exit()          // 「再按一次退出」第二次时调用
```

> **为什么更新提示做在壳里而不是网页里**：网页版本跟着服务器实时更新，
> 只有壳（APK）需要用户手动覆盖安装。放壳里才能在"用户还没进任何页面"时
> 就把新版本告诉他，也不依赖登录态。

## 五之五、大文件下载走浏览器（v1.7 起）

课件、整目录 zip 这类几十 MB 的文件**不再走 `BjtuDownload` 桥**（base64 膨胀 33%、
卡 JS 线程、全程无进度），而是：

1. 网页 `POST /api/courseware/download-ticket`（或 `export-ticket`）换一张
   **10 分钟有效的随机票据**（服务端内存 Map，绑定 userId + sid）；
2. 拿到 `{ path: "/dl/cw/<票据>" }`，拼成绝对地址后 `BjtuApp.openUrl()`；
3. 系统浏览器下载：有进度条、通知栏提醒、下完可直接打开。

票据失效时 `/dl/cw/<票据>` 返回一张中文提示页（HTTP 410），而不是一坨 JSON。

> ⚠️ 不要把 Bearer token 直接拼进下载 URL —— 那是 30 天有效的会话凭证，
> 会留在浏览器历史与日志里。票据只承载"一次具体下载"，泄漏面小得多。

## 五之六、桌面小组件桥契约（v1.8 新增）

站点前端在 [`web/src/lib/widgetBridge.ts`](../web/src/lib/widgetBridge.ts) 里检测并调用：

```js
window.BjtuWidget?.update(JSON.stringify({
  v: 1,
  updatedAt: 1761260000000,     // 推送时刻 epoch ms
  weekState: "active",          // before | active | holiday | after（原样透传 WeekData.weekState）
  weekNumber: 5,                // 教学周号
  days: [{                      // 当前教学周 Mon..Sun 共 7 天
    date: "2026-10-24",
    weekday: 6,                 // 1=周一 … 7=周日
    courses: [{ name, location, teacher, start: "08:00", end: "09:50", color: "#4f7cff" }]
  }],
  tasks: [{                     // 全部未完成 DDL，按截止时间升序，最多 30 条
    title, type: "homework", dueDate: "2026-10-26", dueTime: "23:59", courseName
  }]
}))

window.BjtuWidget?.supported()  // true（v1.8+）
```

| 返回 / 行为 | 含义 |
|------|------|
| （无返回值） | `update` 整包替换快照并立即重画桌面上所有实例；非法 JSON / 超过 160KB 静默丢弃，旧快照保留 |

**职责边界（为什么原生不自己算）**：单双周、放假周、周次过滤这些课表口径网页已经算好，
推**展示快照**而不是原始数据，原生只做"存 + 画"，两边永远不会口径漂移；
登录 token 只在 WebView 的 localStorage 里，原生也拉不了接口。

**时效性模型**：快照里全是绝对时间，「还剩 N 天 / 今天 23:59 截止 / 已逾期 N 天」由
小组件每次渲染时现算 —— 系统每 30 分钟（`updatePeriodMillis`）+ 跨天 / 换时区广播
都会触发重渲染，App 没开天数也新鲜。只有**数据本身**变了（加减课程、DDL）才需要
打开 App 让网页重新推送（网页在启动、登录态变化与每次数据变更后自动推）。
用户超过一周没开 App：快照过期后课程区显示「打开 App 刷新今日课程」，DDL 倒计时仍然正确。

**渲染约束备忘**：RemoteViews 只支持白名单控件；课程列表用 ListView +
`RemoteViewsService`（Manifest 里 `BIND_REMOTEVIEWS` 权限，只有系统能绑定），
列表适配器按 appWidgetId 逐实例绑定、数据变化后要
`notifyAppWidgetViewDataChanged`。深浅色靠 `values` / `values-night` 两套
`widget_*` 颜色跟随系统，不依赖 App 内主题。小组件不需要任何新权限；
`exported=false` 的 receiver 只由系统投递。

**尺寸与组件名的两条铁律**：
1. `ScheduleWidgetProvider` 的**类名与 receiver 组件名不能改** —— 用户桌面上
   已添加的实例绑在这个 ComponentName 上，改名等于把他们的组件变成死块；
   新尺寸一律新增 provider 类（v1.9 的 4×2 / 2×2 就是这么做的）。
2. 三个尺寸共用同一份快照协议，网页端不需要为尺寸做任何适配。

## 五之七、手机通知桥契约（v1.10 新增）

站点前端在 [`web/src/lib/notifyBridge.ts`](../web/src/lib/notifyBridge.ts) 里检测并调用，
排程入口在 [`web/src/lib/notifySync.ts`](../web/src/lib/notifySync.ts)：

```js
window.BjtuNotify?.sync(JSON.stringify({
  v: 1,
  reminders: [
    // at = 网页算好的**绝对 epoch 毫秒**（本地时区），原生不解释任何周次/节次
    { id: "c-12-2026-10-28", title: "15 分钟后上课：高等数学A(上)", body: "08:00-09:50 · 第1-2节 · 教学楼A101 · 张老师", at: 1793167200000 },
    { id: "t-88-1440", title: "作业「高数 P45」1 天后截止", body: "截止 10-29 23:59 · 课程：高等数学A(上)", at: 1793241540000 }
  ]
}))
```

| 桥方法 | 返回 | 语义 |
|------|------|------|
| `sync(planJson)` | JSON 串 `{"ok":true,"count":N,"granted":true,"exact":true,"reason":""}` | **整包替换**：先 `cancelAll` 再按新计划排；`at <= now+1s` 的条目直接跳过 |
| `permissionState()` | `granted` / `denied` / `blocked` / `unsupported` | `unsupported` = API < 33（无需运行时授权，视为可用） |
| `requestPermission()` | `granted` / `pending` / `blocked` / `unsupported` | 必须由用户手势触发；`pending` 表示系统框已弹、等用户点 |
| `exactAlarmState()` | `granted` / `denied` | Android 12+ 的「闹钟和提醒」特殊权限；`denied` 时提醒可能延迟几分钟 |
| `openExactAlarmSettings()` / `openNotificationSettings()` | bool | 跳系统设置页（权限被永久拒绝时用） |
| `test()` | bool | 立刻发一条测试通知，让用户确认"真的能响" |
| `plannedCount()` / `lastSyncAt()` | int / long | 当前排了多少条、上次排程时刻（epoch ms，0 = 从未） |
| `cancelAll()` | void | 撤掉全部闹钟（**登出时网页会主动调用**） |

**为什么还是"网页算、原生响"**：登录 token 只在 WebView 的 localStorage 里，原生拉不了接口；
而「这周上不上课（单双周 / 放假周 / 离散周）、第几节几点开始」这些口径网页已经算准
（`effectiveWeeks` 与服务端 `filterCoursesByWeek` 同口径）。推**绝对时刻**过去，
原生零业务逻辑，两边不可能因为口径不同而提醒错。

**为什么不用原生 `repeatDays` 每周重复**：`setRepeating` 只会 +7 天，
而真实校历里有放假周、单双周、离散周（`Course.weeks` 可以是任意集合），
重复模式会在放假那一周照样响。所以网页逐周展开、一次排满 8 周。

**时效性模型**：课程覆盖未来 8 周（`COURSE_LOOKAHEAD_WEEKS`）、DDL 覆盖 90 天
（`TASK_LOOKAHEAD_DAYS`），单计划上限 400 条（与 `NotifyScheduler.MAX_REMINDERS` 同值）。
只在**启动 / 登录态变化 / 数据变更**时整包重推；用户长期不开 App，窗口用完后提醒会静默停止 ——
这是本地闹钟的固有代价，设置页文案已写明"打开一次即自动补齐"。
重启、覆盖安装、改时区由 `BootReceiver` 用已存的计划重排，不需要网页在线。

**渲染/权限约束备忘**：Android 8+ 必须建渠道（`ReminderReceiver` 里惰性创建，渠道 id 固定，
改了等于用户的通知设置被重置）；Android 13+ 的 `POST_NOTIFICATIONS` 只能在用户手势里申请
（冷启动弹框会被顺手拒绝，连拒两次后 `requestPermissions` 直接静默返回 —— 和第五节日历桥
踩过的是同一个坑）；Android 12+ 的精确闹钟需 `SCHEDULE_EXACT_ALARM`，
未授权时降级为 `setAndAllowWhileIdle`。


| 权限 | 用途 |
|------|------|
| `INTERNET` | 访问站点 |
| `WRITE_CALENDAR` / `READ_CALENDAR` | 把 DDL 写入系统日历；**用户点「加入日历」时才申请**（不冷启动预请求） |
| `CAMERA` | 拍照识别课表（可选，已设 `required=false`，不拍照的机型/用途可删） |
| `POST_NOTIFICATIONS` | 发课程 / DDL 提醒（v1.10）。**用户点通知开关时才申请**，拒绝则静默不发 |
| `SCHEDULE_EXACT_ALARM` | 让提醒准点响（v1.10，Android 12+ 的特殊权限）。未授权时降级为不精确闹钟，页面提示"可能延迟几分钟" |
| `RECEIVE_BOOT_COMPLETED` | 重启后重排已存的提醒（否则重启一次提醒就全丢） |
| `WAKE_LOCK` | 闹钟到点唤醒 CPU 发通知（只持有几秒） |

> **下载不需要任何权限**：API ≥ 29 走 `MediaStore.Downloads`（分区存储，
> 写入自己的 `RELATIVE_PATH` 无需授权）；API < 29 写应用外部私有目录
> `Android/data/com.bjtu.helper/files/Download`。

## 七、构建兼容备忘

- AGP 9.3.1 + Gradle 9.5.0 + JDK 25（已验证可构建；JDK 17+ 即可）。
- 纯 Java，无 Kotlin / Compose / AndroidX 依赖 → 依赖下载量极小、离线可靠。
- compileSdk 36 / minSdk 24 / targetSdk 36。
- 首次构建 AGP 会自动安装缺失的 `platforms/android-36`（需联网）。
- 增量构建约 30 秒。
- **服务器上内存只有 1.6GB 时 Gradle 不可行**（分发包下载超时），
  改用 [BUILD.md](BUILD.md) 里的裸工具链流程，约 15 秒完成，产物 21KB。
