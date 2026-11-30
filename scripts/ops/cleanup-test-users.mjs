/**
 * 一次性维护脚本：清理由冒烟测试误写入真实库的测试账号。
 *
 * 背景：`scripts/smoke-mis-api.mjs` 走的是真实登录链路，`/api/auth/mis/login`
 * 会给学号 `provisionStudentAccount` 建号。早期版本没把 DATA_DIR 指向临时目录，
 * 于是把它写进了 `server/data/bjtu-helper.db`。
 *
 * 用法：node scripts/cleanup-test-users.mjs            # 只报告
 *       node scripts/cleanup-test-users.mjs --apply    # 真删
 */
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dbPath = join(here, '..', '..', 'server', 'data', 'bjtu-helper.db')
const APPLY = process.argv.includes('--apply')

/** 只有 mock 里存在、真实学生不可能用的学号 */
const TEST_USERNAMES = ['20231234', '20239999']

const db = new DatabaseSync(dbPath)
const users = db
  .prepare(`select id, username, nickname, created_at from users where username in (${TEST_USERNAMES.map(() => '?').join(',')})`)
  .all(...TEST_USERNAMES)

if (users.length === 0) {
  console.log('库里没有测试账号，无需清理。')
  process.exit(0)
}

console.log(`找到 ${users.length} 个测试账号：`)
const ownedTables = ['courses', 'exams', 'tasks', 'grades', 'homework_items', 'sessions', 'user_settings', 'notifications', 'messages', 'data_snapshots', 'lab_courses', 'share_members']
for (const u of users) {
  console.log(`  id=${u.id} username=${u.username} nickname=${u.nickname} created_at=${u.created_at}`)
  for (const t of ownedTables) {
    let n = 0
    try {
      n = db.prepare(`select count(*) c from ${t} where user_id = ?`).get(u.id).c
    } catch {
      continue /* 该表没有 user_id 列 */
    }
    if (n) console.log(`      ${t}: ${n} 行`)
  }
}

if (!APPLY) {
  console.log('\n（未改动。加 --apply 才会真正删除。）')
  process.exit(0)
}

/* 外键在 schema 里多半没有 ON DELETE CASCADE，按依赖顺序手动清 */
for (const u of users) {
  db.exec('BEGIN')
  try {
    for (const t of ownedTables) {
      try {
        db.prepare(`delete from ${t} where user_id = ?`).run(u.id)
      } catch {
        /* 表不存在该列，跳过 */
      }
    }
    db.prepare('delete from users where id = ?').run(u.id)
    db.exec('COMMIT')
    console.log(`已删除 id=${u.id}（${u.username}）`)
  } catch (e) {
    db.exec('ROLLBACK')
    console.error(`删除 id=${u.id} 失败：${e.message}`)
    process.exitCode = 1
  }
}
