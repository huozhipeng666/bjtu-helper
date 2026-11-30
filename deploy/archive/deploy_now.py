# -*- coding: utf-8 -*-
"""
deploy_mis.py 的非交互封装：从环境变量 BJTU_ROOT_PASS 读取 root 密码，
免去 getpass 交互（Agent 循环里没有 TTY）。原脚本逻辑、校验、输出完全复用。

用法：
    BJTU_ROOT_PASS='你的root密码' python deploy_now.py
"""
import os
import sys
import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import deploy_mis  # noqa: E402

# 把 deploy_mis.ssh_connect 里的 getpass.getpass 调用重定向到环境变量
_orig_getpass = getpass.getpass


def _env_getpass(prompt: str = "") -> str:
    pw = os.environ.get("BJTU_ROOT_PASS")
    if not pw:
        # 兜底：仍走原始交互（本地手动跑时）
        return _orig_getpass(prompt)
    print(f"[deploy_now] 使用环境变量中的密码（{len(pw)} 字符）")
    return pw


getpass.getpass = _env_getpass

if __name__ == "__main__":
    deploy_mis.main()
