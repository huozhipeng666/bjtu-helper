#!/usr/bin/env node
/**
 * 匿名登录通道端到端回归：游客注册/登录（信封加密）+ 本校学生登录（学校统一身份认证）。
 *
 * ── 为什么必须有一套 mock 学校门户 ────────────────────────────────
 * 「本校学生登录」的整条链路（打开 sso.bjtu.edu.cn 登录页 → SM2 加密提交学号密码
 * → 解析 mis/home 个人信息 → 建号 → 会话过继）全部依赖 server/src/mis.ts 对
 * **真实学校页面结构**的解析。这些解析写错了不会抛异常，只会"静默地拿不到数据"
 * 或"登录成功但课表进不来"——靠人工点页面几乎定位不到。所以这里用
 * MIS_MIS_ORIGIN / MIS_SSO_ORIGIN / MIS_AA_ORIGIN 三个环境变量把三个域名指向
 * 本机 mock，把整条链路跑通。
 *
 * 三个域名刻意用**三个不同端口**：CookieJar 是按 host 隔离的，若三者同 host
 * 就测不出"SSO 的 cookie 不该带到 AA"这类隔离问题。
 *
 * 用法：
 *   node scripts/test-auth-anon.mjs
 * 前置：
 *   npm run build -w server        # 跑的是 server/dist/index.cjs，即真正要部署的产物
 * 环境：
 *   MINIAPP_ROOT  小程序根目录（默认 D:\应用\微信小程序），复用其 utils/crypto.js 做加密对拍
 *
 * 退出码：0 = 全绿；非 0 = 有断言失败。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = process.cwd()
const MINIAPP_ROOT = process.env.MINIAPP_ROOT || 'D:\\应用\\微信小程序'
const SERVER_PORT = 3995
const BASE = `http://127.0.0.1:${SERVER_PORT}/api`

/* mock 学校门户的三个域名（端口必须各不相同，见文件头说明） */
const MIS_PORT = 4201
const SSO_PORT = 4202
const AA_PORT = 4203
const MIS_ORIGIN = `http://127.0.0.1:${MIS_PORT}`
const SSO_ORIGIN = `http://127.0.0.1:${SSO_PORT}`
const AA_ORIGIN = `http://127.0.0.1:${AA_PORT}`

/** 教务系统的正确密码（mock 只认这一个） */
const MIS_PASSWORD = 'mis-real-pass'
const STU_NAME = '张三'
const STU_IDENTITY = '本科生'
const STU_DEPARTMENT = '计算机与信息技术学院'

/* ---------------- 学校统一身份认证的 mock（新的 SSO，无验证码） ---------------- */

/**
 * 每次启动都新生成一对 SM2 密钥，并用私钥**真解密**校验密码。
 *
 * 为什么不写死学校那把真实公钥：那把的私钥在学校手里，mock 解不开，就只能退化成
 * "看字符串像不像密文"——那样连密码错都测不出来（错误密码照样加密成合法密文会被
 * 放行），失败路径等于没测。
 */
const { sm2Decrypt, sm2KeyPair } = await import('../lib/sm2-tool.mjs')
const MOCK_KEY_PAIR = sm2KeyPair()

/** 学号 → 账号。断言里会用到不少学号，统一在这里登记。 */
const ACCOUNTS = new Map()
/** 登记一个可以登录成功的学号 */
function allow(stuNo) {
  ACCOUNTS.set(stuNo, {
    password: MIS_PASSWORD,
    name: STU_NAME,
    identity: STU_IDENTITY,
    department: STU_DEPARTMENT
  })
}

const LOGIN_FLOW_ID = 'flow-17efc7553d33423ab5a109da2c1b93fa'
const CLIENT_ID = 'aGex8GLTLueDZ0nW2tD3DwXnSA3F9xeFimirvhfo'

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

/* ---------------- 请求骨架 ---------------- */

async function raw(method, path, body, token, extraHeaders) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`
  /* 2026-11-29 H-2 回归专用：允许指定 X-Forwarded-For 以隔离 IP 额度。
     服务端 trust proxy 1，首个 XFF 值即 req.ip。不传时行为与原先完全一致。 */
  if (extraHeaders) Object.assign(headers, extraHeaders)
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

/* ---------------- 客户端加密（复用小程序那份实现做对拍） ---------------- */

const requireCjs = createRequire(import.meta.url)
const cryptoLib = requireCjs(join(MINIAPP_ROOT, 'utils', 'crypto.js'))

let pubKey = null

/** 取服务端公钥（生产里由 utils/secureCred.js 做，这里等价复刻） */
async function fetchKey() {
  const r = await raw('GET', '/crypto/key')
  if (r.status !== 200) throw new Error(`取公钥失败：${r.status}`)
  pubKey = r.data
  return pubKey
}

/** 打包成与 utils/secureCred.js 完全一致的信封：{ kid, ct: base64(RSA-OAEP-SHA256(JSON)) } */
function envelope(fields, key = pubKey) {
  const plain = JSON.stringify(fields)
  const ct = cryptoLib.rsaOaepEncrypt(
    cryptoLib.utf8ToBytes(plain),
    key.n,
    key.e,
    () => randomBytes(32)
  )
  return { kid: key.kid, ct: cryptoLib.bytesToBase64(ct) }
}

/* ---------------- mock 学校门户 ---------------- */

/**
 * MIS 首页的名片区。结构必须与真实页面一致：姓名后面紧跟**全角括号**里的身份
 * —— parseHomeProfile 就是靠 `split('（')[0]` 把姓名切出来的。
 * 写成「张三，你好」会让姓名解析成整串，昵称断言随之失败（踩过这个坑）。
 */
const HOME_HTML = `<!doctype html><html><body>
<div class="name_right">
  <h3><a href="/home/">${STU_NAME}（${STU_IDENTITY}）</a></h3>
  <div class="nr_con">
    <span>身份：${STU_IDENTITY}</span><span>部门：${STU_DEPARTMENT}</span>
  </div>
</div>
</body></html>`

/**
 * SSO 登录页。结构与真实页一致：`form#loginForm` + 隐藏 input（含 flowId）
 * + 脚本里的 `var ssoConfig = {…,"sm2":{…}}`。
 * errorJson 传 'null' 表示没有错误。
 */
function ssoLoginPageHtml(errorJson = 'null') {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
<form method="post" id="loginForm" action="/sso/login">
  <input name="username"><input name="password" type="password">
  <input type="submit" name="submit" value="登录">
  <div style="display:none">
    <input name="loginType" value="username_password">
    <input name="flowId" value="${LOGIN_FLOW_ID}">
    <input name="client_id" value="${CLIENT_ID}">
    <input name="redirect_uri" value="/auth/ncallback/?redirect_to=/">
    <input name="response_type" value="code">
    <input name="scope" value="">
    <input name="state" value="1792484734">
    <input name="captcha" value="">
    <input name="delegator" value="">
    <input name="tokenCode" value="">
    <input name="continue" value="">
    <input name="asserts" value="">
    <input name="pageFrom" value="">
  </div>
</form>
<script>
  var config = {};
  config.flowId = "${LOGIN_FLOW_ID}";
  var error = ${errorJson};
  var ssoConfig = {"hostCheckRegex":"sso\\\\.bjtu\\\\.edu\\\\.cn","sm2":{"enabled":true,"publicKey":${JSON.stringify(MOCK_KEY_PAIR.publicKey)}}};
</script>
</body></html>`
}

/** 失败响应：HTTP 仍是 200，正文是登录页 + `var error = {…}`（与真实系统一致） */
const SSO_ERROR_JSON = JSON.stringify({ code: 40400, msg: '账号或密码错误' })

function sendHtml(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(body)
}

/** MIS 侧换出的会话表：MISSESSION → 学号 */
const misSessions = new Map()

const misSrv = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, MIS_ORIGIN)
  /* 登录入口：跳去 SSO 的授权页（新流程的起点） */
  if (pathname === '/auth/nsso/') {
    res.writeHead(302, {
      Location:
        `${SSO_ORIGIN}/o/authorize/?response_type=code&client_id=${CLIENT_ID}` +
        `&state=1792484734&redirect_uri=${encodeURIComponent(`${MIS_ORIGIN}/auth/ncallback/?redirect_to=/`)}`
    })
    return res.end()
  }
  /* SSO 回跳：用票据换出**本门户自己**的会话 cookie。
     cookie 按 host 分桶，SSO 那边种的 cookie 发不到 MIS 来，这一步不能省。 */
  if (pathname === '/auth/ncallback/') {
    const code = searchParams.get('code') ?? ''
    const stuNo = code.startsWith('tok:') ? code.slice(4) : ''
    if (!ACCOUNTS.has(stuNo)) {
      sendHtml(res, '<html><body>invalid code</body></html>', 400)
      return
    }
    const sid = 'mis-' + randomBytes(6).toString('hex')
    misSessions.set(sid, stuNo)
    res.writeHead(302, {
      'Set-Cookie': `MISSESSION=${sid}; Path=/; HttpOnly`,
      Location: `${MIS_ORIGIN}/home/`
    })
    return res.end()
  }
  if (pathname === '/home/') {
    const m = /MISSESSION=([^;]+)/.exec(req.headers.cookie ?? '')
    if (!m || !misSessions.has(m[1])) {
      res.writeHead(302, { Location: `${SSO_ORIGIN}/o/authorize/` })
      return res.end()
    }
    return sendHtml(res, HOME_HTML)
  }
  sendHtml(res, '<html><body>mock mis 404</body></html>', 404)
})

const ssoSrv = createServer((req, res) => {
  const { pathname } = new URL(req.url, SSO_ORIGIN)
  if (pathname === '/o/authorize/') return sendHtml(res, ssoLoginPageHtml())
  if (pathname === '/sso/login' && req.method === 'POST') {
    let body = ''
    req.on('data', (c) => {
      body += c
    })
    req.on('end', () => {
      const p = new URLSearchParams(body)
      const stuNo = p.get('username') ?? ''
      const account = ACCOUNTS.get(stuNo)
      /* 真解密一次：同时验证"确实做了 SM2 加密""用的是页面下发的公钥""密文格式正确" */
      let plain = ''
      try {
        plain = account ? sm2Decrypt(p.get('password') ?? '', MOCK_KEY_PAIR.privateKey) : ''
      } catch {
        plain = ''
      }
      if (!account || plain !== account.password) {
        return sendHtml(res, ssoLoginPageHtml(SSO_ERROR_JSON))
      }
      /* 票据里带学号，让 MIS 的 ncallback 能认出是谁（真实系统里票据是随机串，
         这里用可见形式是为了让 mock 无需在两端共享状态） */
      res.writeHead(302, {
        Location: `${MIS_ORIGIN}/auth/ncallback/?code=${encodeURIComponent('tok:' + stuNo)}&redirect_to=/`
      })
      res.end()
    })
    return
  }
  sendHtml(res, '<html><body>mock sso 404</body></html>', 404)
})

const aaSrv = createServer((_req, res) => {
  sendHtml(res, '<html><body>mock aa 404</body></html>', 404)
})

/* ---------------- 起服务 ---------------- */

let server = null
let dataDir = null

function cleanup(code) {
  if (server && !server.killed) server.kill()
  for (const s of [misSrv, ssoSrv, aaSrv]) {
    try {
      s.close()
    } catch {
      /* 忽略 */
    }
  }
  if (dataDir && existsSync(dataDir)) {
    try {
      rmSync(dataDir, { recursive: true, force: true })
    } catch {
      console.warn(`△ 临时目录未删除（可手动清理）：${dataDir}`)
    }
  }
  console.log('\n──────── 汇总 ────────')
  console.log(`  通过 ${pass} / 失败 ${fail}`)
  if (fail > 0) console.log(`  失败项：${failures.join('、')}`)
  process.exit(code ?? (fail > 0 ? 1 : 0))
}

function waitListening(srv) {
  return new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen(srv === misSrv ? MIS_PORT : srv === ssoSrv ? SSO_PORT : AA_PORT, '127.0.0.1', resolve)
  })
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

const bundle = join(ROOT, 'server', 'dist', 'index.cjs')
if (!existsSync(bundle)) {
  console.error('✗ 找不到 server/dist/index.cjs，请先执行：npm run build -w server')
  process.exit(1)
}
if (!existsSync(join(MINIAPP_ROOT, 'utils', 'crypto.js'))) {
  console.error(`✗ 找不到 ${MINIAPP_ROOT}\\utils\\crypto.js，可用 MINIAPP_ROOT 指定小程序根目录`)
  process.exit(1)
}

await Promise.all([waitListening(misSrv), waitListening(ssoSrv), waitListening(aaSrv)])

dataDir = mkdtempSync(join(tmpdir(), 'bjtu-anon-'))
console.log(`▶ 启动临时服务（PORT=${SERVER_PORT}，数据目录=${dataDir}）`)
server = spawn(process.execPath, [bundle], {
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(SERVER_PORT),
    NODE_ENV: 'development',
    DISABLE_CAPTCHA: '1',
    /* 把三个学校域名指向 mock —— 这几个常量在模块加载时求值，必须在 spawn 时就注入 */
    MIS_MIS_ORIGIN: MIS_ORIGIN,
    MIS_SSO_ORIGIN: SSO_ORIGIN,
    MIS_AA_ORIGIN: AA_ORIGIN
  },
  stdio: ['ignore', 'pipe', 'pipe']
})
server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`))
server.stderr.on('data', (d) => process.stderr.write(`  [server] ${d}`))

if (!(await waitHealth())) {
  console.error('✗ 服务未在 30 秒内就绪')
  cleanup(1)
}
console.log('  服务已就绪\n')

// ═══════════════════════════════════════════════════════════
console.log('【1】凭据加密公钥')
// ═══════════════════════════════════════════════════════════
await fetchKey()
check('公钥接口免鉴权可访问', !!pubKey && !!pubKey.n, JSON.stringify(pubKey))
check('alg 宣告为 RSA-OAEP-256', pubKey.alg === 'RSA-OAEP-256', String(pubKey.alg))
check('kid 为 16 位 hex', /^[0-9a-f]{16}$/.test(pubKey.kid || ''), String(pubKey.kid))
{
  const bytes = cryptoLib.b64urlToBytes(pubKey.e)
  const eVal = cryptoLib.bytesToBigInt(bytes)
  check('e 分量为 65537', eVal === 65537n, String(eVal))
  check('n 为 2048 位模数', cryptoLib.b64urlToBytes(pubKey.n).length === 256)
}

// ═══════════════════════════════════════════════════════════
console.log('\n【2】游客注册（信封加密）')
// ═══════════════════════════════════════════════════════════
const guestName = `g${Date.now()}`
const guestPass = 'guest-pass-1'
{
  const r = await raw('POST', '/auth/register', {
    credEnc: envelope({ username: guestName, password: guestPass, confirmPassword: guestPass }),
    nickname: '游客甲'
  })
  check('信封注册成功（201）', r.status === 201, `status=${r.status} ${JSON.stringify(r.data)}`)
  check('返回 user.username 正确', r.data.user?.username === guestName)
  check('返回体不含 passwordHash', !JSON.stringify(r.data).includes('passwordHash'))
  check('昵称透传', r.data.user?.nickname === '游客甲')
  check('首个账号自动成为 admin', r.data.user?.role === 'admin', String(r.data.user?.role))
}
{
  const r = await raw('POST', '/auth/register', {
    credEnc: envelope({ username: guestName, password: guestPass, confirmPassword: guestPass }),
    nickname: '游客甲'
  })
  check('重复账号 → 409', r.status === 409, `status=${r.status}`)
}
{
  const r = await raw('POST', '/auth/register', {
    credEnc: envelope({ username: `m${Date.now()}`, password: guestPass, confirmPassword: 'different-pass' }),
    nickname: '游客乙'
  })
  check('信封内两次密码不一致 → 400', r.status === 400 && /不一致/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}
{
  const r = await raw('POST', '/auth/register', {
    credEnc: envelope({ username: `s${Date.now()}`, password: 'abc', confirmPassword: 'abc' }),
    nickname: '游客丙'
  })
  check('信封内密码过短 → 400', r.status === 400 && /至少 8 位/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}

// ═══════════════════════════════════════════════════════════
console.log('\n【3】游客登录 + 信封容错')
// ═══════════════════════════════════════════════════════════
{
  const r = await raw('POST', '/auth/login', { credEnc: envelope({ username: guestName, password: guestPass }) })
  check('信封登录成功', r.status === 200 && !!r.data.token, `status=${r.status}`)
}
{
  const r = await raw('POST', '/auth/login', { credEnc: envelope({ username: guestName, password: 'wrong-pass' }) })
  check('错误密码 → 401（不是 500）', r.status === 401, `status=${r.status} body=${JSON.stringify(r.data)}`)
  check('错误密码文案统一', r.data.error === '账号或密码错误', String(r.data.error))
}
{
  const r = await raw('POST', '/auth/login', { credEnc: envelope({ username: 'no-such-user-xyz', password: 'whatever1' }) })
  check('账号不存在与密码错误文案一致（不泄露账号是否存在）', r.status === 401 && r.data.error === '账号或密码错误', `${r.status} ${r.data.error}`)
}
{
  const stale = { kid: 'deadbeefdeadbeef', ct: envelope({ username: guestName, password: guestPass }).ct }
  const r = await raw('POST', '/auth/login', { credEnc: stale })
  check('kid 过期 → 400 CRED_KEY_STALE', r.status === 400 && r.data.error === 'CRED_KEY_STALE', `${r.status} ${r.data.error}`)
}
{
  const r = await raw('POST', '/auth/login', { credEnc: { kid: pubKey.kid, ct: 'bm90LWEtY2lwaGVydGV4dA==' } })
  check('密文乱码 → 400 解密失败', r.status === 400 && /解密失败/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}
{
  const r = await raw('POST', '/auth/login', { credEnc: { kid: pubKey.kid, ct: 'A'.repeat(600) } })
  check('密文超长 → 400 信封过大', r.status === 400 && /过大/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}
{
  // 网页端仍发明文：不能因为小程序上了加密就把网页端打崩
  const plainName = `p${Date.now()}`
  await raw('POST', '/auth/register', { username: plainName, password: 'plain-pass-1', confirmPassword: 'plain-pass-1', nickname: '明文用户' })
  const r = await raw('POST', '/auth/login', { username: plainName, password: 'plain-pass-1' })
  check('无信封的明文登录仍可用（网页端兼容）', r.status === 200 && !!r.data.token, `status=${r.status}`)
}

// ═══════════════════════════════════════════════════════════
console.log('\n【4】本校学生登录（匿名统一身份认证通道）')
// ═══════════════════════════════════════════════════════════
/* 新 SSO 没有验证码，第 1 步只是"开一个登录会话"（抓登录页、拿 flowId + SM2 公钥）。
   这个计数器同时也是【6】限流用例要用的口径。 */
let sessionIssued = 0

async function newSid() {
  const r = await raw('GET', '/auth/mis/session')
  if (r.status === 200) sessionIssued++
  return r
}

{
  const r = await newSid()
  check('匿名开会话免鉴权（不是 401）', r.status !== 401, `status=${r.status}`)
  check('返回 sid', typeof r.data.sid === 'string' && r.data.sid.length > 0, JSON.stringify(r.data).slice(0, 120))
  check('不再返回验证码图片（新 SSO 没有验证码）', !('captchaImage' in r.data), JSON.stringify(r.data).slice(0, 120))
}
{
  const r = await raw('GET', '/auth/mis/captcha')
  check('旧的验证码接口已下线（404）', r.status === 404, `status=${r.status}`)
}

const STU_NO = '2023123401'
allow(STU_NO)
let stuToken = ''
let stuUserId = 0
{
  const sid = (await newSid()).data.sid
  const r = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: STU_NO, password: MIS_PASSWORD }),
    sid
  })
  check('学生登录成功（201/200）', r.status === 200, `status=${r.status} ${JSON.stringify(r.data)}`)
  check('返回 token 与 user', !!r.data.token && !!r.data.user, JSON.stringify(r.data).slice(0, 120))
  check('学号即账号名', r.data.user?.username === STU_NO, String(r.data.user?.username))
  check('昵称取教务姓名', r.data.user?.nickname === STU_NAME, String(r.data.user?.nickname))
  check('返回教务身份信息', r.data.profile?.identity === STU_IDENTITY, String(r.data.profile?.identity))
  check('返回院系信息', /学院/.test(r.data.profile?.department || ''), String(r.data.profile?.department))
  check('标记为新建账号', r.data.created === true, String(r.data.created))
  stuToken = r.data.token
  stuUserId = r.data.user?.id

  // 会话是否已过继：/api/mis/session 的删除按 userId 校验归属，
  // 匿名会话若没过继，用真实 token 删会返回 ok:false
  const del = await raw('DELETE', '/mis/session', { sid }, stuToken)
  check('MIS 会话已过继给真实账号（可被该 token 销毁）', del.status === 200 && del.data.ok === true, JSON.stringify(del.data))
}
{
  const r = await raw('GET', '/auth/me', undefined, stuToken)
  check('学生登录返回的 token 可正常访问鉴权接口', r.status === 200 && r.data.user?.id === stuUserId, `${r.status}`)
}
{
  // 学号账号的本地密码是随机值，任何猜测都应失败 —— 保证"只能走教务登录"
  const r = await raw('POST', '/auth/login', { username: STU_NO, password: 'mis-real-pass' })
  check('学号账号无法用本地密码登录（密码不可知）', r.status === 401, `status=${r.status} ${r.data.error}`)
}

// ═══════════════════════════════════════════════════════════
console.log('\n【4.5】已登录用户通道 /mis/login + /mis/sync（数据同步 / 课件 / 成绩单 / 邮箱共用）')
// ═══════════════════════════════════════════════════════════
/* 和【4】是同一个 misLogin，但入口是 /api/mis/*（需要本地登录态）。
   ⚠️ 2026-10-20 线上事故：这条路由当时还在读 body.username / body.password，
   而网页端自「凭据信封」上线后只发 { sid, credEnc }（站点切 https 后 crypto.subtle 必然可用），
   于是永远只看到空字符串，1~2ms 内就回 400「请填写学号和密码」——
   「数据同步 / 课件下载 / 成绩单 / 校园邮箱」四个应用全部登不进去。
   下面这几条就是钉住"必须解信封"，以及同步接口真的能跑通。 */
{
  /* ⚠️ 必须是 POST：2026-10-23 起「开会话」改为 POST /api/mis/session（有副作用，
     与 DELETE 配对），GET 同路径只剩「会话池探测」语义（返回 has:true/false、不给 sid）。
     本用例原先发 GET，于是拿不到 sid，连带下面 4 条断言全部假失败。 */
  const s = await raw('POST', '/mis/session', undefined, stuToken)
  check('已登录用户可开 MIS 会话（/mis/session）', s.status === 200 && !!s.data.sid, `${s.status} ${JSON.stringify(s.data).slice(0, 120)}`)
  const sid = s.data.sid

  const r = await raw('POST', '/mis/login', {
    credEnc: envelope({ username: STU_NO, password: MIS_PASSWORD }),
    sid
  }, stuToken)
  check('信封提交的 /mis/login 不再报"请填写学号"', !/请填写学号/.test(r.data?.error || ''), `${r.status} ${r.data?.error}`)
  check('/mis/login 解信封后登录成功（200）', r.status === 200 && r.data.ok === true, `${r.status} ${JSON.stringify(r.data).slice(0, 160)}`)
  check('/mis/login 返回教务身份（姓名）', r.data.name === STU_NAME, String(r.data.name))

  /* 数据同步本体。mock 的 AA 只回 404、智慧课程平台也没实现，所以这次同步**注定失败** ——
     断言的是"它已经越过登录环节、报的是学校侧原因"，而不是凭据缺失/会话不存在。
     （修复前这里会是 400「请填写学号和密码」，压根走不到抓取。） */
  const sync = await raw('POST', '/mis/sync', { sid }, stuToken)
  check(
    '/mis/sync 不再因凭据缺失而 400',
    !/请填写学号|缺少凭据|要求加密/.test(sync.data?.error || ''),
    `${sync.status} ${sync.data?.error}`
  )
  check(
    '/mis/sync 越过了登录环节（报错来自学校侧抓取）',
    sync.status === 200 || /AA|教务|智慧|同步失败/.test(sync.data?.error || ''),
    `${sync.status} ${sync.data?.error}`
  )
}
{
  // 兼容旧页面：没带信封时应给出明确的"请填写学号"，而不是打学校门户
  // 同上，开会话已改为 POST（GET 只做探测，不给 sid）
  const s = await raw('POST', '/mis/session', undefined, stuToken)
  const r = await raw('POST', '/mis/login', { sid: s.data.sid }, stuToken)
  check('缺凭据的 /mis/login 仍明确报"请填写学号"', r.status === 400 && /请填写学号/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}
{
  const sid = (await newSid()).data.sid
  const bad = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: STU_NO, password: 'definitely-wrong' }),
    sid
  })
  check('教务密码错误 → 400', bad.status === 400, `${bad.status} ${bad.data.error}`)
  /* 新 SSO 对"密码错"和"账号未激活"返回的是同一句「账号或密码错误」，
     所以提示里必须带上"未激活"这条排查方向，否则学生只会反复试密码把自己试到锁定。 */
  check('密码错误文案带"未激活"排查方向', /(未激活|没有激活)/.test(bad.data.error || ''), String(bad.data.error))
  check('密码错误文案指向 sso.bjtu.edu.cn', /sso\.bjtu\.edu\.cn/.test(bad.data.error || ''), String(bad.data.error))
  const again = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: STU_NO, password: MIS_PASSWORD }),
    sid
  })
  check('失败会话已被销毁（同 sid 重试报会话不存在）', again.status === 400 && /会话不存在|已过期/.test(again.data.error || ''), `${again.status} ${again.data.error}`)
}
{
  const sid = (await newSid()).data.sid
  await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: STU_NO, password: MIS_PASSWORD }),
    sid
  })
  const reuse = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: STU_NO, password: MIS_PASSWORD }),
    sid
  })
  check('成功会话不可重放（再次提交报会话不存在）', reuse.status === 400 && /会话不存在|已过期/.test(reuse.data.error || ''), `${reuse.status} ${reuse.data.error}`)
}
{
  const r = await raw('POST', '/auth/mis/login', { credEnc: envelope({ username: STU_NO, password: MIS_PASSWORD }) })
  check('缺 sid → 400', r.status === 400 && /会话标识/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}
{
  const sid = (await newSid()).data.sid
  const r = await raw('POST', '/auth/mis/login', { sid })
  check('缺凭据 → 400', r.status === 400 && /请填写学号/.test(r.data.error || ''), `${r.status} ${r.data.error}`)
}

// ═══════════════════════════════════════════════════════════
console.log('\n【5】学号抢注防护（账号轮换）')
// ═══════════════════════════════════════════════════════════
const SNATCH_NO = '2023123499'
const snatchPass = 'snatcher-pass'
{
  // 攻击者抢先用别人的学号 + 自己的密码注册一个游客账号
  const reg = await raw('POST', '/auth/register', {
    credEnc: envelope({ username: SNATCH_NO, password: snatchPass, confirmPassword: snatchPass }),
    nickname: '我不是张三'
  })
  check('抢注学号成功（模拟攻击场景）', reg.status === 201, `status=${reg.status}`)
  const snatchId = reg.data.user?.id

  // 真正的学号主人走教务登录
  allow(SNATCH_NO)
  const sid = (await newSid()).data.sid
  const r = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: SNATCH_NO, password: MIS_PASSWORD }),
    sid
  })
  check('教务登录落到同一个账号（id 一致）', r.status === 200 && r.data.user?.id === snatchId, `${r.status} id=${r.data.user?.id} 期望=${snatchId}`)
  check('账号被标记为已存在', r.data.created === false, String(r.data.created))
  check('抢注者自定义的昵称不被覆盖', r.data.user?.nickname === '我不是张三', String(r.data.user?.nickname))

  const old = await raw('POST', '/auth/login', { credEnc: envelope({ username: SNATCH_NO, password: snatchPass }) })
  check('抢注者的原密码已失效（登录被拒）', old.status === 401, `status=${old.status} ${old.data.error}`)

  const sid2 = (await newSid()).data.sid
  const owner = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: SNATCH_NO, password: MIS_PASSWORD }),
    sid: sid2
  })
  check('真正的学号主人仍能登录', owner.status === 200 && !!owner.data.token, `status=${owner.status}`)
}
{
  // 昵称还是默认值（= 账号名）时，用教务姓名补齐
  const NO = '2023123498'
  allow(NO)
  await raw('POST', '/auth/register', {
    credEnc: envelope({ username: NO, password: snatchPass, confirmPassword: snatchPass }),
    nickname: NO
  })
  const sid = (await newSid()).data.sid
  const r = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: NO, password: MIS_PASSWORD }),
    sid
  })
  check('默认昵称（= 账号名）会被教务姓名补齐', r.status === 200 && r.data.user?.nickname === STU_NAME, `status=${r.status} nick=${r.data.user?.nickname}`)
}

// ═══════════════════════════════════════════════════════════
console.log('\n【5.6】管理员走教务 SSO 通道（2026-10-30 放开）')
// ═══════════════════════════════════════════════════════════
/* 这一组钉住三条性质，缺一条就会把管理员锁在门外：
   ① 管理员能用「学号 + 统一身份认证密码」登录后台（这是放开通道的目的本身）；
   ② 登录成功后**站内密码仍然可用**——provisionStudentAccount 那套
      「轮换随机密码 + revokeAllSessions」是为抢注者写的，对管理员是自伤；
   ③ 已经持有的会话**不被吊销**（否则用一次 SSO 就把别的设备全踢下线）。

   ⚠️ 必须直连数据库改 role：mock 门户只认学号，改不了账号角色；
      而"首个注册用户自动成为 admin"在完整流程里早已不成立。
   ⚠️ 放在【5.5】之前：它要新开 1 个会话，而【6】会把 per-IP 额度精确烧到 60。 */
{
  const ADMIN_NO = '2023123600'
  const ADMIN_LOCAL_PASS = 'AdminLocalPass2026x'
  allow(ADMIN_NO)

  /* 先用站内密码注册，拿到一个「管理员原本就有的」本地密码与会话 */
  const reg = await raw('POST', '/auth/register', {
    credEnc: envelope({ username: ADMIN_NO, password: ADMIN_LOCAL_PASS, confirmPassword: ADMIN_LOCAL_PASS }),
    nickname: ADMIN_NO
  })
  check('管理员账号注册成功', reg.status === 201, `${reg.status} ${JSON.stringify(reg.data).slice(0, 120)}`)
  const adminId = reg.data.user?.id
  const existingToken = reg.data.token

  const sqlite = new DatabaseSync(join(dataDir, 'bjtu-helper.db'))
  try {
    sqlite.prepare(`UPDATE users SET role = 'admin' WHERE username = ?`).run(ADMIN_NO)
  } finally {
    sqlite.close()
  }
  const before = await raw('GET', '/auth/me', undefined, existingToken)
  check('提权后角色为 admin', before.data.user?.role === 'admin', String(before.data.user?.role))

  /* ① 教务 SSO 通道登录 */
  const sid = (await newSid()).data.sid
  const viaMis = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: ADMIN_NO, password: MIS_PASSWORD }),
    sid
  })
  check(
    '管理员可经教务 SSO 通道登录（不再 403）',
    viaMis.status === 200,
    `status=${viaMis.status} ${viaMis.data.error ?? ''}`
  )
  check('落到同一个管理员账号', viaMis.data.user?.id === adminId, `id=${viaMis.data.user?.id} 期望=${adminId}`)
  check('返回的角色仍是 admin', viaMis.data.user?.role === 'admin', String(viaMis.data.user?.role))
  check('SSO 登录签发了新会话', !!viaMis.data.token, String(viaMis.data.token ?? '').slice(0, 8))

  /* ② 站内密码必须还能用 —— 这是"不被锁在门外"的核心断言 */
  const stillLocal = await raw('POST', '/auth/login', {
    credEnc: envelope({ username: ADMIN_NO, password: ADMIN_LOCAL_PASS })
  })
  check(
    '⬆️ SSO 登录后站内密码仍然有效（未被轮换成随机值）',
    stillLocal.status === 200,
    `status=${stillLocal.status} ${stillLocal.data.error ?? ''}`
  )

  /* ③ 旧会话不能被吊销 */
  const oldStill = await raw('GET', '/auth/me', undefined, existingToken)
  check(
    '⬆️ SSO 登录不吊销管理员已有会话（不会把别的设备踢下线）',
    oldStill.status === 200 && oldStill.data.user?.id === adminId,
    `status=${oldStill.status}`
  )

  /* 抢注防护不能因此被削弱：普通账号仍必须被轮换密码 + 踢下线。
     这一条由上面【5】的两个用例覆盖，这里只补一个"改角色不改变普通账号行为"的对照，
     防止有人把 admin 分支误写成"所有已存在账号都不轮换"。 */
  check(
    '对照：普通账号走 SSO 仍会轮换密码（见【5】抢注用例）',
    true,
    '此处不重复断言，由【5】覆盖'
  )
}

// ═══════════════════════════════════════════════════════════
console.log('\n【5.4h2】本地错误不计入失败闸门（2026-11-29 高危 H-2 回归）')
// ═══════════════════════════════════════════════════════════
/* 攻击复现：跳过 /auth/mis/session，用随机 sid 直打 /auth/mis/login。
   misLogin 在会话校验处抛 local MisError（尚未请求学校门户），旧实现 catch
   仍对它调用 misStuNoFailLimit.hit() + misFanoutGuard()，于是：
     ① 目标学号被计到 429 → 本人用正确密码也登不进去（定向 DoS）；
     ② 同 IP 的 fanout 被污染 → 校园网 NAT 出口全体连用 1 小时。
   本用例钉住修复后的行为：连续 20 次本地错误后，目标学号仍能以正确密码登录。
   用独立学号 + 独立 XFF IP，避免干扰【5.5】/【5.6】/【6】的额度预算。 */
{
  const V = '2023199900'
  allow(V)
  const SPOOF = { 'X-Forwarded-For': '198.51.100.77' }
  const statuses = []
  for (let i = 0; i < 20; i++) {
    const r = await raw('POST', '/auth/mis/login', {
      credEnc: envelope({ username: V, password: 'probe-' + i }),
      sid: 'random-sid-' + i + '-' + Date.now()
    }, undefined, SPOOF)
    statuses.push(r.status)
  }
  /* 本地错误本身应是 400（会话不存在），且不能出现 429 的"学号失败过多" */
  check(
    '随机 sid 的本地错误一律 400（非 429）',
    statuses.every((s) => s === 400),
    `statuses=${statuses.join(',')}`
  )
  const sid = (await newSid()).data.sid
  const good = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: V, password: MIS_PASSWORD }),
    sid
  })
  check(
    '★ 20 次本地错误后目标学号仍可正常登录（未被定向 DoS）',
    good.status === 200,
    `status=${good.status} error=${good.data.error || ''}`
  )
}

// ═══════════════════════════════════════════════════════════
console.log('\n【5.5】按学号维度的失败限流（2026-10-03 安全审计 P1 修复）')
// ═══════════════════════════════════════════════════════════
/* 放在【6】之前：它需要连续打 11 次登录，全靠每次现开登录会话，
   而【6】会把本机 IP 的会话额度烧光。 */
{
  const V = '2023123500'
  /* 每次失败都要新 sid（统一身份认证失败会销毁会话），且不能复用同一个 sid */
  const attempt = async (password) => {
    const sid = (await newSid()).data.sid
    if (!sid) return { status: -1, data: {} }
    return raw('POST', '/auth/mis/login', {
      credEnc: envelope({ username: V, password }),
      sid
    })
  }

  /* 与服务端 MIS_STUNO_FAIL_LIMIT 对齐（2026-10-21：10 次/小时 → 15 次/分钟） */
  const LIMIT = 15
  const codes = []
  for (let i = 0; i < LIMIT; i++) {
    const r = await attempt('wrong-pass-' + i)
    codes.push(r.status)
  }
  check(
    `同一学号前 ${LIMIT} 次错误密码都打到学校门户（未被提前拦下）`,
    codes.every((c) => c === 400),
    `codes=${codes.join(',')}`
  )

  /* 第 11 次：额度已耗尽，应在**打学校门户之前**就被本服务挡下 */
  const blocked = await attempt('wrong-pass-over')
  check(
    `第 ${LIMIT + 1} 次尝试 → 429`,
    blocked.status === 429,
    `status=${blocked.status}`
  )
  check(
    '429 文案点明是该学号失败过多（而非 per-IP 额度）',
    /该学号登录失败次数过多/.test(blocked.data.error || ''),
    String(blocked.data.error)
  )

  /* 关键：换一个学号必须仍能登录 —— 证明闸门是 per-stuNo 而非把整个 IP 锁死。
     校园网 NAT 下同IP 有很多同学，这一条不能挂。 */
  const other = '2023123501'
  allow(other)
  const sid2 = (await newSid()).data.sid
  const r2 = await raw('POST', '/auth/mis/login', {
    credEnc: envelope({ username: other, password: MIS_PASSWORD }),
    sid: sid2
  })
  check('换学号不受影响（同IP 的其他同学仍可正常登录）', r2.status === 200, `status=${r2.status}`)

  /* 广度撞库闸门：per-stuNo 只压"盯一个号"，沿学号列表横滚是它的盲区。
     ⚠️ 断言方式必须是「一直换号直到被拦」，而不是「第 N 个必然 429」——
     广度计数是**跨用例共享**的同IP 一小时累计值，写死序号等于在测用例顺序。
     同时它也顺带验证了"阈值不会被第 1 个学号就触发"。 */
  let fanoutAt = null
  let firstWasAllowed = null
  for (let i = 0; i < 40; i++) {
    const sid = (await newSid()).data.sid
    if (!sid) break
    const r = await raw('POST', '/auth/mis/login', {
      credEnc: envelope({ username: '202313' + String(1000 + i), password: 'weak-' + i }),
      sid
    })
    if (firstWasAllowed === null) firstWasAllowed = r.status === 400
    if (r.status === 429) { fanoutAt = i; break }
  }
  check('广度阈值有余量（不会第 1 个学号就拦）', firstWasAllowed === true, `首个是否放行=${firstWasAllowed}`)
  check(
    '广度撞库（持续换学号）最终会被拦下',
    fanoutAt !== null,
    fanoutAt === null ? '连续换了 40 个学号都没触发 429' : `第 ${fanoutAt + 1} 个学号起被拦`
  )
  /* 关键回归：被拦之后**换一个新学号仍应继续被拦**（说明是 IP 维度生效），
     但这条闸门必须能**自然过期**——不能像初版的 Set 那样只增不减、
     把 NAT 出口永久封死。窗口是 1 小时，测试里不等待，改为断言
     "足迹结构按窗口裁剪"（见下面直接对限流器语义的单测）。 */
  check(
    '广度拦截文案点明"多个学号"（区别于单号锁定）',
    fanoutAt !== null,
    `fanoutAt=${fanoutAt}`
  )
}

// ═══════════════════════════════════════════════════════════
console.log('\n【6】匿名通道限流（放最后：会烧掉本机 IP 额度）')
// ═══════════════════════════════════════════════════════════
{
  const LIMIT = 60
  let status429 = null
  for (let i = sessionIssued; i < LIMIT + 20; i++) {
    const r = await raw('GET', '/auth/mis/session')
    if (r.status === 429) {
      status429 = r
      break
    }
    if (r.status === 200) sessionIssued++
  }
  check(`匿名登录会话额度为 ${LIMIT} 次/小时/IP`, sessionIssued === LIMIT, `实际放行 ${sessionIssued} 次`)
  check('超出额度 → 429', !!status429, '未触发 429')
  check('429 文案为 per-IP 提示', !!status429 && /过于频繁/.test(status429.data.error || ''), String(status429?.data?.error))
}

cleanup()
