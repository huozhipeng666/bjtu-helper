/**
 * 测试专用：把学校那份 `sm2.min.js` 加载起来，拿到 keyPair / encrypt / decrypt。
 *
 * 为什么不复用 `server/src/ssoSm2.ts`：那边只导出 `sm2Encrypt`（生产只需要加密），
 * 而测试要用**自己生成的密钥对**真正解密一遍 —— 只有真解密，才能验证"我们加密出来的
 * 密文确实能被对应的私钥还原成原密码"，而不是仅仅"看起来像 base64"。
 *
 * 这里直接从磁盘读 `.min.js`（生产代码读的是内联常量），因为这是 node 脚本，
 * 没有 esbuild 单文件产物的限制。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { webcrypto } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const VENDOR = join(here, '..', '..', 'server', 'src', 'ssoSm2.min.js')

let cached = null

function load() {
  if (cached) return cached
  const source = readFileSync(VENDOR, 'utf8')
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Buffer,
    crypto: webcrypto,
    module: { exports: {} },
    exports: {},
    define: undefined
  }
  sandbox.window = sandbox
  sandbox.self = sandbox
  sandbox.globalThis = sandbox
  const context = vm.createContext(sandbox)
  vm.runInContext(source, context, { filename: 'sm2.min.js' })
  const sm2 = sandbox.sm2 ?? sandbox.module?.exports
  if (!sm2 || typeof sm2.encrypt !== 'function') {
    throw new Error('sm2.min.js 加载失败')
  }
  cached = sm2
  return sm2
}

/** 生成一对 Base64 密钥：{ publicKey (88 字符), privateKey (44 字符) } */
export function sm2KeyPair() {
  return load().keyPair()
}

/** 用公钥加密明文，返回 Base64 密文 */
export function sm2Encrypt(plain, publicKey) {
  return load().encrypt(plain, publicKey)
}

/** 用私钥解密 Base64 密文，返回明文（密文或私钥不匹配时抛错） */
export function sm2Decrypt(cipher, privateKey) {
  return load().decrypt(cipher, privateKey)
}
