"""部署前置：在服务器上备份当前线上产物，给出可回滚的快照。

为什么必须先做：deploy_mis.py 会因为"清理远端有而本地无的文件"而**删掉线上当前的 dist**，
部署后再想退回旧版本，本地已经没有旧产物了。有一个服务器侧快照，回滚就是一条 cp 命令。
"""

from __future__ import annotations

import os
import sys
import time

import paramiko

HOST = os.environ.get("BJTU_HOST", "39.97.225.141")
USER = os.environ.get("BJTU_USER", "root")
PW = os.environ.get("BJTU_ROOT_PASS", "")
ROOT = "/opt/bjtu-helper"

if not PW:
    print("缺少 BJTU_ROOT_PASS")
    sys.exit(2)

STAMP = time.strftime("%Y%m%d-%H%M%S")
client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username=USER, password=PW, timeout=15, allow_agent=False, look_for_keys=False)


def run(cmd: str, check: bool = True) -> str:
    _in, out, err = client.exec_command(cmd, timeout=60)
    text = out.read().decode("utf-8", "replace").strip()
    e = err.read().decode("utf-8", "replace").strip()
    if check and e and "warning" not in e.lower():
        print(f"  ! {cmd}\n    {e}")
    return text


print("=== 部署前快照 ===")
print("旧 bundle MD5 :", run(f"md5sum {ROOT}/server/dist/index.cjs | cut -d' ' -f1"))
print("旧 dist 顶层  :", run(f"ls {ROOT}/web/dist | tr '\\n' ' '"))
print("线上首页 JS   :", run("curl -s http://127.0.0.1/ | grep -o 'assets/landing-[A-Za-z0-9_-]*\\.js' | head -1"))
print("线上应用 JS   :", run("curl -s http://127.0.0.1/app | grep -o 'assets/app-[A-Za-z0-9_-]*\\.js' | head -1"))
print("服务状态      :", run("systemctl is-active bjtu-helper"))

run(f"cp -r {ROOT}/web/dist {ROOT}/web/dist.bak-{STAMP}")
run(f"cp {ROOT}/server/dist/index.cjs {ROOT}/server/dist/index.cjs.bak-{STAMP}")
print(f"\n已备份到：{ROOT}/web/dist.bak-{STAMP}")
print(f"          {ROOT}/server/dist/index.cjs.bak-{STAMP}")
print("\n回滚命令（如需）：")
print(f"  rm -rf {ROOT}/web/dist && mv {ROOT}/web/dist.bak-{STAMP} {ROOT}/web/dist")
print(f"  cp {ROOT}/server/dist/index.cjs.bak-{STAMP} {ROOT}/server/dist/index.cjs")
print(f"  chown -R bjtu:bjtu {ROOT} && systemctl restart bjtu-helper")
print(f"\n磁盘占用：{run(f'du -sh {ROOT}/web/dist.bak-{STAMP} | cut -f1')}")

client.close()
