# -*- coding: utf-8 -*-
"""deploy_mis.py 的免密（SSH 密钥）封装。

为什么需要它：本机已经配好到服务器的 SSH 密钥 —— `deploy/publish.ps1` 里的
scp/ssh 就是靠它免密的（`ssh -o BatchMode=yes root@<host> 'echo KEY_OK'` 可直接通过）。
但 `deploy_mis.py` 只支持密码鉴权（内部走 getpass.getpass）。

这里只把它的 `ssh_connect` 换成密钥连接，其余逻辑**完全复用**：
    清空远端 dist → 上传 → chown → 重启 → 健康检查 → MD5 一致性 →
    数据库迁移 → 路由切分 → 首页内容断言 → 受保护接口 401
不复制、不改写那些校验，避免两份实现日后走偏。

用法：
    python deploy_key.py

可选环境变量：
    BJTU_SSH_KEY   私钥路径（默认 ~/.ssh/id_ed25519）
    BJTU_HOST      目标主机（默认沿用 deploy_mis.py 里的配置）
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import paramiko

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import deploy_mis  # noqa: E402

KEY_PATH = os.environ.get(
    "BJTU_SSH_KEY", str(Path.home() / ".ssh" / "id_ed25519")
)


def key_connect() -> paramiko.SSHClient:
    """与 deploy_mis.ssh_connect 同签名、同返回值，只是改用密钥鉴权。"""
    if not Path(KEY_PATH).is_file():
        sys.exit(f"[失败] 找不到私钥：{KEY_PATH}（可用 BJTU_SSH_KEY 指定）")

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    print(f"连接 {deploy_mis.USER}@{deploy_mis.HOST}（密钥 {KEY_PATH}）...")
    try:
        client.connect(
            deploy_mis.HOST,
            port=deploy_mis.PORT,
            username=deploy_mis.USER,
            key_filename=KEY_PATH,
            timeout=20,
            allow_agent=False,
            look_for_keys=False,
        )
    except Exception as e:  # noqa: BLE001
        sys.exit(f"[失败] SSH 连接失败：{type(e).__name__}: {e}")
    print("[OK] 已连接")
    return client


deploy_mis.ssh_connect = key_connect

if __name__ == "__main__":
    deploy_mis.main()
