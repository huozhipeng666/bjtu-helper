# -*- coding: utf-8 -*-
"""
「修复批次」线上验证（部署之后的最后一道关）。

验证什么（对应 2026-10-14 修复批次）：
  1. 新增的 3 条邮箱路由（Coremail 只读通道）在线上真实注册（未登录 401 而非 404）；
     带临时 token 时能进入业务分支（400 + 业务文案），证明鉴权与参数校验链路可达。
  2. 空闲教室已按 deprecate 约定下架：带 token POST /api/classroom → 410 + 「已下线」文案。
  3. 成绩单接口带 token 时能进入会话校验（400），不再是无会话可用。
  4. 前端产物核对：/app 引用的 app-*.js / app-*.css 与服务器磁盘上的一致；
     前端关键词（收件箱（只读）/ 保存二维码 / 无「已下线」残留）。
  5. server/dist/index.cjs 的 md5 与本地一致。

做法（沿用本项目既有的「临时 session」技巧，生产强制验证码无法注册）：
  往 sessions 表插一个 e2e_test_ 前缀的临时 token → curl 带 Bearer 调接口 → 立刻删除。
整段验证写成单个 bash 文件在服务器上一次 exec 执行（paramiko 逐条 exec 有 channel 竞态）。

用法：
    python deploy/verify_app_fix.py      # 默认走 ssh 免密别名 bjtu（推荐，2026-10-14 起可用）
    # 无免密环境可回落 paramiko：BJTU_USE_PARAMIKO=1 BJTU_ROOT_PASS='密码' python deploy/verify_app_fix.py
"""
import os
import sys
import hashlib
import getpass
from pathlib import Path

TMP_SH = "/tmp/verify_app_fix.sh"
TMP_JS = "/tmp/verify_app_fix.cjs"
DB = "/opt/bjtu-helper/server/data/bjtu-helper.db"
LOCAL_SERVER_BUNDLE = Path(__file__).resolve().parent.parent / "server" / "dist" / "index.cjs"


def md5_local(p: Path) -> str:
    """本地文件 md5（纯 hex）。不依赖 paramiko —— 免密模式也要能算。"""
    return hashlib.md5(p.read_bytes()).hexdigest()

SH = r"""#!/bin/bash
set -u
DB="__DB__"
TOKEN="e2e_test_appfix_$$"
API=http://127.0.0.1:3001/api
cleanup() {
  cd /tmp && node /tmp/verify_app_fix.cjs clean "$DB" >/dev/null 2>&1
  rm -f /tmp/verify_app_fix.sh /tmp/verify_app_fix.cjs
}
trap cleanup EXIT

cd /tmp && node /tmp/verify_app_fix.cjs seed "$DB" "$TOKEN" || exit 1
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

echo "===== 接口断言 ====="
R health GET /health
R noauth_mblist POST /mailbox/list
R noauth_mbmsg POST /mailbox/message
R noauth_mbatt GET /mailbox/attachment
R noauth_rc GET "/report-card?lang=zh"
R classroom POST /classroom -H "$AUTH" -H "Content-Type: application/json" -d '{"week":1,"period":"all"}'
R mblist POST /mailbox/list -H "$AUTH" -H "Content-Type: application/json" -d '{}'
R mbmsg POST /mailbox/message -H "$AUTH" -H "Content-Type: application/json" -d '{}'
R rc GET "/report-card?lang=zh" -H "$AUTH"

echo "===== 服务端 bundle md5 ====="
echo "RESULT|servermd5|200|$(md5sum /opt/bjtu-helper/server/dist/index.cjs | awk '{print $1}')"

echo "===== 前端产物核对 ====="
APPJS=$(curl -s http://127.0.0.1/app | grep -o 'app-[^"]*\.js' | head -1)
APPCSS=$(curl -s http://127.0.0.1/app | grep -o 'app-[^"]*\.css' | head -1)
echo "RESULT|appjs|200|$APPJS"
echo "RESULT|appcss|200|$APPCSS"

cd /opt/bjtu-helper/web/dist/assets 2>/dev/null || exit 1
# ⚠️ 必须只检查 /app 实际引用的那个 hash 文件：
#    服务器按「只合并不删」策略保留了历次部署的旧 hash 产物（让缓存旧页面的用户不 404），
#    对 app-*.js 通配 grep 会把旧版本的内容也算进来（曾误报「空闲教室」残留）。
echo "RESULT|jsfile_exists|200|$([ -f "$APPJS" ] && echo yes || echo no)"
echo "RESULT|cssfile_exists|200|$([ -f "$APPCSS" ] && echo yes || echo no)"
echo "RESULT|kw_classroom|200|$(grep -o -F '空闲教室' "$APPJS" | wc -l)"
echo "RESULT|kw_mailbox|200|$(grep -o -F '收件箱（只读）' "$APPJS" | wc -l)"
echo "RESULT|kw_saveqr|200|$(grep -o -F '保存二维码' "$APPJS" | wc -l)"
echo "RESULT|kw_gone|200|$(grep -o -F '已下线' "$APPJS" | wc -l)"
echo "VERIFY_DONE"
"""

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


def _run_remote() -> str:
    """上传脚本并执行，返回输出。

    默认走 ssh 免密别名（本机 ~/.ssh/config 的 `Host bjtu`，publickey 认证；
    2026-10-14 起服务器已配好，与当日部署同款通道）。
    需要用密码时：设 BJTU_USE_PARAMIKO=1 + BJTU_ROOT_PASS 回落到 paramiko。
    """
    use_paramiko = os.environ.get("BJTU_USE_PARAMIKO") == "1" and os.environ.get("BJTU_ROOT_PASS")
    if use_paramiko:
        import deploy_mis as dm  # noqa: E402  （paramiko 只在回落模式下才需要）

        client = dm.ssh_connect()
        sftp = client.open_sftp()
        with sftp.file(TMP_JS, "w") as f:
            f.write(JS)
        with sftp.file(TMP_SH, "w") as f:
            f.write(SH.replace("__DB__", DB))
        dm.run(client, f"chmod +x {TMP_SH}")
        out = dm.run(client, f"bash {TMP_SH} 2>&1", check=False)
        client.close()
        return out

    import subprocess
    import tempfile

    td = tempfile.mkdtemp(prefix="vaf-")
    psh = os.path.join(td, "verify_app_fix.sh")
    pjs = os.path.join(td, "verify_app_fix.cjs")
    with open(psh, "w", encoding="utf-8", newline="\n") as f:
        f.write(SH.replace("__DB__", DB))
    with open(pjs, "w", encoding="utf-8", newline="\n") as f:
        f.write(JS)
    for src, dst in ((psh, TMP_SH), (pjs, TMP_JS)):
        r = subprocess.run(
            ["scp", "-q", "-o", "BatchMode=yes", src, f"bjtu:{dst}"],
            capture_output=True,
            text=True,
        )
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

    print("执行线上修复批次验证（脚本内含 trap 清理临时 session）...\n")
    out = _run_remote()
    print(out)

    res = {}
    for line in out.splitlines():
        if line.startswith("RESULT|"):
            p = line.split("|", 3)
            res[p[1]] = (p[2], p[3] if len(p) > 3 else "")

    checks = []

    def ck(name, ok, detail=""):
        checks.append((name, bool(ok), detail))

    ck("健康检查 200", res.get("health", ("",))[0] == "200", res.get("health", ("", ""))[1][:60])
    for k, label in [
        ("noauth_mblist", "邮箱列表 未登录"),
        ("noauth_mbmsg", "邮件详情 未登录"),
        ("noauth_mbatt", "附件下载 未登录"),
        ("noauth_rc", "成绩单 未登录"),
    ]:
        v = res.get(k, ("", ""))
        ck(f"{label} → 401（路由已注册）", v[0] == "401", f"{v[0]} {v[1][:60]}")

    v = res.get("classroom", ("", ""))
    ck("空闲教室 → 410 已下架", v[0] == "410" and "已下线" in v[1], f"{v[0]} {v[1][:80]}")

    v = res.get("mblist", ("", ""))
    ck("邮箱列表（带 token）→ 400 可达业务校验", v[0] == "400" and "会话" in v[1], f"{v[0]} {v[1][:80]}")
    v = res.get("mbmsg", ("", ""))
    ck("邮件详情（带 token）→ 400 可达业务校验", v[0] == "400" and "邮件" in v[1], f"{v[0]} {v[1][:80]}")
    v = res.get("rc", ("", ""))
    ck("成绩单（带 token）→ 400 可达业务校验", v[0] == "400", f"{v[0]} {v[1][:80]}")

    v = res.get("servermd5", ("", ""))
    ck("server bundle md5 与本地一致", v[1] == local_md5, f"remote={v[1][:16]} local={local_md5[:16]}")

    v = res.get("jsfile_exists", ("", ""))[1]
    ck("/app 引用的 app JS 在磁盘存在", v == "yes", v)
    v = res.get("cssfile_exists", ("", ""))[1]
    ck("/app 引用的 app CSS 在磁盘存在", v == "yes", v)

    kc = res.get("kw_classroom", ("", ""))[1]
    ck("新 JS 里「空闲教室」仅剩变动域映射（本地基准 1）", kc in ("0", "1"), kc)
    km = res.get("kw_mailbox", ("", ""))[1]
    ck("前端含「收件箱（只读）」", km not in ("", "0"), km)
    ks = res.get("kw_saveqr", ("", ""))[1]
    ck("前端含「保存二维码」", ks not in ("", "0"), ks)
    kg = res.get("kw_gone", ("", ""))[1]
    ck("前端无「已下线」残留文案", kg == "0", kg)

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
    _orig = getpass.getpass
    getpass.getpass = lambda prompt="": (os.environ.get("BJTU_ROOT_PASS") or _orig(prompt))
    main()
