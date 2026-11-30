#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""用线上公钥把凭据密封成信封，然后 POST /api/auth/login 验证账号口令。

口令从本地凭据库读，**不进 argv、不落盘**：
    python scripts/verify-login.py bjtu-helper-admin

为什么不直接发明文：服务端 /api/auth/login 只认 `credEnc` 信封（RSA-OAEP-256），
明文 body 会被 400「当前请求没有携带加密凭据」拒掉。

为什么 HTTP 走 curl 而不是 urllib：本机 Python 的 OpenSSL 与站点的 TLS 配置
握手不上（UNEXPECTED_EOF），curl 走 schannel 正常。加密仍由 Python 做。
"""
import base64
import json
import os
import subprocess
import sys
import tempfile

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPublicNumbers

BASE = os.environ.get("BH_BASE", "https://bjtuhelper.bond")
HERE = os.path.dirname(os.path.abspath(__file__))


def b64u_to_int(s: str) -> int:
    return int.from_bytes(base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)), "big")


def curl_json(url: str, data: bytes | None = None) -> tuple[int, dict]:
    """curl 的响应体写进临时文件、状态码用 -w 打到 stdout。

    不用 stdout 收 body：本机这套 python 的管道偶尔给出 None（沙箱下 EPERM 的
    静默版本），写文件最稳。
    """
    fd_out, out_path = tempfile.mkstemp(suffix=".out")
    os.close(fd_out)
    try:
        cmd = ["curl", "-s", "-m", "25", "-o", out_path, "-w", "%{http_code}", url]
        if data is not None:
            fd, tmp = tempfile.mkstemp(suffix=".json")
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(data)
                cmd += ["-X", "POST", "-H", "Content-Type: application/json",
                        "--data-binary", "@" + tmp]
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
            finally:
                os.unlink(tmp)
        else:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        code_txt = (proc.stdout or "").strip()
        with open(out_path, "rb") as f:
            raw = f.read()
    finally:
        if os.path.exists(out_path):
            os.unlink(out_path)
    try:
        return int(code_txt or 0), json.loads(raw.decode("utf-8", "replace") or "{}")
    except (ValueError, json.JSONDecodeError):
        return 0, {"raw": raw[:200].decode("utf-8", "replace")}


def seal(key: dict, plaintext: bytes) -> dict:
    pub = RSAPublicNumbers(b64u_to_int(key["e"]), b64u_to_int(key["n"])).public_key()
    ct = pub.encrypt(
        plaintext,
        padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None),
    )
    return {"kid": key["kid"], "alg": key["alg"], "ct": base64.b64encode(ct).decode()}


def vault_get(name: str) -> str:
    out = subprocess.run(
        [sys.executable, os.path.join(HERE, "cred-vault.py"), "get", name],
        capture_output=True, text=True, timeout=90,
    )
    if out.returncode != 0 or not out.stdout.strip():
        raise SystemExit(f"取不到凭据 {name}: {out.stderr.strip()[:120]}")
    return out.stdout.strip()


def main() -> int:
    entry = sys.argv[1] if len(sys.argv) > 1 else "bjtu-helper-admin"
    username = os.environ.get("BH_USER", "25332082")

    code, key = curl_json(f"{BASE}/api/crypto/key")
    if code != 200 or "kid" not in key:
        print(f"取公钥失败 http={code} {key}")
        return 2
    print(f"server kid={key['kid']} alg={key['alg']}")

    env = seal(key, json.dumps({"username": username, "password": vault_get(entry)}).encode())
    code, payload = curl_json(
        f"{BASE}/api/auth/login", json.dumps({"credEnc": env}).encode()
    )
    tok = payload.get("token") or ""
    user = payload.get("user") or {}
    print(f"http={code} token_len={len(tok)} role={user.get('role')} user={user.get('username')}")
    msg = payload.get("message") or payload.get("error")
    if msg:
        print("msg:", str(msg)[:100])
    return 0 if tok else 1


if __name__ == "__main__":
    raise SystemExit(main())
