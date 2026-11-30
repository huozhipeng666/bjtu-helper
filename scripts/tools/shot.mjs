#!/usr/bin/env node
/**
 * 真实浏览器截图工具（CDP 驱动，无第三方依赖）。
 *
 * 为什么需要它：
 *   本项目改过多次 UI，而"只验证 HTML 能下载 / JS 没报错"根本证明不了**界面长什么样** ——
 *   曾经因此把一次 React Hooks 崩溃误诊成 Service Worker 缓存问题，来回折腾了好几轮。
 *   这个脚本用系统自带的 Edge/Chrome 无头模式真实渲染、真实点击、真实截图，
 *   产出的 PNG 可以直接肉眼检查，是 UI 改动唯一可信的验收方式。
 *
 * 依赖：Node 22+ 内置的全局 WebSocket 与 fetch；系统已安装 Edge 或 Chrome。
 *
 * 用法：
 *   node scripts/shot.mjs <url> <输出png> [选项]
 * 选项：
 *   --click=<文本>      渲染完成后点击页面上第一个文本匹配的元素（可重复）
 *   --wait=<毫秒>       每步之间的等待（默认 900）
 *   --width/--height    视口尺寸（默认 430x932，贴近手机）
 *   --seed-course       先读 localStorage 里的 token，往该账号塞一门带成绩占比的课，
 *                       再重载 —— 用于让"课表卡片附注"这类需要数据才出现的 UI 可见
 *   --api=<base>        配合 --seed-course 使用的接口前缀（默认 http://localhost:5173/api）
 *   --ls=key=value      注入 localStorage 键值（可重复），注入后自动重载。
 *                       用于截"用户已保存偏好"下的界面，例：
 *                       --ls=bjtu-schedule-display={"compact":true}
 *   --ua=字符串         覆盖 User-Agent。截「App 壳里才出现」的界面用（壳的判据是
 *                       UA 里的 BjtuHelperApp/x.y），例：
 *                       --ua="Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile Safari/537.36 BjtuHelperApp/1.5"
 *   --keep              出错时保留浏览器进程，便于排查
 *   --ready=<选择器>    等待该选择器出现后再截图（默认 #root，即应用外壳）。
 *                       首页（landing.html）没有 #root，截首页要传 --ready=body.lp
 *   --eval=<js>         截图前执行一段 JS。全页截图（captureBeyondViewport）不会滚动页面，
 *                       因此滚动显隐的元素永远停在 opacity:0 —— 想截全页要先用
 *                       --eval="document.documentElement.classList.remove('lp-fx')" 关掉动效。
 *   --viewport          只截当前视口，不截整页。配合 --eval="scrollTo(0,N)" 可逐屏检查长页面
 *                       （整页截图在 2x 缩放下会非常大，长页面容易失败或糊到看不清）。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
]

const argv = process.argv.slice(2)
const url = argv.find((a) => !a.startsWith('--'))
const outPng = argv.filter((a) => !a.startsWith('--'))[1]
if (!url || !outPng) {
  console.error('用法: node scripts/shot.mjs <url> <out.png> [--click=文本] [--seed-course] [--width=430] [--height=932]')
  process.exit(1)
}

const clicks = argv.filter((a) => a.startsWith('--click=')).map((a) => a.slice(8))
/* 屏蔽某些 URL（例：--block 指向 api/auth/me），用于复现"接口不可用"时的界面。
   注意注释里别写出通配符形式的路径片段，其中的斜杠星号会提前闭合块注释。 */
const blocks = argv.filter((a) => a.startsWith('--block=')).map((a) => a.slice(8))
/** 注入 localStorage（--set-token=xxx），用于复现"已登录用户"的启动路径 */
const setToken = argv.find((a) => a.startsWith('--set-token='))?.slice(12)
/**
 * 注入任意 localStorage 键值（--ls=key=value，可重复），用于复现"用户已保存的偏好"。
 * 典型用途：`--ls=bjtu-schedule-display={"compact":true}` 截「紧凑视图」下的样子 ——
 * 这类偏好只在应用启动时读一次，靠 --eval 现场改是没用的（改完还得重载，而重载会
 * 把正在 await 的 eval 上下文一起干掉）。所以必须走"注入 → 重载 → 再截图"这条路。
 * 注意 value 里可以含 `=`，所以只按**第一个** `=` 切分。
 */
const lsSets = argv
  .filter((a) => a.startsWith('--ls='))
  .map((a) => {
    const raw = a.slice(5)
    const i = raw.indexOf('=')
    return i < 0 ? { key: raw, value: '' } : { key: raw.slice(0, i), value: raw.slice(i + 1) }
  })
const seedCourse = argv.includes('--seed-course')
const apiBase = argv.find((a) => a.startsWith('--api='))?.slice(6) ?? 'http://localhost:5173/api'
/* UA 覆盖：用来截「App 壳里才出现」的界面（如老版本更新提示条）。
   壳的判据是 UA 里的 `BjtuHelperApp/x.y`，浏览器里默认没有，必须模拟：
     --ua="... Chrome/120 Mobile Safari/537.36 BjtuHelperApp/1.5"
   注意本参数只影响 UA 字符串，不会真的具备原生桥（BjtuApp/BjtuDownload 都不存在），
   所以走的是"没有桥"的那条降级分支。 */
const uaOverride = argv.find((a) => a.startsWith('--ua='))?.slice(5) ?? ''
const width = Number(argv.find((a) => a.startsWith('--width='))?.slice(8) ?? 430)
const height = Number(argv.find((a) => a.startsWith('--height='))?.slice(9) ?? 932)
/* 就绪选择器：应用外壳是 #root，首页是 body.lp（landing.html 没有 #root）。
   等待策略统一成"该元素存在即视为就绪"，两个入口共用同一套脚本。 */
const readySel = argv.find((a) => a.startsWith('--ready='))?.slice(8) ?? '#root'
/* 视口宽到一定程度就按桌面模拟：移动模拟会关掉 hover 语义（(hover:hover) 为假），
   那样聚光、3D 倾斜这些只在桌面生效的效果永远截不出来，验不了。 */
const isMobile = width < 900
const STEP_WAIT = Number(argv.find((a) => a.startsWith('--wait='))?.slice(7) ?? 900)
const PORT = 9333

const exe = BROWSERS.find((p) => existsSync(p))
if (!exe) {
  console.error('找不到 Edge/Chrome 可执行文件')
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 极简 CDP 客户端：每个命令一个自增 id，按 id 配对响应 */
function connect(wsUrl) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve: ok, reject: bad } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? bad(new Error(JSON.stringify(msg.error))) : ok(msg.result)
      }
    })
    ws.addEventListener('error', rej)
    ws.addEventListener('open', () =>
      res({
        send(method, params = {}) {
          const myId = ++id
          return new Promise((ok, bad) => {
            pending.set(myId, { resolve: ok, reject: bad })
            ws.send(JSON.stringify({ id: myId, method, params }))
          })
        },
        close: () => ws.close()
      })
    )
  })
}

const profile = resolve(process.env.TEMP ?? '.', `bjtu-shot-${Date.now()}`)
const browser = spawn(
  exe,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`,
    'about:blank'
  ],
  { stdio: 'ignore' }
)

let cdp = null
try {
  /* 等调试端口就绪 */
  let target = null
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250)
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    } catch {
      /* 还没起来 */
    }
  }
  if (!target) throw new Error('浏览器调试端口未就绪')

  cdp = await connect(target.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')

  /* 用 Emulation 精确控制视口，保证截图尺寸与 CSS 像素一致 */
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 2,
    mobile: isMobile
  })

  /* UA 覆盖必须在导航之前设置，否则页面已经按默认 UA 完成首屏渲染 */
  if (uaOverride) {
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: uaOverride })
  }

  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    return r.result?.value
  }

  const isReady = () => evaluate(`!!document.querySelector(${JSON.stringify(readySel)})`)

  console.log(`→ 打开 ${url}`)
  await cdp.send('Page.navigate', { url })
  await sleep(STEP_WAIT)

  /* 等目标页面真正渲染：轮询就绪选择器是否出现 */
  let mounted = false
  for (let i = 0; i < 40 && !mounted; i++) {
    mounted = await isReady()
    if (!mounted) await sleep(250)
  }
  if (!mounted) throw new Error(`${readySel} 始终没有出现 —— 页面没有渲染出来`)
  console.log('  ✓ 页面已就绪')

  /* 注入 token / 偏好后再重载：模拟"已经登录的人"重新打开页面 */
  if (setToken || lsSets.length > 0) {
    await cdp.send('Network.enable')
    if (setToken) {
      await evaluate(`localStorage.setItem('bjtu-token', ${JSON.stringify(setToken)})`)
      console.log('  ✓ 已注入 token')
    }
    for (const s of lsSets) {
      await evaluate(`localStorage.setItem(${JSON.stringify(s.key)}, ${JSON.stringify(s.value)})`)
      console.log(`  ✓ 已注入 localStorage：${s.key} = ${s.value}`)
    }
  }

  if (blocks.length > 0) {
    await cdp.send('Network.enable')
    await cdp.send('Network.setBlockedURLs', { urls: blocks })
    console.log(`  ✓ 已屏蔽 ${blocks.join(', ')}`)
  }

  if (setToken || lsSets.length > 0 || blocks.length > 0) {
    await cdp.send('Page.reload')
    await sleep(STEP_WAIT)
    for (let i = 0; i < 40; i++) {
      if (await isReady()) break
      await sleep(250)
    }
    /* 退避重试 600+1200ms，等它走完再截图 */
    if (blocks.length > 0) await sleep(3000)
  }

  if (seedCourse) {
    const token = await evaluate(`localStorage.getItem('bjtu-token')`)
    if (!token) throw new Error('拿不到游客 token，无法塞数据')
    const body = {
      name: '信号与系统',
      teacher: '李老师',
      location: '思源楼 305',
      dayOfWeek: new Date().getDay() === 0 ? 7 : new Date().getDay(),
      weekStart: 1,
      weekEnd: 16,
      weekType: 'all',
      weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
      startPeriod: 1,
      endPeriod: 2,
      color: '#4f7cff',
      credits: 3,
      gradingPolicy: '平时出勤 30% + 大作业 30% + 期末 40%'
    }
    const res = await fetch(`${apiBase}/courses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body)
    })
    if (!res.ok) throw new Error(`塞课程失败：${res.status} ${await res.text()}`)
    console.log('  ✓ 已塞入一门带成绩占比的课（放在今天）')
    await cdp.send('Page.reload')
    await sleep(STEP_WAIT)
    for (let i = 0; i < 40; i++) {
      if (await isReady()) break
      await sleep(250)
    }
  }

  for (const text of clicks) {
    const ok = await evaluate(`(() => {
      const els = [...document.querySelectorAll('button, a, .filter-tab, .chip, .tab')]
      const el = els.find(e => e.textContent?.trim() === ${JSON.stringify(text)})
        || els.find(e => e.textContent?.includes(${JSON.stringify(text)}))
      if (!el) return false
      el.click()
      return true
    })()`)
    console.log(ok ? `  ✓ 点击「${text}」` : `  ✗ 没找到可点击的「${text}」`)
    await sleep(STEP_WAIT)
  }

  /* 截图前执行自定义 JS（--eval=...）。典型用途：关掉滚动显隐，
     因为全页截图不会滚动页面，未进入过视口的元素会一直停在 opacity:0。
     表达式可以返回 Promise（会被 await），返回值会打印出来，便于当断言用。 */
  const evalScript = argv.find((a) => a.startsWith('--eval='))?.slice(7)
  if (evalScript) {
    const out = await evaluate(evalScript)
    console.log(`  ✓ 已执行 --eval${out === undefined ? '' : ` → ${JSON.stringify(out)}`}`)
    await sleep(400)
  }

  const shot = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: !argv.includes('--viewport')
  })
  mkdirSync(dirname(resolve(outPng)), { recursive: true })
  writeFileSync(resolve(outPng), Buffer.from(shot.data, 'base64'))
  console.log(`✓ 截图已保存：${outPng}`)

  /* 顺带回报页面上的可见文本摘要，便于快速判断截到了什么 */
  const text = await evaluate(`document.body.innerText.replace(/\\n{2,}/g,'\\n').slice(0,600)`)
  console.log('\n--- 页面可见文本 ---\n' + text)
} catch (err) {
  console.error(`✗ ${err.message}`)
  process.exitCode = 1
} finally {
  cdp?.close()
  if (!argv.includes('--keep')) browser.kill()
}
