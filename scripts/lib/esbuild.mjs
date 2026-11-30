/**
 * 统一的 esbuild 定位器。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────
 * 本仓库的 `esbuild` **没有被任何 package.json 声明成依赖**：
 * 它只是 `tsx`（server）和 `vite`（web）的传递依赖，被 pnpm 存在
 * `node_modules/.pnpm/esbuild@<ver>/node_modules/esbuild` 里，
 * 既没提升到 `server/node_modules/esbuild`，也没在 `.bin` 下生成可执行文件。
 *
 * 于是 `esbuild src/index.ts ...` 这种命令行写法在三个位置同时失败：
 *   - `server/package.json` 的 build（`'esbuild' is not recognized`）
 *   - 根 `build:migrate`
 *   - `deploy/publish.ps1` 调 `npm run build`
 * 更糟的是 build 脚本第一步往往先 `rmSync('dist')`，
 * 失败后产物已被删除，只剩一句"找不到命令"——最难排查的那种状态。
 *
 * ── 怎么定位 ────────────────────────────────────────────────────────
 * 1. 先按常规 `import('esbuild')` 解析：将来有人把它写进 devDependencies
 *    并正确安装后，这条路会成功，下面的回退逻辑自然失效，无需改代码。
 * 2. 解析不到时，到 pnpm store 的实际目录里找，取**最高版本**。
 *    搜索顺序为 server → web → 根，因为三个 workspace 各自装各自的 store。
 *
 * 找到后用 `pathToFileURL` 动态 import，绕开 Node 的包解析规则。
 */
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const STORE_DIRS = [
  join(root, 'server', 'node_modules', '.pnpm'),
  join(root, 'web', 'node_modules', '.pnpm'),
  join(root, 'node_modules', '.pnpm')
]

/** 版本号比较：0.21.5 < 0.28.2，按段数值比而非字符串比 */
function cmpVersion(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (x !== y) return x - y
  }
  return 0
}

/** 在 pnpm store 里挑出最高版本的 esbuild 入口；一个都没有则返回 null */
function findStoredEntry() {
  const found = []
  for (const dir of STORE_DIRS) {
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      // 目录名形如 esbuild@0.28.2；同级的 @esbuild+win32-x64@0.28.2 是平台二进制，跳过
      if (!/^esbuild@\d/.test(name)) continue
      const entry = join(dir, name, 'node_modules', 'esbuild', 'lib', 'main.js')
      if (existsSync(entry)) {
        found.push({ version: name.slice('esbuild@'.length), entry })
      }
    }
  }
  if (found.length === 0) return null
  found.sort((a, b) => cmpVersion(b.version, a.version))
  return found[0]
}

/**
 * 取到 esbuild 模块（含 buildSync）。
 * 失败时抛出的错误会写清楚"试过哪些位置"，避免下次又要从头排查。
 */
export async function loadEsbuild() {
  try {
    return await import('esbuild')
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND') throw err
  }

  const hit = findStoredEntry()
  if (!hit) {
    throw new Error(
      'esbuild 既不能常规解析、也不在 pnpm store 里。\n' +
        '已搜索：' + STORE_DIRS.join(' ; ') + '\n' +
        '请先在 server/ 或 web/ 下执行包管理器安装（本仓库用 pnpm，不带 lockfile 的安装可能不生成 .pnpm 布局）。'
    )
  }
  return await import(pathToFileURL(hit.entry).href)
}

/** 仓库根目录，供脚本拼相对路径 */
export const repoRoot = root
