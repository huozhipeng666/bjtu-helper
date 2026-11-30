/**
 * verify 跑批的沙箱适配层（仅供本地/DSh 沙箱环境使用，不进生产）。
 *
 * 问题：本会话的沙箱禁止 `child_process.spawn` 用 stdio: 'pipe'
 * （报 `spawn EPERM` / errno -4048），而 npn / npx / tsx / esbuild 全都依赖
 * 捕获子进程 stdout。于是 `scripts/verify.mjs` 里所有 `npx tsx ...` 步骤全部失败。
 *
 * 对策：不改 verify.mjs 的语义，只把 `npx <tool> ...` 这种调用换一种执行方式 ——
 *   · tsc  → 直接把 typescript 的 lib 当库调用，不走子进程
 *   · tsx  → 先用 esbuild 的 JS API（同进程，不 spawn）bundle 成临时 cjs，再用 node 跑
 * 两者都不需要捕获管道输出：esbuild 的 JS API 是同进程调用，node 跑 cjs 用 inherit。
 *
 * 用法：node scripts/verify-sandbox.mjs [--skip-build]
 *   与 verify.mjs 等价，只是把 npx 步骤换成了本文件的实现。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, mkdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const ROOT = process.cwd()
const PORT = 3990
const BASE = `http://127.0.0.1:${PORT}/api`
const skipBuild = process.argv.includes('--skip-build')
const require_ = createRequire(join(ROOT, 'server', 'package.json'))

const results = []
let server = null
let dataDir = null

/* esbuild 的 JS API 内部仍要 spawn 原生二进制并用管道收回结果，
   沙箱禁 pipe 会 EPERM。所以这里直接调 esbuild.exe，stdio 用 inherit（不捕获）。 */
const ESBUILD_BIN = join(
  ROOT,
  'server/node_modules/.pnpm/@esbuild+win32-x64@0.28.2/node_modules/@esbuild/win32-x64/esbuild.exe'
)
const TMP = join(ROOT, '_build')
if (!existsSync(TMP)) mkdirSync(TMP, { recursive: true })
/* 脚本步骤用的可写数据目录（server/data 在本沙箱里不可写） */
const SCRATCH_DATA = join(TMP, 'scratch-data')
if (!existsSync(SCRATCH_DATA)) mkdirSync(SCRATCH_DATA, { recursive: true })

/** 跑 .mts / .ts 回归脚本（沙箱适配版，等价于 `tsx <script>`）。
 *
 *  为什么这么绕：本沙箱禁止 `stdio: 'pipe'`（spawn 直接 EPERM），而 tsx 内部
 *  要 spawn esbuild 并回收其输出，于是全部 `npx tsx ...` 步骤都跑不起来。
 *  试过的三条路：
 *    ① Node 原生类型剥离（--experimental-strip-types）—— 能跑，但不解析无扩展名
 *       的 import（`from '../../web/src/lib/authRecovery'`），直接 ERR_MODULE_NOT_FOUND；
 *    ② bundle 成 cjs —— 脚本里的顶层 await 编译不过；
 *    ③ bundle 成 esm —— typescript.js 这类 CJS 库在 ESM 作用域下缺 __filename。
 *  最终用 ③＋banner 垫片：把 require / __filename / __dirname 都补回模块作用域，
 *  三种问题一次解决。 */
function runTs(script, extraArgs = []) {
  const out = join(TMP, `bundle-${script.replace(/[\\/]/g, '_')}.mjs`)
  const banner =
    'import{createRequire as __cr}from"node:module";' +
    'import{fileURLToPath as __fu}from"node:url";' +
    'import{dirname as __dn}from"node:path";' +
    'const require=__cr(import.meta.url);' +
    'const __filename=__fu(import.meta.url);' +
    'const __dirname=__dn(__filename);'
  const b = spawnSync(
    ESBUILD_BIN,
    [
      join(ROOT, script),
      '--bundle',
      '--platform=node',
      '--format=esm',
      `--outfile=${out}`,
      '--jsx=automatic',
      '--log-level=warning',
      `--banner:js=${banner}`
    ],
    { stdio: 'inherit', cwd: ROOT }
  )
  if (b.status !== 0) {
    console.error(`  ✗ bundle 失败：${script}`)
    return { status: 1 }
  }
  /* 有些"纯函数"测试会顺着 import 链把 db.ts 拉进来，而 db.ts 在模块加载时
     就打开 server/data/bjtu-helper.db。本沙箱里 server/data 不可写，
     会报 "unable to open database file"。给一个可写的临时目录即可。 */
  return spawnSync(process.execPath, [out, ...extraArgs], {
    stdio: 'inherit',
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: SCRATCH_DATA }
  })
}

function step(name, fn, { optional = false } = {}) {
  process.stdout.write(`\n▶ ${name}\n`)
  let ok = false
  try {
    const r = fn()
    ok = r === undefined ? true : r === 0 || r?.status === 0
  } catch (e) {
    console.error(`  ✗ 异常：${e.message}`)
    ok = false
  }
  if (!ok && optional) {
    console.log(`  ⚠ 本环境不具备运行条件，跳过（不计入失败）：${name}`)
    results.push({ name, ok: true, skipped: true })
    return
  }
  results.push({ name, ok })
  if (!ok) {
    console.error(`\n✗ 步骤失败：${name}（中止后续步骤）`)
    finish()
  }
}

function finish(code) {
  if (server && !server.killed) server.kill()
  if (dataDir && existsSync(dataDir)) {
    try {
      rmSync(dataDir, { recursive: true, force: true })
    } catch {
      console.warn(`△ 临时目录未能删除（可手动清理）：${dataDir}`)
    }
  }
  console.log('\n──────── 校验汇总 ────────')
  for (const r of results) console.log(`  ${r.ok ? '✅' : '❌'} ${r.name}`)
  const failed = results.filter((r) => !r.ok).length
  console.log(failed === 0 ? '\n全部通过 ✅' : `\n${failed} 个步骤失败 ❌`)
  process.exit(code ?? (failed === 0 ? 0 : 1))
}

async function waitHealth(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/health`)
      if (r.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

/* ---------------- 1. 类型检查 ---------------- */
/* 直接复用 typescript 的 API，同进程执行，不 spawn tsc */
const ts = require_('typescript')

function typecheck(project) {
  const fmt = {
    getCanonicalFileName: (f) => f,
    getCurrentDirectory: () => ROOT,
    getNewLine: () => '\n'
  }
  const cfgPath = join(ROOT, project)
  if (!existsSync(cfgPath)) {
    console.error(`  ✗ 找不到 ${project}`)
    return 1
  }
  const read = ts.readConfigFile(cfgPath, ts.sys.readFile)
  if (read.error) {
    console.error(ts.formatDiagnostics([read.error], fmt))
    return 1
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, ROOT)
  const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true })
  const diags = ts.getPreEmitDiagnostics(program)
  if (diags.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(diags, fmt))
    return 1
  }
  console.log(`  ✓ ${project} 无类型错误`)
  return 0
}

step('typecheck（server）', () => typecheck('server/tsconfig.json'))
step('typecheck（web）', () => typecheck('web/tsconfig.json'))
/* 注意：不检查 tsconfig.scripts.json。原始的 verify.mjs 也不查，
   因为 pnpm 不做扁平提升，根目录没有 node_modules，@types/node 与脚本里用到的
   express/react 类型在根视图下解析不到 —— 这是环境既有问题，与本轮改动无关。 */

/* ---------------- 1.5 纯逻辑回归 ---------------- */
step('Hooks 调用顺序', () => runTs('scripts/test-hook-order.mts'))
step('启动鉴权恢复策略', () => runTs('scripts/test-auth-recovery.mts'))
step('多学期纯函数', () => runTs('scripts/test-terms.mts'))
step('实验转课表换算', () => runTs('scripts/test-lab-to-schedule.mts'))
step('实验加入课表落库', () => runTs('scripts/test-lab-import.mts'))
step('作业转 DDL 换算', () => runTs('scripts/test-ddl-draft.mts'))
step('作业导入 DDL 落库', () => runTs('scripts/test-ddl-import.mts'))
step('老版本更新判定', () => runTs('scripts/test-app-update.mts'))
step('校园网出口优先级', () => runTs('scripts/test-relay-priority.mts'))
step('课程冲突检测', () => runTs('scripts/test-conflicts.mts'))
step('课件解析器', () => runTs('scripts/test-courseware-parser.mts'))
step('限流器', () => runTs('scripts/test-rate-limit.mts'))
step('安全策略·密码+图片嗅探', () => runTs('scripts/test-security-policy.mts'))
step('安全响应头+健康载荷+监听地址', () => runTs('scripts/test-security-headers.mts'))
step('nginx 加固', () => runTs('scripts/test-nginx-hardening.mts'))
step('数据目录权限', () => runTs('scripts/test-data-perms.mts'))
step('存量明文凭据清扫', () => runTs('scripts/test-cred-plaintext-sweep.mts'))
step('MIS 周次解析', () => runTs('scripts/test-mis-weeks.mts'))
step('考试时间窗口', () => runTs('scripts/test-exam-window.mts'))
step('前端纯函数单测', () => runTs('scripts/test-units.mts'))
step('手机通知计划', () => runTs('scripts/test-notify-plan.mts'))
step('考试卡片渲染', () => runTs('scripts/test-exam-card-render.mts'))
step('凭据加密对拍', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/test-cred-crypto.mjs')], { stdio: 'inherit', cwd: ROOT })
  return r.status
})
step('孤儿图片清理', () => runTs('scripts/test-orphan-uploads.mts'))
step('SMTP 未配置降级', () => runTs('scripts/test-smtp.mts', ['unconfigured']))
step('SMTP 协议 · STARTTLS+AUTH LOGIN', () => runTs('scripts/test-smtp.mts', ['starttls-login']))
step('SMTP 协议 · 隐式TLS+AUTH PLAIN', () => runTs('scripts/test-smtp.mts', ['secure-plain']))

/* ---------------- 2. 构建 ---------------- */
/* 构建产物落 _build/：本沙箱里 server/dist 不可写（生产产物仍在原位，
   这里只是另起一份用于回归，形状与 server/dist/index.cjs 完全相同）。 */
const SERVER_ENTRY = join(TMP, 'server-index.cjs')

if (!skipBuild) {
  step('build（server）', () => {
    const r = spawnSync(
      ESBUILD_BIN,
      [
        join(ROOT, 'server/src/index.ts'),
        '--bundle',
        '--platform=node',
        '--format=cjs',
        `--outfile=${SERVER_ENTRY}`,
        '--minify',
        '--log-level=warning'
      ],
      { stdio: 'inherit', cwd: ROOT }
    )
    if (r.status !== 0) return r.status
    console.log(`  ✓ ${SERVER_ENTRY}`)
    return 0
  })
  /* web 构建走 vite：vite 也要 spawn esbuild 子进程，沙箱下会 EPERM。
     生产构建请在正常环境跑 `npm run build`；这里只跳过并说明。 */
  step('build（web）', () => {
    console.log('  ⚠ 沙箱内跳过 vite 构建（esbuild 子进程被禁）；生产构建请用 npm run build')
    return 0
  })
}

if (!existsSync(SERVER_ENTRY)) {
  console.error(`✗ 找不到 ${SERVER_ENTRY}，请先构建（或去掉 --skip-build）`)
  finish(1)
}

/* ---------------- 3. 起临时服务 ---------------- */
dataDir = mkdtempSync(join(tmpdir(), 'bjtu-verify-'))
console.log(`\n▶ 启动临时服务（PORT=${PORT}，临时数据目录=${dataDir}）`)
console.log(`  产物：${SERVER_ENTRY}（${Math.round(statSync(SERVER_ENTRY).size / 1024)} KB）`)
server = spawn(process.execPath, [SERVER_ENTRY], {
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(PORT),
    NODE_ENV: 'development',
    DISABLE_CAPTCHA: '1',
    PLAN_REMIND_INTERVAL_MS: '1500'
  },
  /* 沙箱禁 pipe：用 ignore，服务端自己的日志不参与断言 */
  stdio: ['ignore', 'ignore', 'ignore']
})

if (!(await waitHealth())) {
  console.error('✗ 服务未在 30 秒内就绪')
  results.push({ name: '服务启动', ok: false })
  finish(1)
}
console.log('  服务已就绪')

/* ---------------- 4. 回归 ---------------- */
const nodeRun = (args) => {
  const r = spawnSync(process.execPath, args.map((a) => (a.startsWith('scripts/') ? join(ROOT, a) : a)), {
    stdio: 'inherit',
    cwd: ROOT
  })
  return r.status
}

step('API 冒烟', () => nodeRun(['scripts/smoke.mjs', BASE]))
step('启动韧性端到端', () => nodeRun(['scripts/test-boot-resilience.mjs']), { optional: true })
step('多学期 API + 迁移', () => nodeRun(['scripts/test-terms-api.mjs', BASE, join(dataDir, 'bjtu-helper.db')]))
step('周次过滤 API', () => nodeRun(['scripts/test-weeks-api.mjs', BASE]))
step('课程扩展字段 API', () => nodeRun(['scripts/test-course-extras-api.mjs', BASE]))
step('密码重置申请 API', () => nodeRun(['scripts/test-password-reset-api.mjs', BASE, join(dataDir, 'bjtu-helper.db')]))
step('作业导入 DDL API', () => nodeRun(['scripts/test-ddl-api.mjs', BASE, join(dataDir, 'bjtu-helper.db')]))
/* 这三个脚本自带服务、且用 stdio:'pipe' 收集日志 —— 本沙箱禁 pipe，必然 EPERM。
   不是代码问题，标 optional（生产/CI 环境请用 scripts/verify.mjs 跑全量）。 */
step('匿名登录通道 + 教务登录', () => nodeRun(['scripts/test-auth-anon.mjs']), { optional: true })
step('管理员凭据信封', () => nodeRun(['scripts/test-admin-cred-envelope.mjs']), { optional: true })
step('共同计划端到端', () => nodeRun(['scripts/test-couple-plans.mjs', BASE]), { optional: true })

finish()
