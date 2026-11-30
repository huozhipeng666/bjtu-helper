#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""线上校验：索引是否已建 + 查询计划是否走索引（用独立 .cjs 文件，避开 type:module 下 node -e 的 require 问题）"""
import os
import sys

import paramiko

HOST, USER = "39.97.225.141", "root"
PASS = os.environ.get("BJTU_ROOT_PASS", "")
if not PASS:
    print("缺少 BJTU_ROOT_PASS")
    sys.exit(2)

CHECK_JS = r'''
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const rows = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY tbl_name, name").all();
console.log('索引数量: ' + rows.length);
for (const r of rows) console.log('  ' + r.name + ' -> ' + r.tbl_name);
for (const [label, sql] of [
  ['courses(user_id)', 'SELECT * FROM courses WHERE user_id = 1'],
  ['comments(post_id)', 'SELECT * FROM comments WHERE post_id = 1'],
  ['tasks(user_id,status)', 'SELECT * FROM tasks WHERE user_id = 1 AND status = ?']
]) {
  const p = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(label.includes('status') ? [1] : []);
  console.log('PLAN ' + label + ': ' + (p[0] ? p[0].detail : '(空)'));
}
const cnt = db.prepare('SELECT COUNT(*) AS c FROM courses').get();
console.log('线上 courses 行数: ' + cnt.c);
db.close();
'''

SH = r'''#!/bin/bash
set -u
cat > /tmp/idx_check.cjs <<'JSEOF'
__JS__
JSEOF
# 必须切到 /tmp 执行：应用目录是 type:module，会污染 node -e / cjs 解析
cd /tmp && node /tmp/idx_check.cjs /opt/bjtu-helper/server/data/bjtu-helper.db 2>&1 | grep -v ExperimentalWarning | grep -v trace-warnings
rm -f /tmp/idx_check.cjs
echo IDX_DONE
'''

cli = paramiko.SSHClient()
cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
cli.connect(HOST, username=USER, password=PASS, timeout=25, banner_timeout=30, auth_timeout=30)

sh = SH.replace("__JS__", CHECK_JS)
sftp = cli.open_sftp()
with sftp.file("/tmp/idx_check.sh", "w") as f:
    f.write(sh.replace("\r\n", "\n"))
sftp.close()

_, so, se = cli.exec_command("bash /tmp/idx_check.sh", timeout=120)
print(so.read().decode("utf-8", errors="replace"))
e = se.read().decode("utf-8", errors="replace")
if e.strip():
    print("--- stderr ---")
    print(e)
cli.close()
