# 原生 Android App 方案 v2.1：整包移植上游 MIT KMP（v2.0.4-Expressive 基线）+ DDL 全功能 + UI 升级

> 日期：2026-12-22（v2.0 初稿 → v2.1 更新）　｜　状态：决策已确认，待执行 P0
> 前置文档：[v1.1 可行性方案](./2026-12-22-原生安卓App_本机即服务端_可行性方案.md)（§6 的逐项移植路线已被本方案取代）
> 基线变更：**不再使用仓库里的 v1.8.5-EmergencyFix2 快照（2026-10-20，落后 544 个提交），改用上游最新发布 `v2.0.4-Expressive`（2026-12-16）**，已检出到 `.rea/upstream/latest-v2.0.4`

## 决策记录（2026-12-22 第二轮确认）

| # | 问题 | 结论 |
|---|---|---|
| 1 | minSdk | 可接受提高到 **26**（实测若被迫到 28 再确认，见 §10） |
| 2 | 联网获取 | 允许从上游 GitHub 取宿主参考与模型（**实测最新版已移除 ONNX 模型**，改为验证码手动输入，无需再取） |
| 3 | DDL 存储 | **独立 Room 库**（`bjtu-local.db`），不并入上游 SQLDelight 缓存库 |
| 4 | 发布节奏 | **先发"上游全套、无 DDL"的过渡测试包**验证真机，再做 DDL |
| 5 | 上游版本核查 | 已核查：旧快照不是最新；**最新发布为 v2.0.4-Expressive**，详见 §2 |

---

## 0. 一页摘要

- **换路线**：不再逐项手写 server/*.ts，改为把上游 KMP 工程（`multiplatform/`：`shared` + `androidApp` + `gradle/libs.versions.toml`）**整包接入**为 `android-native/` 的新基线；我们的 M0 代码（除可复用进 DDL 的部分）退场。
- **最新版实测**：`v2.0.4-Expressive`（2026-12-16，tag `e9bee6cd`；`main` 最新 `dcec954b` 2026-12-19 仅文档改动；另有未发布的 `feat/2.0.5-dev`）。`shared/src` 共 **926 个 Kotlin 文件 / 167,692 行**（比旧快照 474 文件 / 72,367 行翻倍多），另有**完整 Android 宿主 `androidApp`（24 个文件 / 3,634 行）**与版本目录。
- **旧快照的 5 个缺口在新版全部消失**：有宿主、有 `libs.versions.toml`、有 `AndroidFileGateway` 等全部平台实现、不再需要 ONNX 模型；只剩"minSdk 28 → 试降到 26"和"签名/包名/自更新地址要改"两处适配。
- **上游 v1.8.5 → v2.0.4 新增能力**：Material 3 Expressive 主题（壁纸取色 + 15 套配色 + 液态玻璃/模糊）、课程回放、图书馆、**手动作业**、作业忽略/搜索/筛选、CITEL 折扣提醒、时区切换、TLS 中间证书三层自动补链、统一文件网关、课程实时动态、桌面小组件、应用内更新、AI 助手 / ChatGPT 插件、私人 Site 跨设备同步（可选）、空间管理、登录时账号引导。
- **自研只保留 DDL**：按 web 版全功能重写为 `:ddl` 模块（独立 Room + Compose），挂进上游壳。注意上游 v2.0.4 的"手动作业"与我们 DDL 有部分重叠，处理方式见 §5.5。
- **总工期**：约 **14–20 个工作日**（P0 骨架接入 1–2 天 → P1 过渡包 1–2 天 → P2–P6 DDL 与 UI）。

---

## 1. 为什么换路线

| | v1.1 路线（逐项移植 server/*.ts） | v2 路线（整包引入上游 KMP） |
|---|---|---|
| 新写 Kotlin 代码 | 覆盖 16 个应用，估 2–3 万行 | 仅 DDL ~4k 行 + 少量补丁；宿主直接用上游 `androidApp` |
| SSO SM2 / 教务 / 作业 / CITEL / 物理三平台 | 自己写（M0 只写了 1 小部分） | 上游现成（含 179 个 commonTest 单测文件） |
| 数据层 | 自建 Room | 上游 SQLDelight（缓存）+ 我们 DDL 的独立 Room |
| 工期 | 3–4 个月 | 14–20 个工作日 |
| 风险 | 解析器写错、学校改版要自己修 | 新版本依赖（Kotlin 2.4.10 / AGP 9.1.1 / CMP 1.12 beta）需首次下载；包名/签名/自更新需改造 |

---

## 2. 最新上游清单与分析（2026-12-22 实测）

### 2.1 版本核对结论

| 项 | 仓库旧快照 | 最新（本次采用） |
|---|---|---|
| 位置 | `.rea/upstream/repo`（detached at tag） | `.rea/upstream/latest-v2.0.4`（git worktree，已展开完整检出） |
| 标签 | `v1.8.5-EmergencyFix2`（2026-10-20，`1e159a0`） | **`v2.0.4-Expressive`**（2026-12-16，`e9bee6cd`） |
| 与远端关系 | 落后 `origin/main` **544 个提交**；`shared/src` 差异 728 文件、+114,427 / −11,428 行 | 远端 `main` HEAD `dcec954b`（2026-12-19，仅 README/文档改动）；另有开发中分支 `feat/2.0.5-dev`（未发布，不采用） |
| 发布节奏 | v1.8.6（10-23）→ v2.0.0（11-13）→ v2.0.1（11-20）→ v2.0.2-fix（11-23）→ v2.0.3 → **v2.0.4-Expressive** | |

> 旧快照"只有 shared 没有宿主/版本目录/模型"的假象，是因为原克隆启用了 sparse-checkout（只检出 `multiplatform/shared/src`）；完整树在最新标签里都有。

### 2.2 工程结构与规模（v2.0.4-Expressive）

```
multiplatform/
├─ settings.gradle.kts        include(":shared", ":androidApp", ":desktopApp", ":windowsApp")  ← 我们去桌面/Windows/ios
├─ gradle/libs.versions.toml  ← 版本目录（旧快照缺的那个）已存在
├─ gradle/wrapper/            Gradle 9.3.1
├─ build.gradle.kts
├─ shared/                    KMP 共享模块（Kotlin 2.4.10 / compileSdk 36 / minSdk 28 / JVM 17）
├─ androidApp/                Android 宿主（applicationId team.bjtuss.bjtuselfservice.kmp，minSdk 28，targetSdk 35，versionCode 49）
├─ desktopApp/ windowsApp/ iosApp/
├─ remote-site-template/      私人 ChatGPT Site（Cloudflare Worker）模板 —— 可选，不接入
├─ branding/ scripts/ tools/ 图标/打包脚本
```

| 目录 | 文件数 | 行数 | 说明 |
|---|---:|---:|---|
| shared/src/commonMain | 382 | 91,178 | 全部业务 + UI（Compose Multiplatform，较旧快照 +197 文件 / +45.6k 行） |
| shared/src/androidMain | 45 | 3,912 | Android 平台实现（Keystore、SQLDelight、WebView、播放器等） |
| shared/src/mediaJvmMain | 9 | 1,043 | JVM/Android 共用 MP4 盒处理 |
| shared/src/commonTest | 179 | 24,497 | 纯 Kotlin 单测（质量护栏） |
| shared/src/{appleMain,iosMain,desktopMain,desktopTest,iosTest} | 311 | 47,063 | 不移植（保留目录不参与构建，或直接删） |
| **shared/src 合计** | **926** | **167,692** | |
| **androidApp** | **24**（+资源） | **3,634** | 宿主：`MainActivity`、`BjtuApplication`、`AndroidFileGateway`（562 行）、`AndroidAppRuntimeOwner`、`NativeDetailActivity`、小组件、课程实时动态、应用内更新、播放前台服务 |

### 2.3 依赖版本（`libs.versions.toml` 实测，全部有明确版本，可直接用）

| 组件 | 版本 | 组件 | 版本 |
|---|---|---|---|
| AGP | 9.1.1 | Kotlin | 2.4.10 |
| Gradle | 9.3.1 | Compose Multiplatform | 1.12.0-beta03 |
| compose material3 | 1.12.0-alpha03 | activity-compose | 1.13.0 |
| Navigation3 UI | 1.1.1 | kotlinx-datetime | 0.8.0 |
| Ktor | 3.5.1 | OkHttp | 5.3.2 |
| Ksoup | 0.2.6 | SQLDelight | 2.3.2 |
| Coroutines | 1.10.2 | Serialization JSON | 1.8.1 |
| kotlinx-io-core | 0.9.0 | androidx.graphics:graphics-shapes | 1.1.0 |

> 变化：**ONNX Runtime 已移除**（验证码改为手动输入）；`okhttp` 升到 5.x；新增 `graphics-shapes`、`kotlinx-io-core`、`mediaJvmMain` 源集；`shared` 有一个 Gradle 任务 `generatePackageBuildInfo` 生成包内构建标识（保留即可）。

### 2.4 功能变化（v1.8.5 → v2.0.4 逐版）

| 版本 | 日期 | 关键变化（与我们相关） |
|---|---|---|
| v1.8.6 | 10-23 | **移除验证码识别模型**（需验证码时手动输入）；新增图书馆、作业搜索/导出、教室空闲、AI 助手/ChatGPT 插件、Android 16 课程实时动态 |
| v2.0.0 | 11-13 | **课程回放**（在线播放，Android 仅在线播放）；**作业忽略**；作业筛选（截止日期三档 + 提交状态）；CITEL 折扣提醒；**时区支持**（北京时间换算，手机时区显示）；更新日志 |
| v2.0.1 | 11-20 | **TLS 中间证书三层自动补链**（学校 11-17 换发证书漏发中间证书，Android OkHttp 不再报错——我们 M0 手写的 `SchoolTrust` 可弃用）；统一文件/目录网关；CITEL 题面批量缓存；登录页版本信息与未登录更新检查 |
| v2.0.2-fix | 11-23 | 修 2.0.1 引入的 bug，保留 TLS 修复 |
| v2.0.3 | — | 优化物理在线登录流程（未正式发布说明） |
| **v2.0.4-Expressive** | 12-16 | **全新外观：Material 3 Expressive**（壁纸取色 + 15 组配色 + 边栏模糊 + 液态玻璃按钮，主题代码 `feature/theme` 7 文件 1,008 行）；**手动作业**（`domain/homework/ManualAssignment` + `feature/assignment/Manual*`）；首页小花；跨设备同步（私人 Site / Cloudflare Worker，可选不接）；空间管理；登录时 CIEL/物理账号引导；应用内更新（双源下载）；离线优先启动；课程回放 B 站风格优化；图书馆借阅续借修复 |

### 2.5 最新版功能包清单（commonMain `feature/*`，实测）

| 包 | 文件 / 行数 | 包 | 文件 / 行数 |
|---|---:|---|---:|
| shell（壳/路由/底栏/登录流） | 43 / 11,906 | settings | 16 / 5,201 |
| courseware（课件+课程回放） | 25 / 10,154 | home（首页/日程） | 19 / 6,941 |
| course（课表/校历） | 7 / 3,576 | assignment（作业聚合/忽略/手动作业） | 18 / 3,333 |
| phyvlab（物理在线） | 6 / 2,782 | mailbox | 4 / 2,603 |
| homework（课程平台） | 2 / 2,014 | citel | 11 / 1,987 |
| classroomoccupancy | 3 / 1,796 | grade | 2 / 1,741 |
| library（图书馆） | 3 / 1,208 | theme（Expressive 主题） | 7 / 1,008 |
| common | 8 / 977 | classroom | 2 / 847 |
| exam | 2 / 745 | physicslab / phydemo | 5+4 / 576+300 |
| calendar / widget / presentation / changelog / experiment / otherfunction / scroll | 各 1–4 文件 | data/*（course 450, courseware 2,000, homework 1,653, phyvlab 1,875, library 808, grade 632, exam 161…） | |

其他能力包：`auth`（SSO/SM2/验证码手动）、`network`（Ktor/OkHttp + TLS 补链）、`cache`（SQLDelight）、`security`（Keystore）、`agent`（本地 AI 助手 + ChatGPT 插件 + 远程同步）、`update`、`files`、`webview`。

### 2.6 `AppSection` 路由（v2.0.4，`feature/shell/AppRoute.kt`）

`HOME 首页`、`GRADES 成绩`、`SCHEDULE 课程表`、`EXAMS 考试安排`、`HOMEWORK 课程平台作业`、`ASSIGNMENTS 作业`、`COURSEWARE 课件下载`、`PLAYBACK 课程回放`、`CLASSROOM_OCCUPANCY 教室查询`、`CLASSROOMS 教室人数估计`、`MAILBOX 邮箱`、`LIBRARY 图书馆`、`PHYVLAB 物理在线`、`PHYSICS_LAB 物理实验同步`、`CITEL CITEL 作业`、`MANUAL_ASSIGNMENTS 手动作业`、`CALENDAR 校历下载`、`REPORT_CARD_DOWNLOAD 成绩单下载`、`SETTINGS 设置`、`CHANGELOG 更新日志`、`MORE 应用`。
→ 我们只需新增 `DDL("DDL")` 一项，并让默认底栏为 `首页 / DDL / 课程表 / 作业 / 应用`（可在设置里改）。

### 2.7 最新版的适配点（取代旧"5 个缺口"）

| # | 事项 | 说明 | 处理 |
|---|---|---|---|
| 1 | **minSdk 28 → 试降 26** | `shared` 与 `androidApp` 都写 28；你已接受 26 | P0 把两处改 26 编译；若依赖清单合并强制 28，再向你确认（§10） |
| 2 | **签名配置** | 上游 `androidApp/build.gradle.kts` 强制要求 `~/.android/bjtu-kmp-upload.keystore` 与 4 个签名 secret（debug 也要） | 删掉该段，debug 用默认 debug key，release 用 `android-shell/bjtu-helper-release.jks`（alias `bjtu-helper`） |
| 3 | **包名/应用名/图标** | `applicationId/namespace = team.bjtuss.bjtuselfservice.kmp`、应用名"交大自由行 KMP" | 过渡包用 `com.bjtu.helper.native`（与现有 WebView 版共存）+ 自己的图标与"交大小助手"名称；正式发布再切 `com.bjtu.helper` |
| 4 | **上游自更新指向它自己的 GitHub/Gitee release** | 应用内"检查更新"会提示安装"交大自由行" | P1 关闭或指向我们自己的仓库（`settings`/`update` 中的更新源），过渡包先关闭检查更新 |
| 5 | **不接入的模块** | `desktopApp`/`windowsApp`/`iosApp`、`remote-site-template`（Cloudflare Worker 私人 Site）、`agent` 远程同步/配对功能 | settings 只保留 `:shared :androidApp :ddl`；远程 Site 配对功能保持默认关闭（不配置就不上传） |
| 6 | **首轮下载** | Kotlin 2.4.10、AGP 9.1.1、Gradle 9.3.1、CMP 1.12.0-beta03、material3 1.12.0-alpha03、navigation3 1.1.1、sqldelight 2.3.2、ktor 3.5.1、okhttp 5.3.2、ksoup 0.2.6 等本机都没有缓存 | P0 联网从 google()/mavenCentral() 拉取（上游 settings 已配这两仓；国内慢时可临时加阿里云镜像，但用后即删避免入库） |
| 7 | **明文白名单** | 上游 `androidApp` 自带 `network_security_config.xml`：放行 `123.121.147.7`、`yaya.csoci.com`、`wlsy.bjtu.edu.cn`、`59.64.5.228` | 原样沿用（比我们 M0 的多放行 3 个校园旧系统），不再需要自己 grep http 主机 |

---

## 3. 移植路线（已选 A）

| 方案 | 做法 | 结论 |
|---|---|---|
| **A. 以最新上游 `multiplatform` 为基线整包接入（推荐）** | 复制 `shared/` + `androidApp/` + `gradle/` + 根构建脚本到 `android-native/`（替换 M0 工程），删非 Android 模块与 source set；只加 3–4 处补丁（DDL 入口/插槽）与 1 个自研 `:ddl` 模块 | ✅ 采纳 |
| B. 拆散改写成纯 androidx Compose 单模块 | 需改 91k 行 commonMain 与 20+ expect/actual | ❌ |
| C. 继续 v1.1 逐项手写 | 3–4 个月 | ❌ |

---

## 4. 目标架构

### 4.1 目录（改造后的 `android-native/`）

```
android-native/
├─ settings.gradle.kts        include(":shared", ":androidApp", ":ddl")   ← 只留 Android 三个模块
├─ build.gradle.kts           上游根脚本（去掉 desktop/windows 插件引用）
├─ gradle.properties          上游 + android.experimental.disableCompileSdkChecks=true 等
├─ gradle/libs.versions.toml  上游原样（+ 我们 DDL 需要的 room 2.8.x / ksp，仅 :ddl 用）
├─ gradle/wrapper/            Gradle 9.3.1（原样）
├─ shared/                    ← 上游 shared/src：保留 commonMain、androidMain、mediaJvmMain、commonTest；
│                               去掉 appleMain/iosMain/desktopMain/desktopTest/iosTest 与对应 target 配置
├─ androidApp/                ← 上游 androidApp：改 applicationId、应用名、图标、签名、minSdk 26、更新源
├─ ddl/                       ← 自研 DDL（Android Library，androidx Compose + Room + DataStore + WorkManager）
│   └─ src/main/java/com/bjtu/helper/ddl/{data,domain,ui,bridge}
├─ PATCHES.md                 对上游文件逐条记录的补丁（§4.3）
└─ licenses/THIRD_PARTY_NOTICES.md + 上游 LICENSE 原样保留
```

> 原 M0 的 `domain/data/school/ui`、`HelperApp`、`MainActivity` 由 git 历史保留，目录内替换；`Core.kt`（日期/周次）与 `TaskEntity/TaskDao` 迁进 `:ddl`。

### 4.2 宿主（上游 `androidApp`，基本不用写）

上游 `MainActivity` 已做：`AndroidAppRuntimeOwner`（ViewModel 持有 runtime、securityStore、cacheStore、playbackRecovery）、`AndroidFileGateway`（统一文件/目录网关）、`NativeDetailActivity`、桌面小组件、`CourseLiveUpdates`、应用内更新、`AppLog`、`AndroidAuthenticatedSessionRegistry`，并调用：

```kotlin
App(
    appRuntime = runtimeOwner.runtime,
    accountSecurityStore = runtimeOwner.securityStore,
    cacheStoreHandle = runtimeOwner.cacheStore,
    fileGateway = fileGateway, directoryGateway = fileGateway,
    playbackRecovery = runtimeOwner.playbackRecovery,
    nativeNavigationEnabled = true, nativeHostState = nativeHostState,
    onOpenExternalUrl = ::openExternalUrl,
    onOpenNativeRoute = { routeId -> startActivity(NativeDetailActivity.intentFor(this, routeId)) },
    onAuthenticatedSessionChanged = { AndroidAuthenticatedSessionRegistry.publish(it) },  // 实际通过 runtimeOwner
)
```

我们只需：改 `applicationId`/`namespace`/`versionName`/`minSdk`、换 `@string/app_name` 与图标、删签名强校验段、关更新检查；`AndroidManifest` 权限（INTERNET、ACCESS_NETWORK_STATE、POST_NOTIFICATIONS、CALENDAR 读写待加、REQUEST_INSTALL_PACKAGES 可留）与 `network_security_config` 沿用。

### 4.3 上游补丁清单（P4 才需要，记入 `PATCHES.md`）

| # | 文件 | 改什么 | 时机 |
|---|---|---|---|
| 1 | `shared/.../feature/shell/AppRoute.kt` | `AppSection` 增 `DDL("DDL")`；`bottomNavSections`/`bottomNavigationCandidates`/`MoreGroupSections` 加它 | P4 |
| 2 | `shared/.../App.kt` + `feature/shell/AuthenticatedAppShell.kt` | `App(...)` 增可选参数 `ddlContent: (@Composable (DdlHostBridge) -> Unit)? = null`（`DdlHostBridge` 是 commonMain 里一个只含上游模型快照/回调的接口），`when(section)` 的 `DDL` 分支渲染它并传 `session` 派生数据；`androidApp` 传入 `:ddl` 的入口组合函数 | P4 |
| 3 | `shared/.../feature/shell/CompactBottomNavigation.kt` / `MoreWorkspace.kt` | 默认底栏位次（`首页 / DDL / 课程表 / 作业 / 应用`）+ 图标 | P4 |
| 4 | `shared/.../feature/home/HomeScreen.kt`（可选） | 首页"最近 DDL"卡片插槽 | P4 可选 |

> `:ddl` 用 `androidx.compose.*` + Room，`shared` 用 `org.jetbrains.compose.*`（在 Android 上映射到同一套 androidx 产物）。`androidApp` 同时依赖二者时注意让 Compose 运行时/material3 版本由上游的 `material3 1.12.0-alpha03` 解析（`:ddl` 不引自己的 compose BOM，依赖声明用 `compileOnly`/由 `androidApp` 统一传递）。

### 4.4 MIT 合规

1. `android-native/LICENSE` 原样保留上游 MIT 全文（Copyright (c) 2024 BJTUselfService）；
2. `android-native/licenses/THIRD_PARTY_NOTICES.md`：写明来源仓库、版本标签 `v2.0.4-Expressive`、我们修改的文件（`PATCHES.md`）；
3. 设置页/更新日志页加"第三方声明"入口（可做一个只读页面）；
4. 不删源码头部的原创作者注释。

---

## 5. DDL 模块全功能设计（自研，`:ddl`）

> 目标：功能等于（并略强于）web 版：`pages/DDLView.tsx`（628）+ `TaskForm.tsx`（555）+ `TaskItem.tsx`（216）+ `TaskDetailModal.tsx`（225）+ `TaskTypePicker.tsx`（211）+ `DdlImport.tsx`（287）+ `lib/taskChecklist.ts` + `lib/ddlSections.ts` + `server/src/ddlImport.ts`（469）+ `ddlDraft.ts`（273）+ `ExamMisImport`。

### 5.1 功能全量清单

**列表页**
- 头部：标题 + 总条数 / 逾期条数；主按钮"添加任务"、次按钮"考试一键导入"
- 状态 tab：全部 / 逾期 / 今日 / 本周 / 已完成（筛选状态持久化到 DataStore，替代 sessionStorage）
- 课程筛选 chips（带课程颜色点，课程删除后自动回落"全部"）；类型筛选 chips（仅出现过自定义类型时显示）
- 五档分组（固定顺序）：**今日截止 → 已逾期 → 明天 → 本周稍后 → 更晚 → 已完成**
- 空态两种文案；已完成区条数 + "清空"（确认）

**任务卡片**
- 完成勾选：pending→done 播放"划掉→高度收起"动画（遵守系统"减少动态效果"）→ 乐观更新 → 进入已完成区淡入；done→pending 立即切换；失败回滚提示；连勾多条互不干扰；动画中防重复
- 元信息：标题（≤2 行）、课程名 + 颜色、类型标签、优先级（high/medium/low 配色）、相对截止文案（5 档 urgency）
- Checklist 进度（`3/5`）；点击卡片主体打开详情
- 操作：编辑、删除（确认）、顺延（仅逾期未完成：日期改明天、保留时间）、加入日历（已加入点亮图标）、上移/下移/拖拽

**添加/编辑表单**
- 标题（必填）、类型（内置 作业/考试/其他 + 自定义类型池增删，上限 `MAX_TASK_TYPES`，存 settings 表）、关联课程、截止日期（默认今天）、截止时间（默认 23:59）、优先级（默认 medium）、备注
- Checklist 子步骤：notes 中追加 `- [ ] 步骤`；快捷模板「实验报告三步」「大作业拆分」
- **按教学周批量生成**（仅新建）：选星期（1–7）、周次多选（全部/单周/双周/前 8 周/后 8 周）、**自动跳过放假周**（用上游 `courseScheduleModel` 的校历/教学周，缺失时按等间隔）、周次前缀开关（"第 N 周 · 标题"）、单次最多 30 条
- 校验与错误定位

**详情（ModalBottomSheet / 大屏右侧栏）**
- 全量展示 + 倒计时；Checklist 直接勾选（`- [ ]` ↔ `- [x]`，**串行排队写回**，失败回滚）；普通备注与 Checklist 分离
- 操作栏：完成/取消完成、编辑、删除、顺延、加入日历、"开始专注"（可选）

**外部来源导入**
- 来源：① 课程平台作业（`Homework.endTime`，排除已提交；支持"已忽略"状态）② 物理在线（`PhyVlabActivity.dueTimestamp`，排除已完成）③ CITEL（`CitelTask.dueTime`，排除已完成）④ 物理实验 / 演示实验（`physicslab` / `phydemo`，可选）⑤ 考试安排（`examScheduleModel` → "考试"类型 DDL，已有 taskId 复用）⑥ 上游"手动作业"（`ManualAssignment`，见 §5.5）
- 流程：拉列表 → 生成草稿（标题前缀 `[课程平台]/[物理在线]/[CITEL]`、截止时间换算、备注、sourceKey）→ 预览（含"无法生成 DDL：无截止时间"的 unresolved 列表）→ 写入
- **幂等去重键** `title|dueDate|dueTime`（与服务器 `ddlDedupeKey` 一致）；已存在显示"✓ 已有 DDL"可跳过
- **CITEL upsert**：按 sourceKey（cmid）就地更新改期的截止时间，保留用户改过的备注/优先级，不新增
- **自动同步开关**（对应 `ddlAutoSyncCitel` 等）：CITEL 刷新时自动导入/更新
- **取消导入**：按来源一次性删除该来源导入的 DDL 并关闭自动同步
- **自动完成联动**：平台已提交/已完成 → 对应 sourceKey 的 DDL 自动 done（开关）
- 结果反馈：新增 N、跳过 M、更新 K

**提醒与日历**
- 单条"加入系统日历"：`CalendarContract` 写入（标题、截止时间、提前 30 分钟提醒、备注），按 taskId 存 eventId 去重/更新；权限引导
- 新增 DDL 自动写日历（偏好默认关）
- WorkManager 每日 08:00 检查今日/明日/逾期 DDL 发通知（渠道"DDL 提醒"，可关）
- 批量导出 `.ics`（免权限兜底）
- 桌面小组件（P5，可选）：今日 DDL 数 / 最近 3 条（可仿上游现有课程小组件）

**与首页联动**
- 首页"最近 DDL"卡片：最近 3 条待办 + 逾期红点；点击进 DDL 页

**时间与时区**
- 上游 v2.0.0 起统一 `SchoolTimeZone`（北京时间）换算 + 手机时区显示；DDL 的截止时间存本地 epoch/日期时间，展示沿用上游 `formatDeadlineDateTime` 规则（零点显示为前一天 24:00 等）

### 5.2 数据模型（Room `bjtu-local.db` schema v2）

```kotlin
@Entity(tableName = "tasks", indices = [Index("courseId"), Index("dueDate"), Index("sourceKey")])
data class TaskEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val title: String,
    val type: String = "homework",      // homework | exam | other | 自定义类型名
    val courseId: Long? = null,
    val courseName: String = "",        // 冗余保存上游课程名（上游课程在 SQLDelight 里）
    val dueDate: String,                // yyyy-MM-dd（本地时区）
    val dueTime: String = "23:59",      // HH:mm，可空串
    val priority: String = "medium",    // high | medium | low
    val status: String = "pending",     // pending | done
    val notes: String = "",             // 含 Markdown checklist 行
    val sortOrder: Double = 0.0,
    val sourceKey: String = "",         // "homework:<upId>" / "citel:<cmid>" / "phyvlab:<id>" / "exam:<id>" / "manual:<uuid>"
    val source: String = "",            // "" | homework | phyvlab | citel | lab | exam | manual
    val createdAt: Long = 0,
    val completedAt: Long? = null,
)
// task_types（或 settings key "task.types" JSON）：自定义类型池
// ddl_calendar_links：taskId -> CalendarContract eventId
// settings：沿用 M0（semester.* 等）
```
- 迁移：M0 `bjtu-local.db` v1 → `Migration(1,2)` 加列建表；与上游 `bjtuselfservice_cache.db` 物理隔离。
- 批量按周：`ddl` 通过 `DdlHostBridge.academicWeeks()` 从上游 `CourseScheduleScreenModel`/校历取周次日期与放假周，不自己重算校历。

### 5.3 桥接接口（`:ddl` 不依赖上游类型，`:androidApp` 写适配器）

```kotlin
// :ddl 模块内
data class DdlSourceItem(
    val source: String, val sourceKey: String, val title: String,
    val dueDate: String, val dueTime: String, val courseName: String,
    val notes: String = "", val completed: Boolean = false, val ignored: Boolean = false,
)
fun interface DdlSourceProvider { suspend fun load(): List<DdlSourceItem> }

data class DdlHostBridge(
    val homework: DdlSourceProvider, val phyVlab: DdlSourceProvider,
    val citel: DdlSourceProvider, val exam: DdlSourceProvider,
    val manual: DdlSourceProvider, val lab: DdlSourceProvider?,
    val subjects: flow/list of course names+colors, val academicWeeks: () -> List<WeekDate>,
    val onNavigateHome: () -> Unit,
)
```
上游 → DDL 的字段映射见 §5.1；`sourceKey` 同时用于幂等、upsert、取消导入、自动完成。

### 5.4 挂载

- `AppSection.DDL` + 默认底栏 `首页 / DDL / 课程表 / 作业 / 应用`（设置里可增减，复用上游 `BottomNavigationSettings`）。
- `AuthenticatedAppShell` 的 `when(section)` 增加 `DDL -> ddlContent?.invoke(bridge)`；`androidApp` 构造 `bridge` 并传 `:ddl` 根 composable。
- 上游 `App()` 新参数有默认值 `null`，不传时上游行为不变（便于上游升级重放补丁）。

### 5.5 与上游"手动作业"（v2.0.4 新增）的关系

- 上游 `ManualAssignment`（id、courseId/courseName、title、project、dueEpoch、completed、revision、deleted，按账号存本机，可选 Site 同步）是"精简版手动 DDL"。
- 结论：**DDL 仍是独立完整的任务中心**（类型/优先级/checklist/批量周/顺延/考试导入/日历/通知等上游没有的），并把上游手动作业当作一个只读导入源（`source="manual"`, `sourceKey="manual:<id>"`），可在导入中心一键拉进 DDL；不反向写回上游，避免双写冲突。若你后续想合并两者，可再定。

---

## 6. UI 升级方案

### 6.1 底座：直接用上游 v2.0.4 的 Material 3 Expressive

| 维度 | 上游已具备（`feature/theme` 等） | 我们的用法 |
|---|---|---|
| 外观 | Material 3 Expressive：壁纸取色 + 15 组配色、交大蓝默认、边栏背景模糊、液态玻璃按钮、Expressive 形状/表面 tokens（`MonetColorScience/MonetPalettes/ExpressiveTokens/ExpressiveSurfaces`） | 原样继承；DDL 页面只用 `MaterialTheme.colorScheme` 与 Expressive token，不写死颜色 |
| 动态取色/深浅 | 设置 → 外观 | 自动生效 |
| 自适应 | Compact / Medium / Expanded 三档、侧边栏 | 自动获得；DDL 在 Expanded 用"列表 + 详情"双栏 |
| 动效 | `MotionScheme`、减少动效开关 | DDL 动画遵守 `LocalReduceMotion` |
| 无障碍 | 语义/大字体/高对比 | DDL 每行补 `contentDescription`，触控目标 ≥48dp |

### 6.2 DDL 页面 UI 规格（Expressive 版）

1. **顶部**：大标题 `DDL` 随滚动折叠；副标题"共 N 条 · M 条逾期"；右侧"添加"主按钮（Expressive FAB/圆形按钮）+ 考试导入图标。
2. **今日进度**：细进度条/环形"今日 3 项 · 已完成 1"。
3. **筛选**：分段按钮（全部/逾期/今日/本周/已完成）+ 可横滑的课程/类型 `FilterChip`。
4. **粘性分组列表**：`LazyColumn` + 自定义 `stickyHeader`（今日截止 / 已逾期 / 明天 / 本周稍后 / 更晚 / 已完成），组头右侧条数。
5. **任务卡片**（Expressive 大圆角、色调容器）：左侧圆形勾选（触感反馈）；标题 2 行 + 课程色条/课程名 · 类型 tag · 优先级小旗；右侧相对截止文案按 urgency 着色；底部 checklist 小进度；左滑"顺延"（仅逾期）、右滑"完成"（`SwipeToDismissBox` + 撤销 Snackbar）；组内长按拖拽排序（写 `sortOrder`）；完成"划掉→收起→落入已完成"动画（`animateItem`），全部完成时轻量庆祝。
6. **添加/编辑**：`ModalBottomSheet`（可展全屏）分节：标题/类型片（内置 3 种 + "+"自定义）/课程选择/日期时间选择器（M3 `DatePickerDialog`+`TimePicker`）/优先级分段/备注 + Checklist（勾选、删除、模板 chip）/「按教学周批量」折叠（星期、周次网格、快捷预设、跳过放假提示、"将创建 N 条"预览）。
7. **详情**：底部弹层（Compact）或右栏（Expanded）：大标题、倒计时胶囊、信息表、可勾选 Checklist、底部操作条（完成 / 编辑 / 顺延 / 日历 / 删除）。
8. **导入中心**：底部弹层，来源 tab（课程平台 / 物理在线 / CITEL / 考试 / 手动作业 / 物理实验），显示"可导入 N · 已导入 M · 无法转换 K"，预览勾选 → "导入 N 条"；来源右上角"取消该来源导入"；自动同步开关。
9. **空态**：插画 + "记下第一条截止时间"；筛选无结果"清除筛选"。
10. **触感与细节**：勾选/完成 haptic、长按菜单、`AnimatedContent` 切换筛选。

---

## 7. 里程碑与排期（P0–P6）

| 阶段 | 内容 | 验收 | 估时 |
|---|---|---|---|
| **P0 骨架接入** | 用 `latest-v2.0.4/multiplatform` 替换 `android-native`：只留 `:shared :androidApp`（+ 后加 `:ddl`）；删 apple/ios/desktop 源集与 target；改 `applicationId`/命名空间/应用名/图标、minSdk 28→26、去掉强制签名段改用自己 keystore、关闭上游自更新检查；首次联网拉依赖并 `assembleDebug` | 本机产出可安装的 APK | 1–2 天 |
| **P1 过渡测试包（上游全套、无 DDL）** | 真机安装、登录（SM2，验证码手动）、逐个点开 首页/课表/成绩/考试/作业/作业聚合/CITEL/物理在线/物理实验/教室/课件/课程回放/图书馆/邮箱/手动作业/设置；`commonTest` 跑通；修适配问题 | 过渡包交付给你真机验证（可先行发布/自测） | 1–2 天 |
| **P2 DDL 数据层** | `:ddl` 模块：Room v2（tasks 扩列、task_types、ddl_calendar_links、settings）、Migration(1,2)、Repository；纯函数移植 `ddlSections/taskChecklist/ddlDraft` + JVM 单测 | 单测 ≥30 全绿 | 2–3 天 |
| **P3 DDL 界面全功能** | 列表/分组/筛选/动画/滑动/拖拽/清空、表单（类型池/批量按周/checklist/模板）、详情、导入中心（6 来源 + 取消导入 + 自动同步）、顺延 | 对照 §5.1 逐条打勾 | 4–5 天 |
| **P4 集成联动** | 上游补丁 #1–#4（DDL 入口/路由/底栏/首页卡片）；`DdlHostBridge` 适配 homework/phyvlab/citel/exam/manual/lab 与校历；CITEL upsert/自动同步/自动完成；CalendarContract + WorkManager 通知 + ics | 作业页导入进 DDL 页；首页显示最近 DDL | 2–3 天 |
| **P5 UI 精修** | Expressive 风格走查、折叠大标题、粘性分组、卡片/空态/动效、双栏、无障碍、小组件（可选） | 设计走查通过 | 2–3 天 |
| **P6 验收发布** | 回归清单（§8）、切 `com.bjtu.helper` + `bjtu-helper-release.jks` 签名、LICENSE/NOTICE、README | release APK + 验收记录 | 2 天 |
| | **合计** | | **14–20 个工作日** |

---

## 8. 验收清单（真机）

**过渡包（P1）**
- [ ] 安装启动，Material 3 Expressive 外观正常（浅/深/壁纸取色/15 配色切换）
- [ ] 学号 + 密码登录（SM2）成功；遇到验证码可手动输入；记住密码自动登录；退出清凭据
- [ ] 首页（课程/日程/截止提醒/数据变动/小花）、课表（当前周/放假周/切周）、成绩（筛选/均分）、考试安排
- [ ] 课程平台作业（列表/筛选/忽略/搜索/附件下载/上传提交）、CITEL（独立账号/作业/报告/代码/折扣提醒）、物理在线（校园网）、物理实验同步
- [ ] 教室查询/人数估计、课件下载、课程回放在线播放、图书馆、邮箱、手动作业、更新日志、设置
- [ ] TLS 正常（学校漏发中间证书的 mis/mail 能通）；无崩溃；退出/重进登录态保持
- [ ] 上游自更新检查不会把我们导向"交大自由行"安装包

**DDL 全功能（P4 后）**
- [ ] 增删改查、优先级、类型、课程关联、备注与 checklist（模板/勾选/删除）
- [ ] 五档分组顺序与计数；5 个 tab；课程/类型 chips 与自愈；筛选状态重启保留
- [ ] 完成动画/撤销/失败回滚；连勾 3 条不串；取消完成
- [ ] 逾期顺延（保留时间）；上移/下移/拖拽排序
- [ ] 批量按教学周：星期、周次预设、跳过放假周、周次前缀、上限 30
- [ ] 导入：6 来源预览→写入→重复不重复；CITEL 改期就地更新；取消导入只删该来源；已提交/已忽略作业规则；无截止时间 unresolved
- [ ] 加入日历（授权/拒绝/更新/去重）；导出 ics；DDL 通知；首页最近 DDL 卡片；底栏可配 DDL
- [ ] 深色、动态取色、字体放大 1.3x、横屏/平板不破版

---

## 9. 风险与对策

| 风险 | 可能性 | 影响 | 对策 |
|---|---|---|---|
| 新版本依赖（Kotlin 2.4.10 / AGP 9.1.1 / Gradle 9.3.1 / CMP 1.12.0-beta03 / material3 alpha / navigation3 1.1.1 / sqldelight 2.3.2 / ktor 3.5.1 / okhttp 5.3.2）首次下载慢或个别坐标拉不到 | 中 | 阻塞 P0 | settings 已配 google()/mavenCentral()；必要时临时加阿里云镜像；不行再验证网络/代理。上游 CI 用同一组版本，坐标一定存在 |
| minSdk 降到 26 编不过（依赖清单合并要求 28） | 中 | 影响旧机覆盖 | P0 实测；若被迫，按 §10 决定是否接受 28 |
| 上游"检查更新"指向交大自由行 release | 高（不改必现） | 用户被误导安装他家 APK | P1 关闭/改更新源；验收项已列 |
| 上游包名/签名/图标替换遗漏导致与旧包冲突 | 低 | 安装失败 | 过渡包用 `com.bjtu.helper.native`（不覆盖旧 WebView 版）；正式包切 `com.bjtu.helper` 用 `bjtu-helper-release.jks` |
| 上游携带的远程功能（私人 Site / Cloudflare Worker、AI 助手、ChatGPT 插件）被误触发上传 | 低 | 隐私 | 默认不配对即不上传；P1 确认设置项默认关闭；必要时在设置隐藏这些入口（记入 PATCHES） |
| `:ddl`（androidx Compose + Room）与 `:shared`（Compose MP）同工程依赖版本冲突 | 中 | 编译/运行期 | `:ddl` 不引自己的 compose BOM，material3/runtime 走 androidApp 传递；若冲突，用 `resolutionStrategy` 锁上游版本 |
| 删 appleMain/desktopMain 后 commonMain 仍有对 desktop/ios 的引用 | 中 | P0 编译错 | 逐文件排查；上游 expect/actual 在 androidMain 有完整实现；commonTest 里非 Android 的测试类保留不影响 debug 单测 |
| 手动作业与 DDL 双写冲突 | 低 | 数据不一致 | 只做单向导入（§5.5），不反向写上游 |
| 两套数据库（SQLDelight 缓存 + Room DDL） | 低 | 维护成本 | 物理隔离；DDL 只通过 `DdlHostBridge` 读上游模型快照 |
| 上游后续升级（2.0.5 已在开发） | 中 | 升级成本 | 补丁仅 3–4 处记 `PATCHES.md`；版本标签 `v2.0.4-Expressive` 固定 |

---

## 10. 决策与待确认

**已确认（2026-12-22 第二轮）**：① minSdk 接受 26；② 允许联网拉依赖 / 从上游 GitHub 取材料；③ DDL 独立 Room 库；④ 先发"上游全套、无 DDL"过渡测试包；⑤ 采用最新发布 `v2.0.4-Expressive` 作为基线（而非 v1.8.5 快照）。

**唯一待确认（P0 实测后才有的问题）**：若把 `shared`/`androidApp` 的 minSdk 从 28 降到 26 后编译/清单合并失败，是否接受 **28（Android 9.0，2018）**？收到你"可以"之前我会先用 26 尝试；如果 28 只是上游声明而无硬约束，就保持 26。

---

## 附录 A：v2.0.4-Expressive 实测数据

- 检出位置：`.rea/upstream/latest-v2.0.4`（git worktree at tag `v2.0.4-Expressive`，commit `e9bee6cd`）
- `shared/src` 各源集：commonMain 382/91,178；androidMain 45/3,912；mediaJvmMain 9/1,043；appleMain 4/316；iosMain 54/6,010；desktopMain 66/6,886；commonTest 179/24,497；desktopTest 183/33,634；iosTest 4/216；合计 926 文件 / 167,692 行
- `androidApp`：24 个 Kotlin 文件 / 3,634 行 + 完整 res（mipmap 多套图标、values/values-night/values-v31、xml）
- Android 构建参数：compileSdk 36、minSdk 28、targetSdk 35、JVM 17、versionCode 49、versionName `2.0.4-Expressive`、ABI 默认 arm64-v8a（`BJTU_ANDROID_ABIS` 可加 x86_64 用于模拟器）
- 上游 host 组件：`MainActivity`(94)、`BjtuApplication`(8)、`AndroidAppRuntimeOwner`(37)、`AndroidAuthenticatedSessionRegistry`(60)、`AndroidEdgeToEdge`(28)、`AndroidExternalUrls`(16)、`AndroidFileGateway`(562)、`AndroidRefreshRate`(111)、`NativeDetailActivity`(110)、`live/CourseLiveUpdates`(498)、`playback/*`(429)、`update/*`(462)、`widget/*`(1,085)
- 上游 commonTest 179 个测试文件 / 24,497 行可直接作为回归护栏

## 附录 B：旧 M0 代码去留

| M0 文件 | 处置 |
|---|---|
| `school/*`（SchoolTrust/SchoolHttp/Sm2Crypto/SsoClient/BksyClient/TimetableImporter） | 全部由上游 `auth/network/data*` 取代（含 TLS 自动补链、SSO SM2） |
| `domain/Core.kt`、`data/Entities/AppDatabase/HelperRepository`、`ui/DdlScreen` 等 | 迁入 `:ddl` 并升级（schema v2、界面按 §6.2 重写） |
| `MainActivity.kt`、`AndroidManifest.xml`、`network_security_config.xml` | 替换为上游 `androidApp` 的版本（后者已包含更全的明文白名单与权限） |
| 单元测试 `ParsersTest/CoreTest/Sm2CryptoTest` | `CoreTest` 迁入 `:ddl`；解析器/加密由上游 commonTest 覆盖 |

## 附录 C：P0 执行记录（2026-12-22 完成）

- `android-native/` 已替换为上游 v2.0.4-Expressive 基线（旧 M0 工程整目录备份在 `.rea/backup/m0-android-native`）：
  `settings.gradle.kts`（仅 `:shared` `:androidApp`）、`build.gradle.kts`、`gradle.properties`、`gradle/libs.versions.toml`、Gradle 9.3.1 wrapper、`shared/`（commonMain + androidMain + commonTest；`mediaJvmMain` 9 个文件并入 androidMain）、`androidApp/`、`LICENSE`、`PATCHES.md`、`licenses/THIRD_PARTY_NOTICES.md`、`local.properties`。
- 构建脚本改动：`shared` 去掉 desktop/ios 目标与 Apple 源集，`minSdk 26`，`withHostTestBuilder {}` 启用 host test；`androidApp` `applicationId=com.bjtu.helper.native`、`namespace` 不变、`minSdk 26`、`versionCode 1` / `versionName 2.0.4-p0-transition`、去掉上游强制 keystore 校验与 4 个签名 secret（暂用默认 debug 签名）、关闭 ABI splits（通用 APK）。`strings.xml` 应用名 →「交大小助手」。
- 补丁 P0-1（关闭上游自更新）：`LoginRuntimeContext.kt` 与 `AppDataGraph.kt` 共 3 处 `AppUpdateChecker.fetchLatest(...)` 替换为 `AppUpdateChecker.Result.Unavailable`；`AppUpdateChecker.kt` 本体未动。
- 环境实测：JDK 25.0.3 + Gradle 9.3.1 + AGP 9.1.1 + Kotlin 2.4.10 可用；**minSdk 降到 26 编译/合并清单无任何阻碍**；首次依赖下载一次成功（未加镜像）。
- 验证：`:androidApp:assembleDebug` 成功；`:shared:testAndroidHostTest` **180 个测试套件 / 1182 个用例全部通过（0 失败 0 跳过）**。
- 产物：`android-native/dist/交大小助手-原生过渡-2.0.4-p0-debug.apk`（22,845,322 字节；包名 `com.bjtu.helper.native`，minSdk 26 / targetSdk 35 / compileSdk 36，label 交大小助手，native-code: arm64-v8a / armeabi-v7a / x86 / x86_64）。
- 待你做的 P1（真机验证）：安装过渡包 → 登录（SM2，验证码手动输入）→ 逐页走 §8 过渡包清单 → 把问题反馈给我。P0 未改图标（仍是上游图标），也未接入自有更新源。

## 附录 D：P1 执行记录（2026-12-22 完成）——底栏四模块 + DDL 全功能模块

**背景**：P0 真机反馈“课程平台作业无法读取（暂不处理），其他功能无异常”；你要求把底栏默认改为 **首页 / 课程表 / DDL / 应用**（保留底栏可更换），DDL 相关功能直接照搬交大小助手（web/M0 版）。

### D.1 底栏改造（shared 壳层，补丁 P1-1…P1-8）
- `AppSection` 新增 `DDL("DDL")`；`bottomNavSections(showPhyVlab)` 默认改为 `HOME / SCHEDULE / DDL / MORE`；`bottomNavSections(preferences)` 逻辑不变（`bottomNavigationItems` 为 null 走默认，否则取用户所选 ≤4 项），DDL 自动进入 `bottomNavigationCandidates`，所以设置页「底栏」仍可拖动换位、移出、加回（DDL 可被换成 GRADES / HOMEWORK / EXAMS / MAILBOX… 任意候选项）。
- `App()` 新增可选参数 `ddlContent` / `ddlHostBridge`，以 `LocalDdlContent` / `LocalDdlHostBridge` 注入 `LoginRoute`；`ShellDestinations` 的 `AppSection.DDL` 分支用 `DestinationPage(title="DDL", scrollUnderTopBar=true)` 承载 DDL 界面（未注入时显示占位）。
- 底栏 DDL 图标（Canvas 清单图标）、应用页 DDL 图标色（陶土橙）、`AccountRefresher` no-op 分支、`AuthenticatedSession.manualAssignmentsSnapshot()` 均已补齐。
- 已有底栏自定义偏好的用户：这次不会强行覆盖（`bottomNavigationItems != null` 时沿用旧选），到「应用 › 设置 › 底栏」把 DDL 加进去或重置即可；未自定义过的新装/重置即四模块默认。

### D.2 `:ddl` 新模块（独立 Room 库 `bjtu-local.db` v2 + androidx Compose，补丁 P1-9…P1-18）
- 领域规则逐条移植自 web 版（`lib/ddlSections.ts`、`lib/taskChecklist.ts`、`server/src/ddlDraft.ts`、`server/src/ddlImport.ts`）：分组顺序 今日→逾期→明天→本周稍后→更晚→已完成；相对截止 5 档；自然键去重 `标题|日期|时间`；来源键 `source:id` 映射表 `ddl_import_links`；已链接就地更新（保留优先级/完成状态）、未链接先认领再新增；平台已完成/已提交 → 链接 DDL 自动勾选；取消导入按来源删除。
- 功能：统计三格（待办/逾期/今日，点击筛选）、状态 tab（待办/逾期/已完成/全部）、课程/类型/搜索筛选、三种排序（截止/优先级/手动 ↑↓）、新建/编辑（标题、内置+自定义类型池≤12、课程选择或手输、日期/时间快捷 chip + 校验、优先级、备注、清单）、清单步骤（`- [ ]` 行解析、勾选、增/删、两套模板「实验报告三步 / 大作业拆分」）、顺延 +1/+3/+7 天、标记完成/恢复、清空已完成、删除确认、导入中心（课程平台作业 / 物理在线 / CITEL / 考试 / 手动作业 五个只读来源，逐条勾选、已导入标记、跳过原因、取消导入）、按教学周批量创建（周一+星期偏移、自然键去重、可选写日历）、可选写入系统日历（事件 + 提前 30 分钟提醒，可移除/重同步；清单权限按需申请）。
- UI：DDL 自有 Expressive 配色（陶土橙 `#B4552E` / 暗色 `#F0A98C` 亮暗两套 M3 colorScheme）、圆角任务卡、标签、分段进度条、底部弹层；顶部按 `LocalTopBarClearance` 避让壳层玻璃顶栏。
- 技术上验证了 **KSP 2.3.16 + Kotlin 2.4.10 + AGP 9.1.1 + Room 2.8.5** 可用（替代原计划的兼容性未知项）；Room v1→v2 采用 `fallbackToDestructiveMigration(true)`（M0 库无业务数据）。

### D.3 宿主桥（androidApp，补丁 P1-19…P1-22）
- `AndroidDdlBridge.build()` 五个只读 provider 读当前会话快照：作业（`isHomeworkSubmitted`、`parseSchoolLocalDateTime`）、物理在线（`allActivities/activities`、`dueTimestamp` 秒 → 北京时间）、CITEL（`tasks`、`CitelTask.completed`、`dueTime`）、考试（`parseExamCalendarTime`，已开考过的不再生成）、手动作业（`manualAssignmentsSnapshot()`、`dueEpoch`）；课程名取课表；教学周取 `academicWeeks/homeAcademicWeeks.startDate`。
- 不改平台数据、不额外发请求；「课程平台作业」仍受学校接口影响（按你的意见暂不处理）。

### D.4 验证与产物
- `:androidApp:assembleDebug` 成功；`:shared:testAndroidHostTest` 更新 8 个旧默认底栏断言后 **180 套件 / 1182 用例全部通过**（补丁 P1-23，`.tmp/p1-test-2.log`）。
- 产物：`android-native/dist/交大小助手-原生-2.0.4-p1-ddl-debug.apk`（22,556,824 字节；versionCode 2 / versionName `2.0.4-p1-ddl`；包名 `com.bjtu.helper.native`；minSdk 26 / targetSdk 35；label 交大小助手；含日历权限）。
- 真机重点验证清单：① 默认底栏是否为 首页/课程表/DDL/应用（若旧自定义偏好生效则到设置页重置）；② DDL 新建/勾选/顺延/清单模板/编辑/删除；③ 导入中心五个来源的读取与导入、跳过原因、取消导入；④ 按教学周批量（先在课程表同步一次）；⑤ 写入系统日历的权限询问与事件提醒；⑥ 「应用 › 设置 › 底栏」换位/移出/加回 DDL。
- 后续（P2）：首页/应用页 DDL 概览卡片、本地通知提醒（WorkManager/通知）、P5 图标与入口清理、P6 正式签名与包名。
---

## 附录 E：P1 真机反馈排查与 P1.1 修复记录（2026-12-22）

### E.1 反馈 1/2/3/4 的定位结论
- **DDL 页与其他页面风格不同、换色后显示 bug（已修，P1.1）**：`ddl/.../ui/DdlTheme.kt` 原本自建 `MaterialTheme(lightColorScheme/darkColorScheme)`（陶土橙）并用 `isSystemInDarkTheme()` 判断深浅，覆盖了上游 `App.kt` 里 `PlatformAppTheme`（`resolveColorScheme` + 色卡/动态取色/纯黑/深浅模式）解析出的配色 → 换色不生效、切应用内深浅时 DDL 仍按系统深浅显示、`surfaceContainer` 等 token 与上游 `contentCard/nestedSurface/controlSurface` 语义错位。修复见 E.2。
- **课程平台作业无法读取 + 课件下载「该资源地址不在允许的学校通道范围内」（同源，待学校侧链路确认）**：`HomeworkScreen.kt:519`、`CoursewareScreen.kt:1005/1023`、`PlaybackWorkspace.kt:910` 共用文案，来源是智慧教学通道 `SECURE_CHANNEL_UNAVAILABLE`（握手白名单/资源同源校验失败）。开发机 2026-12-22 实测证据：
  - `https://bksycenter.bjtu.edu.cn/oauth2.ashx` → 302 `?action=getLoginInfo` → 302 `https://cas.bjtu.edu.cn/o/authorize/?response_type=code&client_id=…&redirect_uri=http://bksycenter.bjtu.edu.cn/oauth2.ashx&state=…`（CAS OAuth2）。
  - `https://bksycenter.bjtu.edu.cn/NoMasterJumpPage.aspx?URL=jwcZhjx&FPC=page:jwcZhjx` → 302 `https://bksycenter.bjtu.edu.cn/CommonLogin.aspx`（JS 跳 `/jump.html` 提示先登录教务处）→ 200（旧版是直接 302 到 `oauth2.ashx`）。
  - 旧明文网关 `http://123.121.147.7:88/ve/...` 仍存活（`qx_kl.jsp` → `/ve/Timeout.jsp`，`index.shtml` → `/ve/Timeout.jsp`），`https://bksycenter.bjtu.edu.cn/ve/...` 返回 IIS 404。
  - 上游 v2.0.4 `SmartPlatformHandshake.followPortal` 只放行 bksycenter 的 `/oauth2.ashx`、`/NoMasterJumpPage.aspx`，`followSmartHandshakeRedirects` 只放行 `http://123.121.147.7:88` 与 `cas/mis.bjtu.edu.cn`；`SmartPlatformEndpoint.acceptsResourceUrl` 旧明文要求 `http://123.121.147.7:88/ve/` 同源。学校认证入口迁移后必然走到 `SECURE_CHANNEL_UNAVAILABLE`。需真机 logcat 或新版链路抓包后再改白名单/握手（不盲目放宽）。
- **课程表无法读取并打开（待定位）**：课表主数据走 `https://aa.bjtu.edu.cn/course_selection/...`（非智慧平台；上游注释记录 2026-12-14 aa 部分节点把课表路径 404），失败枚举 `NETWORK / SESSION_EXPIRED / MALFORMED_RESPONSE / CACHE`，界面文案分别「同步失败，正在显示本地课表」「教务会话已失效…」「教务课表页面结构已变化，暂时无法解析」「本地课表缓存操作失败」。P1 改动未触碰课表数据路径与缓存（上游缓存库 `bjtuselfservice_cache.db` 与 DDL 的 `bjtu-local.db` 物理隔离），也未发现枚举序号依赖。需真机截图/同步详情原文确认是学校侧还是会话问题。

### E.2 P1.1 修复内容（补丁 P1-24…P1-26）
- 去掉 DDL 自建 `MaterialTheme`：`DdlTheme` 改为透传，全部颜色取环境 `MaterialTheme.colorScheme`（自动跟随色卡/动态取色/纯黑/深浅模式）。
- `DdlTheme.kt` 新增 `ddlIsDarkSurface / ddlPageCanvas / ddlContentCard / ddlNestedSurface / ddlControlSurface`（复刻上游 `ExpressiveSurfaces.kt`，按 `background` 亮度 `< 0.18` 判断深浅）；`urgencyColor` 改为从配色派生（逾期=error、今日=primary、明日=tertiary、本周=secondary、其它=onSurfaceVariant）。
- `DdlRoot.kt`：任务卡 `ddlContentCard()` + 18dp 圆角 + `typography.titleSmall`；统计卡 `ddlNestedSurface()` + typography；下拉 chip 未选中 `ddlControlSurface()` / 选中 `secondaryContainer`；弹层 `surfaceContainerLow` + `typography.titleLarge`。

### E.3 产物与验证
- `:androidApp:assembleDebug` 成功（`.tmp/p1-fix-build-1.log`）；新包 `android-native/dist/交大小助手-原生-2.0.4-p1.1-ddl-debug.apk`（22,556,832 字节，SHA-256 前缀 `33838525232B3F68`，versionCode 3 / versionName `2.0.4-p1.1-ddl`，minSdk 26 / targetSdk 35，包名 `com.bjtu.helper.native`）。
- 未改 shared，单测沿用 P1 的 180 套件 / 1182 用例全过结果。
- 真机复验清单：① DDL 页在默认蓝色、换其它色卡、动态取色、纯黑、深/浅色切换下与首页/课程表配色一致；② DDL 各类弹层（详情/编辑/导入/类型/按周批量）在深色下无白底或看不清；③ 课程表页点右上「同步失败/已同步」看同步详情原文并截图；④ 作业/课件下载复测（若仍报「该资源地址不在允许的学校通道范围内」，需提供 logcat 或告知学校智慧教学平台是否改过登录入口）。

## 附录 F：P1.2 真机反馈修复（底栏默认 / 新首页 / 应用分类 / 教务同步）

### F.1 四项反馈与处理

| # | 用户反馈 | 根因 | 处理（补丁） |
|---|---|---|---|
| 1 | 底部默认没有改过来，打开应用仍只有「首页」「应用」 | 上游 `CacheStore.prepareRedesignPreferencesInAccount()` 首次运行把 `BOTTOM_NAVIGATION_ITEMS` 写成空串；`bottomNavSections(preferences)` 只对 `null` 回退默认，对「非 null 的空列表」不回退 | `bottomNavSections(preferences)` 把空列表也视为未自定义，回退 `首页 / 课程表 / DDL / 应用` 四格默认（P1-27）。已装旧包用户无需清数据，重启应用即生效；设置 → 底栏仍可自由换位/增删（P1-28 起命令总线接通） |
| 2 | 首页 UI 改成交大小助手首页那样 | 原生首页仍是上游 `HomeWorkspace`（问候 + 今日课程 + 作业/考试列表） | 新增 `HomeHostBridge` 协议与 `:ddl` 的 `AssistantHomeRoot` 三段式首页（P1-29、P1-30、P1-33、P1-34）：顶部问候 + 教学周/日期、「此刻」NowCard（正在上课/下一节/明天第一节/本周无课/空课表 + 倒计时 + 进度条）、「接下来」议程（课程 + DDL + 考试混排，筛选 全部/课/作业/考试，5 条 + 展开全部）、「本周」概览（待办/逾期/完成率 + 进度条）。数据：课程来自上游课表快照，考试来自 `examScheduleModel`，DDL 来自 `:ddl` Room |
| 3 | 对应用页进行分类 | `MoreWorkspace` 是单层扁平网格 | 按 web 版 `APP_CATEGORIES` 分「学习 / 校园服务 / 工具」三组并加分组标题（P1-31）。分类映射：学习=课程表/DDL/考试安排/作业/课件/回放/校历/物理在线/物理实验同步/演示实验/CITEL/手动作业；校园服务=校园卡/校园网/邮箱/图书馆/教室查询/教室人数估计；工具=成绩单下载/设置/更新日志/Agent 插件 |
| 4 | 原生教务平台无法读取，按交大小助手 web 方案同步 | ① `linkAcademicSystem()` 要求落地页精确等于 `https://aa.bjtu.edu.cn/notice/item`，比 web 版 `mis.ts aaLogin()` 的「主机为 aa.bjtu.edu.cn」严格，可能把成功当失败，后续课表请求没带上教务会话；② `fetchSchedule()` 对两张课表页任一出错即整体失败（与注释「两页都失败才失败」不符），web 版只抓一页 | ① 落地校验放宽为 `https://aa.bjtu.edu.cn` 主机 + 2xx/3xx；② 两张课表页独立 `Result` 容错，任一成功即出快照，两页都失败才按 SESSION_EXPIRED → MALFORMED_RESPONSE → NETWORK 报错（P1-32） |

### F.2 产物与验证

- 构建：`:androidApp:assembleDebug` 成功（`.tmp/p12-build-3.log`）。
- 产物：`android-native/dist/交大小助手-原生-2.0.4-p1.2-home-debug.apk`（22,622,364 字节，SHA-256 前缀 `69B6737F6C2FFB58`，versionCode 4 / versionName `2.0.4-p1.2-home`，minSdk 26 / targetSdk 35，包名 `com.bjtu.helper.native`）。
- 单测：`:shared:testAndroidHostTest` **181 套件 / 1187 用例全过（0 失败 0 跳过）**（`.tmp/p12-test-1.log`），含新增的 3 个课表容错用例与 2 个首页周简报用例。
- 真机复验清单：① 底栏默认应为 首页 / 课程表 / DDL / 应用 四格（老用户不用清数据），设置 → 底栏 可换位/增删；② 首页应出现问候语 + 此刻卡片 + 接下来（筛选 chips、展开全部）+ 本周概览，切深浅色/换色卡后与其它页面配色一致，点「去课程表页 / 加一条 DDL / 本周概览」能跳到对应一级页；③ 应用页出现 学习 / 校园服务 / 工具 三个分组标题；④ 课程表页下拉刷新，观察是否能读到课表；若仍失败，点右上同步态胶囊看失败枚举（SESSION_EXPIRED / MALFORMED_RESPONSE / NETWORK）并截图反馈。

---

## 附录 G：P1.3 交付 —— 课表交大小助手样式 / 课程评价 / 个人中心 / 外观 6 色（2026-12-22）

### G.1 五项需求的落地方式

| # | 用户需求 | 落地方案（补丁） | 交互入口 |
|---|---|---|---|
| 1 | 课程表页改为交大小助手的样式，不用上游现在样式 | 新增 `ScheduleHost.kt`（`buildScheduleWeekView` 复用上游 `HomeSchedule` 口径）+ `:ddl` `ScheduleRoot.kt`：周次摘要、日视图（7 天胶囊 + 课程卡，默认）、周视图 `WeekGrid`（左轴三行制、午休/晚休通栏带、同色低饱和课程块、叠课并排、今天列「现在」红线）、周次选择器（教学周 + 放假周 + 回到本周）、同步/外观按钮。`App(...)` 注入 `scheduleContent/scheduleHostBridge`，`ShellDestinations` 的 SCHEDULE 分支优先渲染新页面（未注入回退上游旧页）（P1-41、P1-42、P1-43） | 底栏「课程表」 |
| 2 | 加入课程评价功能（预留后端接口） | 新增 `feature/review/CourseReviewGateway.kt`：查询/摘要/资格/提交/有用投票/举报/删除契约 + 12 个课程标签、12 个老师标签，默认 `Unavailable` 实现；`:ddl` `CourseDetailSheet`（课程信息 + 评价摘要 + 课程/老师双 tab + 最有用/最新 + 评价卡 + 有用投票 + 加载更多 + 写评价表单）；`HttpCourseReviewGateway` + `CourseReviewConfig.BASE_URL`（留空 = 离线显示「评价服务尚未接入」，填入服务地址即按 web `/api/evaluations/*` 接口生效）（P1-41、P1-42） | 课表页点任意课程卡 |
| 3 | 应用页上方增加个人中心，设置改到个人中心 | `MoreWorkspace` 顶部渲染 `ProfileEntryCard`（头像首字 + 昵称 · 学号 + ›）；新增 `PersonalCenterRoute`（原生二级页白名单 / 标题 / 壳内栈全部接入）；新增 `PersonalCenterWorkspace`（账号卡、外观、应用设置入口、我的、数据与隐私、更新日志与版本、退出账号）；应用网格移除「设置」「更新日志」两个 tile（P1-38、P1-39、P1-40） | 应用页顶部卡片 |
| 4 | 交大小助手设置与原生设置互补融合 | 个人中心负责：主题模式（跟随系统/浅色/深色）、主题配色 6 色圆点直接切换、进阶外观入口（预览/纯黑/液态玻璃/配色风格）、更新日志、版本、数据隐私说明、退出账号；原生「设置」页继续负责：底栏显示、启动与同步、作业聚合、错峰时间、小花台词、物理/CITEL 账号、Agent 插件、更新源、空间占用、清除缓存/数据、卸载前清理、退出登录（P1-38、P1-39） | 个人中心 → 应用设置 |
| 5 | 删去外观多余主题配色，用交大小助手配色 | `MonetPalettes.all` 15 → 6：交大蓝（默认/海蓝）、威尼斯礁湖（青绿）、议会大厦（紫罗兰）、山茶粉紫（玫红）、日出·印象（橙柚）、睡莲（青柠）；删除壁纸取色磁贴；未知/已下线旧 id 一律回退交大蓝（不再落到动态取色）；外观页色卡网格改 2 行 × 3 列（P1-36、P1-37） | 个人中心 → 外观 / 应用设置 → 外观 |

### G.2 产物与验证

- 构建：`:androidApp:assembleDebug` 成功（`.tmp/p13-build-1.log`）。
- 产物：`android-native/dist/交大小助手-原生-2.0.4-p1.3-schedule-debug.apk`（22,818,972 字节，SHA-256 前缀 `97E9224A9963A127`，versionCode 5 / versionName `2.0.4-p1.3-schedule`，minSdk 26 / targetSdk 35，包名 `com.bjtu.helper.native`）。
- 单测：`:shared:testAndroidHostTest` **182 套件 / 1191 用例全过（0 失败 0 跳过）**（`.tmp/p13-test-2.log`），含新增 `ScheduleHostTest` 4 用例与色卡 / 外观选择测试更新。
- 真机复验清单：① 课程表页应为新样式（顶部「第 N 教学周 · N 门课 · N 天有课」+ 日/周视图切换 + 周次选择器），默认日视图，点周视图能看到网格、午休/晚休分隔带与彩色课程块；② 点课程卡弹出详情，评价区显示「评价服务尚未接入」（未配后端时属预期）；③ 应用页顶部出现个人中心卡片，原「设置」「更新日志」tile 不再出现在网格中，点卡片进入个人中心可切主题模式/6 色圆点/进应用设置/看更新日志/退出账号；④ 外观页只显示 6 张色卡（交大蓝、威尼斯礁湖、议会大厦、山茶粉紫、日出·印象、睡莲），深/浅色、纯黑下配色正常；⑤ 底栏仍为 首页 / 课程表 / DDL / 应用，可在 设置 → 底栏显示 自定义。
## 附录 H：P1.4 交付 —— 设置入口 / 去小花台词 / 同步小圆圈 / DDL 精简 / 课程平台作业 / 更新与关于 + 图标（2026-12-22）

### H.1 六项需求的落地方式

| # | 需求 | 落地方式 | 入口 |
|---|---|---|---|
| 1 | 应用页保留「设置」入口 | `MoreWorkspace` 只过滤「更新日志」（个人中心仍保留），`SETTINGS` tile 回到应用网格；个人中心 → 应用设置 入口不变（P1-45） | 应用 › 设置 |
| 2 | 去掉「小花台词」，只保留打招呼 | 删除设置页「小花台词」行、`FlowerQuotesSettingsScreen.kt`、`FlowerQuotesSettingsRoute`（解析 / 标题 / 壳内栈 / 导航映射）、`HomeScreenModel.refreshQuotesIfDue()` 改空实现；首页按小时的问候语（早上好 / 上午好 / 下午好 / 晚上好）保留（P1-45） | 设置 › 更新与关于 不再出现该行 |
| 3 | 课程平台作业参考交大小助手改造读取 | 实测 `mis.bjtu.edu.cn/module/module/28/` → `/auth/nsso/` → `sso.bjtu.edu.cn/o/authorize/`，旧白名单在 SSO 跳截断。改造：握手放行 `bjtu.edu.cn` 与 `.edu.cn` 学校域名（https/443/无 userinfo，跳数上限 20）；`validateLanding` 先判 SSO 页 → `SESSION_EXPIRED` 再判白名单；作业列表逐门课容错（`SESSION_EXPIRED` 与 `CancellationException` 仍整体失败，全部失败才 `MALFORMED` 保留缓存）；当前学期优先 `currentFlag == 2`（P1-48） | 首页 / 课程平台作业 / 课件 |
| 4 | 首页顶部不要进度条，只留右上角同步小圆圈，点它看详情 | `CompactAppTopBar` / `DestinationPage` 新增 `syncCircleOnly`：首页启用后不再渲染 `LinearProgressIndicator` 与状态胶囊，右上角只留 20dp 圆圈（同步中转圈 / 已同步对勾 / 失败感叹号 + 红点 / 空闲信息图标）；点按弹 `HomeSyncDetailsDialog`（各来源同步结果 + 失败项 + 「立即同步」按钮，对齐 web `SyncStatusButton.tsx`）（P1-47） | 首页右上角 |
| 5 | DDL 页去掉总结与搜索框，保留筛选 / 添加方式 / 四个 tab | `DdlRoot` 删除「待办 / 逾期 / 今日」统计三格与搜索框；保留 待办 / 逾期 / 已完成 / 全部 四个状态筛选 + 课程 / 类型 / 排序下拉 + ＋新建 / 从平台导入 / 按教学周批量 / 类型管理 / 清空已完成（P1-46） | 底栏 › DDL |
| 6 | 「更新与关于」换成交大小助手 + 图标更换 | 官网 `https://bjtuhelper.bond/` 作「相关网页」，「检查更新」改为打开官网；版本信息显示 `交大小助手（原生版）` / `2.0.4-p1.4` / 构建 6；相关仓库保留并补全 交大自由行 NEO（原版）/ AIO（跨平台）/ KMP（上游）；内置更新日志重写为交大小助手 `v2.0.4-p1.4 / p1.3 / p1.2 / v2.0.4` 四版；登录页链接与版本号同步替换；应用图标由 `web/public/icon-512*.png` 生成自适应前景 / 旧版圆角 / 圆形三套五密度，背景色改 `#0e1013`（P1-49、P1-50） | 设置 › 更新与关于；关于交大小助手；桌面图标 |

### H.2 产物与验证

- 构建：`:androidApp:assembleDebug` 成功（`.tmp/p14-build-1.log`、`.tmp/p14-build-2.log`）。
- 产物：`android-native/dist/交大小助手-原生-2.0.4-p1.4-debug.apk`（23,306,313 字节，SHA-256 前缀 `3F378ED2C58A7712`，versionCode 6 / versionName `2.0.4-p1.4`，minSdk 26 / targetSdk 35，包名 `com.bjtu.helper.native`，label 交大小助手）。
- 单测：`:shared:testAndroidHostTest` **182 套件 / 1196 用例全过（0 失败 0 跳过）**（`.tmp/p14-test-1.log`），含 `BundledChangelogTest` 重写、握手白名单 / SSO 落地 / 作业逐门容错 / `currentFlag` 学期选择等新增用例。
- 真机复验清单：① 应用页网格里重新出现「设置」，点击进入设置页；② 设置页与个人中心不再出现「小花台词」字样，首页问候语正常；③ 首页顶部没有横向进度条，右上角只有一个小圆圈，点它弹出同步详情并带「立即同步」；④ DDL 页顶部不再有统计三格与搜索框，筛选与添加入口齐全；⑤ 设置 › 更新与关于：点「检查更新」打开交大小助手官网，版本显示 2.0.4-p1.4（构建 6），相关仓库为交大自由行 NEO / AIO / KMP，更新日志为交大小助手四个版本；⑥ 桌面 / 最近任务里的应用图标变为交大小助手暗底学士帽图标（部分启动器需重启或重装刷新图标缓存）；⑦ 课程平台作业同步一次，失败时点右上角小圆圈看具体来源与提示。


---

## 附录 I：P1.5 — iOS 端准备（iOS 目标 + iosApp 宿主工程 + 云端未签名 IPA 工作流）

### I.1 决策与路线

- 用户选择**方案 A**：无 Mac 环境，走 GitHub Actions 托管的 `xcode-27` 镜像（macOS 27 + Xcode 27.1+，含 iPhoneOS 27.1+ SDK；2026-10-15 已 GA，arm64 托管镜像，公开仓库可直接用）。
- 仓库需推到 GitHub（公开）；上游 iOS job 在同一个镜像上已验证过打包流程。
- 第一版 iOS 范围：`shared` 的全部上游功能 + 我们在 `commonMain` 的改动；**不含 `:ddl` 模块**（Room + AndroidX Compose，Android 专属；对应注入参数为 null 时走上游页面）。

### I.2 改动清单（对应 PATCHES.md P1-52 ~ P1-58）

| 项 | 内容 |
|---|---|
| `shared` iOS 源集 | 从上游 `latest-v2.0.4` 恢复 `appleMain`(4) / `iosMain`(56) / `iosTest`(4)；App Group 与扫码文案改交大小助手；其余为上游原样 |
| `shared/build.gradle.kts` | 恢复 `iosArm64` / `iosSimulatorArm64` / `applyDefaultHierarchyTemplate()`、`BJTUShared` 静态 framework、cinterop `uikitSheet`、`appleMain` 依赖（Ktor Darwin / SQLDelight native）、模拟器测试时区；Android 配置不变 |
| `iosApp/` | 上游 Xcode 宿主全量：`iosApp.xcodeproj`、`Config.xcconfig`、`CourseScheduleWidget` 小组件、`tests`。品牌改为：`PRODUCT_NAME/显示名 交大小助手`、Bundle ID `com.bjtu.helper.native`（Widget `.widget`）、App Group `group.com.bjtu.helper.native`、BGTask `.liveactivity`、`CFBundleVersion 6`（宿主/Widget 一致）、`TEAM_ID` 留空；图标换成交大小助手 1024×1024 不透明图标；新增 `iosApp/README.md` |
| `scripts/` | 上游 4 个 iOS 打包脚本；`sign-ios-sideload-app.sh` App Group 对齐、`require-ios-signing.sh` 去掉团队校验；`gradlew`、`run-with-heartbeat.sh`、`stage-actions-artifact.py` 统一为 LF |
| `.github/workflows/ios-unsigned-ipa.yml` | `workflow_dispatch` + `ios-*` tag；`runs-on: xcode-27`；缓存 + JDK21 + 选 Xcode 27.1+（校验 SDK ≥ 27.1）→ `:shared:linkReleaseFrameworkIosArm64`（75min）→ `xcodebuild`（65min，关闭签名）→ 改名 `BJTUHelper.app` / 可执行文件 / 写 `BJTUPackageBuildID` → ad-hoc 签名 + 校验 → `Payload/` zip 成 `交大小助手-2.0.4-build<N>.0-iOS-unsigned.ipa` → 上传 artifact `ios-unsigned-ipa` |

### I.3 网站 Android 安装包（已完成）

- `web/public/downloads/交大小助手-2.0.apk`（= `交大小助手-原生-2.0.4-p1.4-debug.apk`，23,306,313 字节，sha256 `3f378ed2…`、md5 `a6f0c705…`），`manifest.json` 更新为 versionName 2.0 / versionCode 6 / releasedAt 2026-12-22；构建后 scp 至 `/opt/bjtu-helper/web/dist/downloads/`，公网验证 `/download/manifest.json` 返回 v2.0 / code 6、`/download/latest` 302 到新文件名、APK HEAD 200。

### I.4 验证与后续

- Windows 本机回归：`:androidApp:assembleDebug :shared:testAndroidHostTest` 成功（3m36s），**182 套件 / 1196 用例全过**；iOS 目标配置成功（Windows 上 iOS 编译任务 disabled 属预期）。
- 待办：把仓库推到 GitHub → Actions 运行 `iOS unsigned IPA`（首次冷编译约 40–60 分钟）→ 下载 `.ipa` → SideStore/iLoader 自签装真机验证；如遇编译问题，按日志里心跳定位是 K/N 链接还是 xcodebuild 阶段。