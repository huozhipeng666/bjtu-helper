"""SSH 连通性与鉴权探测（只做探测，不执行任何变更操作）。

为什么不直接用 ssh 命令行：本机没有 sshpass、也没配免密，交互式输密码无法自动化。
paramiko 可以在代码里完成"连接 → 握手 → 鉴权 → 跑一条只读命令"的全过程。

密码来源：只从环境变量 BJTU_ROOT_PASS 读，不落盘、不写日志、不写记忆。
"""

from __future__ import annotations

import os
import socket
import sys

import paramiko

HOST = os.environ.get("BJTU_HOST", "39.97.225.141")
USER = os.environ.get("BJTU_USER", "root")
PORT = int(os.environ.get("BJTU_PORT", "22"))

# ⚠️ 密码只从环境变量读，**绝不写进代码**。
# 这个文件会随项目公开（GitHub 仓库是 public），任何硬编码的凭据都等于公开泄露。
CANDIDATES = [p for p in [os.environ.get("BJTU_ROOT_PASS", "")] if p]


def probe_tcp() -> None:
    s = socket.socket()
    s.settimeout(8)
    try:
        s.connect((HOST, PORT))
        banner = s.recv(120).decode("utf-8", "replace").strip()
        print(f"TCP {HOST}:{PORT} 可连通，服务端 banner: {banner}")
    except Exception as e:  # noqa: BLE001
        print(f"TCP {HOST}:{PORT} 不可连通：{type(e).__name__}: {e}")
        sys.exit(2)
    finally:
        s.close()


def main() -> int:
    print(f"目标 {USER}@{HOST}:{PORT}")
    probe_tcp()

    for i, pwd in enumerate(CANDIDATES):
        label = "环境变量提供" if i == 0 and os.environ.get("BJTU_ROOT_PASS") else "历史候选值"
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            client.connect(
                hostname=HOST, port=PORT, username=USER, password=pwd,
                timeout=15, banner_timeout=15, auth_timeout=20, allow_agent=False, look_for_keys=False,
            )
        except paramiko.AuthenticationException:
            print(f"  鉴权失败（{label}，长度 {len(pwd)}）")
            client.close()
            continue
        except Exception as e:  # noqa: BLE001
            print(f"  连接异常（{label}）：{type(e).__name__}: {e}")
            client.close()
            return 3

        print(f"  ✅ 鉴权成功（{label}）")
        # 只跑只读命令：确认这是目标机器、服务在跑、站点在监听
        for cmd in [
            "hostname",
            "uptime | head -1",
            "systemctl is-active bjtu-helper 2>/dev/null || echo '（未找到该服务）'",
            "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/health",
            "ls /opt/bjtu-helper/web/dist 2>/dev/null | head -8",
        ]:
            _in, out, err = client.exec_command(cmd, timeout=20)
            text = out.read().decode("utf-8", "replace").strip()
            if not text:
                text = err.read().decode("utf-8", "replace").strip() or "(空)"
            print(f"    $ {cmd}\n      {text}")
        client.close()
        return 0

    print("所有候选密码均鉴权失败 —— 需要你提供当前密码。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
