/**
 * 数据目录权限回归：node --import tsx scripts/test-data-perms.mts（verify 里用 npx tsx 跑）
 *
 * ── 为什么这条必须常驻 ──────────────────────────────────────────
 * 线上实测（2026-10-27）：`server/data/bjtu-helper.db` 连同 7 个历史快照、
 * `-wal`/`-shm`、备份 gzip，全部是 **644**，目录 755 —— 同机任何用户都能
 * 把整个库拷走。收紧之后，这里要钉住的是**文件名匹配的边界**：
 *
 *   · 漏掉 `-wal` / `-shm` → 最近的未合并改动照样能被读走（WAL 里有最新写入）；
 *   · 漏掉 `.db.gz` 备份 → "压缩过了"不等于"加密过了"，备份里是同一份用户数据；
 *   · 匹配范围写太松（如 `name.includes('db')`）→ 把运维自己放的
 *     `db-migration.sql`、`readme-db.txt` 一起 chmod，属于误伤别人的文件。
 *
 * 这些错误**都不会报错**，只会在某天有人 `cat` 了一下别人的库时才被发现。
 * 所以用注入依赖的方式把"哪些文件名被处理"逐条钉住，不需要真实文件系统。
 */
import { hardenDataDir, isSensitiveDataFile, DATA_DIR_MODE, DATA_FILE_MODE } from '../../server/src/dataPerms.js'

let pass = 0
let fail = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    failures.push(name)
    console.error(`  ❌ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

console.log('\n数据目录权限回归\n')

/* ---------- 1. 文件名匹配 ---------- */
console.log('【1】哪些文件算"装着用户数据"')
{
  const yes = [
    'bjtu-helper.db',
    'bjtu-helper.db-wal',
    'bjtu-helper.db-shm',
    'bjtu-helper-wal',
    'bjtu-helper-shm',
    'bjtu-helper.pre-terms-20260801.db',
    'bjtu-helper-backup-before-forum-migration-20260920.db',
    'bjtu-helper-20261027-030000.db.gz',
    'bjtu-helper-20261027-030000.db.gzip'
  ]
  const no = [
    /* 运维自己放进去的东西，绝不能误伤 */
    'README.md',
    'db-migration.sql',
    'notes.txt',
    'cred-at-rest.key',
    '.gitkeep',
    /* uploads 是图片目录，权限语义不同，不归本模块管 */
    'uploads',
    /* 名字里带 db 但不以 bjtu-helper 开头的第三方库 */
    'other-helper.db'
  ]
  for (const n of yes) check(`收：${n}`, isSensitiveDataFile(n))
  for (const n of no) check(`放：${n}`, !isSensitiveDataFile(n))
}

/* ---------- 2. hardenDataDir 的实际动作 ---------- */
console.log('\n【2】hardenDataDir 改了哪些、跳过了哪些')
{
  const chmodCalls: { path: string; mode: number }[] = []
  const entries = [
    { name: 'bjtu-helper.db', isFile: () => true },
    { name: 'bjtu-helper.db-wal', isFile: () => true },
    { name: 'bjtu-helper-20261027.db.gz', isFile: () => true },
    { name: 'README.md', isFile: () => true },
    { name: 'uploads', isFile: () => false },
    { name: 'uploads-link', isFile: () => false }
  ]
  const r = hardenDataDir('/fake/data', {
    list: () => entries,
    chmod: (path, mode) => chmodCalls.push({ path, mode })
  })

  const fileCalls = chmodCalls.filter((c) => c.path !== '/fake/data')
  check('目录本身被设为 0700', chmodCalls.some((c) => c.path === '/fake/data' && c.mode === DATA_DIR_MODE))
  check('库文件被设为 0600',
    fileCalls.some((c) => c.path.endsWith('bjtu-helper.db') && c.mode === DATA_FILE_MODE))
  check('-wal 也被收口（WAL 里有最新写入）',
    fileCalls.some((c) => c.path.endsWith('bjtu-helper.db-wal')))
  check('备份 gzip 也被收口（压缩≠加密）',
    fileCalls.some((c) => c.path.endsWith('.db.gz')))
  check('README.md 没被误伤', !fileCalls.some((c) => c.path.endsWith('README.md')))
  check('非目录项（uploads）没被 chmod 成本模块的模式',
    !fileCalls.some((c) => c.path.endsWith('uploads') || c.path.endsWith('uploads-link')))
  check('scanned 计数包含被跳过的常规文件', r.scanned === 4, `scanned=${r.scanned}`)
  check('changed 只列真正改了的文件', r.changed.length === 3, r.changed.join(','))
}

/* ---------- 3. 失败必须被吞掉（加固不能变成可用性风险）---------- */
console.log('\n【3】权限改不动时不许抛')
{
  let threw = false
  let r
  try {
    r = hardenDataDir('/fake/ro', {
      list: () => [{ name: 'bjtu-helper.db', isFile: () => true }],
      chmod: () => {
        throw new Error('EPERM')
      }
    })
  } catch {
    threw = true
  }
  check('chmod 全失败时不抛异常', !threw)
  check('chmod 全失败时 changed 为空', !!r && r.changed.length === 0)

  let threw2 = false
  try {
    hardenDataDir('/fake/noread', {
      list: () => {
        throw new Error('EACCES')
      },
      chmod: () => {}
    })
  } catch {
    threw2 = true
  }
  check('目录不可读时不抛异常', !threw2)
}

/* ---------- 4. 权限常量 ---------- */
console.log('\n【4】权限常量本身')
{
  check('目录模式是 0700', DATA_DIR_MODE === 0o700)
  check('文件模式是 0600', DATA_FILE_MODE === 0o600)
  check('文件模式不含任何 group/other 位', (DATA_FILE_MODE & 0o077) === 0)
  check('目录模式不含 group/other 位', (DATA_DIR_MODE & 0o077) === 0)
}

console.log('\n──────── 汇总 ────────')
console.log(`  通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  for (const f of failures) console.error(`  ✗ ${f}`)
  process.exit(1)
}
