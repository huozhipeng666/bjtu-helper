#!/usr/bin/env python3
"""本地凭据保险库（credential vault）。

设计目标（2026-10-29 用户要求）：
  服务器/管理员账号口令**不再明文落在服务器上**，改放本机；
  本机以「散列 + Windows DPAPI 加密」两种形式保存，二者用途不同：

    hash          —— scrypt(口令, 随机盐)。**不可逆**，只能用来校验；
    secret_dpapi  —— 口令原文用 DPAPI(CurrentUser) 加密后的密文。
                     绑定当前 Windows 登录账户，拷走文件到别的账户/机器解不开。

为什么两种都要：
  只有散列 = 校验得了、登不进去（宝塔面板/管理员后台都要拿原文去登录）；
  只有密文 = 不用散列，一旦 DPAPI 被同账户解掉就等于明文。
  两者并存时：日常登录取 secret_dpapi，审计/校验走哈希，误传 hash 也不泄密。

文件位置：%USERPROFILE%\\.bjtu-helper-vault\\vault.json   （可用 BJTU_VAULT_DIR 覆盖）
目录权限：仅当前用户可读写（icacls 去掉继承）。

用法：
  python scripts/cred-vault.py init
  python scripts/cred-vault.py set bt-panel --label "宝塔面板" --host 39.97.225.141 --port 8888 --user 面板用户 --generate 24
  python scripts/cred-vault.py get bt-panel          # 打印原文（需本机 Windows 账户）
  python scripts/cred-vault.py list
  python scripts/cred-vault.py verify bt-panel       # 从 stdin 读一个口令做校验
  python scripts/cred-vault.py rm bt-panel
"""

from __future__ import annotations

import argparse
import base64
import ctypes
import getpass
import hashlib
import json
import os
import secrets
import string
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

VAULT_VERSION = 1
SCRYPT_N = 1 << 14  # 16384，与 server/src/db.ts 的 node scrypt 默认值一致
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
SCRYPT_MAXMEM = 128 * 1024 * 1024
DPAPI_ENTROPY = b"bjtu-helper-vault:v1"


def vault_dir() -> Path:
    override = os.environ.get("BJTU_VAULT_DIR")
    if override:
        return Path(override).expanduser()
    return Path(os.environ["USERPROFILE"]) / ".bjtu-helper-vault"


def vault_file() -> Path:
    return vault_dir() / "vault.json"


# ---------------------------------------------------------------- DPAPI


class DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _blob(data: bytes) -> DATA_BLOB:
    buf = ctypes.create_string_buffer(data, len(data))
    return DATA_BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))


def _blob_bytes(blob: DATA_BLOB) -> bytes:
    return ctypes.string_at(blob.pbData, blob.cbData)


def dpapi_encrypt(plain: bytes) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    in_blob = _blob(plain)
    entropy = _blob(DPAPI_ENTROPY)
    out_blob = DATA_BLOB()
    ok = crypt32.CryptProtectData(
        ctypes.byref(in_blob), "bjtu-helper-vault", ctypes.byref(entropy),
        None, None, 0, ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError(f"CryptProtectData 失败: {ctypes.GetLastError()}")
    try:
        return _blob_bytes(out_blob)
    finally:
        kernel32.LocalFree(out_blob.pbData)


def dpapi_decrypt(cipher: bytes) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    in_blob = _blob(cipher)
    entropy = _blob(DPAPI_ENTROPY)
    out_blob = DATA_BLOB()
    ok = crypt32.CryptUnprotectData(
        ctypes.byref(in_blob), None, ctypes.byref(entropy),
        None, None, 0, ctypes.byref(out_blob),
    )
    if not ok:
        raise OSError(
            "CryptUnprotectData 失败：这份密文只能用加密它时的 Windows 账户解密"
            f"（错误码 {ctypes.GetLastError()}）"
        )
    try:
        return _blob_bytes(out_blob)
    finally:
        kernel32.LocalFree(out_blob.pbData)


# ---------------------------------------------------------------- hash


def make_hash(secret: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(
        secret.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P,
        dklen=SCRYPT_DKLEN, maxmem=SCRYPT_MAXMEM,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${dk.hex()}"


def check_hash(secret: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt_hex, dk_hex = stored.split("$")
        if algo != "scrypt":
            return False
        dk = hashlib.scrypt(
            secret.encode("utf-8"), salt=bytes.fromhex(salt_hex),
            n=int(n), r=int(r), p=int(p), dklen=len(bytes.fromhex(dk_hex)),
            maxmem=SCRYPT_MAXMEM,
        )
        return secrets.compare_digest(dk.hex(), dk_hex)
    except Exception:
        return False


# ---------------------------------------------------------------- storage


def load() -> dict:
    path = vault_file()
    if not path.exists():
        return {"version": VAULT_VERSION, "entries": {}}
    data = json.loads(path.read_text("utf-8"))
    if data.get("version") != VAULT_VERSION:
        raise SystemExit(f"保险库版本不认识：{data.get('version')}")
    data.setdefault("entries", {})
    return data


def save(data: dict) -> None:
    d = vault_dir()
    d.mkdir(parents=True, exist_ok=True)
    lock_down(d)
    path = vault_file()
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")
    os.replace(tmp, path)
    lock_down(path)


def lock_down(target: Path) -> None:
    """去掉继承权限，只给当前用户完全控制（Windows only；其它平台静默跳过）。

    ⚠️ 目录与文件的 icacls 授权串必须分开写：
       目录用 `(OI)(CI)F`（让新建的子文件继承），文件用 `(OI)(CI)F` 在部分
       系统上会被接受但**实际不生效**，结果是把文件 ACL 清成空的 ——
       之后连自己都读不了（本次踩过）。
    """
    if os.name != "nt":
        return
    who = os.environ.get("USERNAME", "")
    if not who:
        return
    grant = f"{who}:(OI)(CI)F" if target.is_dir() else f"{who}:F"
    try:
        subprocess.run(
            ["icacls", str(target), "/inheritance:r", "/grant:r", grant],
            check=True, capture_output=True,
        )
    except Exception as exc:  # 权限收敛失败要让人看见，但不阻断
        print(f"⚠️  icacls 收紧权限失败：{exc}", file=sys.stderr)
        return
    # 自检：收紧后必须还能读到自己的 ACE，读不到说明把 ACL 弄坏了
    try:
        out = subprocess.run(["icacls", str(target)], check=True, capture_output=True,
                             text=True, errors="replace").stdout
        if who.lower() not in out.lower():
            print(f"⚠️  收紧后 {target} 上没有当前用户的 ACE，正在还原继承", file=sys.stderr)
            subprocess.run(["icacls", str(target), "/grant", f"{who}:F"],
                           check=False, capture_output=True)
    except Exception:
        pass


def gen_password(length: int) -> str:
    # 去掉易混淆字符，保留大小写+数字+符号
    alphabet = string.ascii_letters + string.digits + "!@#%^*-_=+"
    while True:
        pw = "".join(secrets.choice(alphabet) for _ in range(length))
        if (any(c.islower() for c in pw) and any(c.isupper() for c in pw)
                and any(c.isdigit() for c in pw) and any(not c.isalnum() for c in pw)):
            return pw


# ---------------------------------------------------------------- commands


def cmd_init(args) -> int:
    data = load()
    save(data)
    print(f"保险库就绪：{vault_file()}")
    print(f"条目数：{len(data['entries'])}")
    return 0


def cmd_set(args) -> int:
    data = load()
    if args.secret_stdin:
        secret = sys.stdin.readline().rstrip("\r\n")
        if not secret:
            raise SystemExit("stdin 没读到口令")
    elif args.secret:
        secret = args.secret
    elif args.generate:
        secret = gen_password(args.generate)
    else:
        secret = getpass.getpass("口令（不回显）: ")
        again = getpass.getpass("再输一次: ")
        if secret != again:
            raise SystemExit("两次输入不一致")
    if not secret:
        raise SystemExit("口令为空")

    now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    old = data["entries"].get(args.name, {})
    data["entries"][args.name] = {
        "label": args.label or old.get("label") or args.name,
        "target": {
            "host": args.host or old.get("target", {}).get("host", ""),
            "port": args.port or old.get("target", {}).get("port", ""),
            "user": args.user or old.get("target", {}).get("user", ""),
            "url": args.url or old.get("target", {}).get("url", ""),
        },
        "hash": make_hash(secret),
        "secret_dpapi": base64.b64encode(dpapi_encrypt(secret.encode("utf-8"))).decode(),
        "created": old.get("created", now),
        "rotated": now,
        "notes": args.notes or old.get("notes", ""),
    }
    save(data)
    print(f"已写入 {args.name}（{data['entries'][args.name]['label']}）")
    if args.generate:
        print(f"本次生成的新口令：{secret}")
    return 0


def cmd_get(args) -> int:
    data = load()
    entry = data["entries"].get(args.name)
    if not entry:
        raise SystemExit(f"没有条目 {args.name}")
    if args.hash_only:
        print(entry["hash"])
        return 0
    blob = entry.get("secret_dpapi")
    if not blob:
        raise SystemExit("这条没有 DPAPI 密文")
    print(dpapi_decrypt(base64.b64decode(blob)).decode("utf-8"))
    return 0


def cmd_list(args) -> int:
    data = load()
    if not data["entries"]:
        print("（空）")
        return 0
    for name, e in sorted(data["entries"].items()):
        t = e.get("target", {})
        where = ":".join(str(x) for x in (t.get("host"), t.get("port")) if x) or "-"
        print(f"{name:<16} {e.get('label', ''):<12} {where:<24} user={t.get('user', '-')}"
              f"  rotated={e.get('rotated', '-')}")
    return 0


def cmd_verify(args) -> int:
    data = load()
    entry = data["entries"].get(args.name)
    if not entry:
        raise SystemExit(f"没有条目 {args.name}")
    secret = sys.stdin.readline().rstrip("\r\n") if not sys.stdin.isatty() else getpass.getpass("待校验口令: ")
    ok = check_hash(secret, entry["hash"])
    print("MATCH" if ok else "MISMATCH")
    return 0 if ok else 1


def cmd_rm(args) -> int:
    data = load()
    if args.name not in data["entries"]:
        raise SystemExit(f"没有条目 {args.name}")
    del data["entries"][args.name]
    save(data)
    print(f"已删除 {args.name}")
    return 0


def main() -> int:
    if os.name != "nt":
        print("⚠️  本工具依赖 Windows DPAPI，非 Windows 平台只能存哈希。", file=sys.stderr)
    p = argparse.ArgumentParser(description="本地凭据保险库")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init").set_defaults(func=cmd_init)

    ps = sub.add_parser("set")
    ps.add_argument("name")
    ps.add_argument("--label")
    ps.add_argument("--host")
    ps.add_argument("--port")
    ps.add_argument("--user")
    ps.add_argument("--url")
    ps.add_argument("--notes")
    ps.add_argument("--secret", help="直接给口令（会进 shell 历史，慎用）")
    ps.add_argument("--secret-stdin", action="store_true", help="从 stdin 读一行口令")
    ps.add_argument("--generate", type=int, metavar="LEN", help="生成指定长度的强随机口令")
    ps.set_defaults(func=cmd_set)

    pg = sub.add_parser("get")
    pg.add_argument("name")
    pg.add_argument("--hash-only", action="store_true")
    pg.set_defaults(func=cmd_get)

    sub.add_parser("list").set_defaults(func=cmd_list)

    pv = sub.add_parser("verify")
    pv.add_argument("name")
    pv.set_defaults(func=cmd_verify)

    pr = sub.add_parser("rm")
    pr.add_argument("name")
    pr.set_defaults(func=cmd_rm)

    args = p.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
