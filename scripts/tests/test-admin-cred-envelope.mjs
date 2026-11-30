#!/usr/bin/env node
/**
 * 管理员建号 / 重置密码的**凭据信封**回归：node scripts/test-admin-cred-envelope.mjs
 *
 * ── 为什么必须单独钉住这两条 ────────────────────────────────────
 * 全站的凭据入口（登录、注册、教务登录、平台账号）都走 `readCredField`，
 * 唯独 `/admin/users` 与 `/admin/users/:id/reset-password` 直接
 * `String(req.body.password)` 读明文。这不算"能用就行"的小事：
 *
 *  ① 它让 `CRED_REQUIRE_ENCRYPTED=1` 这个开关**名不副实** —— 运维以为全站已关闭
 *     明文凭据，实际还有两条路在收明文。安全开关的价值就在于"开了就真的没有了"，
 *     留下例外等于给未来的自己（和审计）埋一个假阳性。
 *  ② 管理员账号本身是最高价值目标：能在后台改任意用户密码的人，其请求体里
 *     带着别人的新密码。这条链路一旦被中间人看到，等于直接接管任意账号。
 *  ③ 这类缺口**不会报错**：明文能过、信封也能过，接口表现完全正常，
 *     只有专门构造一个"只发明文"的请求才会暴露。
 *
 * 断言策略：把服务起在 `CRED_REQUIRE_ENCRYPTED=1` 下，
 *  - 只发明文 → 必须 400，且**不得真的改掉密码**（副作用检查比状态码更重要：
 *    如果代码先改了密码再校验，状态码仍然是 400，但用户已经被改了）；
 *  - 发信封   → 必须成功，且新密码能登录、旧密码不能登录。
 *
 * 用法：node scripts/test-admin-cred-envelope.mjs
 * 前置：npm run build -w server（跑的是 server/dist/index.cjs，即真正要部署的产物）
 * 退出码：0 = 全绿。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, createPublicKey, publicEncrypt } from 'node:crypto'

const ROOT = process.cwd()
const PORT = 3997
const BASE = `http://127.0.0.1:${PORT}/api`

let pass = 0
let fail = 0
const failures = []

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    failures.push(name)
    console.error(`  ❌ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

/* ---------------- 起服务 ---------------- */

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-admin-cred-'))

const server = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'index.cjs')], {
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(PORT),
    /* 首个注册用户 = 管理员，与 NODE_ENV 无关（见 index.ts:928）。
       用 development 是为了能 DISABLE_CAPTCHA —— 验证码是点阵路径渲染的，
       自动化拿不到答案，而本用例要钉的是「信封强制」，不该被验证码挡住。
       CRED_REQUIRE_ENCRYPTED 与 NODE_ENV 无关，照样生效。 */
    NODE_ENV: 'development',
    DISABLE_CAPTCHA: '1',
    CRED_REQUIRE_ENCRYPTED: '1',
    /* 明确不设 CRED_PRIVATE_KEY_PEM：让服务端自己生成临时 RSA 密钥，
       测的是"默认部署形态"，而不是某个需要额外配置才能成立的路径。 */
    CRED_PRIVATE_KEY_PEM: '',
    HEALTH_DETAIL_TOKEN: 'test-health-token'
  },
  stdio: ['ignore', 'pipe', 'pipe']
})
server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`))
server.stderr.on('data', (d) => process.stderr.write(`  [server] ${d}`))

function cleanup() {
  if (!server.killed) server.kill()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* 忽略 */
  }
}

async function waitHealth(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/health`)
      if (r.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

/* ---------------- 请求骨架 ---------------- */

async function raw(method, path, body, token) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

/* ---------------- 信封 ---------------- */

let pubKey = null

async function fetchKey() {
  const r = await raw('GET', '/crypto/key')
  if (r.status !== 200) throw new Error(`取公钥失败：${r.status}`)
  pubKey = r.data
  return pubKey
}

/** 与服务端 openCredEnvelope 对应的信封：{ kid, ct: base64(RSA-OAEP-SHA256(JSON)) } */
function envelope(fields) {
  /* 服务端只给 n/e（JWK 形态），Node 的 publicEncrypt 不接受裸对象，
     必须先经 createPublicKey 转成 KeyObject。 */
  const key = createPublicKey({
    key: { kty: 'RSA', n: pubKey.n, e: pubKey.e },
    format: 'jwk'
  })
  const ct = publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(JSON.stringify(fields), 'utf8')
  ).toString('base64')
  return { kid: pubKey.kid, ct }
}

/**
 * 带信封的登录（生产态强制信封，明文登不上）。
 *
 * 注意信封里**必须同时含 username**：服务端 login 的 `readCredField(body, secret, 'username')`
 * 同样受 CRED_REQUIRE_ENCRYPTED=1 约束，只给 password 加密照样 400。
 * 明文体里刻意不再带 username/password —— 与 web/src/api.ts:968 的真实调用一致
 * （加密后还留着明文字段，这层就白做了）。
 */
async function login(username, password) {
  const body = { credEnc: envelope({ username, password }) }
  const r = await raw('POST', '/auth/login', body)
  return r
}

/* ---------------- 主流程 ---------------- */

console.log(`\n管理员凭据信封回归 → ${BASE}\n`)

if (!(await waitHealth())) {
  console.error('✗ 服务未在 30 秒内就绪')
  cleanup()
  process.exit(1)
}
await fetchKey()
check('公钥可取且带 kid', !!pubKey?.n && !!pubKey?.kid)

/* 首个注册用户 = 管理员（与 NODE_ENV 无关：countUsers() === 0 即 admin） */
const ADMIN_PWD = 'Adm1n!Passw0rd'
const adminReg = await raw('POST', '/auth/register', {
  /* 昵称与验证码不是机密，走明文；账号和两个密码进信封。
     这里刻意用 development + DISABLE_CAPTCHA：生产态无法跳过验证码，而验证码是
     点阵路径渲染的（catpcha.ts 刻意让答案无法从 SVG 文本里正则读出来），
     自动化测试没有 OCR 就拿不到答案。NODE_ENV 只影响验证码与静态托管，
     不影响"首个注册用户 = 管理员"，也不影响 CRED_REQUIRE_ENCRYPTED ——
     本用例要钉的是信封强制，用 development 才不会把两件事搅在一起。 */
  nickname: '管理员',
  captchaId: 'x',
  captchaCode: 'X',
  credEnc: envelope({ username: 'admin@test.edu', password: ADMIN_PWD, confirmPassword: ADMIN_PWD })
})
check('管理员注册（信封）成功', adminReg.status === 200 || adminReg.status === 201, JSON.stringify(adminReg.data))

const adminLogin = await login('admin@test.edu', ADMIN_PWD)
check('管理员登录（信封）拿到 token', adminLogin.status === 200 && !!adminLogin.data.token, JSON.stringify(adminLogin.data))
const adminToken = adminLogin.data.token

/* ---------- 1. 建号：明文必须被拒 ---------- */
console.log('\n【1】管理员建号：明文密码必须被拒（CRED_REQUIRE_ENCRYPTED=1）')
{
  const plain = await raw(
    'POST',
    '/admin/users',
    { username: 'victim1@test.edu', password: 'V1ct1m!Passw0rd', nickname: '被建号' },
    adminToken
  )
  check('明文建号 → 400', plain.status === 400, `status=${plain.status} ${JSON.stringify(plain.data)}`)
  check('错误文案指明缺加密凭据', /加密凭据|https/i.test(String(plain.data.error ?? '')), String(plain.data.error))

  /* 副作用检查：账号不能被"先建再拒"地留下 */
  const relogin = await login('victim1@test.edu', 'V1ct1m!Passw0rd')
  check('明文被拒后没有真的建出这个账号', relogin.status !== 200, `status=${relogin.status}`)
}

/* ---------- 2. 建号：信封必须成功 ---------- */
console.log('\n【2】管理员建号：走信封必须成功')
{
  const PWD = 'V2ct1m!Passw0rd'
  const ok = await raw(
    'POST',
    '/admin/users',
    {
      nickname: '新建用户',
      credEnc: envelope({ username: 'victim2@test.edu', password: PWD })
    },
    adminToken
  )
  check('信封建号 → 201', ok.status === 201, `status=${ok.status} ${JSON.stringify(ok.data)}`)
  const login2 = await login('victim2@test.edu', PWD)
  check('新账号能登录', login2.status === 200 && !!login2.data.token, JSON.stringify(login2.data))
}

/* ---------- 3. 重置密码：明文必须被拒 ---------- */
console.log('\n【3】管理员重置密码：明文必须被拒，且**不得改动**密码')
{
  const PWD_BEFORE = 'B3fore!Reset'
  const created = await raw(
    'POST',
    '/admin/users',
    {
      nickname: '待重置',
      credEnc: envelope({ username: 'victim3@test.edu', password: PWD_BEFORE })
    },
    adminToken
  )
  check('准备：信封建号成功', created.status === 201, JSON.stringify(created.data))
  const uid = created.data.id

  const plain = await raw(
    'POST',
    `/admin/users/${uid}/reset-password`,
    { password: 'Pl4in!NewPassw0rd' },
    adminToken
  )
  check('明文重置 → 400', plain.status === 400, `status=${plain.status} ${JSON.stringify(plain.data)}`)
  /* 关键：如果实现是"先 setUserPassword 再校验"，状态码一样是 400，
     但用户密码已经被改了 —— 只看状态码会漏掉这个最坏的实现方式。 */
  const oldStillWorks = await login('victim3@test.edu', PWD_BEFORE)
  check('明文被拒后旧密码仍然有效（没有被偷偷改掉）', oldStillWorks.status === 200, `status=${oldStillWorks.status}`)
  const newDoesNotWork = await login('victim3@test.edu', 'Pl4in!NewPassw0rd')
  check('明文里那个新密码没有生效', newDoesNotWork.status !== 200, `status=${newDoesNotWork.status}`)
}

/* ---------- 4. 重置密码：信封必须成功，且踢掉旧会话 ---------- */
console.log('\n【4】管理员重置密码：走信封成功 + 旧会话失效')
{
  const PWD_BEFORE = 'S3ss10n!Old'
  const PWD_AFTER = 'S3ss10n!New'
  const created = await raw(
    'POST',
    '/admin/users',
    {
      nickname: '会话测试',
      credEnc: envelope({ username: 'victim4@test.edu', password: PWD_BEFORE })
    },
    adminToken
  )
  const uid = created.data.id
  const beforeLogin = await login('victim4@test.edu', PWD_BEFORE)
  const victimToken = beforeLogin.data.token
  check('准备：旧会话可用', !!victimToken)
  const meBefore = await raw('GET', '/auth/me', undefined, victimToken)
  check('准备：旧 token 能访问 /auth/me', meBefore.status === 200, `status=${meBefore.status}`)

  const reset = await raw(
    'POST',
    `/admin/users/${uid}/reset-password`,
    { credEnc: envelope({ password: PWD_AFTER }) },
    adminToken
  )
  check('信封重置 → 200', reset.status === 200, `status=${reset.status} ${JSON.stringify(reset.data)}`)

  const newLogin = await login('victim4@test.edu', PWD_AFTER)
  check('新密码能登录', newLogin.status === 200, `status=${newLogin.status}`)
  const oldLogin = await login('victim4@test.edu', PWD_BEFORE)
  check('旧密码登不上', oldLogin.status !== 200, `status=${oldLogin.status}`)

  /* 重置密码的语义 = 把不认识的人踢下线。只换密码不删会话，攻击者手里的 token
     还能继续用 30 天 —— 等于什么都没做。这条以前在 approvePasswordReset 里钉过，
     管理员手动重置是另一条路径，必须单独钉。 */
  const meAfter = await raw('GET', '/auth/me', undefined, victimToken)
  check('旧会话在重置后立即失效', meAfter.status === 401, `status=${meAfter.status}`)
}

/* ---------- 5. 健康检查：详情不该对匿名者开放 ---------- */
console.log('\n【5】健康检查：匿名只看到"活着没"')
{
  const anon = await raw('GET', '/health')
  check('匿名 /health 仍 200 且 ok=true', anon.status === 200 && anon.data.ok === true, JSON.stringify(anon.data))
  check('匿名看不到 sessions/rssMb/uptimeSec/version',
    anon.data.sessions === undefined && anon.data.rssMb === undefined &&
      anon.data.uptimeSec === undefined && anon.data.version === undefined,
    JSON.stringify(anon.data))

  const withToken = await fetch(`${BASE}/health?detail=1`, {
    headers: { 'x-health-token': 'test-health-token' }
  })
  const withTokenBody = await withToken.json().catch(() => ({}))
  check('带运维令牌才给详情', typeof withTokenBody.sessions === 'number' && typeof withTokenBody.rssMb === 'number',
    JSON.stringify(withTokenBody))

  const wrongToken = await fetch(`${BASE}/health?detail=1`, {
    headers: { 'x-health-token': 'nope' }
  })
  const wrongBody = await wrongToken.json().catch(() => ({}))
  check('错令牌拿不到详情', wrongBody.sessions === undefined, JSON.stringify(wrongBody))
}

cleanup()
console.log(`\n──────── 汇总 ────────\n  通过 ${pass} / 失败 ${fail}`)
if (fail) {
  for (const f of failures) console.error(`  ✗ ${f}`)
}
process.exit(fail === 0 ? 0 : 1)
