#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
部署后线上验证 + 备份定时任务配置（单次 exec，避免 paramiko 多 channel 竞态）
- 校验：安全响应头 / theme-init.js 可达 / 索引是否已建 / 登录限流是否生效
- 配置：上传 backup-db.mjs、写入 crontab（幂等）、立即试跑一次备份
密码只从环境变量 BJTU_ROOT_PASS 读取，不落盘。
"""
import os
import sys

import paramiko

HOST = "39.97.225.141"
USER = "root"
PASS = os.environ.get("BJTU_ROOT_PASS", "")
LOCAL_ROOT = r"C:\Users\16042\Desktop\bjtuuuyyy"

if not PASS:
    print("缺少 BJTU_ROOT_PASS")
    sys.exit(2)

REMOTE_SH = "/tmp/bjtu_postdeploy_verify.sh"
REMOTE_BACKUP = "/opt/bjtu-helper/scripts/backup-db.mjs"

VERIFY_SH = r'''#!/bin/bash
# 部署后验证 + 备份任务配置。所有命令都在服务器本地跑，单 channel 内无竞态。
set -u
APP=/opt/bjtu-helper
DB=$APP/server/data/bjtu-helper.db
OK(){ echo "[OK] $1"; }
NG(){ echo "[NG] $1"; }
NOTE(){ echo "[..] $1"; }

echo "===== 1. 安全响应头 ====="
H=$(curl -s -D - -o /dev/null http://127.0.0.1/)
for k in "Content-Security-Policy" "X-Content-Type-Options" "Referrer-Policy" "X-Frame-Options"; do
  if echo "$H" | grep -qi "^$k:"; then
    OK "$k: $(echo "$H" | grep -i "^$k:" | head -1 | cut -d: -f2- | cut -c1-90)"
  else
    NG "$k 缺失"
  fi
done

echo "===== 2. 防闪脚本外置是否生效 ====="
CODE=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1/theme-init.js)
[ "$CODE" = "200" ] && OK "/theme-init.js -> 200" || NG "/theme-init.js -> $CODE"
# 首页不应再有内联 script（否则 CSP script-src 'self' 会把它拦掉）
if curl -s http://127.0.0.1/ | grep -q "<script src=\"/theme-init.js\"></script>"; then
  OK "首页引用外置防闪脚本"
else
  NG "首页未引用外置防闪脚本"
fi
if curl -s http://127.0.0.1/ | grep -qE "<script>[^<]*localStorage"; then
  NG "首页仍存在内联脚本（会被 CSP 拦截）"
else
  OK "首页无内联脚本（CSP 不会拦截）"
fi

echo "===== 3. 数据库索引 ====="
node -e '
const {DatabaseSync}=require("node:sqlite");
const db=new DatabaseSync(process.argv[1],{readOnly:true});
const rows=db.prepare("SELECT name FROM sqlite_master WHERE type=\"index\" AND name LIKE \"idx_%\" ORDER BY name").all();
console.log("索引数量: "+rows.length);
for(const r of rows) console.log("  "+r.name);
const plan=db.prepare("EXPLAIN QUERY PLAN SELECT * FROM courses WHERE user_id = 1").all();
console.log("EXPLAIN: "+JSON.stringify(plan[0] && plan[0].detail));
db.close();
' "$DB" 2>/dev/null

echo "===== 4. 登录限流实测（连续 7 次错误密码，第 6 次起应 429）====="
for i in $(seq 1 7); do
  C=$(curl -s -o /dev/null -w "%{http_code}" -X POST http://127.0.0.1:3001/api/auth/login \
      -H 'Content-Type: application/json' \
      -d '{"username":"__ratelimit_probe__","password":"wrong-password-probe"}')
  echo "  第 $i 次 -> $C"
done

echo "===== 5. 验证码按真实 IP 分桶（带 XFF 应各自独立）====="
A=$(curl -s -o /dev/null -w "%{http_code}" -H "X-Forwarded-For: 9.9.9.9" http://127.0.0.1:3001/api/auth/captcha)
B=$(curl -s -o /dev/null -w "%{http_code}" -H "X-Forwarded-For: 8.8.8.8" http://127.0.0.1:3001/api/auth/captcha)
echo "  XFF=9.9.9.9 -> $A ; XFF=8.8.8.8 -> $B （均应为 200）"

echo "===== 6. 配置备份定时任务 ====="
mkdir -p $APP/scripts $APP/logs
chown -R bjtu:bjtu $APP/scripts $APP/logs
NODE_BIN=$(command -v node)
NOTE "node: $NODE_BIN"
# 幂等：先删同名旧行再追加
( crontab -l 2>/dev/null | grep -v 'backup-db.mjs' ; \
  echo "0 3 * * * cd $APP && $NODE_BIN scripts/backup-db.mjs --gzip >> logs/backup.log 2>&1" ) | crontab -
echo "--- 当前 crontab ---"
crontab -l | grep -v '^#'
systemctl is-active crond >/dev/null 2>&1 && OK "crond 运行中" || NG "crond 未运行"

echo "===== 7. 立即试跑一次备份 ====="
cd $APP && $NODE_BIN scripts/backup-db.mjs --gzip --keep=14 2>&1 | grep -v ExperimentalWarning | grep -v trace-warnings
chown -R bjtu:bjtu $APP/server/data/backups 2>/dev/null
echo "--- 备份目录 ---"
ls -lh $APP/server/data/backups/ 2>/dev/null

echo "===== 8. 服务状态 ====="
systemctl is-active bjtu-helper
journalctl -u bjtu-helper -n 15 --no-pager | tail -12

rm -f /tmp/bjtu_postdeploy_verify.sh
echo "DONE_OK"
'''

cli = paramiko.SSHClient()
cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
cli.connect(HOST, username=USER, password=PASS, timeout=25, banner_timeout=30, auth_timeout=30)
print("SSH 已连接")

# 远端目录先建好（首次部署时 scripts/ 可能还不存在，sftp.put 不会自建目录）
_, so, se = cli.exec_command("mkdir -p /opt/bjtu-helper/scripts /opt/bjtu-helper/logs && echo MKDIR_OK")
print(so.read().decode().strip() or se.read().decode().strip())

sftp = cli.open_sftp()
# 上传备份脚本
sftp.put(os.path.join(LOCAL_ROOT, "scripts", "backup-db.mjs"), REMOTE_BACKUP)
print("已上传 backup-db.mjs ->", REMOTE_BACKUP)
os.system("")  # no-op，保持编码稳定
# 上传验证脚本（注意：Windows 下用 sftp.file 写文本，避免 \r\n 影响 bash）
with sftp.file(REMOTE_SH, "w") as f:
    f.write(VERIFY_SH.replace("\r\n", "\n"))
sftp.close()
print("已上传验证脚本 ->", REMOTE_SH)

stdin, stdout, stderr = cli.exec_command("bash %s" % REMOTE_SH, timeout=300)
out = stdout.read().decode("utf-8", errors="replace")
err = stderr.read().decode("utf-8", errors="replace")
print(out)
if err.strip():
    print("--- stderr ---")
    print(err)
cli.close()
