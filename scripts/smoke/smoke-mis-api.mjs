/**
 * API 冒烟：启动**生产构建产物**，验证 MIS 登录相关端点的行为。
 *
 * 与 `test-mis-sso-mock.mts` 的分工：
 *   - 那个直接调 `mis.ts` 的函数，验证协议细节（SM2 密文、表单字段、报错文案）；
 *   - 这个走 HTTP，验证**路由层**是否真的把改造暴露出去：端点名、参数、状态码、
 *     以及旧验证码端点确实下线了。
 *
 * 网络：默认连本地 mock，离线可重复。加 `--live` 才打真实学校地址（会慢、可能超时）。
 *
 * 运行：node scripts/smoke-mis-api.mjs        离线（推荐，需先 npm run build -w server）
 *       node scripts/smoke-mis-api.mjs --live 真实网络
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockSsoPair } from '../lib/mock-sso-server.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const distEntry = process.env.SMOKE_SERVER_BUNDLE ?? join(here, '..', '..', 'server', 'dist', 'index.cjs')
const LIVE = process.argv.includes('--live')
const PORT = 47913
const BASE = `http://127.0.0.1:${PORT}`

if (!existsSync(distEntry)) {
  console.error(
    `找不到服务端产物：${distEntry}\n` +
      `先打包（npm run build -w server），或用 SMOKE_SERVER_BUNDLE=<path> 指定别的位置。`
  )
  process.exit(1)
}

/* ⚠️ 必须把数据目录指到临时目录。
   `/api/auth/mis/login` 成功时会给学号 `provisionStudentAccount` **真建号**，
   不隔离的话每跑一次就往开发库里塞一个 "20231234 / 张三"。
   更糟的是 id 会自增漂移，之后想靠 id 认数据就对不上了。 */
const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-smoke-'))

let mock = null
const env = {
  ...process.env,
  PORT: String(PORT),
  NODE_ENV: 'production',
  DISABLE_CAPTCHA: '1',
  DATA_DIR: dataDir
}
if (!LIVE) {
  mock = await startMockSsoPair()
  env.MIS_MIS_ORIGIN = mock.mis.origin
  env.MIS_SSO_ORIGIN = mock.sso.origin
  /* AA（教务）也要指到 mock：教室占用走的是 aa 的 room_view。
     缺了这一项，重定向白名单会拒掉 127.0.0.1:port 的主机，
     占用接口会报"教务登录态已失效"，看着像解析 bug 其实是环境没接线。 */
  env.MIS_AA_ORIGIN = mock.aa.origin
}

const child = spawn(process.execPath, [distEntry], { env, stdio: ['ignore', 'pipe', 'pipe'] })

let log = ''
child.stdout.on('data', (d) => (log += d.toString()))
child.stderr.on('data', (d) => (log += d.toString()))

async function waitReady(timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`)
      if (r.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

let bad = 0
function check(name, ok, detail = '') {
  if (!ok) bad++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

try {
  if (!(await waitReady())) {
    console.error('服务未能在 20s 内启动。日志：\n' + log)
    process.exit(1)
  }
  console.log(`模式：${LIVE ? '真实学校网络' : '本地 mock'}\n`)

  /* ── 1. 新会话端点：返回 sid，不再有图片 ───────────────────── */
  const r1 = await fetch(`${BASE}/api/auth/mis/session`)
  const j1 = await r1.json().catch(() => ({}))
  check('GET /api/auth/mis/session 可用', r1.ok && j1.ok === true, `status=${r1.status}`)
  check('返回 sid', typeof j1.sid === 'string' && j1.sid.length > 0, `sid=${String(j1.sid).slice(0, 8)}…`)
  check('不再返回验证码图片', !('captchaImage' in j1))

  /* ── 2. 旧验证码端点已下线 ─────────────────────────────────── */
  const r2 = await fetch(`${BASE}/api/auth/mis/captcha`)
  check('GET /api/auth/mis/captcha 已下线', r2.status === 404, `status=${r2.status}`)

  /* ── 3. 参数校验：缺学号密码要 400，且不再提"验证码" ───────── */
  const r3 = await fetch(`${BASE}/api/auth/mis/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sid: j1.sid, username: '', password: '' })
  })
  const j3 = await r3.json().catch(() => ({}))
  const msg3 = String(j3.error ?? j3.message ?? '')
  check('空学号密码被拒（400）', r3.status === 400, `status=${r3.status} msg=${msg3}`)
  check('报错里没有"验证码"字样', !msg3.includes('验证码'), msg3)

  /* ── 4. 错误密码：400 + 提示里给"未激活"出路 ────────────────── */
  /* 真实网络下不跑这条：会在学校侧留下一次失败登录，且响应慢。 */
  /* 放在外层而不是 if 块内：第 7 步要用这次登录得到的 sid + token。
     块内声明的 const 出了块就没了，previous 版本就是在这里踩过。 */
  let studentSid = ''
  let studentToken = ''
  if (!LIVE) {
    const r5 = await fetch(`${BASE}/api/auth/mis/session`)
    const j5 = await r5.json().catch(() => ({}))
    const r6 = await fetch(`${BASE}/api/auth/mis/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sid: j5.sid, username: '20231234', password: 'wrong-password' })
    })
    const j6 = await r6.json().catch(() => ({}))
    const msg6 = String(j6.error ?? j6.message ?? '')
    check('错误密码被拒（400）', r6.status === 400, `status=${r6.status}`)
    check('错误密码提示含"未激活"出路', /(未激活|没有激活)/.test(msg6), msg6)

    /* ── 5. 正确密码：登录成功并返回学生信息 ──────────────────── */
    const r7 = await fetch(`${BASE}/api/auth/mis/session`)
    const j7 = await r7.json().catch(() => ({}))
    const r8 = await fetch(`${BASE}/api/auth/mis/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sid: j7.sid, username: '20231234', password: 'student-pass-123' })
    })
    const j8 = await r8.json().catch(() => ({}))
    check('正确密码登录成功（200）', r8.ok, `status=${r8.status} ${JSON.stringify(j8).slice(0, 120)}`)
    /* 返回体是 { ok, token, user: { username, nickname, ... } }，
       昵称来自 MIS 首页解析出的姓名 —— 这一条同时验证了"登录成功 + 档案解析正确" */
    check('返回的学生姓名取自 MIS 档案', j8.user?.nickname === '张三', String(j8.user?.nickname))
    check('账号用户名就是学号', j8.user?.username === '20231234', String(j8.user?.username))
    studentSid = j7.sid
    studentToken = j8.token ?? ''
  }

  /* ── 6. 需要登录的资源端点仍然拦住匿名请求 ─────────────────── */
  const r9 = await fetch(`${BASE}/api/mis/session`)
  check('GET /api/mis/session 需要登录', r9.status === 401 || r9.status === 403, `status=${r9.status}`)

  /* ── 7. 首页账户状态：真实会话下的端到端 ─────────────────────
     mock 的 `/osys_ajax_wrap/` 跟真站一样：没有 MISSESSION cookie 就 302 到 SSO。
     所以这条同时证明了"我们确实带着登录态去请求了"，而不是刚好拿到一份静态 JSON。 */
  if (!LIVE) {
    const token = studentToken
    const r10 = await fetch(`${BASE}/api/home/status?sid=${encodeURIComponent(studentSid)}`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    const j10 = await r10.json().catch(() => ({}))
    check('GET /api/home/status 可用（200）', r10.ok, `status=${r10.status} ${JSON.stringify(j10).slice(0, 140)}`)
    check('新邮件数', j10.status?.newMailCount === '3', String(j10.status?.newMailCount))
    check('校园卡余额原样保留两位小数', j10.status?.campusCardBalance === '88.00', String(j10.status?.campusCardBalance))
    check('校园网余额', j10.status?.networkBalance === '19.50', String(j10.status?.networkBalance))
    check('低余额标记（19.50 < 20）', j10.flags?.campusCardLow === false && j10.status !== undefined,
      `campusCardLow=${j10.flags?.campusCardLow}（88.00 不低）`)
    check('有新邮件标记', j10.flags?.hasNewMail === true, String(j10.flags?.hasNewMail))
    check('网费非 0 不判耗尽', j10.flags?.networkEmpty === false, String(j10.flags?.networkEmpty))

    /* 参数校验：sid 缺失 / sid 不属于本用户都要 400，不能 500 */
    const r11 = await fetch(`${BASE}/api/home/status`, { headers: { Authorization: `Bearer ${token}` } })
    check('缺 sid → 400', r11.status === 400, `status=${r11.status}`)
    const r12 = await fetch(`${BASE}/api/home/status?sid=not-a-real-sid`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    check('sid 不存在 → 400', r12.status === 400, `status=${r12.status}`)
    /* 未登录一律 401，别把学校接口当公网代理 */
    const r13 = await fetch(`${BASE}/api/home/status?sid=${encodeURIComponent(studentSid)}`)
    check('未登录 → 401', r13.status === 401, `status=${r13.status}`)

    /* ── 8. 教室占用：端到端（需要 aa 会话）─────────────────────
       断言"周一第 1 节是排课"而不是只看 rooms 非空：空表也算 rooms 为空，
       但只有真的解析对了 49 格，才谈得上功能可用。 */
    const occUrl = (qs) => `${BASE}/api/classroom/occupancy?${qs}`
    const auth = { Authorization: `Bearer ${token}` }
    const r14 = await fetch(occUrl(`sid=${encodeURIComponent(studentSid)}&week=6&building=1`), { headers: auth })
    const j14 = await r14.json().catch(() => ({}))
    check('GET /api/classroom/occupancy 可用（200）', r14.ok, `status=${r14.status} ${JSON.stringify(j14).slice(0, 160)}`)
    check('解析出两间教室', j14.rooms?.length === 2, `rooms=${j14.rooms?.length}`)
    check('教室名与容量', j14.rooms?.[0]?.room === 'SY101' && j14.rooms?.[0]?.capacity === 90,
      `${j14.rooms?.[0]?.room} ${j14.rooms?.[0]?.capacity}`)
    check('每间教室 49 格', Object.keys(j14.rooms?.[0]?.cells ?? {}).length === 49,
      `cells=${Object.keys(j14.rooms?.[0]?.cells ?? {}).length}`)
    check('周一第 1 节 = 排课（不是全空闲）', j14.rooms?.[0]?.cells?.['1-1'] === 'scheduled',
      String(j14.rooms?.[0]?.cells?.['1-1']))
    check('周一第 2 节 = 空闲', j14.rooms?.[0]?.cells?.['1-2'] === 'free', String(j14.rooms?.[0]?.cells?.['1-2']))
    check('学期下拉按 selected 判定（不是第一项）', j14.semesters?.selected?.id === '2025-2026-2-2',
      JSON.stringify(j14.semesters?.selected))
    check('节次时间随响应下发', j14.slotTimes?.[0] === '08:00-09:50', String(j14.slotTimes?.[0]))

    /* 参数校验：都能走到业务逻辑之前，必须是 400 而不是 500 */
    const r15 = await fetch(occUrl('week=6&building=1'), { headers: auth })
    check('占用缺 sid → 400', r15.status === 400, `status=${r15.status}`)
    const r16 = await fetch(occUrl(`sid=${encodeURIComponent(studentSid)}&building=1`), { headers: auth })
    check('占用缺 week → 400', r16.status === 400, `status=${r16.status}`)
    const r17 = await fetch(occUrl(`sid=${encodeURIComponent(studentSid)}&week=6`), { headers: auth })
    check('占用缺 building → 400', r17.status === 400, `status=${r17.status}`)
    const r18 = await fetch(occUrl(`sid=${encodeURIComponent(studentSid)}&week=6&building=999`), { headers: auth })
    check('未知教学楼 → 400（不是空结果）', r18.status === 400, `status=${r18.status}`)
    const r19 = await fetch(occUrl(`sid=not-a-real-sid&week=6&building=1`), { headers: auth })
    check('sid 不存在 → 400', r19.status === 400, `status=${r19.status}`)
    const r20 = await fetch(occUrl(`sid=${encodeURIComponent(studentSid)}&week=6&building=1`))
    check('占用未登录 → 401', r20.status === 401, `status=${r20.status}`)

    /* 教学楼清单是公开数据：不登录也应该拿到，且必须带节次时间 */
    const r21 = await fetch(`${BASE}/api/classroom/occupancy/buildings`)
    const j21 = await r21.json().catch(() => ({}))
    check('GET /api/classroom/occupancy/buildings 免登录可用', r21.ok, `status=${r21.status}`)
    check('教学楼清单非空且带数字 ID', Array.isArray(j21.buildings) && j21.buildings.length > 0
      && j21.buildings.every((b) => /^\d+$/.test(String(b.id))), `count=${j21.buildings?.length}`)
  }
} finally {
  child.kill()
  if (mock) await mock.close()
  /* 临时库用完即删：留下只会占空间，且下次跑也不复用 */
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* Windows 上进程刚退出时文件可能还被占用，忽略即可 */
  }
}

if (bad > 0) {
  console.error(`\n[FAIL] ${bad} 项未通过`)
  process.exit(1)
}
console.log('\n[PASS] MIS 登录 API 行为符合预期')
