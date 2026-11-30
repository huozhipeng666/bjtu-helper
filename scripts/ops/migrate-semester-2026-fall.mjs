#!/usr/bin/env node
/**
 * 批量统一所有用户的学期设置（开学日 / 总周数）。
 * 默认目标 = 2026-2027 秋季学期教务口径：**开学日 2026-09-07（周一）、总周数 16**。
 *
 * 为什么要给「没有 user_settings 记录」的用户也补一条？
 *   后端 getSettings() 在没有记录时走代码默认值，不落库。只改代码默认值的话，
 *   本次改完新注册用户是对的，但已存在的老用户仍可能被旧默认值影响（例如他们
 *   改过其他设置、或将来默认值再变）。显式落库 = 值被固定下来，不受后续代码改动影响。
 *
 * 用法（在本机仓库根执行）：
 *   node scripts/migrate-semester-2026-fall.mjs --dry-run     # 只看会改什么，不写库
 *   node scripts/migrate-semester-2026-fall.mjs               # 正式执行（自动先备份）
 *   node scripts/migrate-semester-2026-fall.mjs --db=C:/path/bjtu-helper.db
 *   node scripts/migrate-semester-2026-fall.mjs --start-date=2026-09-07 --weeks=16
 *
 * 参数优先级：命令行 `--start-date/--weeks` > 环境变量 MIGRATE_START_DATE/MIGRATE_TOTAL_WEEKS > 内置默认。
 * 跨学年改期直接换参数即可，不用改脚本。
 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const dbArg = args.find((a) => a.startsWith('--db='))
const dateArg = args.find((a) => a.startsWith('--start-date='))
const weeksArg = args.find((a) => a.startsWith('--weeks='))

const START_DATE = (dateArg ? dateArg.slice('--start-date='.length) : process.env.MIGRATE_START_DATE ?? '2026-09-07').trim()
const TOTAL_WEEKS = Number(weeksArg ? weeksArg.slice('--weeks='.length) : process.env.MIGRATE_TOTAL_WEEKS ?? 16)
/** 与 server/src/db.ts 的 DEFAULT_PERIODS 保持一致（脚本无法 import TS，故在此镜像一份） */
const DEFAULT_PERIODS = [
  { index: 1, start: '08:00', end: '09:50' },
  { index: 2, start: '10:10', end: '12:00' },
  { index: 3, start: '12:10', end: '14:00' },
  { index: 4, start: '14:10', end: '16:00' },
  { index: 5, start: '16:20', end: '18:10' },
  { index: 6, start: '19:00', end: '20:50' },
  { index: 7, start: '21:00', end: '21:50' }
]

const dbPath = dbArg
  ? dbArg.slice('--db='.length)
  : join(process.env.DATA_DIR ? process.env.DATA_DIR : join(process.cwd(), 'server', 'data'), 'bjtu-helper.db')

/* ---------------- 入参自检：宁可不动库，也不要写进一个错日期 ---------------- */
if (!/^\d{4}-\d{2}-\d{2}$/.test(START_DATE)) {
  console.error(`✗ 开学日格式不合法：${START_DATE}（应为 YYYY-MM-DD）`)
  process.exit(1)
}
if (!Number.isInteger(TOTAL_WEEKS) || TOTAL_WEEKS < 1 || TOTAL_WEEKS > 60) {
  console.error(`✗ 总周数不合法：${TOTAL_WEEKS}（应为 1-60 的整数）`)
  process.exit(1)
}
{
  const [y, m, d] = START_DATE.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    console.error(`✗ 开学日不是真实存在的日期：${START_DATE}`)
    process.exit(1)
  }
  const dow = dt.getDay() // 0=周日
  if (dow !== 1) {
    console.warn(`⚠ 警告：${START_DATE} 是周${'日一二三四五六'[dow]}，不是周一。第一教学周不从周一起算会导致整学期周次错位。`)
  }
}

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA journal_mode=WAL;')

const users = db.prepare('SELECT id, username FROM users ORDER BY id').all()
if (users.length === 0) {
  console.log('库里没有用户，无需迁移。')
  process.exit(0)
}

/* ---------------- 备份：WAL 模式下直接复制 db 文件会漏掉未 checkpoint 的数据，
   所以用 VACUUM INTO 由 SQLite 自己产出一个事务一致的快照 ---------------- */
if (!dryRun) {
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')
  const backup = `${dbPath.replace(/\.db$/, '')}-backup-semester-${ts}.db`
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  console.log(`✓ 已备份：${backup}`)
}

const selectStmt = db.prepare('SELECT data FROM user_settings WHERE user_id = ?')
const upsertStmt = db.prepare(
  `INSERT INTO user_settings (user_id, data) VALUES (?, ?)
   ON CONFLICT(user_id) DO UPDATE SET data = excluded.data`
)

let created = 0
let updated = 0
let skipped = 0

for (const u of users) {
  const row = selectStmt.get(u.id)
  let settings = null
  if (row) {
    try {
      settings = JSON.parse(row.data)
    } catch {
      console.warn(`⚠ uid=${u.id} 的设置 JSON 解析失败，已用默认结构覆盖（原值保留在备份中）`)
    }
  }
  const had = !!row
  if (!settings || typeof settings !== 'object') settings = {}
  if (!settings.semester || typeof settings.semester !== 'object') settings.semester = {}
  if (!Array.isArray(settings.periods) || settings.periods.length === 0) settings.periods = DEFAULT_PERIODS

  const before = { ...settings.semester }
  // 未设置过学期名时给一个默认值；已设置（如"2026-2027 学年 秋季学期"）则不动
  if (!settings.semester.name) settings.semester.name = '2026-2027 学年 秋季学期'
  settings.semester.startDate = START_DATE
  settings.semester.totalWeeks = TOTAL_WEEKS

  const unchanged = before.startDate === START_DATE && before.totalWeeks === TOTAL_WEEKS
  const action = !had ? '新建' : unchanged ? '无变化' : '更新'
  if (unchanged && had) skipped++
  else if (!had) created++
  else updated++

  console.log(
    `  uid=${String(u.id).padEnd(3)} ${String(u.username).padEnd(24)} ${action}` +
      `  ${before.startDate ?? '—'}/${before.totalWeeks ?? '—'} → ${START_DATE}/${TOTAL_WEEKS}`
  )

  if (!dryRun) upsertStmt.run(u.id, JSON.stringify(settings))
}

console.log(
  `\n${dryRun ? '[DRY-RUN] 未写入数据库。' : '✓ 迁移完成。'} 共 ${users.length} 个用户：` +
    `新建 ${created}，更新 ${updated}，无变化 ${skipped}。目标开学日=${START_DATE}，总周数=${TOTAL_WEEKS}`
)
