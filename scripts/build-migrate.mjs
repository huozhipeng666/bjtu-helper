/**
 * 把 `scripts/ops/migrate-terms.mts` 打成可直接 node 执行的 CJS。
 *
 * 用法：`node scripts/build-migrate.mjs`（根 `npm run build:migrate` 调用）
 *
 * 旧写法是 `esbuild scripts/ops/migrate-terms.mts --bundle ...`，
 * 与 server 的 build 同一个问题：`esbuild` 命令行在本仓库不在 PATH 上
 * （它只是 tsx/vite 的传递依赖，pnpm 存在 .pnpm 里，没进 .bin），
 * 所以 `npm run build:migrate` 一直报 `'esbuild' is not recognized`。
 *
 * 这里改用 JS API + 统一的定位器（`scripts/lib/esbuild.mjs`），
 * 并同样采用"先写 .tmp、成功再替换"的方式，避免构建失败留下半截产物。
 */
import { existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadEsbuild } from './lib/esbuild.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const outFile = join(here, 'dist', 'migrate-terms.cjs')
const tmpFile = outFile + '.tmp'

const esbuild = await loadEsbuild()

esbuild.buildSync({
  entryPoints: [join(here, 'ops', 'migrate-terms.mts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: tmpFile,
  sourcemap: false,
  logLevel: 'warning'
})

if (!existsSync(tmpFile)) throw new Error('esbuild 退出但没有产出文件')
const size = statSync(tmpFile).size
rmSync(outFile, { force: true })
renameSync(tmpFile, outFile)
console.log(`[build:migrate] scripts/dist/migrate-terms.cjs ${size} 字节`)
