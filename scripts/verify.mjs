#!/usr/bin/env node
/**
 * 一键校验：typecheck → build → 起临时服务 → 跑全部回归脚本 → 清理。
 *
 * 为什么需要它：
 *   此前每次改完都要手工起服务、记端口、记得用全新 DATA_DIR、记得 DISABLE_CAPTCHA=1、
 *   跑完还要记得删临时目录。任何一步漏了就会得到「假失败」或「假成功」。
 *   本脚本把这些约定固化下来，一条命令给出可信结论，也是 CI 的唯一入口。
 *
 * 用法：
 *   node scripts/verify.mjs              # 全量（类型检查 + 构建 + 全部回归）
 *   node scripts/verify.mjs --skip-build # 跳过构建（改了纯后端逻辑、想省几秒时）
 *
 * 退出码：0 = 全绿；非 0 = 有步骤失败（CI 直接用它判定）。
 *
 * 注意：测试用的是**刚构建出来的** server/dist/index.cjs，而不是 tsx 直跑源码，
 *       这样校验的就是真正要部署的产物。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

const ROOT = process.cwd()
const PORT = 3990
const BASE = `http://127.0.0.1:${PORT}/api`
const skipBuild = process.argv.includes('--skip-build')
const NODE_DIR = dirname(process.execPath)

/**
 * 优先解析本地 workspace 的二进制（server/web 各自用 pnpm 装在子目录下，
 * 根目录下没有 node_modules/.bin/tsc 或 tsx，直接调 `npx` 会在离线或无根依赖时卡住）。
 */
function resolveBin(workspace, name) {
  const ext = process.platform === 'win32' ? '.cmd' : ''
  if (workspace) {
    const candidate = join(ROOT, workspace, 'node_modules', '.bin', `${name}${ext}`)
    if (existsSync(candidate)) return candidate
  }
  const rootCandidate = join(ROOT, 'node_modules', '.bin', `${name}${ext}`)
  if (existsSync(rootCandidate)) return rootCandidate
  return null
}

function resolveNpm() {
  if (process.platform === 'win32') {
    const sibling = join(NODE_DIR, 'npm.cmd')
    if (existsSync(sibling)) return sibling
    return 'npm.cmd'
  }
  const sibling = join(NODE_DIR, 'npm')
  if (existsSync(sibling)) return sibling
  return 'npm'
}

function buildChildEnv(extraEnv) {
  const curPath = process.env.PATH ?? ''
  const pathWithNode = curPath.split(delimiter).includes(NODE_DIR)
    ? curPath
    : `${NODE_DIR}${delimiter}${curPath}`
  return {
    ...process.env,
    PATH: pathWithNode,
    ...(extraEnv ?? {})
  }
}

const TSC_SERVER = resolveBin('server', 'tsc')
const TSC_WEB = resolveBin('web', 'tsc')
const TSX_BIN = resolveBin('server', 'tsx')
const NPM_BIN = resolveNpm()

/** 给纯单测/离线回归准备独立空 DATA_DIR：绝不碰工作区里的真实 server/data/bjtu-helper.db */
const unitDataDir = mkdtempSync(join(tmpdir(), 'bjtu-verify-unit-'))

const results = []
let server = null
let dataDir = null

function step(name, cmd, args, extraEnv) {
  let actualCmd = cmd
  let actualArgs = args
  if (cmd === 'node') {
    actualCmd = process.execPath
  } else if (cmd === 'npm') {
    actualCmd = NPM_BIN
  } else if (cmd === 'npx' && args[0] === 'tsx') {
    if (TSX_BIN) {
      actualCmd = TSX_BIN
      actualArgs = args.slice(1)
    }
  } else if (cmd === 'npx' && args[0] === 'tsc') {
    const isWeb = args.includes('web/tsconfig.json')
    const bin = isWeb ? TSC_WEB : TSC_SERVER
    if (bin) {
      actualCmd = bin
      actualArgs = args.slice(1)
    }
  }
  process.stdout.write(`\n▶ ${name}\n`)
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(actualCmd)
  const r = spawnSync(actualCmd, actualArgs, {
    stdio: 'inherit',
    shell: useShell,
    env: buildChildEnv(extraEnv)
  })
  const ok = r.status === 0
  results.push({ name, ok })
  if (!ok) {
    console.error(`\n✗ 步骤失败：${name}（中止后续步骤）`)
    finish()
  }
  return ok
}

function unitStep(name, cmd, args) {
  return step(name, cmd, args, { DATA_DIR: unitDataDir })
}

function finish(code) {
  if (server && !server.killed) server.kill()
  /* 临时数据目录：验证脚本自己建的，跑完即删（不动 server/data 里的真实数据） */
  for (const dir of [dataDir, unitDataDir]) {
    if (dir && existsSync(dir)) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        console.warn(`△ 临时目录未能删除（可手动清理）：${dir}`)
      }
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
unitStep('typecheck（server + web）', 'npx', ['tsc', '-p', 'server/tsconfig.json', '--noEmit'])
unitStep('typecheck（web）', 'npx', ['tsc', '-p', 'web/tsconfig.json', '--noEmit'])
/* React Hooks 调用顺序：tsc 完全看不见这类错误，但它会让 React 在第二次渲染时
   抛 "Rendered more hooks than during the previous render" 并卸载整棵树 ——
   用户看到的是首屏一片深色空白，极易被误诊为缓存/网络问题（本项目就误诊过一次）。
   脚本自带自检，先证明它抓得到目标 bug 再扫源码。 */
unitStep('Hooks 调用顺序（scripts/tests/test-hook-order.mts）', 'npx', ['tsx', 'scripts/tests/test-hook-order.mts'])
/* 启动鉴权失败的处理策略：旧实现 `catch { clearToken() }` 把 429/5xx/断网统统当成
   "登录失效"，一次瞬时抖动就把用户永久登出且无法自愈（线上真实事故）。
   这里钉住"只有 401 才清 token"，以及暂时性失败的有限重试规则。 */
unitStep('启动鉴权恢复策略（scripts/tests/test-auth-recovery.mts）', 'npx', ['tsx', 'scripts/tests/test-auth-recovery.mts'])

/* ---------------- 1.5 纯逻辑回归（不需要起服务，tsx 直跑 TS 源码） ---------------- */
unitStep('多学期纯函数（scripts/tests/test-terms.mts）', 'npx', ['tsx', 'scripts/tests/test-terms.mts'])
/* 实验 → 课表/DDL 的换算：算错了不报错，只会让用户"按错时间去实验室"。
   钉住三条：节次按用户作息表换算、周次查学期周次表（放假周不硬塞）、时段表与平台模块同值。 */
unitStep('实验转课表换算（scripts/tests/test-lab-to-schedule.mts）', 'npx', ['tsx', 'scripts/tests/test-lab-to-schedule.mts'])
/* 同一功能的落库层：INSERT 列数、显式 NULL、以及"连点按钮不产生重复条目"的幂等性，
   都在临时库上真写一遍（类型检查看不见这类错误）。 */
unitStep('实验加入课表落库（scripts/tests/test-lab-import.mts）', 'npx', ['tsx', 'scripts/tests/test-lab-import.mts'])
/* 作业 → DDL 的换算：同样"算错了不报错"。三条最容易写错且后果最重的：
    ① epoch 秒必须按 UTC+8 取（服务器跑 UTC，用本地取值会整体偏 8 小时）；
    ② 平台给的 "2026-10-07 23:00:00" 是墙上时间，不能再做时区换算；
    ③ 没有截止时间的作业不能硬编日期 —— 用户会以为那条 DDL 是真的。 */
unitStep('作业转 DDL 换算（scripts/tests/test-ddl-draft.mts）', 'npx', ['tsx', 'scripts/tests/test-ddl-draft.mts'])
/* 同一功能的落库层：这里的失败模式与实验那条完全一样（INSERT 列数、幂等连点、
   取消导入的误删），但前缀换成「课程平台作业 · / 物理在线 · 」，必须单独钉一遍。 */
unitStep('作业导入 DDL 落库（scripts/tests/test-ddl-import.mts）', 'npx', ['tsx', 'scripts/tests/test-ddl-import.mts'])
unitStep('课程评价凭证与成绩分段回填（scripts/tests/test-eval-credentials.mts）', 'npx', ['tsx', 'scripts/tests/test-eval-credentials.mts'])
/* 老版本更新提示的版本比较：错了只会'永远不提示'或'天天催更新'，两种都不报错。 */
unitStep('老版本更新判定（scripts/tests/test-app-update.mts）', 'npx', ['tsx', 'scripts/tests/test-app-update.mts'])
/* 校园网出口的选择顺序：2026-10-22 线上「三个物理平台全 503」的根因就是
   手机在蜂窝网却抢到了所有任务、校园网里的中继机器空转。这条必须常驻。 */
unitStep('校园网出口优先级（scripts/tests/test-relay-priority.mts）', 'npx', ['tsx', 'scripts/tests/test-relay-priority.mts'])
unitStep('课程冲突检测（scripts/tests/test-conflicts.mts）', 'npx', ['tsx', 'scripts/tests/test-conflicts.mts'])
/* 课件解析器（智慧课程平台）：解析错了表现为"列表空 / 字段错位"，不报错；
   结构按 KMP 参考仓库的 fixture 推断，必须常驻钉住字段映射与下载拦截规则。 */
unitStep('课件解析器（scripts/tests/test-courseware-parser.mts）', 'npx', ['tsx', 'scripts/tests/test-courseware-parser.mts'])
/* 限流器纯函数：广度追踪器"计数必须随窗口过期"是**不可见**的生命周期 bug
   （初版用 Set 只增不减，把 NAT 出口永久封死），必须靠注入时钟的单测钉住。 */
unitStep('限流器（scripts/tests/test-rate-limit.mts）', 'npx', ['tsx', 'scripts/tests/test-rate-limit.mts'])
/* 安全策略：密码强度分散在 3 个调用点（注册/后台建号/后台重置），漏接一处就是弱口令后门；
   图片嗅探是"多层防御中的一层"，靠测试固定"伪装文件必被拒"的契约。 */
unitStep('安全策略·密码+图片嗅探（scripts/tests/test-security-policy.mts）', 'npx', ['tsx', 'scripts/tests/test-security-policy.mts'])
/* 安全响应头 / 健康检查载荷 / 监听地址：这三件事都是"改错了不会报错"的类型 ——
   漏一个头、把 version 又放回 /health、把 HOST 默认值写成 0.0.0.0，页面全都正常，
   只有专门去读响应头或从另一台机器 curl 才会发现。抽成纯函数在这里逐条钉住。
   其中 Permissions-Policy 与"健康详情只给令牌/本机"是 2026-10-27 新增的加固项。 */
unitStep('安全响应头+健康载荷+监听地址（scripts/tests/test-security-headers.mts）', 'npx', [
  'tsx', 'scripts/tests/test-security-headers.mts'
])
/* 学校证书链：2026-11-17 学校换证书后只下发叶子证书，Node 不做 AIA 抓取 →
   教务 SSO / CITEL 全线 UNABLE_TO_VERIFY_LEAF_SIGNATURE，五个应用同时失效，
   而服务端日志里只有一句"加密连接失败"。这里钉住三件事：
     ① 内置中间证书确实由受信根签发（不是凭空塞一张进来当信任锚）；
     ② 补装后信任库只增不减、重复调用幂等；
     ③ 缺失的站点真的能握手通过（--online 时真连，离线环境自动跳过）。 */
unitStep('学校证书链补装（scripts/tests/test-tls-trust.mts）', 'npx', ['tsx', 'scripts/tests/test-tls-trust.mts'])
/* 主机节流 + 物理在线人机验证（2026-11-24）：
     ① aa 的限流窗口实测「约 3 秒 8 个请求，超了立刻 503、几毫秒就回」——
        连打 12 次第 7 次起连续 503。策略写错不会报错，只会让用户在教务页面
        偶发看到「教务系统暂时不可用」，必须钉住串行 + 400ms 间隔 + 503 退避。
     ② 学校给 phyvlab 加了恒定的人机验证：服务端直接 POST 永远登不上，
        而旧代码把它报成「账号密码错」。这里钉住判定、验证页的注入面
        （captchaId 必须断言成 32 位十六进制）与挑战的单次/绑定/过期语义。 */
unitStep('主机节流+人机验证（scripts/tests/test-host-gate-captcha.mts）', 'npx', ['tsx', 'scripts/tests/test-host-gate-captcha.mts'])
/* nginx 加固：limit_conn / 认证独立限流桶 / 443 默认 server 拒握手 / OCSP stapling。
   这类"漏配"不会让 nginx 报错，只会让防护静默失效 —— 正是最需要字符串级回归的一类。
   真能不能被解析由部署时的 `nginx -t` 负责，两者互补。 */
unitStep('nginx 加固（scripts/tests/test-nginx-hardening.mts）', 'npx', ['tsx', 'scripts/tests/test-nginx-hardening.mts'])
/* 数据目录权限：线上实测库文件与 7 个历史快照都是 644、目录 755，同机任何用户
   都能把整库拷走。收紧之后最怕的是"匹配范围写歪"——漏掉 -wal（里面有最新写入）、
   漏掉 .db.gz 备份（压缩≠加密），或者写太松误伤运维自己放的 script/readme。
   这些错误都不会报错，只能靠文件名级的回归钉住。 */
unitStep('数据目录权限（scripts/tests/test-data-perms.mts）', 'npx', ['tsx', 'scripts/tests/test-data-perms.mts'])
/* 存量明文凭据清扫：加密落盘上线前的记录靠 readAccount() 惰性迁移收敛，而惰性迁移
   只覆盖"用户还会去点那个平台"的行 —— 线上实测 10 条里 4 条仍是明文，备份天天带走。
   启动清扫补上这个口子，最容易写错的三处（碰已加密行、抹掉空串哨兵、单行失败拖垮启动）
   都不会报错，只会静默损失数据，必须钉住。 */
unitStep('存量明文凭据清扫（scripts/tests/test-cred-plaintext-sweep.mts）', 'npx', ['tsx', 'scripts/tests/test-cred-plaintext-sweep.mts'])
unitStep('MIS 周次解析（scripts/tests/test-mis-weeks.mts）', 'npx', ['tsx', 'scripts/tests/test-mis-weeks.mts'])
/* 考试冲刺模式的时间窗口：教务抓来的考试常常没有结束时间，若实现把窗口算成 0 长度，
   表现是"考试一开始卡片就消失"——不报错，极难手工复现，必须钉住。 */
unitStep('考试时间窗口（scripts/tests/test-exam-window.mts）', 'npx', ['tsx', 'scripts/tests/test-exam-window.mts'])
/* 前端纯计算单测：周次展开/压缩、日期换算、DDL 紧急度、冲突判定、考试窗口。
   这些是"重构时最容易悄悄改坏"的部分，而 API 级回归完全覆盖不到它们
   （API 只验证服务端算得对不对，不验证前端展示用的那套换算）。
   期望值全部按当前实现的既有约定写，锁住行为而不是锁住"我以为的行为"。 */
unitStep('前端纯函数单测（scripts/tests/test-units.mts）', 'npx', ['tsx', 'scripts/tests/test-units.mts'])
/* 首页议程（模块 B）：课程 / 任务 / 考试合并成一条时间线。这里的错误全是静默的 ——
   考试与其生成的 DDL 不去重会出现两次、逾期项被未来课程挤下去、只有日期的任务
   按 00:00 算会早一天。纯函数，跑起来不到 1 秒，没有理由不常驻。 */
unitStep('首页议程纯函数（scripts/tests/test-agenda.mts）', 'npx', ['tsx', 'scripts/tests/test-agenda.mts'])
/* 手机通知的计划生成：整条链路里唯一“算错也不报错”的一段。
   第 N 周按线性推算会在放假周之后整体错位一周（闹钟响在没课的那天）；
   只有日期的 DDL 若按 00:00 算提前 2 小时，就变成前一天 22:00 半夜响铃。
   两个都是静默错误，且要等到国庆之后才复现，必须常驻回归。 */
unitStep('手机通知计划（scripts/tests/test-notify-plan.mts）', 'npx', [
  'tsx', 'scripts/tests/test-notify-plan.mts'
])
/* 渲染回归：算得对不等于画得出来。首页是"任一节点抛错就整树卸载"的结构，
   冲刺卡片里一个 Invalid Date / 解构 undefined 就会让整页变成深色空白。
   必须带 --tsconfig：tsx 只认字面名为 tsconfig.json 的文件，根目录没有，
   不指定就会退回经典 JSX 运行时并报 ReferenceError: React is not defined。 */
unitStep('考试卡片渲染（scripts/tests/test-exam-card-render.mts）', 'npx', [
  'tsx', '--tsconfig', 'web/tsconfig.json', 'scripts/tests/test-exam-card-render.mts'
])
/* 凭据加密对拍：拿小程序那份手写 RSA-OAEP 与 Node 原生 crypto 逐字节对齐。
   填充写错的表现是"偶尔登录失败"，靠点页面定位不到，必须常驻回归。 */
unitStep('凭据加密对拍（scripts/tests/test-cred-crypto.mjs）', 'node', ['scripts/tests/test-cred-crypto.mjs'])
/* 孤儿图片清理：论坛下架后帖子图片的引用来源只剩 feedbacks，
   漏掉一边会让用户的历史截图在 24 小时后被静默删除（不可逆），必须常驻回归。 */
unitStep('孤儿图片清理（scripts/tests/test-orphan-uploads.mts）', 'npx', ['tsx', 'scripts/tests/test-orphan-uploads.mts'])
/* 手写 SMTP 客户端的协议回归：多行应答解析 / STARTTLS 后重发 EHLO /
   AUTH PLAIN 与 LOGIN 两条分支 / 中文主题编码 / 未配置时静默跳过。
   TLS 两种模式依赖 openssl，缺失时脚本自行跳过并返回 0。 */
unitStep('SMTP 未配置降级（scripts/tests/test-smtp.mts unconfigured）', 'npx', [
  'tsx', 'scripts/tests/test-smtp.mts', 'unconfigured'
])
unitStep('SMTP 协议 · STARTTLS+AUTH LOGIN', 'npx', ['tsx', 'scripts/tests/test-smtp.mts', 'starttls-login'])
unitStep('SMTP 协议 · 隐式TLS+AUTH PLAIN', 'npx', ['tsx', 'scripts/tests/test-smtp.mts', 'secure-plain'])

/* ---------------- 2. 构建 ---------------- */
if (!skipBuild) step('build（server + web）', 'npm', ['run', 'build'])

if (!existsSync(join(ROOT, 'server', 'dist', 'index.cjs'))) {
  console.error('✗ 找不到 server/dist/index.cjs，请先构建（或去掉 --skip-build）')
  finish(1)
}

/* ---------------- 3. 起临时服务 ---------------- */
dataDir = mkdtempSync(join(tmpdir(), 'bjtu-verify-'))
console.log(`\n▶ 启动临时服务（PORT=${PORT}，临时数据目录=${dataDir}）`)
server = spawn(process.execPath, [join(ROOT, 'server', 'dist', 'index.cjs')], {
  env: {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(PORT),
    /* NODE_ENV 保持开发态：跳过注册验证码（测试需要），且不托管 web/dist */
    NODE_ENV: 'development',
    DISABLE_CAPTCHA: '1',
    /* 共同计划到点提醒：默认 5 分钟扫一次，回归等不起，调快（见 test-couple-plans.mjs 第 9 条） */
    PLAN_REMIND_INTERVAL_MS: '1500'
  },
  stdio: ['ignore', 'pipe', 'pipe']
})
server.stdout.on('data', (d) => process.stdout.write(`  [server] ${d}`))
server.stderr.on('data', (d) => process.stderr.write(`  [server] ${d}`))

if (!(await waitHealth())) {
  console.error('✗ 服务未在 30 秒内就绪')
  results.push({ name: '服务启动', ok: false })
  finish(1)
}
console.log('  服务已就绪')

/* ---------------- 4. 回归 ---------------- */
step('API 冒烟（scripts/smoke/smoke.mjs）', process.execPath, ['scripts/smoke/smoke.mjs', BASE])
/* 启动韧性端到端：真浏览器 + 真构建产物，屏蔽鉴权接口后断言 token 不被清、显示重试页。
   纯函数测试证明不了 App.tsx 真的调用了那套策略，所以这条必须真跑一遍。
   （已在旧构建上验证过它确实会失败——否则就是个假绿。） */
step('启动韧性端到端（scripts/tests/test-boot-resilience.mjs）', process.execPath, ['scripts/tests/test-boot-resilience.mjs'])
/* 多学期：必须带上临时库路径，才能覆盖「term IS NULL 老课程」与迁移前后对照这两条关键断言 */
step('多学期 API + 迁移（scripts/tests/test-terms-api.mjs）', process.execPath, [
  'scripts/tests/test-terms-api.mjs',
  BASE,
  join(dataDir, 'bjtu-helper.db')
])
step('周次过滤 API（scripts/tests/test-weeks-api.mjs）', process.execPath, ['scripts/tests/test-weeks-api.mjs', BASE])
/* 课程扩展字段（成绩占比/资料链接）：教务整表导入是 DELETE+INSERT，课程 id 全变，
   若导入时不按自然键把用户手写的备注捞回来，每次重新导入都会静默丢数据。 */
step('课程扩展字段 API（scripts/tests/test-course-extras-api.mjs）', process.execPath, [
  'scripts/tests/test-course-extras-api.mjs',
  BASE
])
/* 忘记密码（重置申请）：这是登不上去的人**最后一条退路**，三条性质必须常驻回归 ——
   不能变成账号枚举器（账号就是学号，能枚举=泄露学生名单）、批准必须幂等不可重放、
   匿名可提交但查看/批准仅限管理员。 */
step('密码重置申请 API（scripts/tests/test-password-reset-api.mjs）', process.execPath, [
  'scripts/tests/test-password-reset-api.mjs',
  BASE,
  join(dataDir, 'bjtu-helper.db')
])
/* 作业 → DDL 的中间那一层：纯函数与落库各有回归，但"前端拼的键 vs 服务端认的键"
   只有真起服务才暴露。两边拼法漂移的表现是逐条按钮点了没反应（不报错），
   而导出范围写反会把一堆已过期的作业灌进 DDL。需要临时库路径直接塞作业行 ——
   作业列表来自同步落库，测试里没有学校站点可打。 */
step('作业导入 DDL API（scripts/tests/test-ddl-api.mjs）', process.execPath, [
  'scripts/tests/test-ddl-api.mjs',
  BASE,
  join(dataDir, 'bjtu-helper.db')
])
/* 匿名登录通道自带服务与 mock 学校门户（占用 3995 / 4201-4203），因此不共用上面的 BASE */
step('匿名登录通道 + 教务登录（scripts/tests/test-auth-anon.mjs）', process.execPath, ['scripts/tests/test-auth-anon.mjs'])
/* 管理员建号 / 重置密码的凭据信封：全站唯一能写入"别人的密码"的入口，
   CRED_REQUIRE_ENCRYPTED=1 若在这两条路上留例外，这个开关就名不副实。
   自带服务（端口 3997 + 全新 DATA_DIR + CRED_REQUIRE_ENCRYPTED=1），不共用 BASE。 */
step('管理员凭据信封（scripts/tests/test-admin-cred-envelope.mjs）', process.execPath, [
  'scripts/tests/test-admin-cred-envelope.mjs'
])
/* 共同计划（情侣课表）：双人共享实体的"两边看到同一份数据"是**跨请求**性质，
   纯函数测不出来；状态机权限（发起人不能自己接受）、通知收件人、到点提醒的
   幂等闸都只有在真接口 + 真定时器上跑一遍才算数。需要临时库路径做 SQL 复核。 */
step(
  '共同计划端到端（scripts/tests/test-couple-plans.mjs）',
  process.execPath,
  ['scripts/tests/test-couple-plans.mjs', BASE],
  { DATA_DIR: dataDir }
)
step('课程评价阶段 2 API（scripts/tests/test-evaluations.mjs）', process.execPath, [
  'scripts/tests/test-evaluations.mjs',
  BASE,
  join(dataDir, 'bjtu-helper.db')
])

finish()
