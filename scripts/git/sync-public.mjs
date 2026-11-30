/**
 * 双仓同步脚本：将当前私有开发仓（bjtuuuyyy）中的「纯源码口径」同步到公开仓（../bjtu-helper-public）。
 *
 * 白名单规则（与公开仓现有结构一致）：
 *   - 根目录：.gitattributes、LICENSE、README.md、package.json
 *   - server/：package.json、tsconfig.json、src/
 *   - web/：eslint.config.js、index.html、landing.html、package.json、tsconfig.json、vite.config.ts、public/、src/
 *   - android-shell/：build.gradle.kts、gradle.properties、gradlew、gradlew.bat、settings.gradle.kts、gradle/、app/build.gradle.kts、app/src/
 *
 * 刻意保留公开仓自己的 .gitignore（也可加 --sync-gitignore 同步），
 * 且在删除目标侧多余文件前会检查公开仓根保护文件，避免误删。
 *
 * 用法：
 *   node scripts/git/sync-public.mjs --dry-run
 *   node scripts/git/sync-public.mjs
 *   node scripts/git/sync-public.mjs --commit "feat(eval): 同步课程评价第二阶段源码"
 *   node scripts/git/sync-public.mjs --commit "..." --push
 */
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const doPush = args.includes('--push')
const syncGitignore = args.includes('--sync-gitignore')
const commitIdx = args.indexOf('--commit')
const commitMsg = commitIdx >= 0 ? (args[commitIdx + 1] ?? '').trim() : ''

const srcRoot = process.cwd()
const destArgIdx = args.indexOf('--dest')
const destRoot = resolve(destArgIdx >= 0 && args[destArgIdx + 1] ? args[destArgIdx + 1] : join(srcRoot, '..', 'bjtu-helper-public'))

if (!existsSync(join(destRoot, '.git'))) {
  console.error(`✗ 找不到公开仓 git 目录：${destRoot}`)
  process.exit(1)
}

const SINGLE_FILES = [
  '.gitattributes',
  'LICENSE',
  'README.md',
  'package.json',
  ...(syncGitignore ? ['.gitignore'] : []),
  'server/package.json',
  'server/tsconfig.json',
  'web/eslint.config.js',
  'web/index.html',
  'web/landing.html',
  'web/package.json',
  'web/tsconfig.json',
  'web/vite.config.ts',
  'android-shell/build.gradle.kts',
  'android-shell/gradle.properties',
  'android-shell/gradlew',
  'android-shell/gradlew.bat',
  'android-shell/settings.gradle.kts',
  'android-shell/app/build.gradle.kts'
]

const SYNC_DIRS = [
  'server/src',
  'web/public',
  'web/src',
  'android-shell/gradle',
  'android-shell/app/src'
]

const PROTECTED_KEEP = new Set(['.gitignore', 'CONTRIBUTING.md', 'SECURITY.md', '.env.example'])

function collectDirFiles(rootDir, relDir, out) {
  const abs = join(rootDir, relDir)
  if (!existsSync(abs)) return
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${relDir}/${entry.name}`.replace(/\\/g, '/')
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build' || entry.name === '.gradle') {
        continue
      }
      collectDirFiles(rootDir, childRel, out)
    } else if (entry.isFile()) {
      if (/\.(apk|aab|jks|idsig|db|log)$/i.test(entry.name)) continue
      out.push(childRel)
    }
  }
}

const expectedFiles = new Set()
for (const rel of SINGLE_FILES) {
  if (existsSync(join(srcRoot, rel))) expectedFiles.add(rel)
}
for (const dir of SYNC_DIRS) {
  const list = []
  collectDirFiles(srcRoot, dir, list)
  for (const rel of list) expectedFiles.add(rel)
}

// 收集目标仓现有被跟踪/工作区文件（排除 .git）
function collectDestFiles(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const abs = join(dir, entry.name)
    const rel = relative(destRoot, abs).replace(/\\/g, '/')
    if (entry.isDirectory()) {
      collectDestFiles(abs, out)
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
}

const destFiles = []
collectDestFiles(destRoot, destFiles)

let copied = 0
let unchanged = 0
let removed = 0

for (const rel of Array.from(expectedFiles).sort()) {
  const srcAbs = join(srcRoot, rel)
  const destAbs = join(destRoot, rel)
  const srcBuf = readFileSync(srcAbs)
  if (existsSync(destAbs) && statSync(destAbs).isFile()) {
    const destBuf = readFileSync(destAbs)
    if (srcBuf.equals(destBuf)) {
      unchanged++
      continue
    }
  }
  copied++
  console.log(`${dryRun ? '[dry-run] ' : ''}SYNC   ${rel}`)
  if (!dryRun) {
    mkdirSync(dirname(destAbs), { recursive: true })
    copyFileSync(srcAbs, destAbs)
  }
}

for (const rel of destFiles.sort()) {
  if (expectedFiles.has(rel) || PROTECTED_KEEP.has(rel)) continue
  removed++
  console.log(`${dryRun ? '[dry-run] ' : ''}DELETE ${rel}`)
  if (!dryRun) {
    rmSync(join(destRoot, rel), { force: true })
  }
}

console.log(`\n同步摘要：更新/新增 ${copied} 个，删除 ${removed} 个，未变化 ${unchanged} 个`)

if (dryRun) process.exit(0)

// 运行安全门禁扫描公开仓
execFileSync(process.execPath, [join(srcRoot, 'scripts', 'git', 'check-secrets.mjs'), '--dir', destRoot], {
  stdio: 'inherit'
})

const statusOut = execFileSync('git', ['-C', destRoot, 'status', '--short'], { encoding: 'utf8' }).trim()
console.log('\n公开仓 git status：')
console.log(statusOut || '（无变更）')

if (commitMsg) {
  if (!statusOut) {
    console.log('公开仓无变更，跳过提交。')
    process.exit(0)
  }
  execFileSync('git', ['-C', destRoot, 'add', '-A'], { stdio: 'inherit' })
  // 检查是否有保护文件被意外标记为 D
  const deleted = execFileSync('git', ['-C', destRoot, 'diff', '--cached', '--name-only', '--diff-filter=D'], {
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter(Boolean)
  for (const d of deleted) {
    if (PROTECTED_KEEP.has(d)) {
      console.error(`✗ 保护文件 ${d} 被意外删除，已中止提交！`)
      process.exit(1)
    }
  }
  execFileSync('git', ['-C', destRoot, 'commit', '-m', commitMsg], { stdio: 'inherit' })
  if (doPush) {
    execFileSync('git', ['-C', destRoot, '-c', 'http.sslBackend=openssl', 'push', 'origin', 'main'], {
      stdio: 'inherit'
    })
  }
}
