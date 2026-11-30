/**
 * 孤儿图片清理器回归测试。
 *
 * 为什么必须测：论坛下架后，帖子的图片引用只剩 feedbacks 一个来源。
 * uploads.ts 若漏掉 feedbacks.images，迁移过来的历史截图会在 24 小时后被批量删除 ——
 * 那是不可逆的数据丢失，且不会有任何报错。
 *
 * 用法：npx tsx scripts/test-orphan-uploads.mts
 */
import { mkdtempSync, writeFileSync, utimesSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-orphan-'))
process.env.DATA_DIR = dataDir

const { db } = await import('../../server/src/db.js')
const { sweepOrphanUploads } = await import('../../server/src/uploads.js')

const uploadsDir = join(dataDir, 'uploads')
const { mkdirSync } = await import('node:fs')
mkdirSync(uploadsDir, { recursive: true })

const OLD = Date.now() / 1000 - 3 * 86400 // 3 天前，越过 24 小时闸门

function makeFile(name: string) {
  const p = join(uploadsDir, name)
  writeFileSync(p, 'x')
  utimesSync(p, OLD, OLD)
  return p
}

const keepByPost = makeFile('keep-by-post.jpg')
const keepByFeedback = makeFile('keep-by-feedback.jpg')
const bothRefs = makeFile('keep-by-both.jpg')
const orphan = makeFile('orphan.jpg')
/* 刚上传的孤儿：不设旧 mtime，用它验证 24 小时闸门确实拦住了"用户正在编辑的图" */
const freshOrphan = join(uploadsDir, 'fresh-orphan.jpg')
writeFileSync(freshOrphan, 'x')

// 用户 + 帖子（论坛表仍在）+ 反馈工单
db.prepare(`INSERT INTO users (id, username, password_hash, role) VALUES (1, 'u1', 'x', 'admin')`).run()
db.prepare(`INSERT INTO posts (id, user_id, title, content, images) VALUES (1, 1, 'p', 'c', ?)`).run(
  JSON.stringify(['/uploads/keep-by-post.jpg', '/uploads/keep-by-both.jpg'])
)
db.prepare(
  `INSERT INTO feedbacks (id, user_id, title, content, images, migrated_from_post_id)
   VALUES (1, 1, 'f', 'c', ?, 1)`
).run(JSON.stringify(['/uploads/keep-by-feedback.jpg', '/uploads/keep-by-both.jpg']))

const r = sweepOrphanUploads(uploadsDir)

const results: [string, boolean, boolean][] = [
  ['keep-by-post.jpg', existsSync(keepByPost), true],
  ['keep-by-feedback.jpg', existsSync(keepByFeedback), true],
  ['keep-by-both.jpg', existsSync(bothRefs), true],
  ['orphan.jpg', existsSync(orphan), false],
  ['fresh-orphan.jpg', existsSync(freshOrphan), true]
]

let failed = 0
for (const [name, actual, expected] of results) {
  const ok = actual === expected
  if (!ok) failed++
  console.log(`  ${ok ? '✅' : '❌'} ${name.padEnd(24)} 存在=${actual}（期望 ${expected}）`)
}
console.log(`\n扫描 ${r.scanned} 个文件，删除 ${r.removed} 个`)

db.close()
rmSync(dataDir, { recursive: true, force: true })
process.exit(failed === 0 ? 0 : 1)
