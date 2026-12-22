# iosApp — 交大小助手 iOS 宿主工程

本目录是「交大小助手」iOS 版的 Xcode 宿主工程，配合 `../shared` 的 Kotlin Multiplatform（Kotlin/Native）代码一起构建。

- **来源**：整体移植自 MIT 许可的上游仓库 `JasonZhang1225/BJTUselfService-KMP-Refreshed`（快照 `latest-v2.0.4`，`multiplatform/iosApp`），已按本项目改品牌：显示名 **交大小助手**、Bundle ID `com.bjtu.helper.native`（Widget `com.bjtu.helper.native.widget`）、App Group `group.com.bjtu.helper.native`、BGTask `com.bjtu.helper.native.liveactivity`、应用图标为交大小助手图标（`iosApp/Assets.xcassets/AppIcon.appiconset/AppIcon-v2.png`，1024×1024 不透明 RGB）。
- **版本号**：`CFBundleShortVersionString` = `2.0.4`，`CFBundleVersion` = `6`（宿主与 `CourseScheduleWidget` 必须保持一致，`scripts/sign-ios-sideload-app.sh` 会校验）。
- **第一版范围**：共享模块 `shared` 的全部页面（交大助手全套 + 交大小助手在 `commonMain` 中的改动）。“DDL / 新首页 / 新课表 / 课程评价”在 Android 侧属于 `:ddl` 模块（Room + AndroidX Compose，Android 专属），**iOS 第一版不包含**；`App(...)` 里对应的注入参数为 `null` 时自动走 `shared` 自带页面。

## 目录结构

```
iosApp/
├─ AppIcon-1024.png                 # 图标预览（实际使用的是 Assets 里的 AppIcon-v2.png）
├─ Configuration/Config.xcconfig    # PRODUCT_NAME=交大小助手、BUNDLE_ID、TEAM_ID（留空）
├─ CourseScheduleWidget/            # 课表小组件扩展（WidgetKit）
├─ iosApp/                          # 宿主 App：SwiftUI 入口、Info.plist、entitlements、Assets
├─ iosApp.xcodeproj/                # Xcode 工程（scheme: iosApp）
└─ tests/                           # 宿主侧测试
```

构建时 Xcode 的 Run Script 阶段会 `cd ..` 执行 `./gradlew :shared:embedAndSignAppleFrameworkForXcode`，把 `shared` 链接成静态 framework `BJTUShared.framework` 嵌入 App（配置见 `../shared/build.gradle.kts` 的 `iosArm64` / `iosSimulatorArm64` 目标）。前置脚本 `../scripts/require-ios-signing.sh` 只对模拟器构建做校验，真机/未签名包直接放行。

## 方式 A：GitHub Actions 云构建（推荐，无需 Mac）

工作流：仓库根 `.github/workflows/ios-unsigned-ipa.yml`，运行在 GitHub 托管镜像 `xcode-27`（macOS 27 + Xcode 27.1+，含 iPhoneOS 27.1+ SDK）。

1. 把仓库推到 GitHub（**公开仓库**可直接用 `xcode-27` 托管镜像）。
2. 打开仓库的 **Actions → iOS unsigned IPA → Run workflow**（也可以推一个 `ios-*` 标签触发）。
3. 首次冷编译约 40–60 分钟（Kotlin/Native 链接 iosArm64 框架是大头，上游记录约 37 分钟；之后有缓存会快很多）。
4. 运行结束后在该次运行页底部 **Artifacts → ios-unsigned-ipa** 下载 `交大小助手-2.0.4-build<N>.0-iOS-unsigned.ipa`。

工作流做了什么：`./gradlew :shared:linkReleaseFrameworkIosArm64` → `xcodebuild -project iosApp/iosApp.xcodeproj -scheme iosApp -configuration Release -destination 'generic/platform=iOS' build`（关闭代码签名）→ 把 `交大小助手.app` 改名为 ASCII 的 `BJTUHelper.app`、可执行文件同步改名、写入 `BJTUPackageBuildID` → `scripts/sign-ios-sideload-app.sh` 做 ad-hoc 签名（保留 App Group entitlements，便于 SideStore 重签）→ `zip` 成 `Payload/` 结构的 `.ipa`。

> 产物是**未签名 IPA**，不能直接点开安装：需要侧载工具用你自己的 Apple ID 重签（免费账号 7 天有效），或在 Mac 的 Xcode 里用开发证书重签。若想用正式的开发者证书签名，在上面的 `xcodebuild` 命令里填上 `DEVELOPMENT_TEAM` 并去掉 `CODE_SIGNING_ALLOWED=NO` 等参数即可。

## 方式 B：本地 Mac 构建

环境：macOS + **Xcode 27.1 及以上**（上游 Swift 代码使用了 iOS 27.1 的 API，如 `axisBehavior`、`navigationBarMinimization`，Xcode 26.x 编不过）、JDK 21。在仓库的 `android-native/` 目录下：

```bash
./gradlew :shared:linkReleaseFrameworkIosArm64 --console=plain --no-configuration-cache

xcodebuild \
  -project iosApp/iosApp.xcodeproj \
  -scheme iosApp \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath iosApp/DerivedData \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  build

# 打包（与工作流「Package IPA」步骤相同）
APP="$(find iosApp/DerivedData/Build/Products/Release-iphoneos -maxdepth 1 -name '*.app' | head -n 1)"
rm -rf ipa-stage && mkdir -p ipa-stage/Payload
cp -R "$APP" ipa-stage/Payload/BJTUHelper.app
mv "ipa-stage/Payload/BJTUHelper.app/交大小助手" ipa-stage/Payload/BJTUHelper.app/BJTUHelper
/usr/libexec/PlistBuddy -c 'Set :CFBundleExecutable BJTUHelper' ipa-stage/Payload/BJTUHelper.app/Info.plist
bash scripts/sign-ios-sideload-app.sh ipa-stage/Payload/BJTUHelper.app
(cd ipa-stage && zip -qry -X ../交大小助手-2.0.4-iOS-unsigned.ipa Payload)
```

## 自签安装（iOS 真机）

未签名 IPA 需要用侧载工具重签，上游文档（含 LiveContainer + SideStore + iLoader 的详细图文步骤）见：
`https://github.com/JasonZhang1225/BJTUselfService-KMP-Refreshed/blob/main/docs/iOS-sign-guide.md`

简要流程：电脑装 iLoader → 登录 Apple ID 并把 SideStore/LiveContainer 装到手机 → 手机开启“开发者模式”并信任开发者 App → SideStore 里登录 Apple ID → 用 LocalDevVPN 连接后，在 SideStore 的 MyApps 里加号选择下载好的 `.ipa` 安装。免费 Apple ID 签名的 App 7 天过期，SideStore 可自动续签。

## 注意事项

- 联调时 `TEAM_ID` 故意留空（`Configuration/Config.xcconfig`）；如需真机调试签名，填入自己的 Apple 开发者 Team ID 即可。
- iOS 的 Keychain / 本地缓存使用的是 `shared` 里的 `appleMain`、`iosMain` 实现（文件在上游拷贝时已带入，没改逻辑）。
- 修改品牌或版本号时，宿主 `iosApp/Info.plist` 与 `CourseScheduleWidget/Info.plist` 的 `CFBundleVersion` 必须同步改。