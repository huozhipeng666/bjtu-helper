# -*- coding: utf-8 -*-
"""
线上多学期接口验证（部署 + 数据迁移之后的最后一道关）。

为什么需要它：数据迁移脚本只证明「库里数据对了」，不证明「HTTP 接口读出来对」。
多学期改造改了 `/api/courses` 的过滤条件（只返回当前学期），一旦过滤写错，
用户打开课表就是空的 —— 数据在库里、接口不返回。所以必须从 HTTP 层再验一次。

做法（沿用本项目既有的「临时 session」技巧，生产强制验证码无法注册）：
  往 sessions 表插一个 e2e_test_ 前缀的临时 token → curl 带 Bearer 调接口 → 立刻删除。
所有验证脚本**整段写成一个 bash 文件**在服务器上单次 exec 执行：paramiko 逐条 exec_command
有 channel 竞态，多命令串行容易拿到空输出。

用法：
    BJTU_ROOT_PASS='密码' python deploy/verify_terms_api.py
"""
import os
import sys
import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import deploy_mis as dm  # noqa: E402

TMP_SH = "/tmp/verify_terms_api.sh"
TMP_JS = "/tmp/verify_terms_api.cjs"
DB = "/opt/bjtu-helper/server/data/bjtu-helper.db"

# 头部：插临时 session；trap 保证无论怎么退出都删掉它并清理临时文件
SH_HEAD = r"""#!/bin/bash
set -u
DB="__DB__"
TOKEN="e2e_test_terms_$$"
cleanup() {
  cd /tmp && node /tmp/verify_terms_api.cjs clean "$DB" >/dev/null 2>&1
  rm -f /tmp/verify_terms_api.sh /tmp/verify_terms_api.cjs
}
trap cleanup EXIT

# 取一个真实用户 id（用 id 最小的那个）并插临时 session
cd /tmp && node /tmp/verify_terms_api.cjs seed "$DB" "$TOKEN" || exit 1
AUTH="Authorization: Bearer $TOKEN"
API=http://127.0.0.1:3001/api

echo "===== 1. 健康检查 ====="
curl -s -o /dev/null -w "GET /health -> %{http_code}\n" $API/health

echo
echo "===== 2. GET /api/settings（terms 是否齐全）====="
curl -s -H "$AUTH" $API/settings | node -e "
  let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
    const j=JSON.parse(s);
    console.log('currentTermId =', j.currentTermId);
    console.log('terms 数量    =', Array.isArray(j.terms)?j.terms.length:'(缺失!)');
    console.log('terms[0]      =', JSON.stringify(j.terms&&j.terms[0]));
    console.log('semester 镜像 =', j.semester.name,'/',j.semester.startDate,'/',j.semester.totalWeeks,'周');
  });"

echo
echo "===== 3. GET /api/terms（含 courseCount）====="
curl -s -H "$AUTH" $API/terms | node -e "
  let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
    const j=JSON.parse(s);
    console.log('currentTermId =', j.currentTermId);
    for(const t of j.terms) console.log('  ', t.id, '|', t.name, '|', t.startDate, '|', t.totalWeeks+'周', '|', t.courseCount+'门');
  });"

echo
echo "===== 4. ★ GET /api/courses 必须非空（改动后最容易踩的坑）====="
curl -s -H "$AUTH" "$API/courses" | node -e "
  let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
    const a=JSON.parse(s);
    console.log('课程数 =', Array.isArray(a)?a.length:'(不是数组!)');
    if(Array.isArray(a)&&a.length){ const c=a[0]; console.log('样例   =', c.name,'| term='+c.term,'| day'+c.dayOfWeek,'| 第'+c.startPeriod+'-'+c.endPeriod+'节'); }
    if(!Array.isArray(a)||a.length===0) console.log('❌ 当前学期课程为空 —— 若库里确实有课，说明过滤条件写错了');
  });"

echo
echo "===== 5. 周视图 / 月视图仍可用 ====="
curl -s -o /dev/null -w "GET /api/week  -> %{http_code}\n" -H "$AUTH" "$API/week"
curl -s -o /dev/null -w "GET /api/month -> %{http_code}\n" -H "$AUTH" "$API/month"

echo
echo "===== 6. 错误码：切到不存在的学期应为 404（不是 500）====="
curl -s -o /tmp/_b -w "PUT /api/terms/__no_such__/current -> %{http_code}\n" -X PUT -H "$AUTH" $API/terms/__no_such__/current
echo "      响应体: $(cat /tmp/_b)"
rm -f /tmp/_b

echo
echo "===== 7. 幂等切换：切到「当前学期自己」应 200 且不改数据 ====="
CUR=$(curl -s -H "$AUTH" $API/terms | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).currentTermId))")
curl -s -o /dev/null -w "PUT /api/terms/$CUR/current -> %{http_code}\n" -X PUT -H "$AUTH" $API/terms/$CUR/current
curl -s -H "$AUTH" "$API/courses" | node -e "
  let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('切换后课程数 =', JSON.parse(s).length));"

echo
echo "===== 8. 鉴权：无 token 必须 401 ====="
curl -s -o /dev/null -w "GET /api/terms (无 token) -> %{http_code}\n" $API/terms

echo
echo "===== 9. 未登录的公开接口不受影响 ====="
curl -s -o /dev/null -w "GET /api/health -> %{http_code}\n" $API/health

echo
echo "===== 10. 前端产物是否含 E1/E2 新 UI ====="
cd /opt/bjtu-helper/web/dist/assets || exit 1
echo "  assets: $(ls -1 | tr '\n' ' ')"
JS=$(ls -1 index-*.js | head -1)
CSS=$(ls -1 index-*.css | head -1)
echo "  检查 $JS ："
for needle in "学期管理:学期管理（E1 学期管理卡片）" "新建学期:新建学期按钮（E1）" "共同周次:冲突共同周次文案（E2）" "与现有课程有:冲突提示条（E2）" "点击更换:旧功能仍在（回归基线）"; do
  n=$(grep -o -F "${needle%%:*}" "$JS" | wc -l)
  printf "    %-28s 命中 %s 次\n" "${needle##*:}" "$n"
done
echo "  检查 $CSS ："
for cls in conflict-banner term-item term-badge term-msg page-hint; do
  n=$(grep -o -F ".$cls" "$CSS" | wc -l)
  printf "    %-20s 命中 %s 次\n" ".$cls" "$n"
done
echo "  （web 产物由 vite 打包，中文保持原样 UTF-8，不需要查 \\\\uXXXX 转义；"
echo "    转义陷阱只影响 esbuild 打的服务端 bundle）"

echo
echo "VERIFY_DONE"
"""

# 用 node 单文件做 DB 操作（避免 bash 里引号地狱）
JS = r"""
const { DatabaseSync } = require('node:sqlite')
const [cmd, dbPath, token] = process.argv.slice(2)
const db = new DatabaseSync(dbPath)
db.exec('PRAGMA foreign_keys = ON;')
if (cmd === 'seed') {
  const u = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()
  if (!u) { console.error('no users'); process.exit(1) }
  const exp = new Date(Date.now() + 10 * 60 * 1000).toISOString()
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, u.id, exp)
  console.log('seeded session for user', u.id)
} else if (cmd === 'clean') {
  const n = db.prepare("DELETE FROM sessions WHERE token LIKE 'e2e_test_%'").run().changes
  console.log('cleaned sessions:', n)
}
db.close()
"""


def main() -> None:
    client = dm.ssh_connect()
    sftp = client.open_sftp()

    with sftp.file(TMP_JS, "w") as f:
        f.write(JS)
    with sftp.file(TMP_SH, "w") as f:
        f.write(SH_HEAD.replace("__DB__", DB))
    dm.run(client, f"chmod +x {TMP_SH}")

    print("执行线上接口验证（脚本内含 trap 清理临时 session）...\n")
    # 单次 exec 跑完整段，避免逐条 exec 的 channel 竞态
    out = dm.run(client, f"bash {TMP_SH} 2>&1", check=False)
    print(out)

    print("\n" + "=" * 60)
    print("判定标准：")
    print("  · /health 200；/settings 有 terms（长度≥1）且 currentTermId 非空")
    print("  · /api/courses 非空且每条带 term=2026-fall")
    print("  · /api/week、/api/month 均 200")
    print("  · 切到不存在学期 = 404（旧版本会 500）")
    print("  · 无 token 访问 /api/terms = 401")
    print("  · 最后必须出现 VERIFY_DONE（否则中途出错，trap 仍会清理临时 session）")


if __name__ == "__main__":
    _orig = getpass.getpass
    getpass.getpass = lambda prompt="": (os.environ.get("BJTU_ROOT_PASS") or _orig(prompt))
    main()
