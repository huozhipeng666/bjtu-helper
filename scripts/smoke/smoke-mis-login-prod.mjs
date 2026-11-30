/**
 * 冒烟：对**线上**站点跑一遍「学号登录」全链路（不涉及任何真实账号）。
 *
 * 用一个**不存在**的学号（999999999），只验证链路本身：
 *   ① `/api/auth/mis/session` 能开匿名会话
 *      —— 这一跳实际是服务端去访问 mis.bjtu.edu.cn → sso.bjtu.edu.cn，
 *         所以它同时验证了"学校换站之后服务端还能连通"。
 *   ② `/api/crypto/key` 能取到信封公钥，且密文能被服务端解开
 *      （否则报的会是信封类错误，而不是账号密码错误）。
 *   ③ 最终报错是「学号或密码不正确」这类**业务错误** —— 说明表单字段、SM2 加密、
 *      302 回跳全部正确，只是学校按业务规则拒绝了假账号。
 *
 * 为什么不测成功路径：那需要真实密码。本脚本刻意不碰任何真实账号。
 *
 * 用法：
 *   node scripts/smoke-mis-login-prod.mjs                  # 打线上
 *   BASE=http://127.0.0.1:3001 node scripts/smoke-mis-login-prod.mjs   # 打本机/服务器本地
 *
 * ⚠️ 每跑一次会消耗 1 次 per-IP 的匿名登录额度（60/小时），别写进循环。
 */
const BASE = process.env.BASE ?? 'https://bjtuhelper.bond'
const { webcrypto } = await import('node:crypto')
const subtle = webcrypto.subtle

const b64urlToBuf = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

const r1 = await fetch(`${BASE}/api/auth/mis/session`, { headers: { 'user-agent': 'probe/1.0' } })
const s1 = await r1.json()
console.log('[1] session:', r1.status, JSON.stringify(s1).slice(0, 120))
if (!s1.sid) process.exit(1)

const rk = await fetch(`${BASE}/api/crypto/key`)
const key = await rk.json()
console.log('[2] key:', rk.status, 'alg=' + key.alg, 'kid=' + String(key.kid).slice(0, 12))

const cryptoKey = await subtle.importKey(
  'jwk',
  { kty: 'RSA', n: key.n, e: key.e, alg: 'RSA-OAEP-256', ext: true },
  { name: 'RSA-OAEP', hash: 'SHA-256' },
  false,
  ['encrypt']
)
const plain = new TextEncoder().encode(JSON.stringify({ username: '999999999', password: 'not-a-real-password' }))
const ct = Buffer.from(await subtle.encrypt({ name: 'RSA-OAEP' }, cryptoKey, plain)).toString('base64')

const r2 = await fetch(`${BASE}/api/auth/mis/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'user-agent': 'probe/1.0' },
  body: JSON.stringify({ sid: s1.sid, credEnc: { kid: key.kid, ct } })
})
const body = await r2.text()
console.log('[3] login:', r2.status, body.slice(0, 300))

const ok = r2.status === 400 && /学号或密码|激活|校验码|锁定/.test(body)
console.log(ok ? '\n结论：线上链路正常（学校按业务规则拒绝了假账号）。' : '\n结论：需要排查。')
process.exit(ok ? 0 : 1)
