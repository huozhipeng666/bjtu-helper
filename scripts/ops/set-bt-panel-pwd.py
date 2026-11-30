#!/usr/bin/env python3
"""在服务器上重设宝塔面板密码，口令从 stdin 读（不进 argv / 不进 shell 历史）。"""
import sys

sys.path.insert(0, "/www/server/panel")
sys.path.insert(0, "/www/server/panel/class")
import tools  # noqa: E402

pw = sys.stdin.read().strip()
if len(pw) < 8:
    raise SystemExit("口令太短")
tools.set_panel_pwd(pw, True)
