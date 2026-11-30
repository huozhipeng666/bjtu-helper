/**
 * server 生产产物构建：把 `src/index.ts` 打成单文件 CJS。
 *
 * 用法：`node build.mjs`（`npm run build -w server` 会调用它）
 *
 * ── 相对旧脚本改了什么 ──────────────────────────────────────────────
 * 旧脚本：`rmSync('dist') && esbuild src/index.ts --bundle ...`
 *   1. 依赖 PATH 上的 `esbuild` 命令 —— 而 esbuild 在本仓库没被声明成依赖
 *      （只是 tsx 的传递依赖，pnpm 存在 .pnpm 下，.bin 里没有），
 *      于是 `npm run build` 必然报 `'esbuild' is not recognized`。
 *   2. 第一步就把 dist 删了。命令失败后产物没了、源码没变，
 *      出现"改完代码重新构建，线上还是旧 bundle"的假象。
 *
 * 新做法：
 *   - 用 JS API 而不是命令行，通过 `scripts/lib/esbuild.mjs` 定位，
 *     彻底不依赖 PATH 与 .bin；
 *   - 先输出到 `dist/index.cjs.tmp`，成功后再替换正式文件 ——
 *     构建失败时旧产物原样保留，部署脚本拿到的永远是完整可用的文件；
 *   - 构建后做产物自检，确认关键改动真的进了 bundle。
 *
 * 关于 sourcemap：生产排障靠 journalctl 与本地复现即可。
 * 7MB 的 map 里是完整未压缩源码，previous 版本是构建后再手动删掉，
 * 这里直接不生成。
 */
import { existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadEsbuild } from '../scripts/lib/esbuild.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const outFile = join(here, 'dist', 'index.cjs')
const tmpFile = join(here, 'dist', 'index.cjs.tmp')

const esbuild = await loadEsbuild()

const t0 = Date.now()
esbuild.buildSync({
  entryPoints: [join(here, 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: tmpFile,
  minify: true,
  sourcemap: false,
  logLevel: 'warning'
})

if (!existsSync(tmpFile)) throw new Error('esbuild 退出但没有产出文件')
const size = statSync(tmpFile).size
// Windows 上 rename 不能覆盖已存在文件，先删目标（此时新产物已在 tmp 里，删不丢东西）
rmSync(outFile, { force: true })
renameSync(tmpFile, outFile)

console.log(`[build] server/dist/index.cjs ${size} 字节，${Date.now() - t0}ms`)

/* ── 产物自检 ─────────────────────────────────────────────────────
   确认"改的代码真的进了 bundle"，防止把旧产物当新产物发出去。
   注意：minify 会把非 ASCII 转成 \uXXXX 转义，
   所以中文关键字要按转义形式匹配，直接搜中文会假阴性。 */
const text = readFileSync(outFile, 'utf8')
const checks = [
  ['自定义类型迁移标记', 'task_type_custom'],
  ['CHECK 已放宽', 'BETWEEN 1 AND 20'],
  ['settings.taskTypes', 'taskTypes'],
  ['类型池登记日志', '\\u767B\\u8BB0']
]
let bad = 0
for (const [label, needle] of checks) {
  const hit = text.includes(needle)
  if (!hit) bad++
  console.log(`[build] ${hit ? 'ok  ' : 'MISS'} ${label}`)
}
if (/type IN \('homework', 'exam', 'other'\)/.test(text)) {
  bad++
  console.log("[build] MISS 旧三值 CHECK 应已消失")
}
if (bad > 0) {
  console.error('[build] 产物自检未通过：源码改动缺失或构建了错误入口')
  process.exit(1)
}
console.log('[build] 产物自检通过')
