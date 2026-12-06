/**
 * 作业 → DDL 的**落库**回归：npx tsx scripts/test-ddl-import.mts
 *
 * 为什么要有这一层（单测已经覆盖了"转换得对不对"，这里覆盖"写进去对不对"）：
 *   ① INSERT 的列数与占位符必须与 tasks 的真实表结构一致 —— 这类错误在类型检查里
 *      看不出来，只会在用户点按钮的那一刻抛 SQLITE_ERROR；
 *   ② 幂等去重是**用户会连点**的按钮，重复点必须不产生重复条目；
 *   ③ 取消导入按标题前缀匹配，绝不能误删用户手建的 DDL，也不能删到另一个来源的行。
 *
 * 用临时 DATA_DIR 起一个全新的库，跑完删掉 —— 不碰 server/data 里的真实数据。
 * ⚠️ DATA_DIR 必须在 import db.ts **之前**设置，所以下面用动态 import。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-ddl-import-'))
process.env.DATA_DIR = dataDir

const { db, createGuestUser } = await import('../../server/src/db')
const { buildCitelDdlDraft, buildHomeworkDdlDraft, buildPhyVlabDdlDraft } = await import('../../server/src/ddlDraft')
const { applyDdlDrafts, applyDdlUpserts, removeImportedDdl } = await import('../../server/src/ddlImport')

const user = createGuestUser()

/** 两条课程平台作业 */
function homeworkDrafts() {
  return [
    buildHomeworkDdlDraft({ courseName: '高等数学', title: '第一次作业', endTime: '2026-10-07 23:00:00', homeworkType: 0 }),
    buildHomeworkDdlDraft({ courseName: '数据结构', title: '课程设计', endTime: '2026-12-01 12:30:00', homeworkType: 1 })
  ].flatMap((r) => (r.draft ? [r.draft] : []))
}

/** 一条物理在线作业 */
function phyvlabDrafts() {
  const r = buildPhyVlabDdlDraft({ courseName: '大学物理实验', title: '实验一', dueTimestamp: secOfLocal(2026, 10, 9, 18, 0) })
  return r.draft ? [r.draft] : []
}

function secOfLocal(y: number, m: number, d: number, hh = 0, mm = 0): number {
  return Math.floor(Date.UTC(y, m - 1, d, hh, mm) / 1000) - 8 * 3600
}

const countTasks = () => (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE user_id = ?`).get(user.id) as { c: number }).c

console.log('\n▶ 首次写入')
check('两条作业都转换成功', homeworkDrafts().length === 2, String(homeworkDrafts().length))
const first = applyDdlDrafts(user.id, homeworkDrafts())
check('新增 2 条、跳过 0 条', first.added === 2 && first.skipped === 0, JSON.stringify(first))
check('tasks 表实际 2 行', countTasks() === 2, String(countTasks()))

const rows = db.prepare(`SELECT * FROM tasks WHERE user_id = ? ORDER BY due_date`).all(user.id) as Record<string, unknown>[]
const row1 = rows[0] ?? {}
check('标题带来源前缀', row1.title === '课程平台作业 · 高等数学 · 第一次作业', String(row1.title))
check('类型 homework', row1.type === 'homework', String(row1.type))
check('状态 pending（新导入的都是待办）', row1.status === 'pending', String(row1.status))
check('优先级 medium', row1.priority === 'medium', String(row1.priority))
check('截止日期', row1.due_date === '2026-10-07', String(row1.due_date))
check('截止时间 23:00（平台的截止时刻）', row1.due_time === '23:00', String(row1.due_time))
check('未挂课程（course_id 为 NULL）', row1.course_id === null, String(row1.course_id))
check('备注带来源', String(row1.notes).includes('智慧课程平台'), String(row1.notes))
check('sort_order 走默认值 0', Number(row1.sort_order) === 0, String(row1.sort_order))

const row2 = rows[1] ?? {}
check('第二条的截止日期（排序生效）', row2.due_date === '2026-12-01', String(row2.due_date))
check('第二条的截止时间 12:30', row2.due_time === '12:30', String(row2.due_time))

console.log('\n▶ 重复点击（幂等）')
const second = applyDdlDrafts(user.id, homeworkDrafts())
check('第二次新增 0、跳过 2', second.added === 0 && second.skipped === 2, JSON.stringify(second))
check('表里仍然只有 2 条', countTasks() === 2, String(countTasks()))

console.log('\n▶ 同一次调用里的重复草稿只写一条')
const dup = applyDdlDrafts(user.id, [...homeworkDrafts(), ...homeworkDrafts()])
check('4 条草稿里只有 0 条新增', dup.added === 0 && dup.skipped === 4, JSON.stringify(dup))
check('表里仍然只有 2 条', countTasks() === 2, String(countTasks()))

console.log('\n▶ 另一个来源写自己的行')
const pv = applyDdlDrafts(user.id, phyvlabDrafts())
check('物理在线新增 1 条', pv.added === 1, JSON.stringify(pv))
check('表里共 3 条', countTasks() === 3, String(countTasks()))
const pvRow = db.prepare(`SELECT * FROM tasks WHERE user_id = ? AND instr(title, '物理在线') = 1`).get(user.id) as Record<string, unknown>
check('物理在线标题前缀', String(pvRow.title) === '物理在线 · 大学物理实验 · 实验一', String(pvRow.title))
check('物理在线截止时间 18:00', pvRow.due_time === '18:00', String(pvRow.due_time))

console.log('\n▶ 空批次不写库')
const empty = applyDdlDrafts(user.id, [])
check('空批次返回 0/0', empty.added === 0 && empty.skipped === 0, JSON.stringify(empty))
check('表里仍然只有 3 条', countTasks() === 3, String(countTasks()))

/* ---------------- 取消导入 ----------------
   这段要盯住三件事：
     ① 只删「以自己前缀开头」的行 —— 用户手建的 DDL 与另一个来源的行都不能被误删；
     ② 重复移除返回 0 而不是报错（幂等）；
     ③ 用 instr 而不是 LIKE：作业名里带下划线/百分号不能被当成通配符。 */
console.log('\n▶ 取消导入（removeImportedDdl）')

/* 手建两条：一条与来源无关，一条名字里故意带下划线与 % */
db.prepare(`INSERT INTO tasks (user_id, title, due_date, due_time) VALUES (?, ?, '2026-11-01', '')`).run(user.id, '交实验报告')
db.prepare(`INSERT INTO tasks (user_id, title, due_date, due_time) VALUES (?, ?, '2026-11-02', '')`).run(user.id, '复习_线代 100%')
check('移除前：5 条 DDL', countTasks() === 5, String(countTasks()))

const rmHw = removeImportedDdl(user.id, 'homework')
check('移除课程平台作业：删 2 条', rmHw === 2, String(rmHw))
check('剩下 3 条（物理在线 + 2 条手建）', countTasks() === 3, String(countTasks()))
check('手建的 DDL 未被误删', (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE user_id = ? AND instr(title, '课程平台作业') = 0 AND instr(title, '物理在线') = 0`).get(user.id) as { c: number }).c === 2)
check('物理在线的行原封不动', (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE user_id = ? AND instr(title, '物理在线') = 1`).get(user.id) as { c: number }).c === 1)

const rmAgain = removeImportedDdl(user.id, 'homework')
check('重复移除返回 0（幂等，不报错）', rmAgain === 0, String(rmAgain))

const rmPv = removeImportedDdl(user.id, 'phyvlab')
check('移除物理在线：删 1 条', rmPv === 1, String(rmPv))
check('只剩 2 条手建的', countTasks() === 2, String(countTasks()))

const keepsUnderscore = (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE user_id = ? AND title = '复习_线代 100%'`).get(user.id) as { c: number }).c
check('带下划线与 % 的手建 DDL 完好（instr 不是 LIKE）', keepsUnderscore === 1, String(keepsUnderscore))

/* ---------------- CITEL：按平台稳定键 upsert ----------------
   这里专门覆盖「老师延期」这个场景：如果走旧的 applyDdlDrafts（自然键含日期），
   改时间会新增一行，旧的过期 DDL 还留着 —— 用户会以为有两条不同的作业。 */
console.log('\n▶ CITEL 作业：按 cmid upsert')
const ct1 = buildCitelDdlDraft({ id: 9001, courseName: 'C 语言', title: '作业一', dueTime: secOfLocal(2026, 12, 10, 20, 0), submitted: false }).draft!
const ct2 = buildCitelDdlDraft({ id: 9002, courseName: 'C 语言', title: '作业二', dueTime: secOfLocal(2026, 12, 12, 20, 0), submitted: false }).draft!
const both = [
  { sourceKey: 'citel:cmid:9001', draft: ct1 },
  { sourceKey: 'citel:cmid:9002', draft: ct2 }
]
const u1 = applyDdlUpserts(user.id, 'citel', both)
check('首次同步新增 2 条', u1.added === 2 && u1.updated === 0 && u1.changedIds.length === 2, JSON.stringify(u1))
check('表里变成 4 条（2 条手建 + 2 条 CITEL）', countTasks() === 4, String(countTasks()))

const u2 = applyDdlUpserts(user.id, 'citel', both)
check('重复同步全部 unchanged，不新增', u2.unchanged === 2 && u2.added === 0 && u2.updated === 0, JSON.stringify(u2))
check('表里仍然 4 条', countTasks() === 4, String(countTasks()))

const ct1Changed = buildCitelDdlDraft({ id: 9001, courseName: 'C 语言', title: '作业一', dueTime: secOfLocal(2026, 12, 11, 18, 30), submitted: false }).draft!
const u3 = applyDdlUpserts(user.id, 'citel', [{ sourceKey: 'citel:cmid:9001', draft: ct1Changed }])
check('老师延期 → updated=1，不是新增', u3.updated === 1 && u3.added === 0 && u3.changedIds.length === 1, JSON.stringify(u3))
check('表里仍然 4 条（没有新旧两条并存）', countTasks() === 4, String(countTasks()))
const changed = db.prepare(`SELECT * FROM tasks WHERE id = ?`).get(u3.changedIds[0]) as Record<string, unknown>
check('原行的日期已更新', changed.due_date === '2026-12-11' && changed.due_time === '18:30', `${changed.due_date} ${changed.due_time}`)
check('备注里的截止文案也已更新', String(changed.notes).includes('2026-12-11 18:30'), String(changed.notes))

/* 用户在 DDL 页勾了完成，平台改名/改时间后不能被"同步"回 pending */
db.prepare(`UPDATE tasks SET status = 'done' WHERE id = ?`).run(u3.changedIds[0])
applyDdlUpserts(user.id, 'citel', [{ sourceKey: 'citel:cmid:9001', draft: ct1Changed }])
const keptStatus = (db.prepare(`SELECT status FROM tasks WHERE id = ?`).get(u3.changedIds[0]) as { status: string }).status
check('同步不覆盖用户勾选的完成状态', keptStatus === 'done', keptStatus)

/* 旧版本按前缀导入的行没有 link 记录；升级后按自然键认领，不能整批重复 */
db.prepare(`DELETE FROM ddl_import_links WHERE user_id = ? AND source_key = ?`).run(user.id, 'citel:cmid:9002')
const claimed = applyDdlUpserts(user.id, 'citel', [{ sourceKey: 'citel:cmid:9002', draft: ct2 }])
check('无映射时按自然键认领旧行', claimed.added === 0 && claimed.unchanged === 1, JSON.stringify(claimed))
check('认领后仍然 4 条', countTasks() === 4, String(countTasks()))
check(
  '认领后补上了映射（下次就能按 cmid 更新）',
  (db.prepare(`SELECT COUNT(*) AS c FROM ddl_import_links WHERE user_id = ? AND source_key = ?`).get(user.id, 'citel:cmid:9002') as { c: number }).c === 1
)

const rmCitel = removeImportedDdl(user.id, 'citel')
check('取消导入删除 2 条 CITEL DDL', rmCitel === 2, String(rmCitel))
check('只剩 2 条手建 DDL', countTasks() === 2, String(countTasks()))
check(
  '映射表同步清空',
  (db.prepare(`SELECT COUNT(*) AS c FROM ddl_import_links WHERE user_id = ?`).get(user.id) as { c: number }).c === 0
)

db.close()
rmSync(dataDir, { recursive: true, force: true })

console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
