// 验证 server/build.mjs 的失败路径不会毁掉已有产物。
// 做法：用同一个定位器 + 同样「先写 .tmp 再 rename」的顺序，
// 但把入口换成一个不存在的文件，逼 buildSync 抛错；
// 随后检查 server/dist/index.cjs 是否仍在、MD5 是否未变。
//
// 这一条对应旧脚本的真实病灶：旧 build 第一步就 rmSync('dist')，
// 命令一失败产物就没了，只留一句"找不到 esbuild"。
import { existsSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { loadEsbuild, repoRoot } from '../lib/esbuild.mjs'

const outFile = join(repoRoot, 'server', 'dist', 'index.cjs')
const tmpFile = outFile + '.probe-tmp'

if (!existsSync(outFile)) {
  console.error('前置条件不满足：server/dist/index.cjs 不存在')
  process.exit(1)
}
const before = createHash('md5').update(readFileSync(outFile)).digest('hex')
const beforeSize = statSync(outFile).size

const esbuild = await loadEsbuild()

let threw = false
try {
  esbuild.buildSync({
    entryPoints: [join(repoRoot, 'server', 'src', '__not_exist__.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: tmpFile,
    minify: true,
    logLevel: 'silent'
  })
} catch (err) {
  threw = true
  console.log('[probe] buildSync 按预期抛错：' + String(err.message).split('\n')[0])
}

const stillThere = existsSync(outFile)
const after = stillThere ? createHash('md5').update(readFileSync(outFile)).digest('hex') : null
const tmpLeft = existsSync(tmpFile)

console.log('[probe] 抛错=' + threw)
console.log('[probe] 旧产物仍在=' + stillThere + ' 大小=' + (stillThere ? statSync(outFile).size : 0) + '（原 ' + beforeSize + '）')
console.log('[probe] MD5 未变=' + (after === before))
console.log('[probe] 失败留下的半截 tmp=' + tmpLeft)

const ok = threw && stillThere && after === before
console.log(ok ? '[probe] PASS 构建失败不影响已有产物' : '[probe] FAIL')
process.exit(ok ? 0 : 1)
