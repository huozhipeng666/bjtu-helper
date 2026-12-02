#!/usr/bin/env node
/**
 * 多学期 API 回归：在真实数据库上验证「课程归属学期」的行为，含迁移前后对照。
 *
 * 为什么必须跑真库（只跑 terms.ts 的纯函数测试不够）：
 *   E1 改造里唯一会**静默丢用户数据**的风险点是「列表按当前学期过滤」。
 *   过滤条件若写成 `term = ?`，改造前已存在的 `term IS NULL` 老课程就会全部消失
 *   —— 用户看到课表空了，数据库里数据还在，没有任何报错。
 *   所以必须真建库、真插一条 term NULL 的课程，再断言它在各阶段的行为。
 *
 * 本文件固化的两条容易反直觉、但已被测试验证过的语义：
 *   ① 迁移【前】：NULL 课程被视为「属于当前学期」，因此会**跟着用户走** ——
 *      用户切到新学期后这门老课仍显示在新学期下（否则用户会以为课丢了）。
 *      代价是它的周次会被新学期的开学日重新解释，这正是必须跑 migrate-terms 的原因。
 *   ② 迁移【后】：老课被钉死在当时的当前学期，不再跟随；覆盖导入只能清当前学期。
 *   迁移脚本按「当前学期」钉，所以本脚本刻意在**当前学期 = 老课所属学期**时执行迁移，
 *   与线上真实情况一致（部署时所有人只有 1 个学期，currentTermId 就是它）。
 *
 * 用法：
 *   node scripts/test-terms-api.mjs http://127.0.0.1:3990/api [数据库绝对路径]
 *   提供了数据库路径才会执行 DB 与迁移相关断言（强烈建议提供）。
 */
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 仓库根目录：本文件位于 scripts/tests/ 下 */
const ROOT = fileURLToPath(new URL('../..', import.meta.url))

/**
 * 解析 tsx 的 CLI 入口（scripts/verify.mjs 的 resolveBin 同一思路）。
 *
 * 为什么不直接 spawn('npx', ['tsx', ...])：本仓库的依赖有两种装法 ——
 * npm workspaces 会把 tsx 提升到根 node_modules/.bin，pnpm 式安装只留在
 * server/node_modules 下。后者 `npx tsx` 会直接报「不是内部或外部命令」，
 * 迁移一步 status=1，连带 3 条依赖迁移结果的断言一起假失败。
 */
function resolveTsxCli() {
  const candidates = [
    join(ROOT, 'server', 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  ]
  return candidates.find((p) => existsSync(p)) ?? ''
}

const base = process.argv[2] ?? 'http://localhost:3001/api'
const dbPath = process.argv[3] ?? ''
const hasDb = !!dbPath && existsSync(dbPath)

let pass = 0
let fail = 0
let token = ''

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? ` -> ${detail}` : ''}`)
  }
}

const section = (t) => console.log(`\n▶ ${t}`)

async function req(method, path, body) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error ?? JSON.stringify(data)}`)
  return data
}

async function expectStatus(name, want, fn) {
  try {
    await fn()
    check(name, false, `未报错（期望 ${want}）`)
  } catch (e) {
    const m = /-> (\d+):/.exec(e.message)
    check(name, m ? Number(m[1]) === want : false, e.message)
  }
}

const namesOf = (list) => JSON.stringify(list.map((c) => c.name))
const countOf = (termsPayload, id) => termsPayload.terms.find((t) => t.id === id)?.courseCount

function courseBody(name, over = {}) {
  const weeks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
  return {
    name,
    teacher: '',
    location: '',
    dayOfWeek: 1,
    weekStart: 1,
    weekEnd: 16,
    weekType: 'all',
    weeks,
    startPeriod: 1,
    endPeriod: 2,
    color: '#4f7cff',
    credits: null,
    ...over
  }
}

const addDays = (iso, days) => {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const alignToMonday = (iso) => {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function dbRun(fn) {
  const db = new DatabaseSync(dbPath)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

console.log(`多学期 API 回归 -> ${base}`)
console.log(`数据库：${hasDb ? dbPath : '（未提供/不存在，将跳过 DB 与迁移相关断言）'}`)

/* ---------------- 1. 干净账号 ---------------- */
section('准备测试账号')
const username = `terms-test-${Date.now()}@test.edu`
let userId = 0
try {
  const r = await req('POST', '/auth/register', {
    username,
    password: 'terms123',
    confirmPassword: 'terms123',
    nickname: '多学期测试',
    captchaId: 'x',
    captchaCode: 'TERMS' // DISABLE_CAPTCHA=1 下跳过校验
  })
  token = r.token
  userId = r.user.id
  check('注册新账号成功（学期状态从零开始，不受历史数据干扰）', !!token && userId > 0)
} catch (e) {
  check('注册新账号成功', false, e.message)
  process.exit(1)
}

/* ---------------- 2. 存量设置零迁移即可读 ---------------- */
section('存量单学期设置自动升格为学期列表')
const s0 = await req('GET', '/settings')
check('GET /settings 返回 terms 数组（1 项）', Array.isArray(s0.terms) && s0.terms.length === 1, JSON.stringify(s0.terms))
check('currentTermId 已生成', typeof s0.currentTermId === 'string' && s0.currentTermId.length > 0, s0.currentTermId)
check(
  'semester 镜像 == terms[0]（名称/开学日/周数）',
  s0.semester.name === s0.terms[0].name &&
    s0.semester.startDate === s0.terms[0].startDate &&
    s0.semester.totalWeeks === s0.terms[0].totalWeeks
)
const termA = s0.terms[0].id
const startA = s0.semester.startDate

const l0 = await req('GET', '/terms')
check('GET /terms 返回 terms + currentTermId', Array.isArray(l0.terms) && l0.currentTermId === termA)
check('学期条目带 courseCount 字段', typeof l0.terms[0].courseCount === 'number', String(l0.terms[0].courseCount))

/* ---------------- 3. 改造前的老课程（term IS NULL） ---------------- */
section('★ 改造前的老课程（term IS NULL）不得被隐藏')
let legacySeeded = false
/* 迁移脚本是否真的跑起来了。受限沙箱里 spawnSync 会 EBUSY，
   此时 NULL 课程仍会跟随当前学期，第 7 节的期望值必须相应下调。 */
let migrationApplied = false
if (hasDb) {
  dbRun((db) =>
    db
      .prepare(
        `INSERT INTO courses (user_id, name, teacher, location, day_of_week, week_start, week_end,
           week_type, start_period, end_period, color, term)
         VALUES (?, '老课表遗留课程', '', '', 2, 1, 16, 'all', 3, 4, '#4f7cff', NULL)`
      )
      .run(userId)
  )
  legacySeeded = true

  const list = await req('GET', '/courses')
  const found = list.find((c) => c.name === '老课表遗留课程')
  check('term 为 NULL 的老课程仍出现在 /courses 中', !!found, `返回 ${list.length} 条`)
  check('返回体里该课程 term 为 null（未被强行改写）', found ? (found.term ?? null) === null : false, String(found?.term))
  check('课程数把 NULL 计入当前学期（否则用户会看到 0 门课）', countOf(await req('GET', '/terms'), termA) === 1)
} else {
  console.log('  ⚠ 未提供可用数据库路径，跳过（这是本文件最关键的断言，建议始终传入）')
}

/* ---------------- 4. 新建课程归属当前学期 ---------------- */
section('新建课程自动归属当前学期')
await req('POST', '/courses', courseBody('秋季学期课程A'))
const listA = await req('GET', '/courses')
check('新课程带 term = 当前学期 id', listA.find((c) => c.name === '秋季学期课程A')?.term === termA)

/* ---------------- 5. 新建学期（默认切换过去）+ 观察 NULL 课程「跟随」 ---------------- */
section('新建学期：默认切过去；旧学期课程不再出现')
const springStart = alignToMonday(`${Number(startA.slice(0, 4)) + 1}-02-22`)
const created = await req('POST', '/terms', { name: '测试春季学期', startDate: springStart, totalWeeks: 16 })
check('POST /terms 返回完整列表（2 项）', Array.isArray(created.terms) && created.terms.length === 2)
check('默认切换过去（setCurrent 未传）', created.currentTermId === created.term.id, created.currentTermId)
check('新 id 由开学日生成', /^\d{4}-spring/.test(created.term.id), created.term.id)
const termB = created.term.id
check('semester 镜像切到新学期的开学日', (await req('GET', '/settings')).semester.startDate === springStart)

const listB = await req('GET', '/courses')
check('★ 切到新学期后看不到旧学期课程（秋季学期课程A）', !listB.some((c) => c.name === '秋季学期课程A'))
if (legacySeeded) {
  check(
    '○ 迁移前：term NULL 的老课**跟随**当前学期出现（避免用户以为课丢了）',
    listB.some((c) => c.name === '老课表遗留课程'),
    namesOf(listB)
  )
  const cB = await req('GET', '/terms')
  check(
    '  NULL 课程被计入当前学期的 counted（termA=1、termB=1）',
    countOf(cB, termA) === 1 && countOf(cB, termB) === 1,
    JSON.stringify(cB.terms.map((t) => [t.id, t.courseCount]))
  )
}

/* ---------------- 6. 迁移：把 NULL 课程钉回原学期 ---------------- */
if (legacySeeded) {
  section('★ 迁移（migrate-terms）：老课被钉死，不再跟随当前学期')
  /* 迁移按「当时的当前学期」钉，所以先切回 termA —— 与线上部署时的情况一致 */
  await req('PUT', `/terms/${encodeURIComponent(termA)}/current`, undefined)
  check('迁移前已切回旧学期（模拟线上只有 1 个学期的状态）', (await req('GET', '/settings')).currentTermId === termA)

  /* 直接用本地 tsx 的 CLI 入口跑（见文件头 resolveTsxCli 的说明）；
     找不到时才退回 npx —— 后者在 pnpm 式安装下会报「不是内部或外部命令」。 */
  const tsxCli = resolveTsxCli()
  const migrateArgs = ['scripts/ops/migrate-terms.mts', `--db=${dbPath}`, '--no-backup']
  const r = tsxCli
    ? spawnSync(process.execPath, [tsxCli, ...migrateArgs], { encoding: 'utf8', cwd: ROOT })
    : spawnSync('npx', ['tsx', ...migrateArgs], {
        encoding: 'utf8',
        cwd: ROOT,
        shell: process.platform === 'win32'
      })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  /* 受限沙箱禁止派生子进程时，spawnSync 会返回 error（code=EBUSY），status/signal 均为 null。
     此时迁移脚本根本没被启动 —— 把它当作"迁移脚本执行失败"是误导性结论，
     而且会连带下面 3 条依赖迁移结果的断言一起假失败。这里明确跳过并打印原因。
     同理：沙箱里没有 npx（`'npx' is not recognized`，status=1）也不是迁移脚本的问题。
     只有 npx 真的把迁移脚本跑起来、脚本自己报错，才算迁移失败。 */
  const npxMissing = /not recognized|command not found|ENOENT/i.test(out)
  if (r.error || npxMissing) {
    const why = r.error ? (r.error.code ?? r.error.message) : 'npx 不可用'
    console.log(`  ℹ 跳过迁移相关 4 条断言（无法派生子进程：${why}）`)
  } else {
    migrationApplied = true
    check(
      '迁移脚本执行成功',
      r.status === 0 && out.includes('迁移完成'),
      `status=${r.status} 尾部：${out.trim().split('\n').slice(-3).join(' | ')}`
    )
    check('数据库里本用户的 NULL term 课程已清零', dbRun((db) => db.prepare('SELECT COUNT(*) AS c FROM courses WHERE user_id = ? AND term IS NULL').get(userId).c) === 0)

    /* 迁移后：切到新学期，老课必须不再出现 */
    await req('PUT', `/terms/${encodeURIComponent(termB)}/current`, undefined)
    const afterMigrateB = await req('GET', '/courses')
    check('★ 迁移后切到新学期：老课**不再**出现（已钉在旧学期）', !afterMigrateB.some((c) => c.name === '老课表遗留课程'), namesOf(afterMigrateB))

    await req('PUT', `/terms/${encodeURIComponent(termA)}/current`, undefined)
    const afterMigrateA = await req('GET', '/courses')
    check(
      '迁移后切回旧学期：两门课都在（迁移没弄丢数据）',
      afterMigrateA.some((c) => c.name === '老课表遗留课程') && afterMigrateA.some((c) => c.name === '秋季学期课程A'),
      namesOf(afterMigrateA)
    )
    const cA = await req('GET', '/terms')
    check(
      '迁移后课程数各归其位（termA=2、termB=0）',
      countOf(cA, termA) === 2 && countOf(cA, termB) === 0,
      JSON.stringify(cA.terms.map((t) => [t.id, t.courseCount]))
    )
  }
}

/* ---------------- 7. 覆盖导入只清理当前学期 ---------------- */
section('★ 覆盖导入只清当前学期，不误删历史学期')
const expectedA = legacySeeded ? (migrationApplied ? 2 : 1) : 1
await req('PUT', `/terms/${encodeURIComponent(termB)}/current`, undefined)
await req('POST', '/courses', courseBody('春季学期课程B'))
const beforeImport = await req('GET', '/courses')
const imp = await req('POST', '/courses/import-replace', {
  courses: [courseBody('春季导入课程', { dayOfWeek: 3, startPeriod: 5, endPeriod: 6 })],
  officialCredits: 20
})
check(
  `导入只删当前学期的 ${beforeImport.length} 条`,
  imp.deleted === beforeImport.length,
  `deleted=${imp.deleted} 期望 ${beforeImport.length}`
)
check('导入写入 1 条', imp.imported === 1, `imported=${imp.imported}`)
const afterImp = await req('GET', '/courses')
check('当前学期只剩导入的课', afterImp.length === 1 && afterImp[0].name === '春季导入课程', namesOf(afterImp))
check('★ 旧学期课程一条没少（覆盖导入未跨学期误删）', countOf(await req('GET', '/terms'), termA) === expectedA, `期望 ${expectedA}`)

/* ---------------- 8. 官方总学分按学期各自记录 ---------------- */
section('★ 官方总学分严格按学期隔离（跨学期不得串味）')
const sCredits = await req('GET', '/settings')
check('当前学期（春季）officialCredits = 20', sCredits.officialCredits === 20, String(sCredits.officialCredits))
check(
  '旧学期（秋季）officialCredits 仍为 null',
  (sCredits.terms.find((t) => t.id === termA)?.officialCredits ?? null) === null,
  String(sCredits.terms.find((t) => t.id === termA)?.officialCredits)
)
check(
  '春季学期记录里的 officialCredits = 20',
  sCredits.terms.find((t) => t.id === termB)?.officialCredits === 20,
  String(sCredits.terms.find((t) => t.id === termB)?.officialCredits)
)

/* ---------------- 9. 切回旧学期：镜像与数据都要跟着回来（回归：曾把 B 的学分带到 A） ---------------- */
section('★ 切回旧学期：镜像整体跟随，不残留其它学期的值')
const back = await req('PUT', `/terms/${encodeURIComponent(termA)}/current`, undefined)
check('切换返回当前学期 id = 旧学期', back.currentTermId === termA, back.currentTermId)
const listBack = await req('GET', '/courses')
check('旧学期课程回来了', listBack.some((c) => c.name === '秋季学期课程A'), namesOf(listBack))
check('新学期的课不在旧学期里', !listBack.some((c) => c.name === '春季导入课程'))
const sBack = await req('GET', '/settings')
check('semester 镜像回到旧学期开学日', sBack.semester.startDate === startA, sBack.semester.startDate)
check(
  '★ officialCredits 镜像回到 null（不得把春季的 20 带过来）',
  (sBack.officialCredits ?? null) === null,
  `实际 ${sBack.officialCredits}`
)
check(
  '切回后 terms 里春季学期的 20 仍完好（只是没被镜像出来）',
  sBack.terms.find((t) => t.id === termB)?.officialCredits === 20
)

/* ---------------- 10. 编辑学期：id 不变 ---------------- */
section('编辑学期：id 不变，课程归属不断')
const newStart = addDays(startA, 7)
const edited = await req('PUT', `/terms/${encodeURIComponent(termA)}`, { totalWeeks: 18, startDate: newStart })
const editedTerm = edited.terms.find((t) => t.id === termA)
check('学期 id 不变', !!editedTerm, JSON.stringify(edited.terms.map((t) => t.id)))
check('总周数已更新为 18', editedTerm?.totalWeeks === 18, String(editedTerm?.totalWeeks))
check('开学日已更新', editedTerm?.startDate === newStart, editedTerm?.startDate)
const listAfterEdit = await req('GET', '/courses')
check('★ 改开学日后课程仍在（归属未断）', listAfterEdit.length === listBack.length, `${listAfterEdit.length} vs ${listBack.length}`)
check('编辑当前学期后 semester 镜像同步新开学日', (await req('GET', '/settings')).semester.startDate === newStart)

/* ---------------- 11. 参数校验 ---------------- */
section('参数校验（防止写坏状态 / 错误码要准确）')
await expectStatus('PUT /terms/<不存在>/current -> 404（不是 500）', 404, () =>
  req('PUT', '/terms/definitely-not-a-term/current', undefined)
)
await expectStatus('PUT /terms/<不存在> -> 404', 404, () => req('PUT', '/terms/nope-nope', { totalWeeks: 16 }))
await expectStatus('POST /terms 空名称 -> 400', 400, () =>
  req('POST', '/terms', { name: '   ', startDate: springStart, totalWeeks: 16 })
)
await expectStatus('POST /terms 非法日期 -> 400', 400, () =>
  req('POST', '/terms', { name: 'X', startDate: '2026-13-45', totalWeeks: 16 })
)
await expectStatus('POST /terms 周数 0 -> 400', 400, () =>
  req('POST', '/terms', { name: 'X', startDate: springStart, totalWeeks: 0 })
)
await expectStatus('POST /terms 名称超长 -> 400', 400, () =>
  req('POST', '/terms', { name: 'A'.repeat(41), startDate: springStart, totalWeeks: 16 })
)
await expectStatus('PUT /terms/<id> 空名称 -> 400', 400, () =>
  req('PUT', `/terms/${encodeURIComponent(termA)}`, { name: '' })
)

/* ---------------- 汇总 ---------------- */
console.log('\n──────── 结果 ────────')
console.log(`通过 ${pass} 项，失败 ${fail} 项`)
if (fail > 0) {
  console.error('存在失败项 ❌')
  process.exit(1)
}
console.log('全部通过 ✅')
