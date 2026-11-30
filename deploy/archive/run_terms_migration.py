# -*- coding: utf-8 -*-
"""
线上多学期数据迁移（E1 配套）—— 部署完成后运行，把存量数据从「单学期」补齐为「多学期」。

为什么单独一个脚本：`deploy_now.py` 只替换 dist 并重启，**不会动生产库的数据值**。
本次改动新增了 `courses.term` 列（服务重启时由 db.ts 的 ensureCol 自动补上），
但存量课程的 term 仍是 NULL。不迁移代码也能跑（读取侧把 NULL 当作当前学期），
代价是老课程会「跟着用户走」并可能被新学期的开学日重新解释周次 —— 所以必须回填。

执行顺序（每步独立一次 exec，避免 restart+health 的 channel 竞态）：
  1. 上传单文件迁移包 → /tmp/migrate-terms.cjs（服务器无 tsx，故用 esbuild 打成 cjs）
  2. 上传只读体检脚本 → /tmp/check_terms.cjs，打印迁移前状态
  3. 迁移 --dry-run（预演，不写库）
  4. 迁移正式执行（自带 VACUUM INTO 备份）
  5. 再跑一次（验证幂等：第二次应「需要处理 0 个」）
  6. 体检脚本复查 + 清理临时文件 + chown 数据目录

用法：
    BJTU_ROOT_PASS='密码' python deploy/run_terms_migration.py
"""
import os
import sys
import getpass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import deploy_mis as dm  # noqa: E402

REMOTE_DB = "/opt/bjtu-helper/server/data/bjtu-helper.db"
TMP_MIGRATE = "/tmp/migrate-terms.cjs"
TMP_CHECK = "/tmp/check_terms.cjs"

# 线上学期口径：2026-09-07 开学、16 周（与 db.ts 默认值、已落库的 user_settings 一致）。
# 显式传入而不是依赖环境变量：13 个没有 settings 记录的用户，其学期 id 由这个日期派生，
# 「在 shell 里跑迁移」与「systemd 里跑服务」的环境不一致会让他们被钉到错的学期 id 上。
SEMESTER_START = "2026-09-07"

LOCAL_MIGRATE = dm.LOCAL_ROOT / "scripts" / "dist" / "migrate-terms.cjs"

# 只读体检：打印「迁移前/后」的关键分布。全部只读，不改任何数据。
# 参数与迁移脚本统一用 --db=（不用位置参数：两处风格不一致时最容易把库路径传错文件）。
CHECK_JS = r"""
const { DatabaseSync } = require('node:sqlite')
const dbArg = process.argv.find((a) => a.startsWith('--db='))
if (!dbArg) { console.error('✗ 需要 --db=<数据库文件>'); process.exit(2) }
const db = new DatabaseSync(dbArg.slice(5), { readOnly: true })
const one = (sql, ...p) => { const r = db.prepare(sql).get(...p); return r ? Number(Object.values(r)[0]) : 0 }
const users = one('SELECT COUNT(*) FROM users')
const settings = one('SELECT COUNT(*) FROM user_settings')
console.log('users                    =', users)
console.log('user_settings            =', settings, settings === users ? '(每个用户都有设置记录)' : '(有 ' + (users - settings) + ' 个用户没有设置记录)')
console.log('courses 总数             =', one('SELECT COUNT(*) FROM courses'))
console.log('courses.user_id NULL     =', one('SELECT COUNT(*) FROM courses WHERE user_id IS NULL'))
console.log('courses.term NULL(有主)  =', one('SELECT COUNT(*) FROM courses WHERE term IS NULL AND user_id IS NOT NULL'))
console.log('settings 无 currentTermId=', one("SELECT COUNT(*) FROM user_settings WHERE json_extract(data,'$.currentTermId') IS NULL OR json_extract(data,'$.currentTermId')=''"))
console.log('settings 无 terms 数组   =', one("SELECT COUNT(*) FROM user_settings WHERE json_extract(data,'$.terms') IS NULL"))
console.log('-- settings 里学期口径分布（核对 --semester-start 是否与线上一致）--')
for (const r of db.prepare("SELECT json_extract(data,'$.semester.startDate') d, json_extract(data,'$.semester.totalWeeks') w, COUNT(*) c FROM user_settings GROUP BY d, w ORDER BY c DESC").all()) {
  console.log('   startDate=' + r.d + ' totalWeeks=' + r.w + ' -> ' + r.c + ' 个用户')
}
console.log('-- 有主课程按 term 分布 --')
for (const r of db.prepare("SELECT COALESCE(term,'(NULL)') t, COUNT(*) c FROM courses WHERE user_id IS NOT NULL GROUP BY term ORDER BY c DESC").all()) {
  console.log('   ' + r.t + ' : ' + r.c)
}
console.log('-- 学期 id 取值去重 --')
for (const r of db.prepare('SELECT DISTINCT term FROM courses WHERE term IS NOT NULL ORDER BY term').all()) console.log('   ' + r.term)
db.close()
"""


def main() -> None:
    if not LOCAL_MIGRATE.exists():
        dm.die(f"找不到迁移包 {LOCAL_MIGRATE}，请先执行：npm run build:migrate")

    client = dm.ssh_connect()
    sftp = client.open_sftp()

    print("\n[0/6] 核对服务端学期口径环境变量（应当为空，即用内置 9/7 规则）...")
    print(dm.run(client, "systemctl show bjtu-helper -p Environment | tr ' ' '\\n' | grep -i SEMESTER || echo '(未设置 SEMESTER_START_DATE)'"))

    print("[1/6] 上传迁移包与体检脚本 ...")
    sftp.put(str(LOCAL_MIGRATE), TMP_MIGRATE)
    with sftp.file(TMP_CHECK, "w") as f:
        f.write(CHECK_JS)
    print("  - 已上传", TMP_MIGRATE, "和", TMP_CHECK)

    def sh(cmd: str, label: str) -> str:
        # cd /tmp：避开 /opt/bjtu-helper/package.json 的 "type": "module" 作用域
        full = f"cd /tmp && {cmd}"
        print(f"\n$ {full}")
        out = dm.run(client, full)
        print(out)
        return out

    print("[2/6] 迁移前体检（只读）...")
    before = sh(f"node {TMP_CHECK} --db={REMOTE_DB}", "before")

    print("[3/6] 预演（--dry-run，不写库）...")
    dry = sh(f"node {TMP_MIGRATE} --db={REMOTE_DB} --semester-start={SEMESTER_START} --dry-run", "dry")
    if "未做任何修改" not in dry:
        dm.die("预演未正常完成，停止（不执行正式迁移）")

    print("[4/6] 正式迁移（含 VACUUM INTO 备份）...")
    real = sh(f"node {TMP_MIGRATE} --db={REMOTE_DB} --semester-start={SEMESTER_START}", "real")
    if "迁移完成" not in real:
        dm.die("迁移未报告成功，请检查上面的输出（脚本失败会自动回滚，库不会被写坏）")

    print("[5/6] 幂等复跑（预期「需要处理 0 个」）...")
    again = sh(f"node {TMP_MIGRATE} --db={REMOTE_DB} --semester-start={SEMESTER_START}", "again")
    if "需要处理 0 个" not in again:
        print("  ⚠ 第二次复跑仍有变更，请人工确认（不一定是错，但需要解释）")

    print("[6/6] 迁移后体检（只读）+ 清理 ...")
    after = sh(f"node {TMP_CHECK} --db={REMOTE_DB}", "after")
    dm.run(client, f"rm -f {TMP_MIGRATE} {TMP_CHECK}")
    dm.run(client, "chown -R bjtu:bjtu /opt/bjtu-helper/server/data")
    dm.run(client, "ls -la /opt/bjtu-helper/server/data/ | head -20")

    print("\n" + "=" * 60)
    print("迁移前 / 后关键指标对比")
    print("=" * 60)
    print("--- 迁移前 ---")
    print(before.strip())
    print("--- 迁移后 ---")
    print(after.strip())
    print("\n判定标准：")
    print("  · courses.term NULL(有主) 必须为 0")
    print("  · settings 无 currentTermId 必须为 0")
    print("  · settings 无 terms 数组   必须为 0")
    print("  · courses 总数迁移前后必须一致（只改归属，不删数据）")


if __name__ == "__main__":
    _orig = getpass.getpass
    getpass.getpass = lambda prompt="": (os.environ.get("BJTU_ROOT_PASS") or _orig(prompt))
    main()
