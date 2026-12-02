/**
 * 首页入口分流回归：逐项验证"谁会被送进应用、谁能看到官网"。
 *
 * 为什么必须实测而不是读代码判断：分流判定依赖 UA、localStorage、display-mode 三个信号，
 * 任何一处写错都**不会报错**，只会静默地把人送去错的页面 —— 老用户进不去应用，
 * 或者新访客永远看不到官网。这类"静默错向"只能靠打真实浏览器来固定。
 *
 * 用法（需要一个**以生产模式托管 web/dist** 的服务）：
 *   node scripts/test-landing-routing.mjs http://127.0.0.1:3992
 * 起该服务的命令见 docs/2026-10-05-首页路由切分与应用入口迁移.md 第六节。
 *
 * 判定规则（实现见 web/public/landing-redirect.js）：
 *   普通浏览器        → 永远看官网（只提示、不强制跳，避免回退键失效）
 *   Android WebView + 有登录态（旧版 App v1.1）→ 送进 /app
 *   自家 App 标记（BjtuHelperApp，v1.2+）      → 送进 /app
 *   已安装 PWA（display-mode: standalone）     → 送进 /app
 *
 * ⚠️ 用例 F（standalone）在本机**无法验证**：实测这台机器的 Edge 里
 *   `Emulation.setEmulatedMedia` 的 features 通道对 `display-mode` 不生效
 *   （同一通道的 prefers-color-scheme 是生效的，所以不是用法问题）。
 *   因此该用例标记为"未验证"而不是通过 —— 不把测不了的东西算成绿的。
 *   补充：该分支当前也走不到（PWA 需要 HTTPS，站点目前是明文 HTTP）；
 *   等 HTTPS 上线后，新 manifest 的 start_url 已是 /app，同样不会落到这个分支。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => existsSync(p))
const PORT = 9340
const BASE = process.argv[2] ?? 'http://127.0.0.1:3992'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const WV_UA = 'Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36'
const OUR_UA = WV_UA + ' BjtuHelperApp/1.2'

const browser = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, '--user-data-dir=' + process.env.TEMP + '/lp-redir', 'about:blank'], { stdio: 'ignore' })

let target = null
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250)
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  } catch { /* 等端口 */ }
}
if (!target) { console.error('调试端口未就绪'); process.exit(1) }

const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
await new Promise((r) => ws.addEventListener('open', r))
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
const evaluate = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')

/* 先开一次 /app 拿到一个真实 token（游客身份会自动签发），后面各用例复用它。
   ⚠️ 必须**轮询等待**而不是固定 sleep：打公网时首次加载要下载 100KB+ 的应用 JS，
   2.5 秒常常还没跑完，导致拿不到 token —— 后续用例会因为没有 token 而假通过或假失败
   （实测第一次打线上就踩到：C 用例因"无 token 可设"而失败，看着像产品 bug）。 */
await send('Network.setUserAgentOverride', { userAgent: DESKTOP_UA })
await send('Page.navigate', { url: `${BASE}/app` })
let token = ''
for (let i = 0; i < 40 && !token; i++) {
  await sleep(500)
  /* 会话改为 HttpOnly Cookie 后，应用写的是 bjtu-scope（不再是 bjtu-token），
     landing-redirect.js 对二者取或。这里也必须两个都读，否则永远拿不到 token，
     依赖登录态的用例会假失败。 */
  token = (await evaluate(`localStorage.getItem('bjtu-scope') || localStorage.getItem('bjtu-token')`)) || ''
}
console.log(`拿到测试 token：${token ? '有' : '无 —— 后续依赖登录态的用例无法验证'}`)

const CASES = [
  { name: 'A 普通浏览器 + 无登录态（新访客）', ua: DESKTOP_UA, token: false, expect: '/', display: null },
  { name: 'B 普通浏览器 + 有登录态（老用户）', ua: DESKTOP_UA, token: true, expect: '/', display: null },
  { name: 'C Android WebView + 有登录态（旧版 App）', ua: WV_UA, token: true, expect: '/app', display: null },
  { name: 'D Android WebView + 无登录态（微信新访客）', ua: WV_UA, token: false, expect: '/', display: null },
  { name: 'E 自家 App 标记 + 无登录态', ua: OUR_UA, token: false, expect: '/app', display: null },
  { name: 'F 已安装 PWA（standalone）', ua: DESKTOP_UA, token: false, expect: '/app', display: 'standalone', unverifiable: true },
  /* 应用内「我的 → 官网首页」指向的就是这个地址。必须验证它真的豁免跳转 ——
     否则点了会被分流脚本立刻弹回 /app，用户看到的是"点了没反应"。 */
  { name: 'G 旧版 App 上下文 + ?home=1（官网入口豁免）', ua: WV_UA, token: true, expect: '/', query: '?home=1' }
]

let pass = 0
let skipped = 0
for (const c of CASES) {
  await send('Network.setUserAgentOverride', { userAgent: c.ua })
  await send('Emulation.setEmulatedMedia', { features: c.display ? [{ name: 'display-mode', value: c.display }] : [] })
  /* 先回到 /app（同源）调整 localStorage，再去访问首页 —— 否则重定向脚本已经跑完了 */
  await send('Page.navigate', { url: `${BASE}/app` })
  await sleep(1200)
  /* 必须同时清 bjtu-scope：landing-redirect.js 对 scope/token 取或，
     只清 token 会让「无登录态」用例残留 scope，导致用例间互相污染。 */
  await evaluate(
    c.token && token
      ? `localStorage.setItem('bjtu-scope', 'e2e-scope');localStorage.setItem('bjtu-token', ${JSON.stringify(token)})`
      : `localStorage.removeItem('bjtu-scope');localStorage.removeItem('bjtu-token')`
  )
  await send('Page.navigate', { url: `${BASE}/${c.query ?? ''}` })
  await sleep(2200)
  const path = await evaluate(`location.pathname`)
  const banner = await evaluate(`!document.getElementById('inAppBar')?.hasAttribute('hidden')`)
  if (c.unverifiable) {
    skipped++
    console.log(`❔ ${c.name}\n     本机无法模拟 display-mode（见文件头说明），实际停留 = ${path}，不计入结论`)
    continue
  }
  const ok = path === c.expect
  if (ok) pass++
  console.log(`${ok ? '✅' : '❌'} ${c.name}\n     实际停留 = ${path}（期望 ${c.expect}）｜提示条 = ${banner ? '显示' : '隐藏'}`)
}

const total = CASES.length - skipped
console.log(`\n${pass}/${total} 通过${skipped ? `（另有 ${skipped} 项本机无法验证）` : ''}`)
ws.close()
browser.kill()
process.exitCode = pass === total ? 0 : 1
