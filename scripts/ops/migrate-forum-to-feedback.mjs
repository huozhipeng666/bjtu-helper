#!/usr/bin/env node
/**
 * 论坛 → 反馈工单迁移（论坛整体下架，2026-10-01）
 *
 * 做什么（两步，全部幂等）：
 *   1. **导出全量备份**：把论坛相关的 7 张表（topics / posts / comments /
 *      post_likes / post_bumps / post_views / notifications）完整 dump 成 JSON，
 *      落到 `server/data/forum-archive-<时间戳>/` 下（每表一个文件 + 一份 manifest）。
 *   2. **迁移帖子本体**：把 posts 的「标题 / 正文 / 图片 / 作者 / 时间」写成反馈工单
 *      （feedbacks 表，type='other'，migrated_from_post_id 记来源）。
 *
 * 为什么只迁帖子、不迁评论/点赞/蹲蹲/围观/话题：
 *   评论是**别人**写的公开讨论，迁进工单会被误读成"管理员的历史回复"，语义完全错位；
 *   点赞/蹲蹲/围观是社交指标，工单没有对应概念；
 *   话题（topics）是论坛的分类维度，反馈用的是 type 四分类，两者无法一一对应。
 *   这些数据不会丢 —— 第 1 步已经全量导出到 JSON 里了。
 *
 * 为什么表不 DROP：
 *   删表不可逆，而不再读写的表零成本；万一迁移后发现漏了什么，数据还在原地。
 *   服务端只保留 /api/forum/* 的兼容占位路由（读返回空、写返回 410）。
 *
 * 幂等性：
 *   靠 `feedbacks.migrated_from_post_id` 的 UNIQUE 约束 + INSERT OR IGNORE。
 *   重复执行不会产生重复工单，也不会重复导出（导出文件名带时间戳，各次独立）。
 *
 * 安全措施：
 *   - 默认先 `VACUUM INTO` 打一份整库快照（WAL 下 `cp` 会拷到不完整的库，必须用 VACUUM INTO）；
 *   - 支持 `--dry-run`：只打印将发生的变更，不写库、不备份、不导出；
 *   - 迁移写入包在单个事务里，中途失败自动回滚。
 *
 * 为什么是 .mjs 而不是 .mts：
 *   本脚本必须在**生产服务器上**直接 `node` 跑，而服务器上只有 Node 运行时、
 *   没有 node_modules、也没有 tsx（服务端是 esbuild 打的自包含单文件）。
 *   这与 `backup-db.mjs` / `smoke.mjs` 同为纯 .mjs 是同一个理由。
 *
 * 用法：
 *   node scripts/migrate-forum-to-feedback.mjs                     # 正式执行
 *   node scripts/migrate-forum-to-feedback.mjs --dry-run           # 预演
 *   node scripts/migrate-forum-to-feedback.mjs --db=<路径>         # 指定库
 *   node scripts/migrate-forum-to-feedback.mjs --out=<目录>        # 指定导出目录
 *   node scripts/migrate-forum-to-feedback.mjs --exclude-demo      # 排除论坛演示帖
 *
 * ⚠️ 生产环境务必先停服务或确认已备份，再执行本脚本。
 *    更稳妥的顺序：先 `scripts/backup-db.mjs --gzip`，再跑本脚本。
 */

import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const USAGE = `用法：
  node scripts/migrate-forum-to-feedback.mjs [--db=<数据库文件>] [--out=<导出目录>] [--dry-run] [--no-backup] [--exclude-demo]

  --db=<路径>       目标库；默认 <当前工作目录>/server/data/bjtu-helper.db
  --out=<目录>      论坛数据 JSON 导出目录；默认为 <库所在目录>/forum-archive-<时间戳>
  --dry-run         只打印将发生的变更，不写库、不备份、不导出
  --no-backup       跳过 VACUUM INTO 整库快照（仅测试用，生产别加）
  --exclude-demo    跳过论坛演示帖（作者为管理员且带演示标记的帖子）`

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const noBackup = args.includes('--no-backup')
const excludeDemo = args.includes('--exclude-demo')

/**
 * 严格解析参数：任何无法识别的参数一律报错退出。
 * 理由与 migrate-terms.mts 相同 —— 对碰生产数据的脚本，参数被静默忽略比直接报错危险得多：
 * 它可能让你以为在预演某个库，实际在操作另一个库。
 */
const known = (a) =>
  a === '--dry-run' ||
  a === '--no-backup' ||
  a === '--exclude-demo' ||
  a.startsWith('--db=') ||
  a.startsWith('--out=')
const unknown = args.filter((a) => !known(a))
if (unknown.length > 0) {
  console.error(`✗ 无法识别的参数：${unknown.map((a) => JSON.stringify(a)).join(', ')}\n`)
  console.error(USAGE)
  process.exit(2)
}

const dbArg = args.find((a) => a.startsWith('--db='))
const dbPath = dbArg ? resolve(dbArg.slice('--db='.length)) : resolve(join('server', 'data', 'bjtu-helper.db'))

if (!existsSync(dbPath)) {
  console.error(`✗ 找不到数据库：${dbPath}`)
  console.error(`  （SQLite 不会为你新建目录；请用 --db=<绝对路径> 明确指定目标库）`)
  console.error(USAGE)
  process.exit(1)
}

/** 时间戳：用于导出目录与快照文件名，避免多次执行互相覆盖 */
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const outArg = args.find((a) => a.startsWith('--out='))
const outDir = outArg ? resolve(outArg.slice('--out='.length)) : join(resolve(dbPath, '..'), `forum-archive-${stamp}`)

const sizeMB = (statSync(dbPath).size / 1024 / 1024).toFixed(2)
console.log(`数据库：${dbPath}（${sizeMB} MB）`)
console.log(`模式：${dryRun ? '预演（不写库、不导出）' : '正式执行'}`)
console.log(`导出目录：${outDir}`)
console.log(`排除演示帖：${excludeDemo ? '是' : '否'}\n`)

/* ---------------- 打开连接 ---------------- */
const db = new DatabaseSync(dbPath)
/* 线上服务可能正持有这个库；WAL 下读写可并发，但需要给它一点等待锁的时间 */
db.exec('PRAGMA busy_timeout = 10000')

function tableExists(name) {
  const r = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(name)
  return !!r
}

function countOf(table) {
  if (!tableExists(table)) return 0
  const r = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get()
  return r.c
}

/** 论坛相关的 7 张表 —— 顺序按外键依赖（先父后子），便于人工阅读导出结果 */
const FORUM_TABLES = ['topics', 'posts', 'comments', 'post_likes', 'post_bumps', 'post_views', 'notifications']

/* ---------------- 0. 前置检查 ---------------- */
const postsExists = tableExists('posts')
if (!postsExists) {
  console.log('ℹ 当前库没有 posts 表（全新部署），无需迁移。')
  db.close()
  process.exit(0)
}

const feedbacksExists = tableExists('feedbacks')
if (!feedbacksExists && !dryRun) {
  console.error('✗ 库里没有 feedbacks 表。')
  console.error('  请先启动一次新版服务端（表会在启动时自动建好），再执行本脚本。')
  db.close()
  process.exit(1)
}

/* migrated_from_post_id 列是否存在：老库升级上来时该列可能缺失（本脚本只在表存在时校验） */
if (feedbacksExists) {
  const cols = db.prepare(`PRAGMA table_info(feedbacks)`).all()
  if (!cols.some((c) => c.name === 'migrated_from_post_id')) {
    console.error('✗ feedbacks 表缺少 migrated_from_post_id 列（幂等键）。')
    console.error('  请先启动一次新版服务端让建表语句补齐，或手工执行：')
    console.error('    ALTER TABLE feedbacks ADD COLUMN migrated_from_post_id INTEGER;')
    console.error('    CREATE UNIQUE INDEX IF NOT EXISTS idx_feedback_migrated ON feedbacks(migrated_from_post_id);')
    db.close()
    process.exit(1)
  }
}

const totalPosts = countOf('posts')
const totalComments = countOf('comments')
console.log('论坛存量数据：')
for (const t of FORUM_TABLES) {
  console.log(`  ${t.padEnd(16)} ${countOf(t)} 行`)
}

/* 演示帖识别：论坛时代的 seedForumDemo 写入的示例内容，作者是管理员。
   这类帖子迁成工单只会给管理员自己刷一堆无意义的"反馈"，默认仍迁移（保真），
   需要干净结果时加 --exclude-demo。 */
const demoCount = db
  .prepare(
    `SELECT COUNT(*) AS c FROM posts p
       JOIN users u ON u.id = p.user_id
       WHERE u.role = 'admin'`
  )
  .get().c

const pending = feedbacksExists
  ? db.prepare(`SELECT COUNT(*) AS c FROM feedbacks WHERE migrated_from_post_id IS NOT NULL`).get()
  : { c: 0 }
console.log(`\n已迁移过的帖子：${pending.c} 条（重复执行会跳过）`)
console.log(`帖子总数：${totalPosts} 条，其中作者为管理员的 ${demoCount} 条（疑似演示帖）`)
if (totalComments > 0) {
  console.log(`ℹ 评论 ${totalComments} 条**不会迁移**，只进 JSON 备份（公开讨论 ≠ 私密工单）。`)
}

if (dryRun) {
  const willMigrate = feedbacksExists
    ? db
        .prepare(
          `SELECT COUNT(*) AS c FROM posts p
           LEFT JOIN feedbacks f ON f.migrated_from_post_id = p.id
           WHERE f.id IS NULL${excludeDemo ? ` AND p.user_id NOT IN (SELECT id FROM users WHERE role='admin')` : ''}`
        )
        .get().c
    : totalPosts
  console.log(`\n[预演] 将新建 ${willMigrate} 条反馈工单；将导出 ${FORUM_TABLES.length} 张表到 JSON。`)
  console.log('[预演] 未做任何写入。去掉 --dry-run 即正式执行。')
  db.close()
  process.exit(0)
}

/* ---------------- 1. 整库快照（VACUUM INTO） ---------------- */
if (!noBackup) {
  const snapshot = join(resolve(dbPath, '..'), `bjtu-helper-backup-before-forum-migration-${stamp}.db`)
  try {
    /* 用 VACUUM INTO 而不是 cp：WAL 模式下主库文件不含未 checkpoint 的最新提交，
       直接拷会得到一个"少了最后几条数据"的库，而它看起来完全正常。 */
    db.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`)
    console.log(`\n✓ 整库快照：${snapshot}`)
  } catch (e) {
    console.error(`✗ 快照失败：${e instanceof Error ? e.message : String(e)}`)
    console.error('  已中止，未做任何迁移。确认磁盘空间后重试，或（不推荐）加 --no-backup。')
    db.close()
    process.exit(1)
  }
} else {
  console.log('\n⚠ 已跳过整库快照（--no-backup）')
}

/* ---------------- 2. 导出论坛全量 JSON ---------------- */
mkdirSync(outDir, { recursive: true })
const manifest = {}
for (const t of FORUM_TABLES) {
  if (!tableExists(t)) {
    manifest[t] = 0
    continue
  }
  const rows = db.prepare(`SELECT * FROM ${t}`).all()
  writeFileSync(join(outDir, `${t}.json`), JSON.stringify(rows, null, 2), 'utf8')
  manifest[t] = rows.length
  console.log(`  导出 ${t.padEnd(16)} ${rows.length} 行`)
}
writeFileSync(
  join(outDir, '_manifest.json'),
  JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      sourceDb: dbPath,
      reason: '论坛功能下架，数据归档保留（表未 DROP，服务端仅保留兼容占位路由）',
      tables: manifest,
      note: [
        'posts 的标题/正文/图片/作者/时间已迁为 feedbacks 表中的反馈工单（migrated_from_post_id 记来源）。',
        'comments / post_likes / post_bumps / post_views / notifications 未迁移，仅在此归档。',
        'topics 未迁移（论坛分类维度与反馈的 type 四分类无法一一对应）。',
        '如需恢复：这些表仍在库中，服务端代码已不再读写，可用本目录的 JSON 手工回填。'
      ]
    },
    null,
    2
  ),
  'utf8'
)
console.log(`✓ 归档完成：${outDir}`)

/* ---------------- 3. 迁移帖子 → 反馈工单 ---------------- */
let rows
if (excludeDemo) {
  rows = db
    .prepare(
      `SELECT p.id, p.user_id, p.title, p.content, p.images, p.created_at
       FROM posts p JOIN users u ON u.id = p.user_id
       WHERE u.role <> 'admin'
       ORDER BY p.id ASC`
    )
    .all()
} else {
  rows = db.prepare(`SELECT id, user_id, title, content, images, created_at FROM posts ORDER BY id ASC`).all()
}

let migrated = 0
let skipped = 0
let orphan = 0

db.exec('BEGIN')
try {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO feedbacks
       (user_id, type, title, content, images, contact, status, migrated_from_post_id, created_at, updated_at)
     VALUES (?, 'other', ?, ?, ?, '', 'pending', ?, ?, ?)`
  )
  for (const p of rows) {
    /* 作者已注销（外键 CASCADE 本应带走，但手工改过库的情况防一手）：
       没有 user_id 就挂不到任何人的"我的反馈"里，跳过并计数。 */
    const owner = db.prepare(`SELECT id FROM users WHERE id = ?`).get(p.user_id)
    if (!owner) {
      orphan += 1
      continue
    }
    /* 空标题的帖子（论坛理论上不允许，但脏数据兜底）：用正文前 20 字当标题，
       否则 feedbacks.title 是 NOT NULL，插入会直接抛错中断整批迁移。 */
    const title = (p.title ?? '').trim() || (p.content ?? '').trim().slice(0, 20) || '（无标题的历史帖子）'
    const r = ins.run(p.user_id, title, p.content ?? '', p.images ?? '[]', p.id, p.created_at, p.created_at)
    if (Number(r.changes) > 0) migrated += 1
    else skipped += 1
  }
  db.exec('COMMIT')
} catch (e) {
  db.exec('ROLLBACK')
  console.error(`\n✗ 迁移失败已回滚：${e instanceof Error ? e.message : String(e)}`)
  console.error(`  论坛数据已在 ${outDir} 归档，库未发生任何变更。`)
  db.close()
  process.exit(1)
}

console.log(`\n迁移结果：新建 ${migrated} 条工单，跳过 ${skipped} 条（已迁过或重复），无主帖子 ${orphan} 条`)

/* ---------------- 4. 校验 ---------------- */
const finalTotal = db.prepare(`SELECT COUNT(*) AS c FROM feedbacks WHERE migrated_from_post_id IS NOT NULL`).get().c
const expected = excludeDemo
  ? db
      .prepare(`SELECT COUNT(*) AS c FROM posts p JOIN users u ON u.id = p.user_id WHERE u.role <> 'admin'`)
      .get().c
  : totalPosts

console.log(`\n校验：feedbacks 中标记来源的工单 ${finalTotal} 条，预期 ${expected} 条（无主 ${orphan} 条不迁）`)
if (finalTotal < expected - orphan) {
  console.error('✗ 迁移数量不足，请检查上面的输出。')
  db.close()
  process.exit(1)
}

const byStatus = db
  .prepare(`SELECT status, COUNT(*) AS c FROM feedbacks WHERE migrated_from_post_id IS NOT NULL GROUP BY status`)
  .all()
console.log('迁移工单状态分布：')
for (const r of byStatus) console.log(`  ${r.status}：${r.c}`)

db.close()
console.log('\n迁移完成 ✅')
console.log(`  论坛 7 张表仍在库中（未 DROP），归档在：${outDir}`)
console.log('  如需彻底清理表，请确认归档无误后手工执行 DROP TABLE（本脚本刻意不做）。')
