#!/usr/bin/env node
/**
 * 未登录游客模式（一次性账号）API 回归。
 *
 * 为什么必须有这个脚本 —— 本功能里有两处**会静默出错**的地方，
 * 它们都不会报错，只会在某个用户身上悄悄丢数据 / 悄悄提权：
 *
 *   ① `countUsers()` 若忘了排除游客，**第一个打开页面的访客就会成为管理员**。
 *      这是一条权限提升漏洞，且没有任何报错，只有把库翻出来看 role 才发现。
 *   ② 迁移游客数据时若不做**外键与学期 id 重映射**，DDL 会挂到错误的课程上、
 *      课程会指向不存在的学期。表现为"导入成功但课表里什么都看不到"。
 *
 * 所以这里必须真建游客、真写数据、真迁移，再断言迁移后的归属关系。
 *
 * 用法：
 *   node scripts/test-guest-mode.mjs http://127.0.0.1:3011/api
 *   # 额外验证「一次性账号被自动回收」（需要实例以短周期启动，见下）：
 *   node scripts/test-guest-mode.mjs http://127.0.0.1:3011/api <数据库路径> --purge
 *
 * ⚠️ 服务端必须以 `DISABLE_CAPTCHA=1` 启动（测试里注册用的是假验证码 'x'/'y'）。
 * ⚠️ 需要**全新的空 DATA_DIR**（脚本依赖"首个注册用户 = 管理员"这一前置条件）。
 * ⚠️ 回收用例要求服务端以**短清理周期**启动，否则要等 10 分钟才轮询到：
 *      PURGE_INTERVAL_MS=1500 node server/dist/index.cjs
 *    TTL 用默认的 14 天即可 —— 脚本会把待回收账号的 last_seen_at 直接改成 2000 年，
 *    所以不需要把 TTL 调成 0（调成 0 反而会把前面用例刚建的游客一起回收，导致假失败）。
 *    PURGE_INTERVAL_MS 只影响清理周期，生产用默认值。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

const base = process.argv[2] ?? 'http://localhost:3001/api'
const dbPath = process.argv[3] ?? ''
const wantPurge = process.argv.includes('--purge')
const hasDb = !!dbPath && existsSync(dbPath)

let pass = 0
let fail = 0

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/** 薄封装：返回 { status, body }，HTTP 错误也当正常结果返回（断言状态码要用） */
async function api(method, path, { body, token, guestToken } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  if (guestToken) headers['X-Guest-Token'] = guestToken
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

const newGuest = async () => {
  const r = await api('POST', '/auth/guest')
  if (r.status !== 201 && r.status !== 200) throw new Error(`建游客账号失败：${r.status} ${JSON.stringify(r.body)}`)
  return { token: r.body.token, user: r.body.user }
}

const login = async (username, password) => {
  const r = await api('POST', '/auth/login', { body: { username, password } })
  if (r.status !== 200) throw new Error(`登录失败：${r.status} ${JSON.stringify(r.body)}`)
  return r.body.token
}

const COURSE = {
  name: '高等数学', teacher: '张老师', location: 'A101',
  dayOfWeek: 1, startPeriod: 1, endPeriod: 2, weekStart: 1, weekEnd: 16,
  weekType: 'all', color: '#4f7cff'
}

console.log(`游客模式回归 -> ${base}\n`)

/* ---------------- 1. 建号与幂等 ---------------- */
{
  const g = await newGuest()
  check('游客建号返回 token 与 isGuest 标记', !!g.token && g.user?.isGuest === true)
  check('游客角色恒为 user（永远拿不到管理员）', g.user?.role === 'user')

  const again = await api('POST', '/auth/guest', { token: g.token })
  check('建号幂等：带游客 token 再请求返回同一个 token', again.body?.token === g.token)

  const me = await api('GET', '/auth/me', { token: g.token })
  check('游客能正常访问业务接口（/auth/me）', me.status === 200)

  const courses = await api('GET', '/courses', { token: g.token })
  check('游客能读课程列表（返回空数组而非 401）', courses.status === 200 && Array.isArray(courses.body))
}

/* ---------------- 2. 服务端闸门（不能只靠前端藏按钮） ---------------- */
{
  const g = await newGuest()
  const gated = [
    ['GET', '/mis/session'],
    ['POST', '/courses/recognize-photo'],
    ['GET', '/courses/recognize-photo/status'],
    ['POST', '/exams/import']
  ]
  for (const [m, p] of gated) {
    const r = await api(m, p, { token: g.token, body: m === 'GET' ? undefined : {} })
    check(`游客被拦：${m} ${p} → 403`, r.status === 403, `实际 ${r.status}`)
  }
  const admin = await api('GET', '/admin/users', { token: g.token })
  check('游客访问管理员接口 → 403', admin.status === 403)
  const claim = await api('POST', '/auth/guest/claim', { token: g.token, body: { guestToken: g.token, mode: 'merge' } })
  check('游客不能自己迁移自己（claim 需真实账号）→ 403', claim.status === 403)
}

/* ---------------- 3. 首个注册用户仍是管理员（游客不计入） ---------------- */
let realToken = ''
{
  const r = await api('POST', '/auth/register', {
    body: {
      nickname: '真实用户', username: 'guesttest_real',
      password: 'Passw0rd!2026', confirmPassword: 'Passw0rd!2026',
      captchaId: 'x', captchaCode: 'y'
    }
  })
  check('注册成功', r.status === 201, `实际 ${r.status} ${JSON.stringify(r.body)}`)
  check('⚠️ 首个**真实**注册用户是管理员（游客未被计入 countUsers）', r.body?.user?.role === 'admin',
    `实际 role=${r.body?.user?.role}`)
  check('真实账号 isGuest 为 false', r.body?.user?.isGuest === false)
  realToken = r.body.token
}

/* ---------------- 4. 迁移：合并去重 + 外键重映射 ---------------- */
{
  // 目标账号先放一门「同名同时间」的课，用来触发去重分支
  const own = await api('POST', '/courses', { token: realToken, body: COURSE })
  const ownCourseId = own.body.id

  const g = await newGuest()
  const gc = await api('POST', '/courses', { token: g.token, body: COURSE })      // 与目标重复
  await api('POST', '/courses', { token: g.token, body: { ...COURSE, name: '线性代数', dayOfWeek: 2 } })
  await api('POST', '/tasks', {
    token: g.token,
    body: { title: '高数作业', dueDate: '2026-10-11', courseId: gc.body.id, type: 'homework', priority: 'medium' }
  })

  const pending = await api('GET', '/auth/guest/pending', { token: realToken, guestToken: g.token })
  check('pending 能探到游客侧数据', pending.body?.hasGuest === true && pending.body?.guest?.courses === 2)

  const claim = await api('POST', '/auth/guest/claim', {
    token: realToken, body: { guestToken: g.token, mode: 'merge' }
  })
  check('merge 只新增非重复的那一门课', claim.body?.courses === 1, `实际新增 ${claim.body?.courses}`)

  const courses = (await api('GET', '/courses', { token: realToken })).body
  check('重复课程被去重（没有出现两门「高等数学」）',
    courses.filter((c) => c.name === '高等数学').length === 1)

  const tasks = (await api('GET', '/tasks', { token: realToken })).body
  const t = tasks.find((x) => x.title === '高数作业')
  check('⚠️ 迁移后任务挂在**目标账号已有的那门课**上（外键重映射正确）',
    t && t.courseId === ownCourseId, `courseId=${t?.courseId} 期望=${ownCourseId}`)
  check('迁移后课程归属学期存在（term 已重映射）',
    courses.every((c) => c.term && typeof c.term === 'string'))

  const dead = await api('GET', '/courses', { token: g.token })
  check('迁移后游客账号被删除，其 token 立即失效', dead.status === 401)

  const repeat = await api('POST', '/auth/guest/claim', {
    token: realToken, body: { guestToken: g.token, mode: 'merge' }
  })
  check('重复迁移返回 409（幂等可安全重试）', repeat.status === 409)
}

/* ---------------- 5. 覆盖 / 丢弃 ---------------- */
{
  const g1 = await newGuest()
  await api('POST', '/courses', { token: g1.token, body: { ...COURSE, name: '只属于游客的课' } })
  const rep = await api('POST', '/auth/guest/claim', {
    token: realToken, body: { guestToken: g1.token, mode: 'replace' }
  })
  const after = (await api('GET', '/courses', { token: realToken })).body
  check('replace：清空原课表并整体接管游客的',
    rep.status === 200 && after.length === 1 && after[0].name === '只属于游客的课',
    `实际 ${after.map((c) => c.name).join('、')}`)

  const g2 = await newGuest()
  await api('POST', '/courses', { token: g2.token, body: { ...COURSE, name: '应被丢弃' } })
  await api('POST', '/auth/guest/claim', { token: realToken, body: { guestToken: g2.token, mode: 'discard' } })
  const after2 = (await api('GET', '/courses', { token: realToken })).body
  check('discard：目标账号原样保留，游客数据丢弃',
    after2.length === 1 && after2[0].name === '只属于游客的课')

  const bad = await api('POST', '/auth/guest/claim', { token: realToken, body: { guestToken: 'x', mode: 'nope' } })
  check('非法 mode → 400', bad.status === 400)
  const missing = await api('POST', '/auth/guest/claim', { token: realToken, body: { mode: 'merge' } })
  check('无游客 token → 409', missing.status === 409)
}

/* ---------------- 6. 管理员口径：用户列表/统计排除游客 ---------------- */
{
  const g = await newGuest() // 留一个游客在线，用于验证它不出现在用户列表里
  /* 2026-10-23（评审 A6）起 /admin/users 返回 { items, total }（分页），不再返回裸数组 */
  const users = (await api('GET', '/admin/users', { token: realToken })).body
  check('管理员用户列表不含游客账号',
    Array.isArray(users?.items) && users.items.every((u) => !String(u.username).startsWith('guest:')))
  check('管理员用户列表只统计真实账号', users.items.length === 1 && users.total === 1)

  const stats = (await api('GET', '/admin/stats', { token: realToken })).body
  check('管理员统计 totalUsers 不含游客', stats.totalUsers === 1, `实际 ${stats.totalUsers}`)
  check('管理员统计单独给出 guestCount', stats.guestCount >= 1, `实际 ${stats.guestCount}`)
  check('管理员统计的课程数不含游客数据', stats.courseCount === 1, `实际 ${stats.courseCount}`)

  // 游客提交的反馈必须仍然出现在管理员工单列表里（否则用户反馈就没人处理了）
  const fb = await api('POST', '/feedback', {
    token: g.token, body: { type: 'bug', title: '游客报的 bug', content: '内容' }
  })
  check('游客可以提交反馈', fb.status === 201)
  const inbox = (await api('GET', '/feedback/admin', { token: realToken })).body
  check('游客提交的反馈仍出现在管理员工单列表（不随游客一起被排除）',
    inbox.items?.some((f) => f.title === '游客报的 bug'))
}

/* ---------------- 7. 一次性账号自动回收（需要短周期实例） ---------------- */
if (wantPurge) {
  if (!hasDb) {
    console.log('\n  ℹ 未提供数据库路径，跳过回收用例')
  } else {
    console.log('\n  —— 回收用例（需要实例以 PURGE_INTERVAL_MS=1500 启动，TTL 用默认 14 天）——')
    const keep = await newGuest()      // 有反馈 → 应被跳过
    await api('POST', '/feedback', { token: keep.token, body: { type: 'bug', title: '豁免用例', content: 'x' } })
    const drop = await newGuest()      // 无反馈 → 应被回收

    const db = new DatabaseSync(dbPath)
    const idOf = (token) => {
      const row = db
        .prepare(`SELECT u.id AS id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`)
        .get(token)
      return row?.id
    }
    const dropId = idOf(drop.token)
    const keepId = idOf(keep.token)
    // 把它们"变旧"，不必真的等 TTL 天数
    db.prepare(`UPDATE users SET last_seen_at = '2000-01-01 00:00:00' WHERE id IN (?, ?)`).run(dropId, keepId)

    let gone = false
    for (let i = 0; i < 30 && !gone; i++) {
      await new Promise((r) => setTimeout(r, 1000))
      gone = !db.prepare(`SELECT 1 AS x FROM users WHERE id = ?`).get(dropId)
    }
    check('长期不活跃的游客账号被自动回收', gone)
    check('提交过反馈的游客账号被跳过（管理员可能还在处理他的工单）',
      !!db.prepare(`SELECT 1 AS x FROM users WHERE id = ?`).get(keepId))
    check('回收后其 token 失效', (await api('GET', '/courses', { token: drop.token })).status === 401)
    db.close()
  }
} else {
  console.log('\n  ℹ 未指定 --purge，跳过回收用例（需短周期实例，见脚本头部说明）')
}

console.log(`\n结果：${pass} 通过, ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
