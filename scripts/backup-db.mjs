#!/usr/bin/env node
/**
 * 数据库备份脚本（bjtu-helper）
 *
 * 为什么必须用 VACUUM INTO、不能直接 cp？
 *   数据库跑在 WAL 模式下（server/src/db.ts 的 `PRAGMA journal_mode = WAL`）。
 *   WAL 下最近的提交可能还停留在 -wal 附属文件里，尚未合并进主库文件。
 *   此时 `cp bjtu-helper.db backup.db` 会得到一个「缺少最新写入」甚至结构性损坏的快照。
 *   `VACUUM INTO` 由 SQLite 自己执行：它会开一个读事务，把当前**已提交状态**重新
 *   写成一个全新的、不带 WAL 的单文件数据库，天然事务一致，服务无需停机。
 *
 * 用法（在仓库根执行）：
 *   node scripts/backup-db.mjs                      # 备份到 <数据目录>/backups，保留 14 份
 *   node scripts/backup-db.mjs --keep=30            # 保留 30 份
 *   node scripts/backup-db.mjs --gzip               # 额外 gzip 压缩（适合体积大或要传 OSS 时）
 *   node scripts/backup-db.mjs --out=D:/backups     # 指定备份目录（建议放非同一块盘）
 *   node scripts/backup-db.mjs --db=C:/x/y.db       # 指定源库（默认走 DATA_DIR / server/data）
 *   node scripts/backup-db.mjs --dry-run            # 只打印将要做什么，不写任何文件
 *
 * 生产建议（ECS crontab，每天 03:00）：
 *   0 3 * * * cd /opt/bjtu-helper && /usr/bin/node scripts/backup-db.mjs --gzip >> logs/backup.log 2>&1
 *
 * 注意：备份落在同一块磁盘上只能防「误删/误改/脚本写坏」，防不了磁盘故障。
 *       重要数据请再用 ossutil / scp / rsync 把 backups 目录同步一份到异地。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'

/* ---------------- 参数解析 ---------------- */
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const useGzip = args.includes('--gzip')
const argOf = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)

const keepArg = argOf('keep')
const KEEP = keepArg ? Number(keepArg) : 14
if (!Number.isInteger(KEEP) || KEEP < 1) {
  console.error(`✗ --keep 需为 ≥1 的整数，收到：${keepArg}`)
  process.exit(1)
}

/** 数据目录口径与 server/src/db.ts 保持一致：DATA_DIR 优先，否则锚定 cwd 下的 server/data */
const dataDir = process.env.DATA_DIR ? join(process.env.DATA_DIR) : join(process.cwd(), 'server', 'data')
const dbPath = argOf('db') ?? join(dataDir, 'bjtu-helper.db')
const outDir = argOf('out') ?? join(dataDir, 'backups')

if (!existsSync(dbPath)) {
  console.error(`✗ 找不到源数据库：${dbPath}`)
  process.exit(1)
}

const log = (...m) => console.log(`[${new Date().toISOString()}]`, ...m)
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`

/** 备份文件名统一前缀，retention 只删匹配该前缀的文件，绝不误删用户其它文件 */
const PREFIX = 'bjtu-helper-backup-'

/* ---------------- 生成快照 ---------------- */
function stamp() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

const base = `${PREFIX}${stamp()}`
let targetPath = join(outDir, `${base}.db`)

if (dryRun) {
  log(`[dry-run] 源库：${dbPath}（${mb(statSync(dbPath).size)}）`)
  log(`[dry-run] 将执行：VACUUM INTO '${targetPath}'${useGzip ? '，随后 gzip' : ''}`)
  log(`[dry-run] 备份目录：${outDir}，保留份数：${KEEP}`)
  process.exit(0)
}

mkdirSync(outDir, { recursive: true })
/* 同一秒内重复执行时避免目标已存在（VACUUM INTO 要求目标文件不存在） */
if (existsSync(targetPath)) targetPath = join(outDir, `${base}-${Date.now().toString(36)}.db`)

let src
try {
  src = new DatabaseSync(dbPath)
  /* 与服务同开库时等待写锁而不是直接报错；备份是只读语义，写锁冲突概率很低 */
  src.exec('PRAGMA busy_timeout = 10000;')
  log(`开始备份：${dbPath} → ${targetPath}`)
  const t0 = Date.now()
  /* VACUUM INTO 的目标路径必须用单引号包裹；路径中的单引号按 SQL 规则双写转义 */
  src.exec(`VACUUM INTO '${targetPath.replace(/'/g, "''")}'`)
  log(`快照完成，用时 ${Date.now() - t0} ms，大小 ${mb(statSync(targetPath).size)}`)
} catch (err) {
  console.error(`✗ 备份失败：${err.message}`)
  process.exit(1)
} finally {
  src?.close()
}

/* ---------------- 完整性自检：备份不可验证等于没备份 ---------------- */
try {
  const chk = new DatabaseSync(targetPath, { readOnly: true })
  const integrity = chk.prepare('PRAGMA integrity_check').get()
  const ok = Object.values(integrity ?? {})[0] === 'ok'
  const tables = ['users', 'courses', 'tasks', 'posts', 'comments']
  const counts = tables.map((t) => {
    try {
      return `${t}=${chk.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c}`
    } catch {
      return `${t}=n/a`
    }
  })
  chk.close()
  if (!ok) {
    console.error(`✗ 备份完整性校验未通过：${JSON.stringify(integrity)}`)
    process.exit(1)
  }
  log(`完整性校验通过（integrity_check=ok）；${counts.join(' ')}`)
} catch (err) {
  console.error(`✗ 校验备份文件时出错：${err.message}`)
  process.exit(1)
}

/* ---------------- 可选压缩 ---------------- */
if (useGzip) {
  try {
    const raw = statSync(targetPath).size
    writeFileSync(`${targetPath}.gz`, gzipSync(readFileSync(targetPath)))
    unlinkSync(targetPath)
    targetPath = `${targetPath}.gz`
    log(`已 gzip 压缩：${mb(raw)} → ${mb(statSync(targetPath).size)}`)
  } catch (err) {
    console.error(`△ gzip 失败（未压缩的 .db 仍保留，可继续使用）：${err.message}`)
  }
}

/* ---------------- 轮转：只保留最近 KEEP 份 ---------------- */
try {
  const all = readdirSync(outDir)
    .filter((f) => f.startsWith(PREFIX) && (f.endsWith('.db') || f.endsWith('.db.gz')))
    .map((f) => ({ f, mtime: statSync(join(outDir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)

  const stale = all.slice(KEEP)
  for (const s of stale) {
    unlinkSync(join(outDir, s.f))
    log(`已清理过期备份：${s.f}`)
  }
  log(`轮转完成：当前保留 ${all.length - stale.length} 份（上限 ${KEEP}），本次产物 ${targetPath}`)
} catch (err) {
  console.error(`△ 轮转清理失败（备份本身已成功，可手动清理）：${err.message}`)
}
