# -*- coding: utf-8 -*-
"""
「成绩折算口径（84.9）+ 教务会话池」线上验证（2026-10-14 深夜批次）。

验证什么：
  1. 新路由 GET /api/mis/session 已注册（未登录 401；带 token 返回 { ok, has:false }）。
  2. ★ 核心：GET /api/grades（uid=1）的 stats.weightedAverage == 84.9（五级制折算生效）。
  3. server bundle md5 与本地一致；/app 引用的 app-*.js/css 与磁盘一致。
  4. 前端关键词（本地基准对齐）：
     「算术平均」= 0（已移除）、「计分课程」≥1、「正在检查登录状态」= 4（四应用探测）、
     「已复用教务登录状态」≥1（同步页复用视图）、「复制小程序链接」= 0（校园卡已精简）。

做法沿用项目惯例：临时 e2e_test_ session + trap 清理，整段 bash 单次执行。

用法：
    python deploy/verify_grade_session.py      # 默认走 ssh 免密别名 bjtu
"""
import os
import sys
import hashlib
import getpass
from pathlib import Path

TMP_SH = "/tmp/verify_grade_session.sh"
TMP_JS = "/tmp/verify_grade_session.cjs"
DB = "/opt/bjtu-helper/server/data/bjtu-helper.db"
LOCAL_SERVER_BUNDLE = Path(__file__).resolve().parent.parent / "server" / "dist" / "index.cjs"


def md5_local(p: Path) -> str:
    return hashlib.md5(p.read_bytes()).hexdigest()


SH = r"""#!/bin/bash
set -u
DB="__DB__"
TOKEN="e2e_test_gs_$$"
API=http://127.0.0.1:3001/api
cleanup() {
  cd /tmp && node /tmp/verify_grade_session.cjs clean "$DB" >/dev/null 2>&1
  rm -f /tmp/verify_grade_session.sh /tmp/verify_grade_session.cjs /tmp/_gs.json
}
trap cleanup EXIT

cd /tmp && node /tmp/verify_grade_session.cjs seed "$DB" "$TOKEN" || exit 1
AUTH="Authorization: Bearer $TOKEN"

R() {
  local name="$1" method="$2" path="$3"
  shift 3
  local out code body
  out=$(curl -s -w '\n%{http_code}' -X "$method" "$API$path" "$@")
  code=$(echo "$out" | tail -n1)
  body=$(echo "$out" | sed '$d' | head -c 300 | tr -d '\n')
  echo "RESULT|$name|$code|$body"
}

echo "===== 接口 ====="
R health GET /health
R noauth_session GET /mis/session
R session GET /mis/session -H "$AUTH"

echo "===== 成绩统计（核心断言 84.9）====="
curl -s -H "$AUTH" "$API/grades" -o /tmp/_gs.json
node /tmp/verify_grade_session.cjs stat /tmp/_gs.json

echo "===== md5 ====="
echo "RESULT|servermd5|200|$(md5sum /opt/bjtu-helper/server/dist/index.cjs | awk '{print $1}')"

echo "===== 前端产物 ====="
APPJS=$(curl -s http://127.0.0.1/app | grep -o 'app-[^"]*\.js' | head -1)
APPCSS=$(curl -s http://127.0.0.1/app | grep -o 'app-[^"]*\.css' | head -1)
echo "RESULT|appjs|200|$APPJS"
echo "RESULT|appcss|200|$APPCSS"
cd /opt/bjtu-helper/web/dist/assets 2>/dev/null || exit 1
echo "RESULT|jsfile_exists|200|$([ -f "$APPJS" ] && echo yes || echo no)"
echo "RESULT|cssfile_exists|200|$([ -f "$APPCSS" ] && echo yes || echo no)"
echo "RESULT|kw_counted|200|$(grep -o -F '计分课程' "$APPJS" | wc -l)"
echo "RESULT|kw_arith|200|$(grep -o -F '算术平均' "$APPJS" | wc -l)"
echo "RESULT|kw_reused|200|$(grep -o -F '已复用教务登录状态' "$APPJS" | wc -l)"
echo "RESULT|kw_probe|200|$(grep -o -F '正在检查登录状态' "$APPJS" | wc -l)"
echo "RESULT|kw_qr_only|200|$(grep -o -F '复制小程序链接' "$APPJS" | wc -l)"
echo "VERIFY_DONE"
"""

JS = r"""
const { DatabaseSync } = require('node:sqlite')
const { readFileSync } = require('node:fs')
const [cmd, a, b] = process.argv.slice(2)
if (cmd === 'seed') {
  const db = new DatabaseSync(a)
  db.exec('PRAGMA foreign_keys = ON;')
  const u = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()
  if (!u) { console.error('no users'); process.exit(1) }
  const exp = new Date(Date.now() + 10 * 60 * 1000).toISOString()
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(b, u.id, exp)
  console.log('seeded session for user', u.id)
  db.close()
} else if (cmd === 'clean') {
  const db = new DatabaseSync(a)
  db.exec('PRAGMA foreign_keys = ON;')
  const n = db.prepare("DELETE FROM sessions WHERE token LIKE 'e2e_test_%'").run().changes
  console.log('cleaned sessions:', n)
  db.close()
} else if (cmd === 'stat') {
  const j = JSON.parse(readFileSync(a, 'utf8'))
  const s = j.stats || {}
  console.log('STATS|' + s.weightedAverage + '|' + s.counted + '|' + s.totalCredits)
}
"""


def _run_remote() -> str:
    import subprocess
    import tempfile

    td = tempfile.mkdtemp(prefix="vgs-")
    psh = os.path.join(td, "verify_grade_session.sh")
    pjs = os.path.join(td, "verify_grade_session.cjs")
    with open(psh, "w", encoding="utf-8", newline="\n") as f:
        f.write(SH.replace("__DB__", DB))
    with open(pjs, "w", encoding="utf-8", newline="\n") as f:
        f.write(JS)
    for src, dst in ((psh, TMP_SH), (pjs, TMP_JS)):
        r = subprocess.run(["scp", "-q", "-o", "BatchMode=yes", src, f"bjtu:{dst}"], capture_output=True, text=True)
        if r.returncode != 0:
            print("scp 失败：", r.stderr)
            sys.exit(1)
    r = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "bjtu", f"bash {TMP_SH} 2>&1"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return (r.stdout or "") + (r.stderr or "")


def main() -> None:
    local_md5 = md5_local(LOCAL_SERVER_BUNDLE)
    print(f"本地 server/dist/index.cjs md5 = {local_md5}")

    print("执行线上验证（trap 清理临时 session）...\n")
    out = _run_remote()
    print(out)

    res = {}
    stats = ""
    for line in out.splitlines():
        if line.startswith("RESULT|"):
            p = line.split("|", 3)
            res[p[1]] = (p[2], p[3] if len(p) > 3 else "")
        elif line.startswith("STATS|"):
            stats = line

    checks = []

    def ck(name, ok, detail=""):
        checks.append((name, bool(ok), detail))

    v = res.get("health", ("", ""))
    ck("健康检查 200", v[0] == "200", f"{v[0]}")

    v = res.get("noauth_session", ("", ""))
    ck("GET /api/mis/session 未登录 → 401（新路由已注册）", v[0] == "401", f"{v[0]} {v[1][:60]}")

    v = res.get("session", ("", ""))
    ck("GET /api/mis/session 带 token → has:false（无会话时）", v[0] == "200" and '"has":false' in v[1], f"{v[0]} {v[1][:80]}")

    # 核心断言
    parts = stats.split("|")
    wavg = parts[1] if len(parts) > 1 else ""
    counted = parts[2] if len(parts) > 2 else ""
    credits = parts[3] if len(parts) > 3 else ""
    ck("★ 加权平均 == 84.9（五级制折算生效）", wavg == "84.9", f"实际 {wavg}")
    ck("计分课程 == 26", counted == "26", f"实际 {counted}")
    ck("总学分 == 59.5", credits == "59.5", f"实际 {credits}")

    v = res.get("servermd5", ("", ""))
    ck("server bundle md5 与本地一致", v[1] == local_md5, f"remote={v[1][:16]} local={local_md5[:16]}")

    v = res.get("jsfile_exists", ("", ""))
    ck("/app 引用的 app JS 在磁盘存在", v[1] == "yes", v[1])
    v = res.get("cssfile_exists", ("", ""))
    ck("/app 引用的 app CSS 在磁盘存在", v[1] == "yes", v[1])

    ck("前端含「计分课程」（算术平均已替换）", res.get("kw_counted", ("", ""))[1] not in ("", "0"), res.get("kw_counted", ("", ""))[1])
    ck("前端无「算术平均」（本地基准 0）", res.get("kw_arith", ("", ""))[1] == "0", res.get("kw_arith", ("", ""))[1])
    ck("前端含「已复用教务登录状态」（同步页复用视图）", res.get("kw_reused", ("", ""))[1] not in ("", "0"), res.get("kw_reused", ("", ""))[1])
    ck("前端「正在检查登录状态」= 4（四应用探测）", res.get("kw_probe", ("", ""))[1] == "4", res.get("kw_probe", ("", ""))[1])
    ck("前端无「复制小程序链接」（校园卡已精简）", res.get("kw_qr_only", ("", ""))[1] == "0", res.get("kw_qr_only", ("", ""))[1])

    print("\n" + "=" * 60)
    npass = 0
    for name, ok, detail in checks:
        npass += 1 if ok else 0
        line = f"  {'[PASS]' if ok else '[FAIL]'} {name}"
        if not ok and detail:
            line += f"  [{detail}]"
        print(line)
    print(f"\n通过 {npass} / {len(checks)}")
    print("VERIFY_DONE 出现：" + ("是" if "VERIFY_DONE" in out else "否（中途出错，trap 仍会清理）"))


if __name__ == "__main__":
    main()
