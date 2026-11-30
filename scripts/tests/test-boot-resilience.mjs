#!/usr/bin/env node
/**
 * 启动韧性端到端验证：npx tsx / node scripts/test-boot-resilience.mjs
 *
 * 验证的真实场景：用户带着有效 token 打开页面，**此时服务端鉴权请求失败**
 * （服务正在重启 / 网络抖动 / 被限流）。期望行为：
 *   ① 本地 token **不能被清掉**（这是曾经的真实事故：一次抖动就把人永久登出，且无法自愈）；
 *   ② 页面要明确告诉用户"登录状态没丢"，而不是甩到登录页让人以为账号没了；
 *   ③ 服务恢复后点「重试」能正常进入。
 *
 * 为什么必须端到端跑一遍：单元测试只能证明决策函数对，证明不了 App.tsx 真的调用了它。
 * 本项目已经吃过一次"单测全绿但接线错了"的亏（hooks 事故），所以关键路径都要真跑。
 *
 * 实现要点：用 CDP 的 Network.setBlockedURLs 精确让 /api/auth/me 失败，
 * 不去动真实服务进程，因此可与其他测试并行、无副作用。
 *
 * 前置：server/dist 已构建（verify.mjs 会先构建）。
 * 用法：node scripts/test-boot-resilience.mjs
 *   本脚本会**自己起一个临时服务**（独立端口 + 临时数据目录，跑完即删），
 *   不影响 server/data 里的真实数据，也不依赖是否有别的 dev 服务在跑。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const PORT = 3991
const ORIGIN = `http://127.0.0.1:${PORT}`
/**
 * ⚠️ 应用本体的地址是 `/app`，不是 `/`。
 * 2026-10-05 站点做了路由切分：`/` 是官网首页（纯静态 HTML，没有 React 根节点），
 * `/app` 才是 SPA。本脚本要等 React 挂载，因此必须打开 /app ——
 * 打开 `/` 会永远等不到 `#root`，且报错信息只说"未挂载"，极易被误诊成应用启动坏了。
 */
const APP_ORIGIN = `${ORIGIN}/app`
const API = `${ORIGIN}/api`

const BROWSERS = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
]
const CDP_PORT = 9334
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let passed = 0
const failures = []
function check(name, cond, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

const ROOT = resolve(process.cwd())
const bundle = join(ROOT, 'server', 'dist', 'index.cjs')
if (!existsSync(bundle)) {
  console.error(`找不到 ${bundle}，请先 npm run build`)
  process.exit(1)
}

const exe = BROWSERS.find((p) => existsSync(p))
if (!exe) {
  console.log('未找到 Edge/Chrome，跳过启动韧性测试（不算失败）')
  process.exit(0)
}

/* ---------------- 自起临时服务（含静态托管，才有页面可测） ---------------- */
function getTempBase() {
  const candidates = [process.env.TEMP, process.env.TMP, tmpdir(), ROOT].filter(Boolean)
  for (const c of candidates) {
    try {
      const p = join(c, 'bjtu-probe-' + Date.now())
      mkdtempSync(p)
      rmSync(p, { recursive: true, force: true })
      return c
    } catch {}
  }
  return '.'
}
const tempBase = getTempBase()
const dataDir = mkdtempSync(join(tempBase, 'bjtu-boot-'))
const profile = join(tempBase, `bjtu-boot-prof-${Date.now()}`)
const server = spawn(process.execPath, [bundle], {
  env: {
    ...process.env,
    NODE_ENV: 'production',
    SERVE_STATIC: '1',
    PORT: String(PORT),
    DATA_DIR: dataDir,
    DISABLE_CAPTCHA: '1'
  },
  stdio: ['ignore', 'ignore', 'ignore']
})

const cleanup = () => {
  if (!server.killed) server.kill()
  try {
    rmSync(dataDir, { recursive: true, force: true })
  } catch {
    /* Windows 上偶发占用，忽略 */
  }
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {}
}

let healthy = false
for (let i = 0; i < 60 && !healthy; i++) {
  await sleep(250)
  try {
    healthy = (await fetch(`${API}/health`)).ok
  } catch {
    /* 还没起来 */
  }
}
if (!healthy) {
  cleanup()
  console.error('临时服务未就绪')
  process.exit(1)
}
console.log(`▶ 临时服务已就绪 ${ORIGIN}（数据目录 ${dataDir}）`)

function connect(wsUrl) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    ws.addEventListener('message', (ev) => {
      try {
        const m = JSON.parse(ev.data)
        if (m.id && pending.has(m.id)) {
          const { resolve: ok, reject: bad, timer } = pending.get(m.id)
          clearTimeout(timer)
          pending.delete(m.id)
          m.error ? bad(new Error(JSON.stringify(m.error))) : ok(m.result)
        }
      } catch (err) {
        console.error('ws parse error:', err)
      }
    })
    ws.addEventListener('error', rej)
    ws.addEventListener('close', () => {
      for (const [cmdId, p] of pending) {
        clearTimeout(p.timer)
        p.reject(new Error(`WebSocket closed before response for cmd #${cmdId}`))
      }
      pending.clear()
    })
    ws.addEventListener('open', () =>
      res({
        send(method, params = {}) {
          const my = ++id
          return new Promise((ok, bad) => {
            const timer = setTimeout(() => {
              pending.delete(my)
              bad(new Error(`CDP command ${method} timed out after 10000ms`))
            }, 10000)
            pending.set(my, { resolve: ok, reject: bad, timer })
            ws.send(JSON.stringify({ id: my, method, params }))
          })
        },
        close: () => ws.close()
      })
    )
  })
}

/* 先拿一个真实可用的 token（游客即可，鉴权路径与真实账号完全同构） */
const guest = await (await fetch(`${API}/auth/guest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
if (!guest?.token) {
  cleanup()
  console.error('拿不到游客 token')
  process.exit(1)
}
console.log(`  已取得有效 token（user#${guest.user.id}）`)

const browser = spawn(
  exe,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-extensions',
    '--remote-allow-origins=*',
    '--no-first-run',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    'about:blank'
  ],
  { stdio: 'ignore' }
)

let cdp
let exitCode = 0
try {
  let target = null
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250)
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    } catch {
      /* 等端口 */
    }
  }
  if (!target) throw new Error('浏览器调试端口未就绪')

  cdp = await connect(target.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')

  const evalIn = async (expr) => (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value
  /* ⚠️ H5 之后登录态在 **HttpOnly Cookie（bjtu_sid）** 里，前端 JS 读不到，
     `localStorage.getItem('bjtu-token')` 永远是 null。所以"token 有没有被清掉"
     这类断言必须走 CDP 的 cookie 仓库，而不是页面里的 localStorage。
     （本地 localStorage 现在只剩 `bjtu-scope` 这种非凭据的分桶标识。） */
  const getSidCookie = async () => {
    const r = await cdp.send('Network.getCookies', { urls: [ORIGIN, APP_ORIGIN] })
    const c = (r?.cookies ?? []).find((x) => x.name === 'bjtu_sid')
    return c ? c.value : null
  }
  const setSidCookie = async (token) => {
    await cdp.send('Network.setCookie', {
      name: 'bjtu_sid',
      value: token,
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
      sameSite: 'Lax'
    })
  }
  /* ⚠️ 不能等「#root 有子节点」—— index.html 里现在带了启动骨架（.boot-app），
     HTML 一解析完 #root 就非空，比 React 挂载早几百毫秒。用它当挂载信号会让
     脚本在 React 还没跑起来时就往下走：注入 token 后立刻被 App 自己签发的游客
     token 覆盖，后续所有断言都错位（表现为"token 被清掉了"的假失败）。
     真正的挂载信号是应用自己的两个根：`.app`（主界面）或 `.auth-screen`（登录/失败页）。 */
  const waitMount = async (label) => {
    for (let i = 0; i < 60; i++) {
      const ready = await evalIn(`!document.querySelector('#root .boot-app') && !!document.querySelector('#root .app, #root .auth-screen')`)
      if (ready) return true
      await sleep(200)
    }
    console.log(`   （${label} 未在 12 秒内挂载）`)
    return false
  }

  /* --- 第 0 步：固定"路由契约" ---
     两个地址返回的都是 200 + text/html，接错了**不会报任何错**，只会在浏览器里
     静默显示错的那一页。所以这里必须显式断言，把契约焊死。 */
  await cdp.send('Page.navigate', { url: ORIGIN })
  await sleep(800)
  check('`/` 返回官网首页（body.lp）', await evalIn(`document.body.classList.contains('lp')`))
  check('`/` 不渲染应用根节点', (await evalIn(`!!document.querySelector('#root')`)) === false)
  check('`/` 带正确的页面标题', await evalIn(`document.title.includes('课表')`))

  /* --- 第 1 步：服务正常时打开应用本体，把有效会话写进 Cookie ---
     H5 之后会话是 HttpOnly Cookie，所以这里用 CDP 直接写 Cookie，
     而不是 `localStorage.setItem('bjtu-token', ...)`。 */
  await cdp.send('Page.navigate', { url: APP_ORIGIN })
  if (!await waitMount('首次加载')) throw new Error('应用首次加载失败')
  await setSidCookie(guest.token)
  check('已注入有效会话 Cookie', (await getSidCookie()) === guest.token)

  /* ⚠️ 注入会话后**必须让 App 带着这个会话正常启动一次**再往下走。
     第一步那次挂载用的是 App 自己签发的游客会话，写下的快照是按那次的分桶
     （`bjtu-scope`）记的，跟注入的会话不是同一个桶。若直接进入第 2 步
     （屏蔽接口后重载），readUserSnapshot() 取不到东西 → 走"无快照"路径 →
     显示重试页。这里多一次重载，等价于"用户上一次就是用这个账号成功打开过"。 */
  await cdp.send('Page.reload')
  if (!await waitMount('带会话正常启动')) throw new Error('带会话启动失败')
  await sleep(2000)
  check(
    '本次启动已写下该 token 的用户快照',
    (await evalIn(`Object.keys(localStorage).some(k => k.startsWith('bjtu-user-snapshot:'))`)) === true
  )

  /* --- 第 2 步：屏蔽鉴权接口，模拟"服务重启中 / 网络抖动 / 被限流" --- */
  await cdp.send('Network.setBlockedURLs', { urls: ['*/api/auth/me*', '*/api/auth/guest*'] })
  console.log('\n▶ 屏蔽 /api/auth/me 与 /api/auth/guest，模拟服务暂时不可用')
  await cdp.send('Page.reload')
  await waitMount('失败态加载')
  /* 退避重试是 600+1200ms，等它走完再断言 */
  await sleep(3500)

  const tokenAfter = await getSidCookie()
  const bodyText = await evalIn(`document.body.innerText`)

  check('★ 会话 Cookie 没有被清掉（本次事故的核心）', tokenAfter === guest.token, `实际=${tokenAfter === null ? 'null（被清了）' : `"${String(tokenAfter).slice(0, 12)}…"`}`)
  /* ⚠️ 2026-10-26 起这里的行为**故意变了**，断言也跟着改：
     只要 localStorage 里有这个 token 的用户快照（正常用过的设备必然有），
     启动时就用快照先把主界面画出来，`me()` 在后台跑 —— 它失败时不能再把
     已经进到界面里的人拽回"暂时没能加载"的整页。
     断言因此拆成两条，覆盖两种真实场景：
       ① 有快照（绝大多数：用户之前成功打开过）→ 应该**留在主界面**，token 不清；
       ② 没快照（换新设备/清过站点数据）→ 才显示重试页。
     第 2 步跑的正是 ①（第 1 步已经让 App 正常启动过一次，快照已写入）。 */
  check('★ 有快照时直接在主界面（不被拽回失败页）', !bodyText.includes('暂时没能加载'), bodyText.replace(/\n+/g, ' | ').slice(0, 140))
  check('★ 且主界面确实画出来了（不是空白/骨架）', /本周|课表|DDL/.test(bodyText), bodyText.replace(/\n+/g, ' | ').slice(0, 140))

  /* --- 第 2b 步：没有快照时必须退回「重试页」而不是登录页 ---
     这是"从没在这台设备上打开过"或"清过站点数据"的人遇到的路径。
     清掉快照 + token 后重新注入 token，就等于这个场景。 */
  console.log('\n▶ 清掉用户快照，模拟"这台设备上没有本地缓存"')
  await evalIn(`(() => {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && k.startsWith('bjtu-user-snapshot:')) localStorage.removeItem(k)
    }
    return true
  })()`)
  await cdp.send('Page.reload')
  await waitMount('无快照失败态加载')
  await sleep(3500)
  const noSnapText = await evalIn(`document.body.innerText`)
  const noSnapToken = await getSidCookie()

  check('★ 无快照时会话 Cookie 仍未被清掉', noSnapToken === guest.token, `实际=${noSnapToken === null ? 'null（被清了）' : '有值'}`)
  check('★ 无快照时显示重试页，而不是登录页', noSnapText.includes('暂时没能加载'), noSnapText.replace(/\n+/g, ' | ').slice(0, 140))
  check('★ 文案明确安抚"账号与登录状态都还在"', noSnapText.includes('账号与登录状态都还在'))
  check('没有出现登录表单（那会让人以为账号没了）', !noSnapText.includes('注册新账号'))
  check('提供了「重试」按钮', noSnapText.includes('重试'))
  check('提供「使用其他账号登录」作为用户主动选择', noSnapText.includes('使用其他账号登录'))

  /* --- 第 3 步：恢复网络，点重试，应正常进入 --- */
  console.log('\n▶ 恢复接口访问并点击「重试」')
  await cdp.send('Network.setBlockedURLs', { urls: [] })
  const clicked = await evalIn(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === '重试')
    if (!b) return false
    b.click(); return true
  })()`)
  check('找到并点击了「重试」', clicked === true)
  await sleep(2500)

  const afterText = await evalIn(`document.body.innerText`)
  check('★ 重试后成功进入应用（不再是失败页）', !afterText.includes('暂时没能加载'))
  check('重试后仍保留同一会话', (await getSidCookie()) === guest.token)

  /* --- 第 4 步：注册一个新 bug 的回归 ——「使用其他账号登录」必须真的到登录页 ---
     曾经的实现是"清 token 后重跑启动流程"，而启动流程在无 token 时会**自动签发游客**，
     于是用户静默变成游客直接进了主界面，根本看不到登录页（网络不通时还会弹回失败页）。
     这里连"接口依旧不可用"的恶劣情况一起验证：按钮必须仍然把登录页露出来。
     ⚠️ 必须先清掉用户快照：本步要的是"失败页上的按钮"，而带快照时根本没有失败页
     （那正是第 2 步验证的新行为）。清掉快照才等价于"从没成功打开过的设备"。 */
  console.log('\n▶ 再次屏蔽接口，验证「使用其他账号登录」')
  await evalIn(`(() => {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && k.startsWith('bjtu-user-snapshot:')) localStorage.removeItem(k)
    }
    return true
  })()`)
  await cdp.send('Network.setBlockedURLs', { urls: ['*/api/auth/me*', '*/api/auth/guest*'] })
  await cdp.send('Page.reload')
  await waitMount('失败态二次加载')
  await sleep(3500)

  const clickedOther = await evalIn(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === '使用其他账号登录')
    if (!b) return false
    b.click(); return true
  })()`)
  check('找到并点击了「使用其他账号登录」', clickedOther === true)
  await sleep(2500)

  const loginText = await evalIn(`document.body.innerText`)
  check('★ 确实进入了登录页（而不是又弹回失败页）', loginText.includes('登录') && !loginText.includes('暂时没能加载'), loginText.replace(/\n+/g, ' | ').slice(0, 120))
  /* 2026-10-20 学校换成 sso.bjtu.edu.cn 之后，登录页把「找回账号 / 登录不上去」
     那一套独立入口合并进了主路径：现在默认视图就是「本校学生登录」
     （学号 + 统一身份认证密码）。断言跟着改成主路径的存在性 —— 盯的是
     "94% 的学号账号有没有入口"，而不是某一版的具体文案。 */
  check('★ 必须能看到「本校学生登录」主路径', loginText.includes('本校学生登录'), loginText.replace(/\n+/g, ' | ').slice(0, 120))
  check('★ 且没有被静默变成游客（应用主界面不应出现）', !loginText.includes('本周时间线'))

  /* --- 第 5 步：学号登录（本校学生主路径）的接线检查 ---
     这是 94% 账号（学号账号）唯一的登录方式，界面接线错了等于他们彻底回不来。
     服务端那条通道已由 test-auth-anon.mjs 覆盖；这里只验证网页端真的接上了：
     表单字段齐全、校验真的在跑。
     （不去真打学校门户：那需要 mock，且与"接线是否正确"无关。） */
  console.log('\n▶ 验证「学号登录」表单接线')

  const misText = await evalIn(`document.body.innerText`)
  check('★ 标题为「本校学生登录」', misText.includes('本校学生登录'), misText.replace(/\n+/g, ' | ').slice(0, 120))
  check('有学号输入框', misText.includes('学号'))
  check('★ 有「统一身份认证密码」输入框（这就是证明本人的凭据）', misText.includes('统一身份认证密码'))
  const hasSubmit = await evalIn(`(() => {
    const b = [...document.querySelectorAll('button[type=submit], button')].find(e => e.textContent.trim() === '登录')
    return !!b
  })()`)
  check('★ 有提交按钮「登录」', hasSubmit === true)

  /* 空表单提交必须被前端拦下（证明 handler 真的接上了，而不是个死按钮） */
  const submitted = await evalIn(`(() => {
    const b = [...document.querySelectorAll('button[type=submit], button')].find(e => e.textContent.trim() === '登录')
    if (!b) return false
    b.click(); return true
  })()`)
  await sleep(1200)
  const afterSubmit = await evalIn(`document.body.innerText`)
  check('点击提交后有响应（不是死按钮）', submitted === true)
  check(
    '★ 空表单被前端校验拦下并给出提示',
    afterSubmit.includes('请填写学号') || afterSubmit.includes('请填写统一身份认证密码') || afterSubmit.includes('验证码'),
    afterSubmit.replace(/\n+/g, ' | ').slice(0, 160)
  )
} catch (err) {
  console.error(`✗ ${err.message}`)
  exitCode = 1
} finally {
  cdp?.close()
  browser.kill()
  cleanup()
}

console.log('\n──────── 结果 ────────')
if (failures.length === 0 && exitCode === 0) {
  console.log(`通过 ${passed} 项，失败 0 项`)
  console.log('全部通过 ✅')
  process.exit(0)
}
console.log(`通过 ${passed} 项，失败 ${failures.length + (exitCode ? 1 : 0)} 项：`)
for (const f of failures) console.log(`  - ${f}`)
process.exit(1)
