# -*- coding: utf-8 -*-
"""线上收尾检查：临时 session / /tmp 残留 / 迁移备份文件 / 服务状态。

为什么单独一步：验证脚本用「临时 session」绕过生产验证码，理论上 trap 会清理，
但 trap 只在脚本正常退出路径上可靠。多一层独立复核，避免测试凭证长期留在生产库
（那是真实的安全隐患：过期时间之内谁拿到 token 都能冒充用户）。
"""
import os
import sys
import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import deploy_mis as dm  # noqa: E402

DB = "/opt/bjtu-helper/server/data/bjtu-helper.db"

SH = r"""#!/bin/bash
set -u
DB=/opt/bjtu-helper/server/data/bjtu-helper.db
echo "===== 1. 生产库里是否残留测试 session ====="
cd /tmp && node /tmp/final_check.cjs sessions "$DB"
echo
echo "===== 2. /tmp 下是否残留验证/迁移脚本 ====="
ls -la /tmp/*.cjs /tmp/*.sh /tmp/verify_* /tmp/migrate-* 2>/dev/null || echo "  (无残留)"
echo
echo "===== 3. 迁移备份文件 ====="
ls -la /opt/bjtu-helper/server/data/ | grep -E "pre-terms|\.db" || true
echo
echo "===== 4. 服务状态 ====="
systemctl is-active bjtu-helper
systemctl show bjtu-helper -p NRestarts --value | sed 's/^/  NRestarts=/'
echo
echo "===== 5. 最近日志（有无异常）====="
journalctl -u bjtu-helper -n 15 --no-pager | tail -15
echo
echo "FINAL_DONE"
"""

JS = r"""
const { DatabaseSync } = require('node:sqlite')
const db = new DatabaseSync(process.argv[3], { readOnly: true })
const n = db.prepare("SELECT COUNT(*) AS c FROM sessions WHERE token LIKE 'e2e_test_%'").get().c
console.log('  e2e_test_% 前缀的 session 数 =', n, n === 0 ? '✓ 已清理' : '❌ 仍有残留，需人工删除')
const expired = db.prepare("SELECT COUNT(*) AS c FROM sessions WHERE expires_at < ?").get(new Date().toISOString()).c
console.log('  已过期未清理的 session 数 =', expired, '(定时清理任务会处理，仅供参考)')
db.close()
"""


def main() -> None:
    client = dm.ssh_connect()
    sftp = client.open_sftp()
    with sftp.file("/tmp/final_check.cjs", "w") as f:
        f.write(JS)
    with sftp.file("/tmp/final_check.sh", "w") as f:
        f.write(SH)
    print(dm.run(client, "bash /tmp/final_check.sh 2>&1", check=False))
    dm.run(client, "rm -f /tmp/final_check.sh /tmp/final_check.cjs")


if __name__ == "__main__":
    _orig = getpass.getpass
    getpass.getpass = lambda prompt="": (os.environ.get("BJTU_ROOT_PASS") or _orig(prompt))
    main()
