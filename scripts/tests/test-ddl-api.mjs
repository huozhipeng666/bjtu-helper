#!/usr/bin/env node
/**
 * 作业 → DDL 的 **API 级**回归：node scripts/test-ddl-api.mjs <baseUrl> <dbPath>
 *
 * 纯函数与落库层已经有各自的回归（test-ddl-draft / test-ddl-import），
 * 这个脚本盯的是**中间那一层**，也就是只有真起服务才暴露的三类错误：
 *
 *   ① **键的契约**：前端逐条按钮传的是 `hw:<upId>` / `pv:<id>`，
 *      服务端按同一口径过滤。两边拼法一旦漂移，表现是"点了单条导入没反应"
 *      （服务端一条都匹配不上，返回 scanned>0 但 handled=0），界面不报错。
 *   ② **过期跳过**：默认不导入已过截止时间的作业。写反了会往 DDL 里灌一堆
 *      立刻标红的过期条目，用户以为功能坏了。
 *   ③ **取消导入的范围**：只删自己前缀，手建的 DDL 必须毫发无伤。
 *
 * 前置：服务端以全新 DATA_DIR 启动、DISABLE_CAPTCHA=1（verify.mjs 负责）。
 * 需要 dbPath 才能直接塞作业行 —— 作业列表来自同步落库，这里没有学校站点可打。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

const base = process.argv[2] ?? 'http://localhost:3001/api'
const dbPath = process.argv[3] ?? ''
if (!dbPath || !existsSync(dbPath)) {
  console.error('✗ 需要可用的数据库路径：node scripts/test-ddl-api.mjs <baseUrl> <dbPath>')
  process.exit(1)
}

let pass = 0
let fail = 0

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

let token = ''

/** 返回 { status, body }，非 2xx 也正常返回（断言状态码要用） */
async function api(method, path, body) {
  const headers = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(base + path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const text = await res.text()
  let parsed
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    parsed = text
  }
  return { status: res.status, body: parsed }
}

/* ---------------- 建号 ---------------- */
const u = `ddl${Date.now()}`
const cap = await api('GET', '/auth/captcha')
await api('POST', '/auth/register', {
  username: u,
  password: 'Ddl8#mQz2',
  confirmPassword: 'Ddl8#mQz2',
  nickname: 'DDL导入测试',
  captchaId: cap.body?.id,
  captchaCode: 'SMOKE'
})
const login = await api('POST', '/auth/login', { username: u, password: 'Ddl8#mQz2' })
token = login.body?.token ?? ''
check('注册并登录', !!token)
if (!token) process.exit(1)

const me = await api('GET', '/auth/me')
const userId = me.body?.user?.id ?? me.body?.id ?? 0
check('拿到 userId', Number.isInteger(userId) && userId > 0, String(userId))

/* ---------------- 塞两条作业（一条未过期、一条已过期）----------------
   作业列表来自同步落库，测试里没有学校站点可打，所以直接写库。
   这也顺带验证了"导入只读本地快照、不依赖校园网出口"这个设计意图。 */
const farFuture = '2099-12-31 23:00:00'
const farPast = '2000-01-01 08:30:00'
const db = new DatabaseSync(dbPath)
for (const [upId, title, endTime] of [
  [90001, '第一次作业', farFuture],
  [90002, '早已截止的作业', farPast]
]) {
  db.prepare(
    `INSERT INTO homework_items (user_id, up_id, course_id, course_name, title, end_time, sub_status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(userId, upId, 4242, '高等数学', title, endTime, '未提交')
}
db.close()

/* ---------------- 参数校验 ---------------- */
console.log('\n▶ 参数校验')
const badSource = await api('POST', '/ddl/import', { source: 'nope' })
check('非法 source → 400', badSource.status === 400, `${badSource.status} ${JSON.stringify(badSource.body)}`)
const noSource = await api('POST', '/ddl/import', {})
check('缺 source → 400', noSource.status === 400, String(noSource.status))
const tooMany = await api('POST', '/ddl/import', {
  source: 'homework',
  items: Array.from({ length: 201 }, (_, i) => `hw:${i}`)
})
check('items 超过上限 → 400', tooMany.status === 400, String(tooMany.status))

/* ---------------- 全量导入（默认跳过过期）---------------- */
console.log('\n▶ 全量导入')
const all = await api('POST', '/ddl/import', { source: 'homework' })
check('返回 200', all.status === 200, `${all.status} ${JSON.stringify(all.body)}`)
check('扫到 2 条作业', all.body?.scanned === 2, String(all.body?.scanned))
check('只处理未过期的 1 条', all.body?.handled === 1, String(all.body?.handled))
check('新增 1 条 DDL', all.body?.added === 1, String(all.body?.added))
check('没有失败条目', Array.isArray(all.body?.unresolved) && all.body.unresolved.length === 0)
check('来源标签是中文', all.body?.label === '课程平台作业', String(all.body?.label))

const tasks = await api('GET', '/tasks')
const imported = (tasks.body ?? []).filter((t) => String(t.title).includes('课程平台作业'))
check('DDL 列表里能看到导入的条目', imported.length === 1, String(imported.length))
const t0 = imported[0] ?? {}
check('标题带来源前缀与课程名', t0.title === '课程平台作业 · 高等数学 · 第一次作业', String(t0.title))
check('类型 homework', t0.type === 'homework', String(t0.type))
check('截止日期取自平台', t0.dueDate === '2099-12-31', String(t0.dueDate))
check('截止时间取自平台（23:00）', t0.dueTime === '23:00', String(t0.dueTime))
check('状态 pending', t0.status === 'pending', String(t0.status))

/* ---------------- 幂等 ---------------- */
console.log('\n▶ 重复导入（幂等）')
const again = await api('POST', '/ddl/import', { source: 'homework' })
check('第二次新增 0 条', again.body?.added === 0, String(again.body?.added))
check('第二次跳过 1 条', again.body?.skipped === 1, String(again.body?.skipped))
const tasks2 = await api('GET', '/tasks')
check('DDL 总数没变', tasks2.body.length === tasks.body.length, `${tasks2.body.length} vs ${tasks.body.length}`)

/* ---------------- 逐条导入的键契约 ----------------
   这是最容易漂移的地方：前端 ddlItemKey() 拼 `hw:<upId>`，服务端 homeworkKey() 也拼
   `hw:<upId>`。写歪了不会报错，只会"点了没反应"，所以必须从 API 这一层钉。 */
console.log('\n▶ 逐条导入（键契约）')
const oneKey = 'hw:90001'
const one = await api('POST', '/ddl/import', { source: 'homework', items: [oneKey] })
check('按 hw:<upId> 能命中', one.body?.handled === 1, `handled=${one.body?.handled} body=${JSON.stringify(one.body)}`)
check('已存在 → 跳过而不是新增', one.body?.skipped === 1 && one.body?.added === 0, JSON.stringify(one.body))
check('keys 回传该键（前端据此显示「✓ 已有 DDL」）', JSON.stringify(one.body?.keys) === JSON.stringify([oneKey]), JSON.stringify(one.body?.keys))

const wrongKey = await api('POST', '/ddl/import', { source: 'homework', items: ['hw:123456'] })
check('不存在的键 → handled 0、新增 0（不报错）', wrongKey.body?.handled === 0 && wrongKey.body?.added === 0, JSON.stringify(wrongKey.body))
check('不存在的键不回 keys', Array.isArray(wrongKey.body?.keys) && wrongKey.body.keys.length === 0)

/* 跨来源的键不能互相命中：拿 pv: 去问 homework 必须一条都匹配不上 */
const crossKey = await api('POST', '/ddl/import', { source: 'homework', items: ['pv:90001'] })
check('pv: 键在 homework 来源下不命中', crossKey.body?.handled === 0, JSON.stringify(crossKey.body))

/* 单条导入默认也受"过期不导入"约束 —— 前端的单条按钮总是显式带 includePast=true，
   所以这条钉的是**服务端默认值**：别人（或未来的调用方）不带这个字段时，
   点一条过期作业不应该悄悄灌进 DDL。 */
const pastOne = await api('POST', '/ddl/import', { source: 'homework', items: ['hw:90002'] })
check(
  '单条过期作业、不带 includePast → handled 0（服务端默认不补历史）',
  pastOne.body?.handled === 0 && pastOne.body?.added === 0,
  JSON.stringify(pastOne.body)
)

/* ---------------- includePast ---------------- */
console.log('\n▶ 补历史（includePast）')
const past = await api('POST', '/ddl/import', { source: 'homework', includePast: true })
check('includePast 后扫到 2 条、新增 1 条', past.body?.scanned === 2 && past.body?.added === 1, JSON.stringify({ s: past.body?.scanned, a: past.body?.added }))
const tasks3 = await api('GET', '/tasks')
const pastTask = (tasks3.body ?? []).find((t) => String(t.title).includes('早已截止'))
check('过期那条也进了 DDL', !!pastTask, JSON.stringify(tasks3.body?.map((t) => t.title)))
check('过期那条的截止时间取自平台（08:30）', pastTask?.dueTime === '08:30', String(pastTask?.dueTime))

/* 前端单条按钮走的就是这条路径（items + includePast）：
   它必须能命中过期条目，否则"用户精确点了一条过期作业却毫无反应"。
   放在批量补历史**之后**：那条已经把它导进去了，这里验的是幂等命中（handled=1 skipped=1），
   顺序反过来会让上面"新增 1 条"的断言失效。 */
const pastSingle = await api('POST', '/ddl/import', {
  source: 'homework',
  items: ['hw:90002'],
  includePast: true
})
check(
  '单条 + includePast 能命中过期条目（单条按钮的实际调用形状）',
  pastSingle.body?.handled === 1 && JSON.stringify(pastSingle.body?.keys) === JSON.stringify(['hw:90002']),
  JSON.stringify(pastSingle.body)
)

/* ---------------- 物理在线：没绑账号要给出可操作的状态码 ---------------- */
console.log('\n▶ 物理在线（未绑定账号）')
const pv = await api('POST', '/ddl/import', { source: 'phyvlab' })
check('未绑账号 → 400（而不是 500）', pv.status === 400, `${pv.status} ${JSON.stringify(pv.body)}`)
check('错误文案提示去绑定', String(pv.body?.error ?? '').includes('绑定'), String(pv.body?.error))

/* ---------------- 取消导入 ---------------- */
console.log('\n▶ 取消导入')
/* 手建一条，验证不会被前缀匹配误删 */
const manual = await api('POST', '/tasks', { title: '交实验报告', type: 'other', dueDate: '2099-11-01', priority: 'medium' })
check('手建 DDL 成功', manual.status === 201, String(manual.status))

const badRemove = await api('POST', '/ddl/import/remove', { source: 'nope' })
check('非法 source → 400', badRemove.status === 400, String(badRemove.status))

const beforeRemove = (await api('GET', '/tasks')).body.length
const removed = await api('POST', '/ddl/import/remove', { source: 'homework' })
check('移除 2 条导入的 DDL', removed.body?.removed === 2, JSON.stringify(removed.body))
const afterRemove = await api('GET', '/tasks')
check('总数减 2', afterRemove.body.length === beforeRemove - 2, `${afterRemove.body.length} vs ${beforeRemove}`)
check('手建的 DDL 完好', afterRemove.body.some((t) => t.title === '交实验报告'), JSON.stringify(afterRemove.body.map((t) => t.title)))
check('导入的条目都被删了', !afterRemove.body.some((t) => String(t.title).startsWith('课程平台作业 ·')), JSON.stringify(afterRemove.body.map((t) => t.title)))

const removedAgain = await api('POST', '/ddl/import/remove', { source: 'homework' })
check('重复移除返回 0（幂等）', removedAgain.body?.removed === 0, JSON.stringify(removedAgain.body))

/* 移除后重新导入应当重新生效（不能有残留状态） */
const reimport = await api('POST', '/ddl/import', { source: 'homework' })
check('移除后可以重新导入', reimport.body?.added === 1, JSON.stringify(reimport.body))

console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} 项通过，${fail} 项失败`)
if (fail > 0) process.exit(1)
