/**
 * 多学期改造 · 存量数据回填（E1 配套迁移）
 *
 * 做什么（三步，全部幂等）：
 *   1. 给 `courses.term` 列补上（若库还没这一列）；
 *   2. 把每个用户的设置**归一化后落库**：写入 terms 列表与 currentTermId，
 *      使「当前学期」从「每次读时临时合成」变成「库里有明确记录」；
 *   3. 把 `term IS NULL` 的存量课程钉到该用户的当前学期上。
 *
 * 为什么必须单独跑一次（部署 ≠ 数据迁移）：
 *   代码上线后，读取侧会把 NULL 当作「属于当前学期」，所以**不迁移也不会丢数据**。
 *   但代价是：NULL 课程会「跟着用户走」—— 用户一切换到新学期，上个学期的老课程
 *   就会以新学期的开学日重新解释周次（周次错位），且覆盖导入会把它们一起清掉。
 *   回填 term 后每门课只属于一个学期，这两个问题同时消失。
 *
 * 安全措施：
 *   - 默认先 `VACUUM INTO` 打一份带时间戳的快照（WAL 模式下 `cp` 会拷到不完整的库，必须用 VACUUM INTO）；
 *   - 支持 `--dry-run`：只打印将要发生的变更，不写库、不备份；
 *   - 整个回填写入包在单个事务里，中途失败自动回滚。
 *
 * 用法：
 *   npx tsx scripts/migrate-terms.mts                      # 正式执行（默认库 server/data/bjtu-helper.db）
 *   npx tsx scripts/migrate-terms.mts --dry-run            # 预演
 *   npx tsx scripts/migrate-terms.mts --db=/opt/bjtu-helper/server/data/bjtu-helper.db
 *
 * ⚠️ 跨学年改过开学日（env SEMESTER_START_DATE）的服务器上，请确保执行本脚本时
 *    环境变量与线上服务一致，否则「无设置记录的用户」会被钉到不同的学期 id 上。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  defaultSemesterStartDate,
  defaultSettings
} from '../../server/src/semesterDefaults'
import { normalizeSettings } from '../../server/src/terms'
import type { Settings } from '../../server/src/types'

const USAGE = `用法：
  npx tsx scripts/migrate-terms.mts [--db=<数据库文件>] [--semester-start=YYYY-MM-DD] [--dry-run] [--no-backup]

  --db=<路径>              目标库；默认 <当前工作目录>/server/data/bjtu-helper.db
  --semester-start=<日期>  给「没有设置记录的用户」定学期 id 用的开学日口径；
                           不传则读环境变量 SEMESTER_START_DATE，再否则按内置规则取 9/7。
                           ⚠️ 必须与线上服务一致，否则这些用户会被钉到错误的学期 id。
  --dry-run                只打印将发生的变更，不写库、不备份
  --no-backup              跳过 VACUUM INTO 备份（仅测试用，生产别加）`

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const noBackup = args.includes('--no-backup')

/**
 * 严格解析参数：**任何无法识别的参数一律报错退出**。
 *
 * 为什么不能「忽略未知参数」：本脚本的第一版就是这样，结果运维脚本误把数据库路径当
 * 位置参数传进来（`node migrate.cjs /opt/.../bjtu-helper.db --dry-run`），路径被静默忽略、
 * 回落到「当前工作目录下的默认库」，报出的却是「找不到数据库」。
 * 对碰生产数据的脚本来说，参数被静默忽略比直接报错危险得多 —— 它可能让你以为
 * 在预演某个库，实际在操作另一个库。所以这里宁可不兼容，也要把拼写错误顶出来。
 */
const known = (a: string) =>
  a === '--dry-run' ||
  a === '--no-backup' ||
  a.startsWith('--db=') ||
  a.startsWith('--semester-start=')
const unknown = args.filter((a) => !known(a))
if (unknown.length > 0) {
  console.error(`✗ 无法识别的参数：${unknown.map((a) => JSON.stringify(a)).join(', ')}\n`)
  console.error(USAGE)
  process.exit(2)
}

const dbArg = args.find((a) => a.startsWith('--db='))
const dbPath = dbArg
  ? resolve(dbArg.slice('--db='.length))
  : resolve(join('server', 'data', 'bjtu-helper.db'))

/* 显式开学日优先于环境变量：给「没有设置记录的用户」定学期 id 时用，
   避免「在 shell 里跑迁移」与「systemd 里跑服务」的环境差异导致口径不一致。 */
const startArg = args.find((a) => a.startsWith('--semester-start='))
if (startArg) {
  const v = startArg.slice('--semester-start='.length).trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    console.error(`✗ --semester-start 需为 YYYY-MM-DD，收到 ${JSON.stringify(v)}\n`)
    console.error(USAGE)
    process.exit(2)
  }
  process.env.SEMESTER_START_DATE = v
}

if (!existsSync(dbPath)) {
  console.error(`✗ 找不到数据库：${dbPath}`)
  console.error(`  （SQLite 不会为你新建目录；请用 --db=<绝对路径> 明确指定目标库）`)
  console.error(USAGE)
  process.exit(1)
}

const sizeMB = (statSync(dbPath).size / 1024 / 1024).toFixed(2)
const startSource = startArg
  ? '命令行 --semester-start'
  : (process.env.SEMESTER_START_DATE ?? '').trim()
    ? '环境变量 SEMESTER_START_DATE'
    : '内置规则（9/7 向前对齐到周一）'
console.log(`数据库：${dbPath}（${sizeMB} MB）`)
console.log(`模式：${dryRun ? '预演（不写库）' : '正式执行'}`)
console.log(`默认开学日口径：${defaultSemesterStartDate()}（来源：${startSource}）`)
console.log('  ↑ 只影响「没有 user_settings 记录的用户」——他们的学期 id 由此派生。\n')

/* ---------------- 1. 打开连接（只开一次，备份与后续写入共用） ---------------- */
const db = new DatabaseSync(dbPath)
/* 线上服务可能正持有这个库；WAL 下读写可并发，但需要给它一点等待锁的时间 */
db.exec('PRAGMA busy_timeout = 10000')

function hasColumn(table: string, col: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return rows.some((r) => r.name === col)
}

/** 跑一个 `SELECT COUNT(*) AS c ...` 并安全取值（.get() 返回可能为 undefined） */
function countOne(sql: string, ...params: (string | number)[]): number {
  const row = db.prepare(sql).get(...params) as { c: number } | undefined
  return Number(row?.c ?? 0)
}

/** 跑一个 `PRAGMA` / 单行查询并取第一个字段的字符串值 */
function firstValue(sql: string): string {
  const row = db.prepare(sql).get() as Record<string, unknown> | undefined
  return row ? String(Object.values(row)[0]) : ''
}

/* ---------------- 2. 备份 ---------------- */
if (!dryRun && !noBackup) {
  /* 备份文件名必须**唯一**：`VACUUM INTO` 对已存在的目标文件直接报
     「output file already exists」并中止整个脚本。
     只精确到秒是不够的 —— 同一秒内重跑（幂等复跑、失败后重试）必然撞名，
     线上第一次执行时就撞上了。故用毫秒精度 + 存在则追加序号双重保险。 */
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
  const base = join(dirname(dbPath), `bjtu-helper.pre-terms-${stamp}`)
  let backupPath = `${base}.db`
  for (let n = 2; existsSync(backupPath); n++) backupPath = `${base}-${n}.db`

  /* VACUUM INTO 产出的是「事务一致快照」，即使服务正在读写也安全；
     而 cp 在 WAL 模式下可能漏掉尚未 checkpoint 的 -wal 内容，得到残缺副本。 */
  db.prepare('VACUUM INTO ?').run(backupPath)
  const integrity = firstValue('PRAGMA integrity_check')
  const ok = integrity === 'ok'
  console.log(
    `✓ 已备份：${backupPath}${ok ? '（integrity_check: ok）' : `（⚠ integrity_check 返回「${integrity}」，请人工确认）`}`
  )
  if (!ok) {
    db.close()
    process.exit(1)
  }
  console.log('')
}

/* ---------------- 3. 补列 ---------------- */
let termColReady = hasColumn('courses', 'term')
if (!termColReady) {
  if (dryRun) {
    console.log('• 将新增列 courses.term（TEXT）—— 预演不建列，因此下面把该用户的全部课程都视为待回填')
  } else {
    db.exec(`ALTER TABLE courses ADD COLUMN term TEXT`)
    termColReady = true
    console.log('✓ 已新增列 courses.term（TEXT）')
  }
} else {
  console.log('• courses.term 列已存在')
}

/* ---------------- 4. 逐用户回填 ---------------- */
const users = db.prepare('SELECT id, username, nickname FROM users ORDER BY id').all() as {
  id: number
  username: string
  nickname: string | null
}[]

/* 孤儿课程（user_id IS NULL）先打个招呼：它们不属于任何用户，本次迁移不碰。 */
if (termColReady) {
  const orphanCourses = countOne('SELECT COUNT(*) AS c FROM courses WHERE user_id IS NULL')
  if (orphanCourses > 0) {
    console.log(`ℹ 检测到 ${orphanCourses} 门孤儿课程（user_id IS NULL），不属于任何账号，本次不处理。`)
  }
}

type UserPlan = {
  id: number
  label: string
  hadSettings: boolean
  beforeTermId: string | null
  afterTermId: string
  nullCourses: number
  willWriteSettings: boolean
  settingsChanged: boolean
}

const plans: UserPlan[] = []

for (const u of users) {
  const row = db.prepare('SELECT data FROM user_settings WHERE user_id = ?').get(u.id) as
    | { data: string }
    | undefined

  const raw: Settings = row ? (JSON.parse(row.data) as Settings) : (defaultSettings() as Settings)
  const normalized = normalizeSettings(raw)
  const afterTermId = normalized.currentTermId as string

  /* 原样的 currentTermId：老数据没有这个字段，归一化会补上。
     用它判断「落库后是否真的变了」，避免无意义写库。 */
  const beforeTermId = (raw.currentTermId as string | undefined) ?? null

  /* 列还没建（仅预演会出现）时，建完列后所有存量行都是 NULL，故按全表计数。 */
  const nullCourses = termColReady
    ? countOne('SELECT COUNT(*) AS c FROM courses WHERE user_id = ? AND term IS NULL', u.id)
    : countOne('SELECT COUNT(*) AS c FROM courses WHERE user_id = ?', u.id)

  plans.push({
    id: u.id,
    label: `${u.username}${u.nickname ? `（${u.nickname}）` : ''}`,
    hadSettings: !!row,
    beforeTermId,
    afterTermId,
    nullCourses,
    willWriteSettings: !row || beforeTermId !== afterTermId || JSON.stringify(raw) !== JSON.stringify(normalized),
    settingsChanged: beforeTermId !== afterTermId
  })
}

const needWork = plans.filter((p) => p.willWriteSettings || p.nullCourses > 0)
console.log(
  `\n用户 ${plans.length} 个；需要处理 ${needWork.length} 个（其余已具备完整学期信息且无遗留课程）`
)

for (const p of needWork) {
  const bits: string[] = []
  if (p.willWriteSettings) {
    bits.push(p.hadSettings ? `回写设置（currentTermId → ${p.afterTermId}）` : `补建设置记录（学期 ${p.afterTermId}）`)
  }
  if (p.nullCourses > 0) bits.push(`钉 ${p.nullCourses} 门课到 ${p.afterTermId}`)
  console.log(`  · #${p.id} ${p.label}：${bits.join('；')}`)
}

if (dryRun) {
  const totalNull = plans.reduce((s, p) => s + p.nullCourses, 0)
  console.log(`\n【预演】将回写设置 ${plans.filter((p) => p.willWriteSettings).length} 个用户，回填课程 ${totalNull} 门。未做任何修改。`)
  db.close()
  process.exit(0)
}

/* ---------------- 5. 落库（单事务） ---------------- */
let writtenSettings = 0
let pinnedCourses = 0

db.exec('BEGIN IMMEDIATE')
try {
  const upsertSettings = db.prepare(
    `INSERT INTO user_settings (user_id, data) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET data = excluded.data`
  )
  const pinCourses = db.prepare(`UPDATE courses SET term = ? WHERE user_id = ? AND term IS NULL`)

  for (const p of plans) {
    const row = db.prepare('SELECT data FROM user_settings WHERE user_id = ?').get(p.id) as
      | { data: string }
      | undefined
    const raw: Settings = row ? (JSON.parse(row.data) as Settings) : (defaultSettings() as Settings)
    const normalized = normalizeSettings(raw)

    /* 一致性校验：计划阶段算出的 id 必须等于此刻归一化算出的 id，
       否则说明中途有并发写入（例如服务端正好在写设置），宁可整体回滚也不要写歪。 */
    if (normalized.currentTermId !== p.afterTermId) {
      throw new Error(
        `用户 #${p.id} 的当前学期在迁移过程中发生变化（${p.afterTermId} → ${normalized.currentTermId}），已回滚。请停服后重跑。`
      )
    }

    if (p.willWriteSettings) {
      upsertSettings.run(p.id, JSON.stringify(normalized))
      writtenSettings++
    }
    if (p.nullCourses > 0) {
      const changed = Number(pinCourses.run(p.afterTermId, p.id).changes ?? 0)
      pinnedCourses += changed
    }
  }
  db.exec('COMMIT')
  console.log(`\n✓ 事务提交：回写设置 ${writtenSettings} 个用户，回填课程 ${pinnedCourses} 门`)
} catch (err) {
  db.exec('ROLLBACK')
  console.error(`\n✗ 迁移失败已回滚：${err instanceof Error ? err.message : String(err)}`)
  db.close()
  process.exit(1)
}

/* ---------------- 6. 校验 ---------------- */
/**
 * 注意 here 的两个「NULL」含义完全不同，必须分开统计：
 *   - `term IS NULL 且 user_id 有值` → 本次迁移没覆盖到的真·遗留课程，属**失败**；
 *   - `user_id IS NULL`             → 多用户改造前就存在的**孤儿课程**，任何用户都查不到
 *                                      （所有查询都带 `WHERE user_id = ?`），不归本次迁移管，
 *                                      只报告、不删除、也不硬塞给某个用户。
 * 早先把两者混在一起统计，导致「回填成功却报校验失败」的假警报，故拆开。
 */
const leftover = countOne(
  'SELECT COUNT(*) AS c FROM courses WHERE term IS NULL AND user_id IS NOT NULL'
)
const orphanCourses = countOne('SELECT COUNT(*) AS c FROM courses WHERE user_id IS NULL')
const orphan = countOne(
  `SELECT COUNT(*) AS c FROM user_settings s
   WHERE json_extract(s.data, '$.currentTermId') IS NULL
      OR json_extract(s.data, '$.currentTermId') = ''`
)
const byTerm = db
  .prepare(
    `SELECT COALESCE(term, '(term NULL)') AS term, COUNT(*) AS c
     FROM courses WHERE user_id IS NOT NULL GROUP BY term ORDER BY c DESC`
  )
  .all() as { term: string; c: number }[]

console.log(`\n有主课程里 term IS NULL 的：${leftover} 门${leftover === 0 ? ' ✓' : ' ⚠ 应为 0'}`)
console.log(`currentTermId 缺失的设置记录：${orphan} 条${orphan === 0 ? ' ✓' : ' ⚠ 应为 0'}`)
if (orphanCourses > 0) {
  console.log(
    `\nℹ 另有孤儿课程 ${orphanCourses} 门（user_id IS NULL，多用户改造前的残留，所有用户都看不到）。\n` +
      `  本次迁移不会处理它们。确认无用后可自行执行：\n` +
      `    DELETE FROM courses WHERE user_id IS NULL;`
  )
}
console.log('各有主课程的学期分布：')
for (const r of byTerm) console.log(`  ${r.term}：${r.c} 门`)

/* 抽样打印一个用户的 terms，便于人工确认结构正确 */
const sample = db.prepare('SELECT user_id, data FROM user_settings LIMIT 1').get() as
  | { user_id: number; data: string }
  | undefined
if (sample) {
  const s = JSON.parse(sample.data) as Settings
  console.log(
    `\n抽样 #${sample.user_id}：currentTermId=${s.currentTermId}，terms=${(s.terms ?? [])
      .map((t) => `${t.id}(${t.startDate},${t.totalWeeks}周)`)
      .join(' / ')}`
  )
  console.log(`  semester 镜像=${s.semester.name} / ${s.semester.startDate} / ${s.semester.totalWeeks} 周`)
}

db.close()
if (leftover > 0 || orphan > 0) {
  console.error('\n校验未通过，请检查上面的分布再重试 ❌')
  process.exit(1)
}
console.log('\n迁移完成 ✅')
