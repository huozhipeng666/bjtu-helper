#!/usr/bin/env bash
# 不用 Gradle 打 APK（详见 BUILD.md）。在**装有 Android SDK 的 Linux 机器**上运行。
#
# 用法：
#   ./build-apk.sh 5 1.4
#   （参数依次是 versionCode / versionName；不传则从 app/build.gradle.kts 里读）
#
# 为什么不用 Gradle：本壳零第三方依赖，裸工具链 15 秒出包；Gradle 首次要下 150MB 分发包，
# 在 1.6GB 内存的 ECS 上实测超时。
set -euo pipefail

cd "$(dirname "$0")"

ANDROID_HOME="${ANDROID_HOME:-/opt/android-sdk}"
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"
AJ="$(ls "$ANDROID_HOME"/platforms/*/android.jar | sort -V | tail -1)"
: "${BT:?找不到 build-tools}"
: "${AJ:?找不到 android.jar}"

GRADLE_FILE=app/build.gradle.kts
VCODE="${1:-$(grep -oP 'versionCode\s*=\s*\K\d+' "$GRADLE_FILE")}"
VNAME="${2:-$(grep -oP 'versionName\s*=\s*"\K[^"]+' "$GRADLE_FILE")}"
[ -n "$VCODE" ] && [ -n "$VNAME" ] || { echo "无法确定版本号，请显式传参"; exit 1; }

OUT="bjtu-helper-v${VNAME}.apk"
WORK="${WORK:-/tmp/apkbuild-v${VNAME}}"
rm -rf "$WORK"
mkdir -p "$WORK"/{compiled,gen,classes,dex,manifest}

echo "== 版本 ${VNAME} (versionCode ${VCODE})，工具链 $(basename "$BT")"

# ① 资源
"$BT/aapt2" compile --dir app/src/main/res -o "$WORK/compiled/"

# ② AGP 会自动注入 package 属性，裸 aapt2 不会
sed 's|<manifest xmlns:android="http://schemas.android.com/apk/res/android">|<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.bjtu.helper">|' \
  app/src/main/AndroidManifest.xml > "$WORK/manifest/AndroidManifest.xml"

# ③ 链接（版本号必须显式给，否则 APK 里是空的）
"$BT/aapt2" link -I "$AJ" --manifest "$WORK/manifest/AndroidManifest.xml" --java "$WORK/gen" \
  --min-sdk-version 24 --target-sdk-version 36 \
  --version-code "$VCODE" --version-name "$VNAME" \
  -o "$WORK/base.apk" "$WORK"/compiled/*.flat

# ④ 编译 Java
find app/src/main/java -name '*.java' > "$WORK/sources.txt"
find "$WORK/gen" -name '*.java' >> "$WORK/sources.txt"
javac --release 17 -encoding UTF-8 -classpath "$AJ" -d "$WORK/classes" @"$WORK/sources.txt"

# ⑤ dex
find "$WORK/classes" -name '*.class' > "$WORK/classlist.txt"
"$BT/d8" --min-api 24 --release --lib "$AJ" --output "$WORK/dex" @"$WORK/classlist.txt"

# ⑥ 组装 + 对齐 + 签名
# keystore 口令不写在脚本里：优先读 $BJTU_KS_PASS，否则当作已经在 apksigner 的环境里
# （或人工 export）。两者都没有就报错退出，绝不回退到硬编码值。
: "${BJTU_KS_PASS:?请先 export BJTU_KS_PASS（keystore 口令，见本地凭据库 scripts/cred-vault.py 条目 android-keystore）}"
cp "$WORK/base.apk" "$WORK/unsigned.apk"
(cd "$WORK/dex" && zip -q "$WORK/unsigned.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"
"$BT/apksigner" sign --ks bjtu-helper-release.jks --ks-key-alias bjtu-helper \
  --ks-pass "pass:$BJTU_KS_PASS" --key-pass "pass:$BJTU_KS_PASS" \
  --min-sdk-version 24 --out "$OUT" "$WORK/aligned.apk"

# ⑦ 自检
"$BT/apksigner" verify --verbose "$OUT" | head -4
"$BT/aapt2" dump badging "$OUT" | head -2
echo "== 产物：$(pwd)/$OUT  $(stat -c%s "$OUT") 字节"
echo "== sha256 $(sha256sum "$OUT" | cut -d' ' -f1)"
echo "== md5    $(md5sum "$OUT" | cut -d' ' -f1)"
