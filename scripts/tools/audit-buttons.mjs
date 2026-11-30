// 量测页面上所有 .btn 的实际渲染尺寸，找出同一行里高度/字号不一致的按钮。
// 用法：node scripts/audit-buttons.mjs <baseUrl> <token> [应用名...]
// 依赖 CDP（复用 scripts/shot.mjs 的浏览器启动方式，但不截图）。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
]

const [baseUrl, token] = process.argv.slice(2)
if (!baseUrl) {
  console.error('用法: node scripts/audit-buttons.mjs <baseUrl> <token>')
  process.exit(1)
}

const browserPath = BROWSERS.find((p) => existsSync(p))
if (!browserPath) {
  console.error('没找到 Edge/Chrome')
  process.exit(1)
}

const PORT = 9222 + Math.floor(Math.random() * 400)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const userDataDir = `${process.env.TEMP || '/tmp'}/btn-audit-${Date.now()}`
const browser = spawn(browserPath, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${userDataDir}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--hide-scrollbars'
])

let cdp = null
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let id = 0
    const pending = new Map()
    ws.addEventListener('open', () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((res, rej) => {
            const mid = ++id
            pending.set(mid, { res, rej })
            ws.send(JSON.stringify({ id: mid, method, params }))
          }),
        close: () => ws.close()
      })
    )
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result)
      }
    })
    ws.addEventListener('error', () => reject(new Error('CDP 连接失败')))
  })
}

/** 在页面里量测所有 .btn：按视觉行分组，报告同一行内高度或字号不一致的按钮 */
const MEASURE = `(() => {
  const btns = [...document.querySelectorAll('.btn')]
  const rows = new Map()
  for (const b of btns) {
    const r = b.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    const cs = getComputedStyle(b)
    // 用垂直中心四舍五入到 4px 网格作为"同一行"的判据
    const key = Math.round((r.top + r.height / 2) / 4)
    if (!rows.has(key)) rows.set(key, [])
    rows.get(key).push({
      text: (b.textContent || '').trim().slice(0, 14),
      cls: b.className,
      h: +r.height.toFixed(2),
      fs: cs.fontSize,
      pad: cs.padding,
      radius: cs.borderRadius,
      borderW: cs.borderTopWidth
    })
  }
  const problems = []
  for (const [, list] of rows) {
    if (list.length < 2) continue
    const hs = [...new Set(list.map(x => x.h))]
    const fss = [...new Set(list.map(x => x.fs))]
    if (hs.length > 1 || fss.length > 1) problems.push(list)
  }
  return {
    total: btns.length,
    measured: [...rows.values()].reduce((n, l) => n + l.length, 0),
    problems
  }
})()`

try {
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
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 430,
    height: 932,
    deviceScaleFactor: 2,
    mobile: true
  })

  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    return r.result?.value
  }

  await cdp.send('Page.navigate', { url: baseUrl })
  await sleep(1500)
  if (token) {
    await evaluate(`localStorage.setItem('bjtu-token', ${JSON.stringify(token)})`)
    await cdp.send('Page.reload')
    await sleep(2000)
  }

  // 关掉新手指引，否则它会盖住界面
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.textContent?.includes('跳过'))
    if (b) b.click()
    return true
  })()`)
  await sleep(800)

  const apps = ['课程平台作业', '数据同步', '校园邮箱', '考试安排', '校历', '物理在线', '课件下载', 'CITEL', '成绩查询', '校园卡']
  let bad = 0
  let checked = 0

  /* 每个应用都从一次干净的重载开始 —— 应用间来回点击后「我的」页的
     内部状态（是否已展开应用列表）会残留，逐次重载最稳。 */
  const openApp = async (app) => {
    await cdp.send('Page.reload')
    await sleep(2000)
    await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent?.includes('跳过')); if(b) b.click(); return true })()`)
    await sleep(600)
    /* 重载后会停在上次打开的那个应用里（路由有持久化），
       必须连点返回直到主界面（.nav-tab 出现）才找得到「我的」。 */
    for (let i = 0; i < 6; i++) {
      const home = await evaluate(`!!document.querySelector('.nav-tab')`)
      if (home) break
      await evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find(e => e.getAttribute('aria-label') === '返回' || e.textContent?.trim() === '‹')
        if (b) { b.click(); return true }
        return false
      })()`)
      await sleep(700)
    }
    if (!(await evaluate(`!!document.querySelector('.nav-tab')`))) return { ok1: false, ok2: false, ok3: false }
    const ok1 = await evaluate(`(() => {
      const t = [...document.querySelectorAll('.nav-tab')].find(e => e.textContent?.trim() === '我的')
      if (!t) return false
      t.click()
      return true
    })()`)
    await sleep(1000)
    const ok2 = await evaluate(`(() => {
      /* 「我的」页的入口是 .pv-entry，文本形如
         「全部应用作业、成绩、课件、校园卡、校园网」——必须用前缀匹配，不能等值匹配 */
      const b = [...document.querySelectorAll('button, a, .pv-entry')].find(e => e.textContent?.trim().startsWith('全部应用'))
      if (!b) return false
      b.click()
      return true
    })()`)
    await sleep(1000)
    const ok3 = await evaluate(`(() => {
      const els = [...document.querySelectorAll('button, a')]
      const el = els.find(e => e.textContent?.trim() === ${JSON.stringify(app)})
        || els.find(e => e.textContent?.includes(${JSON.stringify(app)}))
      if (!el) return false
      el.click()
      return true
    })()`)
    await sleep(1600)
    return { ok1, ok2, ok3 }
  }

  for (const app of apps) {
    const nav = await openApp(app)
    if (!nav.ok3) {
      console.log(`- ${app}: 没找到入口 (我的=${nav.ok1} 全部应用=${nav.ok2})，跳过`)
      continue
    }
    const res = await evaluate(MEASURE)
    if (!res || res.measured === 0) {
      console.log(`- ${app}: 没有量到按钮`)
      continue
    }
    checked++
    const tag = res.problems.length === 0 ? 'OK  ' : 'FAIL'
    console.log(`${tag} ${app}: ${res.measured} 个按钮，${res.problems.length} 行不一致`)
    for (const row of res.problems) {
      bad++
      console.log('     行内明细:')
      for (const b of row) console.log(`       h=${b.h} fs=${b.fs} "${b.text}" [${b.cls}]`)
    }
  }
  console.log(`\n共检查 ${checked} 个应用`)
  console.log(bad === 0 ? '✅ 所有应用按钮尺寸一致' : `❌ ${bad} 行存在尺寸不一致`)
} catch (err) {
  console.error(`✗ ${err.message}`)
  process.exitCode = 1
} finally {
  cdp?.close()
  browser.kill()
}
