# Android 签名与打包说明（v1.3 起）

> 本文补充 [README.md](README.md)，记录**不依赖 Gradle** 的打包方式与签名密钥信息。
> 起因：服务器只有 1.6GB 内存 / 2 核，Gradle 分发包下载超时；而本项目零第三方依赖，
> 裸 SDK 工具链（`aapt2` + `javac` + `d8` + `apksigner`）完全够用，且快得多。
>
> **2026-10-20 起这套流程已固化成脚本**：[`build-apk.sh`](build-apk.sh)。
> 在装了 Android SDK 的机器上 `./build-apk.sh`（默认读 `app/build.gradle.kts` 里的 6 / 1.5） 即可出包（版本号不传则从
> `app/build.gradle.kts` 读）。下文 §2 是脚本展开后的每一步，保留用于排查。

---

## 一、签名密钥（必须妥善保管）

v1.2 及更早是 **debug 签名**，构建它的 debug keystore 从未进过仓库，已丢失。
因此 v1.3 起使用一把新的 release key：

| 项 | 值 |
|---|---|
| 文件 | [`bjtu-helper-release.jks`](bjtu-helper-release.jks)（与本文件同级） |
| alias | `bjtu-helper` |
| storepass | **不记录在此**，见下方「口令管理」 |
| keypass | 同 storepass |
| 算法 | RSA 2048，SHA256withRSA |
| 有效期 | 30 年（10950 天，至 2056 年） |
| 证书 SHA-256 | `CC:FD:5A:71:78:0F:05:03:16:2F:1A:86:34:41:B4:B6:06:C9:E6:28:86:FC:43:B4:9A:C8:93:A1:E3:99:E3:96` |

### 口令管理（不落盘、不入库）

keystore 口令**不写在任何脚本或文档里**，也已不在 git 历史中。构建时按以下顺序取：

1. 环境变量 `BJTU_KS_PASS`；
2. 本地凭据库：`python scripts/cred-vault.py get android-keystore`
   （scrypt 哈希 + Windows DPAPI 加密，绑定当前用户账户，文件在 `%USERPROFILE%\.bjtu-helper-vault\`）。

`build-apk.py` 自动走这条链；`build-apk.sh` 要求先 `export BJTU_KS_PASS`。
两者取不到口令都会直接报错退出，不会回退到任何硬编码默认值。

> ⚠️ **以后每一个版本都必须用这把 key 签名。** 换了钥匙，用户就必须卸载重装
> （Android 不允许签名不同的 APK 覆盖安装），而卸载会清掉 WebView 的 localStorage
> （登录状态、主题设置）。数据都在服务端，重新登录即可，但体验很差。
>
> ⚠️ **务必把 `.jks` 备份到仓库之外的地方**（密码管理器、私有云盘）。
> 它一旦丢失，以后所有版本都无法覆盖升级。

### 为什么 v1.3 必须换签名

v1.2 的 debug key 是构建那台机器上自动生成的 `~/.android/debug.keystore`，没有随仓库保存。
既然拿不到原钥匙，就只能换新的 —— 这是**一次性代价**，之后保持稳定即可。

---

## 二、不用 Gradle 的打包流程

### 2.1 一次性环境准备

```bash
# JDK：注意必须装 -devel，只装 JRE 没有 javac
dnf install -y java-17-alibaba-dragonwell-devel

# Android SDK 命令行工具
mkdir -p /opt/android-sdk/cmdline-tools && cd /opt/android-sdk/cmdline-tools
curl -LO https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
unzip -q commandlinetools-linux-11076708_latest.zip -d /tmp/x && mv /tmp/x/cmdline-tools latest

export ANDROID_HOME=/opt/android-sdk
export PATH=$ANDROID_HOME/cmdline-tools/latest/bin:$PATH
yes | sdkmanager --licenses
sdkmanager --install "platform-tools" "platforms;android-36" "build-tools;36.0.0"
```

### 2.2 打包（每次发版）

```bash
export ANDROID_HOME=/opt/android-sdk
BT=$ANDROID_HOME/build-tools/36.0.0
AJ=$ANDROID_HOME/platforms/android-36/android.jar
WORK=/tmp/apkbuild
rm -rf $WORK && mkdir -p $WORK/{compiled,gen,classes,dex,manifest}
cd android-shell

# ① 资源编译
$BT/aapt2 compile --dir app/src/main/res -o $WORK/compiled/

# ② AGP 会自动把 namespace 注入 manifest 的 package 属性，裸 aapt2 不会，手动补
sed 's|<manifest xmlns:android="http://schemas.android.com/apk/res/android">|<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.bjtu.helper">|' \
  app/src/main/AndroidManifest.xml > $WORK/manifest/AndroidManifest.xml

# ③ 链接资源（版本号必须在这里显式给，否则 APK 里 versionCode/versionName 是空的）
$BT/aapt2 link -I $AJ --manifest $WORK/manifest/AndroidManifest.xml --java $WORK/gen \
  --min-sdk-version 24 --target-sdk-version 36 \
  --version-code 4 --version-name 1.3 \
  -o $WORK/base.apk $WORK/compiled/*.flat

# ④ 编译 Java
find app/src/main/java -name '*.java' > $WORK/sources.txt
find $WORK/gen -name '*.java' >> $WORK/sources.txt
javac --release 17 -encoding UTF-8 -classpath $AJ -d $WORK/classes @$WORK/sources.txt

# ⑤ 转 dex
find $WORK/classes -name '*.class' > $WORK/classlist.txt
$BT/d8 --min-api 24 --release --lib $AJ --output $WORK/dex @$WORK/classlist.txt

# ⑥ 组装 + 对齐 + 签名
cp $WORK/base.apk $WORK/unsigned.apk
cd $WORK/dex && zip -q $WORK/unsigned.apk classes.dex && cd $WORK
$BT/zipalign -f -p 4 unsigned.apk aligned.apk
$BT/apksigner sign --ks ../android-shell/bjtu-helper-release.jks --ks-key-alias bjtu-helper \
  --ks-pass "pass:$BJTU_KS_PASS" --key-pass "pass:$BJTU_KS_PASS" \
  --min-sdk-version 24 --out bjtu-helper-v1.3.apk aligned.apk

# ⑦ 校验
$BT/apksigner verify --verbose bjtu-helper-v1.3.apk
$BT/aapt2 dump badging bjtu-helper-v1.3.apk | head -3
```

### 2.3 发布

```bash
cp bjtu-helper-v1.3.apk /opt/bjtu-helper/web/dist/downloads/
# 同步更新 web/dist/downloads/manifest.json 与 web/public/downloads/manifest.json：
#   versionName / versionCode / fileName / url / sizeBytes / sha256 / md5 / releasedAt / changelog
# 服务端 /download/:file 是白名单路由，只放行 manifest 里登记的那一个文件名 —— 旧 APK 要删掉
curl -s http://127.0.0.1:3001/download/bjtu-helper-v1.3.apk -o /dev/null -w '%{http_code}\n'
```

> `/download/:file` 的白名单设计见 [`server/src/index.ts`](../server/src/index.ts) 的
> `app.get('/download/:file')` —— `asked !== m.fileName` 即 404，防止目录穿越。

---

## 三、与 Gradle 构建的差异

| 项 | Gradle / AGP | 裸工具链 |
|---|---|---|
| 体积 | 885KB（含 AGP 默认打包的 2.4MB Kotlin stdlib） | **21KB**（本项目零 Kotlin 代码） |
| 耗时 | 首次需下载 150MB 分发包 + 依赖，服务器上超时 | 约 15 秒 |
| 内存 | Gradle daemon 需要 1GB+ | 约 200MB |
| 版本号 | 从 `build.gradle.kts` 自动读 | **必须手动传 `--version-code` / `--version-name`** |
| `package` 属性 | AGP 自动注入 | **必须手动补进 manifest** |
| `R.java` | 自动生成 | `aapt2 link --java` 生成 |
| 混淆 | `isMinifyEnabled` 控制 | 不做（本项目也不需要） |

> ⚠️ 两个最容易忘的点：**`--version-code` 不传就是空的**（`aapt2 dump badging` 会显示 `versionCode=''`），
> **manifest 不补 `package` 属性 aapt2 link 会直接报错**。
