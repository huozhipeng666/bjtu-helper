/**
 * 把 `server/src/ssoSm2.min.js` 内联成 TS 常量。
 *
 * 为什么需要这一步：服务端用 esbuild 打成 **CJS** 单文件（`--format=cjs`），
 * 而 CJS 里没有 `import.meta.url`（esbuild 会把它替换成空对象，运行期 `fileURLToPath`
 * 直接抛错）。同时 `tsx` 开发模式跑的是 ESM，`__dirname` 又不存在 —— 两种方式
 * 没法用同一套路径解析。与其维护两条分支，不如把脚本内容直接内联进产物：
 * 构建后 `dist/index.cjs` 单文件自洽，不再依赖旁边是否有 `.min.js`。
 *
 * 运行：node scripts/gen-sm2-source.mjs
 * 重新生成后 **不要手改** `server/src/ssoSm2.source.ts`。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const srcDir = join(here, '..', '..', 'server', 'src')
const vendorPath = join(srcDir, 'ssoSm2.min.js')
const outPath = join(srcDir, 'ssoSm2.source.ts')

const source = readFileSync(vendorPath, 'utf8')

const header = `/*
 * 自动生成，请勿手工修改。
 * 来源：https://sso.bjtu.edu.cn/js/sm2.min.js（学校统一身份认证登录页引用的官方脚本）
 * 生成：node scripts/gen-sm2-source.mjs
 *
 * 内联而不是运行时读取文件的原因见 scripts/gen-sm2-source.mjs 顶部注释
 * （CJS 产物里没有 import.meta.url）。
 */
`

writeFileSync(
  outPath,
  `${header}export const SSO_SM2_SOURCE = ${JSON.stringify(source)}\n`,
  'utf8'
)

console.log(
  `已生成 ${outPath}（源 ${source.length} 字符，输出 ${readFileSync(outPath, 'utf8').length} 字符）`
)
