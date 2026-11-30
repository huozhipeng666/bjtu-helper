# -*- coding: utf-8 -*-
"""部署后补充验证：posts.images 列已迁移、uploads 目录已建、上传路由 401。密码从 BJTU_ROOT_PASS 读。"""
import os
import sys

import paramiko

HOST = "39.97.225.141"


def main() -> None:
    pw = os.environ.get("BJTU_ROOT_PASS")
    if not pw:
        sys.exit("缺少 BJTU_ROOT_PASS")
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(HOST, port=22, username="root", password=pw, timeout=20)

    def run(cmd: str) -> str:
        _in, out, _err = client.exec_command(cmd, timeout=30)
        return out.read().decode("utf-8", "replace").strip()

    # 1. posts.images 列
    cols = run(
        "python3 -c \"import sqlite3;c=sqlite3.connect('file:/opt/bjtu-helper/server/data/bjtu-helper.db?mode=ro',uri=True);"
        "print(','.join(r[1] for r in c.execute('PRAGMA table_info(posts)')))\""
    )
    print("posts 列:", cols)
    print("[OK] images 列存在" if "images" in cols.split(",") else "[失败] images 列缺失")

    # 2. uploads 目录（服务以 bjtu 用户跑，目录应由启动时自动创建）
    print("uploads 目录:", run("ls -ld /opt/bjtu-helper/server/data/uploads 2>&1"))

    # 3. 新上传路由未带 token 应 401；/uploads 静态路径可达（404=挂载成功且无此文件）
    print("upload 401 检查:", run("curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3001/api/forum/upload"))
    print("uploads 静态检查:", run("curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1/uploads/none.png"))

    # 4. 服务最近日志无报错
    print("--- 最近 10 行日志 ---")
    print(run("journalctl -u bjtu-helper -n 10 --no-pager"))
    client.close()


main()
