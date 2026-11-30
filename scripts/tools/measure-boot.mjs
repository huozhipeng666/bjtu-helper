#!/usr/bin/env node
/**
 * 启动耗时测量（CDP 驱动，无第三方依赖）。
 *
 * 为什么需要它：讨论「打开 App 要 1 秒」时必须先有可复现的数字，否则优化只能靠猜。
 * 本脚本用无头 Edge/Chrome 真机渲染 /app，采集：
 *   1. 导航时间线（TTFB / DOMContentLoaded / load / FCP / LCP）
 *   2. 每个网络请求的起止与耗时（谁在首屏关键路径上）
 *   3. 应用真正「画出来」的时刻 —— 轮询到 #root 里出现 .app 或 auth-screen 为止
 *   4. 可选 CPU 降速（--cpu=4 模拟中低端手机）
 *
 * 用法：
 *   node scripts/measure-boot.mjs http://127.0.0.1:3999/app [--cpu=4] [--runs=3] [--net=slow]
 *   --net=slow 同时启用 4G 级限速（1.6Mbps 下行 / 40ms RTT）
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
]

const argv = process.argv.slice(2)
const url = argv.find((a) => !a.startsWith('--'))
if (!url) {
  console.error('用法: node scripts/measure-boot.mjs <url> [--cpu=4] [--runs=3] [--net=slow]')
  process.exit(1)
}
const cpu = Number(argv.find((a) => a.startsWith('--cpu='))?.slice(6) ?? 1)
const runs = Number(argv.find((a) => a.startsWith('--runs='))?.slice(7) ?? 1)
const slowNet = argv.includes('--net=slow')
const warm = argv.includes('--warm')
const PORT = 9400 + Math.floor(Math.random() * 300)

const exe = BROWSERS.find((p) => existsSync(p))
if (!exe) {
  console.error('找不到 Edge/Chrome 可执行文件')
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

async function measureOnce(profile) {
  const browser = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--window-size=430,932',
      'about:blank'
    ],
    { stdio: 'ignore' }
  )

  let cdp = null
  try {
    let target = null
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(200)
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
        target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      } catch {
        /* 还没起来 */
      }
    }
    if (!target) throw new Error('浏览器调试端口未就绪')

    cdp = await connect(target.webSocketDebuggerUrl)
    const send = (m, p = {}) => cdp.send(m, p)
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')

    await send('Emulation.setDeviceMetricsOverride', {
      width: 430,
      height: 932,
      deviceScaleFactor: 2,
      mobile: true
    })
    if (cpu > 1) await send('Emulation.setCPUThrottlingRate', { rate: cpu })
    if (slowNet) {
      await send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 40,
        downloadThroughput: (1.6 * 1024 * 1024) / 8,
        uploadThroughput: (750 * 1024) / 8
      })
    }

    /* 在导航**之前**注入页面内的里程碑记录器。
       为什么不用 CDP 轮询：#root 的每次变化都要经一次 Runtime.evaluate 往返（20ms 起），
       实测 markShell 因此比真实首帧（FP）晚 100ms 以上 —— 两个本该几乎同时发生的
       事件看起来差了半秒，会把人引向完全错误的优化方向。
       页面内 MutationObserver 在 DOM 变化的那一帧就记下 performance.now()，误差 ~0。
       记录器本身只写 window.__boot，不影响被测应用。 */
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        (() => {
          window.__boot = { shell: 0, app: 0, kind: '' };
          const probe = () => {
            const el = document.querySelector('#root');
            if (!el) return;
            if (!window.__boot.shell && el.querySelector('.boot-app')) {
              window.__boot.shell = performance.now();
            }
            if (!window.__boot.app) {
              const k = el.querySelector('.app') ? 'app' : el.querySelector('.auth-screen') ? 'auth' : '';
              if (k) { window.__boot.app = performance.now(); window.__boot.kind = k; }
            }
          };
          /* ⚠️ 必须观察 document 本身而不是 document.documentElement：
             这段脚本在"新文档创建"时执行，那时 <html> 还没解析出来，
             observe(null) 会直接抛错，整个记录器就静默失效（表现为两个里程碑恒为 0）。 */
          new MutationObserver(probe).observe(document, {
            childList: true, subtree: true, attributes: true
          });
          document.addEventListener('DOMContentLoaded', probe);
        })();
      `
    })

    const navStart = Date.now()
    await send('Page.navigate', { url })

    /* 只负责"等到应用出现"再取样，不再用轮询时刻当测量值。
       ⚠️ FCP 在这套改造之后会**变大**，这是正常的，不是退步：
       FCP（first-contentful-paint）只认文字/图片，纯色块骨架不算。改造前
       "加载中…"四个字就是 FCP，所以那个数字其实在衡量"占位文字出现得多早"，
       和用户体感无关。真正该看的是首次绘制（FP，含背景色）与 markShell。 */
    let markApp = 0
    let markShell = 0
    for (let i = 0; i < 600; i++) {
      const r = await send('Runtime.evaluate', {
        expression: `window.__boot || { shell: 0, app: 0 }`,
        returnByValue: true
      })
      const v = r.result?.value || {}
      markShell = Math.round(v.shell || 0)
      if (v.app) {
        markApp = Math.round(v.app)
        break
      }
      await sleep(20)
    }

    /* 再等一小会儿让 load / LCP 落定 */
    await sleep(600)

    const perf = await send('Runtime.evaluate', {
      expression: `(() => {
        const nav = performance.getEntriesByType('navigation')[0] || {};
        const paints = {};
        for (const p of performance.getEntriesByType('paint')) paints[p.name] = Math.round(p.startTime);
        const res = performance.getEntriesByType('resource').map((e) => ({
          name: e.name.replace(location.origin, ''),
          type: e.initiatorType,
          start: Math.round(e.startTime),
          dur: Math.round(e.duration),
          size: e.transferSize || 0
        }));
        let lcp = 0;
        try {
          const l = performance.getEntriesByType('largest-contentful-paint');
          if (l.length) lcp = Math.round(l[l.length - 1].startTime);
        } catch {}
        /* 应用自己打的 mark（main.tsx 的 js-eval / first-paint）：
           用来区分「HTML 到了但 JS 还没跑」「JS 跑完了但还没画」「画了但数据没到」三段。 */
        const marks = {};
        for (const m of performance.getEntriesByType('mark')) marks[m.name] = Math.round(m.startTime);
        return {
          ttfb: Math.round(nav.responseStart || 0),
          dcl: Math.round(nav.domContentLoadedEventEnd || 0),
          load: Math.round(nav.loadEventEnd || 0),
          paints, marks, lcp, res
        };
      })()`,
      returnByValue: true
    })

    return { markApp, markShell, ...(perf.result?.value || {}) }
  } finally {
    try {
      cdp?.close()
    } catch {
      /* ignore */
    }
    browser.kill()
  }
}

const all = []
for (let i = 0; i < runs; i++) {
  const profile = mkdtempSync(join(tmpdir(), 'bjtu-boot-'))
  try {
    if (warm) {
      /* 暖启动：同一个 profile 先跑一次（把 SW、HTTP 缓存、localStorage 里的
         token 与用户快照都写进去），然后丢掉结果、再跑一次 —— 第二次才是
         用户"从桌面图标再点一次"的真实场景。
         为什么必须分开测：冷启动时 localStorage 是空的，本地用户快照根本不存在，
         用冷启动的数字去评估快照收益会得到"毫无作用"的错误结论。 */
      await measureOnce(profile)
      await sleep(500)
      all.push(await measureOnce(profile))
    } else {
      all.push(await measureOnce(profile))
    }
  } finally {
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
  await sleep(300)
}

const avg = (k) => Math.round(all.reduce((s, r) => s + (r[k] || 0), 0) / all.length)
const avgPaint = (name) =>
  Math.round(all.reduce((s, r) => s + ((r.paints && r.paints[name]) || 0), 0) / all.length)
console.log(`\n=== 启动耗时（${url}，CPU x${cpu}${slowNet ? '，4G 限速' : ''}${warm ? '，暖启动' : '，冷启动'}，${runs} 次）===`)
console.log(`TTFB              ${avg('ttfb')} ms`)
/* FP = 屏幕上第一次出现**任何**非白像素（含纯色背景/骨架块）。
   改造后首帧是内联样式的骨架，只有 FP 能反映它；FCP 要等文字，会晚很多。 */
console.log(`首次绘制 FP        ${avgPaint('first-paint')} ms  <-- 骨架壳出现`)
console.log(`首次内容 FCP       ${avgPaint('first-contentful-paint')} ms  (要等文字，不再代表"看到东西")`)
console.log(`启动骨架出现        ${avg('markShell')} ms`)
console.log(`应用渲染完成        ${avg('markApp')} ms  <-- 真实界面（数据已到）`)
/* 应用内部打点：把「界面出来」拆成可控的三段，便于定位慢在哪一段 */
const avgMark = (name) => Math.round(all.reduce((s, r) => s + ((r.marks && r.marks[name]) || 0), 0) / all.length)
if (all.some((r) => r.marks && Object.keys(r.marks).length)) {
  console.log(`  ├ JS 求值完成     ${avgMark('js-eval')} ms`)
  console.log(`  └ 首帧回调        ${avgMark('first-paint')} ms`)
}
console.log(`DOMContentLoaded  ${avg('dcl')} ms`)
console.log(`load              ${avg('load')} ms`)
/* 逐次明细：启动耗时的方差很大（浏览器进程/磁盘缓存冷暖不一），
   平均值会把"某一次异常慢"藏起来，所以把每轮的数字也打出来。 */
if (all.length > 1) {
  console.log(
    `  逐次：` +
      all.map((r, i) => `#${i + 1} 骨架${r.markShell}/界面${r.markApp}ms`).join('  ')
  )
}

/* 资源明细（第一次运行的，按耗时排序，只看 >0ms 的） */
const r0 = all[0]
if (r0?.res) {
  console.log('\n--- 网络请求（按耗时） ---')
  for (const e of r0.res.sort((a, b) => b.dur - a.dur).slice(0, 20)) {
    console.log(`${String(e.start).padStart(5)}ms  +${String(e.dur).padStart(5)}ms  ${String(e.size).padStart(7)}B  ${e.type.padEnd(8)} ${e.name.slice(0, 90)}`)
  }
}
