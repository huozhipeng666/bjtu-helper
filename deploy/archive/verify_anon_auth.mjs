#!/usr/bin/env node
/**
 * 线上验证：匿名登录通道 + 凭据信封加密。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────
 * `deploy_mis.py` 的收尾校验只断言"受保护路由未带 token 返回 401"，它**看不出
 * 匿名通道是否真的可用** —— 而「本校学生登录」的接口恰恰是**故意不要 401 的**，
 * 正好落在那套断言的盲区里。曾经因此漏过一次：接口代码没部署，线上 404，
 * 用户看到的现象只是"验证码无法显示"，排查成本很高。
 *
 * 这个脚本专门盯住这条通道，且**不在线上产生任何数据**：
 *   · 用不存在的用户名 + 正确加密的信封去登录。服务端解不开信封会返回
 *     400「凭据解密失败」，解得开会走到查库那一步返回 401「账号或密码错误」。
 *     于是 401/400 的差别就成了"加密链路在线上是否真的通了"的判据 ——
 *     不用真的注册一个账号，也就不会在生产库里留下垃圾用户。
 *
 * 用法：
 *   node deploy/verify_anon_auth.mjs                        # 默认打线上
 *   node deploy/verify_anon_auth.mjs http://127.0.0.1:3001  # 打本地
 *   MINIAPP_ROOT=D:\微信小程序 node deploy/verify_anon_auth.mjs
 *
 * 退出码：0 = 全绿；非 0 = 有断言失败。
 */
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/* 默认指向正式域名。注意：安全组放行 443 之前，https 从公网连不上，
   此时要验线上请显式传 http://bjtuhelper.bond 或 http://39.97.225.141。 */
const BASE = (process.argv[2] ?? process.env.BJTU_BASE ?? 'https://bjtuhelper.bond').replace(/\/+$/, '')
const MINIAPP_ROOT = process.env.MINIAPP_ROOT || 'D:\\应用\\微信小程序'

let pass = 0
let fail = 0
const failures = []

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  [OK] ${name}`)
  } else {
    fail++
    failures.push(name)
    console.error(`  [!!] ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(45_000)
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

const cryptoPath = join(MINIAPP_ROOT, 'utils', 'crypto.js')
if (!existsSync(cryptoPath)) {
  console.error(`找不到 ${cryptoPath}，可用 MINIAPP_ROOT 指定小程序根目录`)
  process.exit(1)
}
/* 复用小程序那一份手写实现来做加密 —— 验证的正是"客户端真的能产出服务端收得下的信封"，
   而不是用 Node 原生 crypto 造一个"理论上等价"的信封（那样就测不到客户端的实现了）。 */
const lib = createRequire(import.meta.url)(cryptoPath)

/* 默认用"上面刚取到的公钥"，避免每处调用都手写一遍参数 ——
   漏传时不会静默用错密钥，而是直接抛错（曾经就是漏传导致验证脚本自己报 undefined）。 */
function envelope(fields, k = key) {
  if (!k || !k.n) throw new Error('信封加密前必须先取到公钥（GET /api/crypto/key）')
  const ct = lib.rsaOaepEncrypt(
    lib.utf8ToBytes(JSON.stringify(fields)),
    k.n,
    k.e,
    () => randomBytes(32)
  )
  return { kid: k.kid, ct: lib.bytesToBase64(ct) }
}

console.log(`目标：${BASE}\n`)

/* ---------------- 1. 公钥 ---------------- */
console.log('【1】凭据加密公钥')
let key = null
try {
  const r = await req('GET', '/api/crypto/key')
  key = r.data
  check('GET /api/crypto/key 可匿名访问（200）', r.status === 200, `status=${r.status}`)
  check('返回 kid / alg / n / e', !!(key.kid && key.alg && key.n && key.e), JSON.stringify(key).slice(0, 120))
  check('alg = RSA-OAEP-256', key.alg === 'RSA-OAEP-256', String(key.alg))
  check('模数为 2048 位', lib.b64urlToBytes(key.n || '').length === 256)
  check('e = 65537', lib.bytesToBigInt(lib.b64urlToBytes(key.e || '')) === 65537n)
} catch (err) {
  check('GET /api/crypto/key', false, String(err && err.message))
}

/* ---------------- 2. 信封加密链路（不产生任何线上数据） ---------------- */
console.log('\n【2】凭据信封加密链路')
if (key && key.n) {
  const ghost = `__verify_no_such_user_${Date.now()}`
  try {
    const r = await req('POST', '/api/auth/login', {
      credEnc: envelope({ username: ghost, password: 'not-a-real-password' })
    })
    /* 401 = 信封解开了、走到了查库；400「凭据解密失败」= 链路断了 */
    check(
      '加密信封能被服务端解开（返回 401 而非 400）',
      r.status === 401,
      `status=${r.status} error=${r.data.error}`
    )
    check('错误文案为「账号或密码错误」', r.data.error === '账号或密码错误', String(r.data.error))
  } catch (err) {
    check('POST /api/auth/login（信封）', false, String(err && err.message))
  }

  try {
    const stale = { kid: 'deadbeefdeadbeef', ct: envelope({ username: ghost, password: 'x' }, key).ct }
    const r = await req('POST', '/api/auth/login', { credEnc: stale })
    check('kid 过期返回 CRED_KEY_STALE（客户端据此重取公钥）', r.status === 400 && r.data.error === 'CRED_KEY_STALE', `${r.status} ${r.data.error}`)
  } catch (err) {
    check('kid 过期分支', false, String(err && err.message))
  }
} else {
  check('信封链路（依赖公钥，已跳过）', false, '公钥不可用')
}

/* ---------------- 3. 匿名登录会话（学生登录入口） ---------------- */
console.log('\n【3】匿名登录会话（「本校学生登录」第一步）')
try {
  const r = await req('GET', '/api/auth/mis/session')
  check('GET /api/auth/mis/session 免鉴权（不是 401 / 404）', r.status !== 401 && r.status !== 404, `status=${r.status}`)
  if (r.status === 200) {
    check('返回 sid', typeof r.data.sid === 'string' && r.data.sid.length > 0, JSON.stringify(r.data).slice(0, 80))
    /* 2026-10 学校换用 sso.bjtu.edu.cn 的 SSO 后没有图形验证码，
       接口只应回 sid；再冒出一个 captchaImage 说明旧逻辑没清干净。 */
    check(
      '不再返回验证码图片（新 SSO 没有验证码）',
      !('captchaImage' in r.data),
      JSON.stringify(r.data).slice(0, 80)
    )
  } else {
    /* 200 以外 = 服务端能到、但学校门户那边出了问题（文案会说明是哪种） */
    check('会话接口返回 200', false, `status=${r.status} error=${r.data.error}`)
  }
} catch (err) {
  check('GET /api/auth/mis/session', false, String(err && err.message))
}

try {
  const r = await req('GET', '/api/auth/mis/captcha')
  check('旧的验证码接口已下线（404）', r.status === 404, `status=${r.status}`)
} catch (err) {
  check('GET /api/auth/mis/captcha（应已下线）', false, String(err && err.message))
}

/* ---------------- 4. 回归：原有鉴权路由不能被顺手放开 ---------------- */
console.log('\n【4】回归：受保护路由仍须要鉴权')
try {
  const r = await req('GET', '/api/mis/session')
  check('GET /api/mis/session（鉴权版）仍返回 401', r.status === 401, `status=${r.status}`)
} catch (err) {
  check('GET /api/mis/session（鉴权版）', false, String(err && err.message))
}

console.log('\n──────── 汇总 ────────')
console.log(`  通过 ${pass} / 失败 ${fail}`)
if (fail > 0) console.log(`  失败项：${failures.join('、')}`)
process.exit(fail > 0 ? 1 : 0)
