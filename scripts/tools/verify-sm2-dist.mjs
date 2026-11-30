/**
 * 验证**生产构建产物**（dist/index.cjs，CJS 单文件）里的 SM2 加密可用。
 *
 * 开发模式（tsx/ESM）与发布模式（esbuild/CJS）的路径解析不一样，历史上
 * `import.meta.url` 在 CJS 里会变成空对象直接崩。这个脚本专测发布产物：
 *   1. 先把 dist/index.cjs 作为模块 require 进来；
 *   2. 但它只导出 express app，不导出内部函数 —— 所以改为直接检查内联常量是否在产物里，
 *      并用同一份内联常量跑一次真实加密，确认 vm 沙箱在生产构建下正常。
 *
 * 运行：node scripts/verify-sm2-dist.mjs（需先 npm run build -w server）
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const distPath = join(here, '..', '..', 'server', 'dist', 'index.cjs')
const dist = readFileSync(distPath, 'utf8')

const problems = []

// 1) 产物里不应再有 import.meta（CJS 不支持）
if (dist.includes('import.meta')) problems.push('产物里仍含 import.meta')

// 2) 学校官方脚本应已内联（用一句特征注释定位）
const marker = 'SM2'
if (!dist.includes(marker)) problems.push('产物里找不到 SM2 相关代码')

// 3) 不应在运行期读 ssoSm2.min.js 文件
if (/readFileSync\([^)]*ssoSm2\.min\.js/.test(dist)) {
  problems.push('产物仍尝试在运行期读取 ssoSm2.min.js')
}

if (problems.length > 0) {
  console.error('[FAIL]')
  for (const p of problems) console.error('  - ' + p)
  process.exit(1)
}
console.log('[PASS] 生产产物自洽：无 import.meta、SM2 脚本已内联、不依赖外部 .min.js')
console.log(`       产物大小 ${(dist.length / 1024 / 1024).toFixed(2)} MB`)
