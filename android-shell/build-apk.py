#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
跨平台打 APK（不依赖 Gradle）。

为什么不用 Gradle：本壳零第三方依赖，裸工具链十几秒出包；Gradle 首次要下 150MB
分发包，在低配机器上经常超时。`build-apk.sh` 是同一套流程的 Linux 版，本脚本是
Windows/macOS 版（用 Python 的 zipfile 代替 zip 命令、用 pathlib 代替 stat）。

用法：
    python build-apk.py            # 版本号从 app/build.gradle.kts 读
    python build-apk.py 7 1.6      # 显式指定 versionCode / versionName

需要：ANDROID_HOME（或默认 %LOCALAPPDATA%\\Android\\Sdk）、JDK 17+。
产物：android-shell/bjtu-helper-v<versionName>.apk（用仓库内 jks 签名）
"""
import base64
import hashlib
import os
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
APP = HERE / "app"
GRADLE_FILE = APP / "build.gradle.kts"
KEYSTORE = HERE / "bjtu-helper-release.jks"
KS_ALIAS = "bjtu-helper"


def keystore_password() -> str:
    """keystore 口令**不写进脚本**：优先环境变量，其次本地凭据库。

    本地凭据库见 scripts/cred-vault.py（scrypt 哈希 + DPAPI，绑定当前 Windows 账户，
    条目名 android-keystore）。两者都没有就直接报错退出，绝不回退到硬编码值。
    """
    env = os.environ.get("BJTU_KS_PASS")
    if env:
        return env
    vault = HERE.parent / "scripts" / "cred-vault.py"
    if vault.is_file():
        try:
            out = subprocess.run(
                [sys.executable, str(vault), "get", "android-keystore"],
                capture_output=True, text=True, timeout=30,
            )
            if out.returncode == 0 and out.stdout.strip():
                return out.stdout.strip()
        except (OSError, subprocess.SubprocessError):
            pass
    sys.exit(
        "找不到 keystore 口令：请设置环境变量 BJTU_KS_PASS，"
        "或先用 scripts/cred-vault.py set android-keystore 存进本地凭据库。"
    )


def sdk_root() -> Path:
    env = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if env:
        return Path(env)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        return Path(local) / "Android" / "Sdk"
    return Path.home() / "Library" / "Android" / "sdk"


def run(cmd, cwd=None):
    print("$", " ".join(str(c) for c in cmd))
    proc = subprocess.run([str(c) for c in cmd], cwd=str(cwd) if cwd else None,
                          capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        print(proc.stdout)
        print(proc.stderr, file=sys.stderr)
        raise SystemExit(f"命令失败（{proc.returncode}）：{cmd[0]}")
    return proc.stdout


def latest_dir(base: Path) -> Path:
    dirs = [d for d in base.iterdir() if d.is_dir()]
    return sorted(dirs, key=lambda d: [int(x) for x in re.findall(r"\d+", d.name)] or [0])[-1]


def main():
    sdk = sdk_root()
    bt = latest_dir(sdk / "build-tools")
    android_jar = sdk / "platforms" / "android-36" / "android.jar"
    if not android_jar.exists():
        android_jar = latest_dir(sdk / "platforms") / "android.jar"
    exe = ".exe" if os.name == "nt" else ""
    aapt2 = bt / f"aapt2{exe}"
    zipalign = bt / f"zipalign{exe}"
    apksigner = bt / ("apksigner.bat" if os.name == "nt" else "apksigner")
    d8 = bt / ("d8.bat" if os.name == "nt" else "d8")

    gradle = GRADLE_FILE.read_text(encoding="utf-8")
    vcode = sys.argv[1] if len(sys.argv) > 1 else re.search(r"versionCode\s*=\s*(\d+)", gradle).group(1)
    vname = sys.argv[2] if len(sys.argv) > 2 else re.search(r'versionName\s*=\s*"([^"]+)"', gradle).group(1)
    out = HERE / f"bjtu-helper-v{vname}.apk"
    work = HERE / "build" / f"apk-v{vname}"
    if work.exists():
        shutil.rmtree(work)
    for sub in ("compiled", "gen", "classes", "dex", "manifest"):
        (work / sub).mkdir(parents=True, exist_ok=True)

    print(f"== 版本 {vname} (versionCode {vcode})，工具链 {bt.name}")

    # ① 资源
    run([aapt2, "compile", "--dir", APP / "src/main/res", "-o", work / "compiled"])

    # ② AGP 会自动注入 package 属性，裸 aapt2 不会
    manifest = (APP / "src/main/AndroidManifest.xml").read_text(encoding="utf-8")
    manifest = manifest.replace(
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.bjtu.helper">', 1)
    (work / "manifest" / "AndroidManifest.xml").write_text(manifest, encoding="utf-8")

    # ③ 链接
    flats = [str(p) for p in (work / "compiled").rglob("*.flat")]
    run([aapt2, "link", "-I", android_jar, "--manifest", work / "manifest" / "AndroidManifest.xml",
         "--java", work / "gen", "--min-sdk-version", "24", "--target-sdk-version", "36",
         "--version-code", vcode, "--version-name", vname, "-o", work / "base.apk", *flats])

    # ④ 编译 Java
    sources = [str(p) for p in (APP / "src/main/java").rglob("*.java")]
    sources += [str(p) for p in (work / "gen").rglob("*.java")]
    (work / "sources.txt").write_text("\n".join(sources), encoding="utf-8")
    run(["javac", "--release", "17", "-encoding", "UTF-8", "-nowarn",
         "-classpath", android_jar, "-d", work / "classes", "@" + str(work / "sources.txt")])

    # ⑤ dex
    classes = [str(p) for p in (work / "classes").rglob("*.class")]
    (work / "classlist.txt").write_text("\n".join(classes), encoding="utf-8")
    run([d8, "--min-api", "24", "--release", "--lib", android_jar,
         "--output", work / "dex", "@" + str(work / "classlist.txt")])

    # ⑥ 组装（用 zipfile 而不是 zip 命令：Windows 上通常没有 zip）
    unsigned = work / "unsigned.apk"
    shutil.copy(work / "base.apk", unsigned)
    with zipfile.ZipFile(unsigned, "a", zipfile.ZIP_DEFLATED) as z:
        z.write(work / "dex" / "classes.dex", "classes.dex")

    run([zipalign, "-f", "-p", "4", unsigned, work / "aligned.apk"])

    # ⑦ 签名
    ks_pass = keystore_password()
    run([apksigner, "sign", "--ks", KEYSTORE, "--ks-key-alias", KS_ALIAS,
         "--ks-pass", f"pass:{ks_pass}", "--key-pass", f"pass:{ks_pass}",
         "--min-sdk-version", "24", "--out", out, work / "aligned.apk"])

    verify = run([apksigner, "verify", "--verbose", out])
    print("\n".join(verify.splitlines()[:4]))
    data = out.read_bytes()
    print(f"== 产物：{out}  {len(data)} 字节")
    print(f"== sha256 {hashlib.sha256(data).hexdigest()}")
    print(f"== md5    {hashlib.md5(data).hexdigest()}")


if __name__ == "__main__":
    main()
