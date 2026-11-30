/**
 * 凭据加密对拍：**用小程序那一份源码**加密，用 Node 原生 crypto 解密。
 *
 * 为什么必须有这个脚本：
 *   RSA-OAEP 的填充（EM = 0x00 || maskedSeed || maskedDB）写错一个字节，
 *   表现是「有时能登录、有时不能」或「某些密码不行」—— 靠人工点页面根本定位不到。
 *   而这段代码在小程序里跑（没有内置密码学原语，必须手写），
 *   唯一可靠的验证方式就是拿标准实现（Node crypto）逐字节对拍。
 *
 * 覆盖：
 *   1) SHA-256 与 Node createHash 对拍（含空串、跨块、中文、emoji）
 *   2) MGF1 与测试内用 Node 哈希独立实现的 MGF1 对拍
 *   3) 完整加密 → Node privateDecrypt(RSA-OAEP-SHA256) 解密 → 明文逐字节一致
 *   4) 边界：190 字节上限、超限必须报错、CJK/emoji 密码
 *   5) 真实信封形态：JSON.stringify({username,password,confirmPassword}) 的往返
 *
 * 运行：node scripts/test-cred-crypto.mjs
 */
import { createHash, createPrivateKey, generateKeyPairSync, privateDecrypt, constants, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'

import { join } from 'node:path'

const require = createRequire(import.meta.url)

/**
 * 小程序工程在 D 盘（与主仓库不同盘符），所以不能用相对路径 join ——
 * 相对路径只能在同一盘符内上溯。默认写死 + 允许 MINIAPP_ROOT 覆盖，
 * 与 scripts/check-miniapp.py 的 ROOT 约定保持一致。
 */
const MINIAPP_ROOT = process.env.MINIAPP_ROOT || 'D:\\应用\\微信小程序'
const MINIAPP_CRYPTO = join(MINIAPP_ROOT, 'utils', 'crypto.js')
const mini = require(MINIAPP_CRYPTO)

let pass = 0
const failures = []

function check(name, cond, extra) {
  if (cond) {
    pass++
  } else {
    failures.push(name + (extra ? ` — ${extra}` : ''))
  }
}

function hex(bytes) {
  return Buffer.from(bytes).toString('hex')
}

function eqBytes(a, b) {
  return Buffer.from(a).equals(Buffer.from(b))
}

/* ---------------- 1) SHA-256 ---------------- */

console.log('== 1/5 SHA-256 对拍 ==')
const shaCases = [
  '',
  'abc',
  'hello world',
  'a'.repeat(55), // 刚好不跨块
  'a'.repeat(56), // 触发第二块与长度域边界
  'a'.repeat(64),
  'a'.repeat(1000),
  '学号 20261234 密码 P@ssw0rd',
  'emoji-password-🔐🎓'
]
for (const c of shaCases) {
  const mine = mini.sha256(mini.utf8ToBytes(c))
  const node = createHash('sha256').update(Buffer.from(c, 'utf8')).digest()
  check(`sha256(${JSON.stringify(c.slice(0, 24))}${c.length > 24 ? '…' : ''})`, eqBytes(mine, node),
    `mine=${hex(mine)} node=${hex(node)}`)
}
console.log(`   ✓ ${shaCases.length} 组向量`)

/* ---------------- 2) MGF1 ---------------- */

console.log('== 2/5 MGF1 对拍 ==')

/** 用 Node 的哈希独立实现一份 MGF1，作为参照 */
function mgf1Reference(seed, len) {
  const out = Buffer.alloc(len)
  const counter = Buffer.alloc(4)
  let written = 0
  for (let c = 0; written < len; c++) {
    counter.writeUInt32BE(c, 0)
    const block = createHash('sha256').update(Buffer.concat([Buffer.from(seed), counter])).digest()
    const take = Math.min(block.length, len - written)
    block.copy(out, written, 0, take)
    written += take
  }
  return out
}

for (const [seed, len] of [
  [randomBytes(32), 32],
  [randomBytes(32), 223], // 2048 位密钥的 dbMask 长度
  [randomBytes(32), 1],
  [randomBytes(32), 500] // 跨多个哈希块
]) {
  const mine = mini.mgf1(seed, len)
  const ref = mgf1Reference(seed, len)
  check(`mgf1(len=${len})`, eqBytes(mine, ref))
}
console.log('   ✓ 4 组长度（含 223 与跨块 500）')

/* ---------------- 3/4/5) OAEP 往返 ---------------- */

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = publicKey.export({ format: 'jwk' })

/** 与线上服务端 credCrypto.ts 完全一致的解密调用 */
function serverDecrypt(ctBytes) {
  return privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(ctBytes)
  )
}

/** 与小程序 utils/secureCred.js 一致的加密入口 */
function clientEncrypt(plainText) {
  const bytes = mini.rsaOaepEncrypt(mini.utf8ToBytes(plainText), jwk.n, jwk.e, (len) => randomBytes(len))
  return { ct: mini.bytesToBase64(bytes), raw: bytes }
}

console.log('== 3/5 OAEP 往返（解密必须逐字节一致） ==')
const roundTrips = [
  'x',
  'P@ssw0rd!',
  '中文密码测试',
  '🔐 emoji 也不能挂',
  'a'.repeat(149), // JSON 之前先压满纯 ASCII
  JSON.stringify({ username: '20261234', password: 'Test@123456' }),
  JSON.stringify({
    username: 'guest_小霍',
    password: '密码 with spaces 🔑',
    confirmPassword: '密码 with spaces 🔑'
  })
]
for (const text of roundTrips) {
  const { ct, raw } = clientEncrypt(text)
  check(`密文长度 2048/8=256 字节（${text.slice(0, 12)}…）`, raw.length === 256, `实际 ${raw.length}`)
  const back = serverDecrypt(raw).toString('utf8')
  check(`往返一致（${text.slice(0, 12)}…）`, back === text, `得到 ${JSON.stringify(back)}`)
  check(`base64 可被 Node 还原（${text.slice(0, 12)}…）`,
    Buffer.from(ct, 'base64').equals(Buffer.from(raw)))
}
console.log(`   ✓ ${roundTrips.length} 组明文往返`)

console.log('== 4/5 边界 ==')
// 190 = 256 - 2*32 - 2，正好是 OAEP-SHA256 在 2048 位密钥下的明文上限
const maxOk = 'a'.repeat(190)
{
  const raw = mini.rsaOaepEncrypt(mini.utf8ToBytes(maxOk), jwk.n, jwk.e, (l) => randomBytes(l))
  check('190 字节上限可加密', raw.length === 256)
  check('190 字节上限可解密', serverDecrypt(raw).toString('utf8') === maxOk)
}
{
  let threw = null
  try {
    mini.rsaOaepEncrypt(mini.utf8ToBytes('a'.repeat(191)), jwk.n, jwk.e, (l) => randomBytes(l))
  } catch (e) {
    threw = e
  }
  check('191 字节必须报错（而不是产出错误密文）', !!threw, threw ? '' : '竟然通过了')
  check('超限错误文案可读', !!threw && /过长/.test(threw.message), threw && threw.message)
}
{
  // 随机数源长度不对必须立刻失败，否则 OAEP 会静默产出不可解密的密文
  let threw = null
  try {
    mini.rsaOaepEncrypt(mini.utf8ToBytes('x'), jwk.n, jwk.e, () => new Uint8Array(16))
  } catch (e) {
    threw = e
  }
  check('随机数源长度错误必须报错', !!threw)
}

console.log('== 5/5 编码工具 ==')
{
  // base64 往返（用 Node 做参照）
  const bytes = randomBytes(256)
  const b64 = mini.bytesToBase64(new Uint8Array(bytes))
  check('bytesToBase64 与 Node 一致', b64 === bytes.toString('base64'), b64.slice(0, 24))
  // 长度不是 3 的倍数时的填充
  for (const n of [1, 2, 4, 5, 7, 255]) {
    const b = randomBytes(n)
    check(`base64 填充 n=${n}`, mini.bytesToBase64(new Uint8Array(b)) === b.toString('base64'))
  }
  // JWK 的 base64url → BigInt，必须能还原模数
  const nBig = mini.bytesToBigInt(mini.b64urlToBytes(jwk.n))
  check('base64url 解码模数位数正确', nBig.toString(2).length === 2048, String(nBig.toString(2).length))
  const eBig = mini.bytesToBigInt(mini.b64urlToBytes(jwk.e))
  check('公开指数还原为 65537', eBig === 65537n, eBig.toString())
  // 定长输出：最高字节为 0 时也必须补满 k 字节
  const padded = mini.bigIntToBytes(1n, 256)
  check('bigIntToBytes 定长补零', padded.length === 256 && padded[255] === 1)
}

/* ---------------- 汇总 ---------------- */

console.log('')
if (failures.length) {
  for (const f of failures) console.log('  [FAIL] ' + f)
  console.log(`\n共 ${failures.length} 项失败（通过 ${pass} 项）`)
  process.exit(1)
}
console.log(`全部通过（${pass} 项断言）`)
