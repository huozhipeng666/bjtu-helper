#!/usr/bin/env node
/**
 * 给首页生成「App 界面截图」——自动造数据 + 真实渲染 + 多页截图。
 *
 * 为什么要有这个脚本：
 *   首页的主视觉与能力卡需要 App 的真实界面图。手工截图既不可复现（换台机器就没了），
 *   也没法在改版后重来一遍。这个脚本把「造数据 → 打开页面 → 切三个 tab → 截图」
 *   全流程固化，随时可以重跑。
 *
 * ⚠️ 截图性质说明（对外表述要说准，别写成"真机截图"）：
 *   这是**移动视口下的浏览器真实渲染截图**（390×844、DSF 2，等同常见手机分辨率），
 *   不是物理手机截的。对本项目而言两者几乎无差别：应用不含浏览器壳，字体走系统栈，
 *   页面上也没有任何"只在真机出现"的元素。但它终究不是真机，表述时应当说清。
 *
 * 数据写在**临时数据目录**里，不碰 server/data 的正式库 —— 所以必须把这个脚本
 * 指向一个用 `DATA_DIR=<临时目录>` 起起来的服务。
 *
 * 用法：
 *   node scripts/make-app-shots.mjs --base=http://127.0.0.1:3993 --out=web/public/shots
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const argv = process.argv.slice(2)
const BASE = argv.find((a) => a.startsWith('--base='))?.slice(7) ?? 'http://127.0.0.1:3993'
const OUT = argv.find((a) => a.startsWith('--out='))?.slice(6) ?? 'web/public/shots'
const WIDTH = 390
const HEIGHT = 844
const DSF = 2
const PORT = 9336

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
]
const exe = BROWSERS.find((p) => existsSync(p))
if (!exe) { console.error('找不到 Edge/Chrome'); process.exit(1) }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ---------------- 造数据：一份像样的真实课表 + 几条 DDL ---------------- */

const ALL_WEEKS = Array.from({ length: 16 }, (_, i) => i + 1)

/** 周一=1 … 周日=7；节次按学校作息 1-2 / 3-4 / 5-6 / 7-8 */
const COURSES = [
  { name: '高等数学A(上)', teacher: '王建国', location: '逸夫楼 305', dayOfWeek: 1, startPeriod: 1, endPeriod: 2, color: '#4f7cff', credits: 5, gradingPolicy: '平时 20% + 期中 30% + 期末 50%' },
  { name: '大学物理', teacher: '刘敏', location: '教学楼 201', dayOfWeek: 1, startPeriod: 5, endPeriod: 6, color: '#ff6b6b', credits: 4 },
  { name: '数据结构', teacher: '陈志远', location: '九教 402', dayOfWeek: 2, startPeriod: 3, endPeriod: 4, color: '#20c997', credits: 4 },
  { name: '大学英语', teacher: 'Sarah', location: '思源楼 112', dayOfWeek: 2, startPeriod: 7, endPeriod: 8, color: '#f783ac', credits: 2 },
  { name: '信号与系统', teacher: '李海涛', location: '思源楼 305', dayOfWeek: 3, startPeriod: 1, endPeriod: 2, color: '#845ef7', credits: 3, gradingPolicy: '平时出勤 30% + 大作业 30% + 期末 40%' },
  { name: '体育（篮球）', teacher: '赵鹏', location: '体育馆', dayOfWeek: 3, startPeriod: 7, endPeriod: 8, color: '#ffa94d', credits: 1 },
  { name: '概率论与数理统计', teacher: '孙立', location: '逸夫楼 208', dayOfWeek: 4, startPeriod: 1, endPeriod: 2, color: '#12b886', credits: 3 },
  { name: '马克思主义基本原理', teacher: '周雅', location: '教学楼 108', dayOfWeek: 4, startPeriod: 5, endPeriod: 6, color: '#ffd43b', credits: 3 },
  { name: '物理实验', teacher: '吴文', location: '物理实验中心', dayOfWeek: 5, startPeriod: 5, endPeriod: 8, color: '#4dabf7', credits: 1 }
].map((c) => ({ ...c, weekStart: 1, weekEnd: 16, weekType: 'all', weeks: ALL_WEEKS }))

/** 相对今天生成日期，保证截图里"今天截止/明天截止"这类状态必然出现 */
function isoFromToday(offsetDays) {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

const TASKS = [
  { title: '高数第三章习题 3.1-3.5', type: 'homework', dueDate: isoFromToday(0), dueTime: '22:00', priority: 'high', notes: '' },
  { title: '数据结构实验报告（链表）', type: 'homework', dueDate: isoFromToday(1), dueTime: '23:59', priority: 'high', notes: '需要附运行截图' },
  { title: '大学物理预习报告', type: 'homework', dueDate: isoFromToday(3), dueTime: '18:00', priority: 'medium', notes: '' },
  { title: '概率论与数理统计 期中考试', type: 'exam', dueDate: isoFromToday(6), dueTime: '14:00', priority: 'high', notes: '逸夫楼 208，闭卷' },
  { title: '交马原小组讨论记录', type: 'other', dueDate: isoFromToday(10), dueTime: '', priority: 'low', notes: '' }
]

/* ---------------- CDP ---------------- */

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

const profile = resolve(process.env.TEMP ?? '.', `bjtu-appshot-${Date.now()}`)
const browser = spawn(exe, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--window-size=${WIDTH},${HEIGHT}`, 'about:blank'
], { stdio: 'ignore' })

let cdp = null
try {
  let target = null
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250)
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    } catch { /* 等端口 */ }
  }
  if (!target) throw new Error('浏览器调试端口未就绪')

  cdp = await connect(target.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: DSF, mobile: true })

  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error(`页面求值异常：${JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails).slice(0, 300)}`)
    return r.result?.value
  }
  const waitMount = async () => {
    for (let i = 0; i < 40; i++) {
      if (await evaluate(`!!document.querySelector('#root')?.children.length`)) return
      await sleep(250)
    }
    throw new Error('#root 始终为空 —— 应用没渲染出来（base 地址对不对？服务起了吗？）')
  }

  console.log(`→ 打开 ${BASE}/app`)
  await cdp.send('Page.navigate', { url: `${BASE}/app` })
  await sleep(1200)
  await waitMount()
  console.log('  ✓ 应用已挂载（游客身份已自动创建）')

  /* 截图用的账号**必须正式注册**，不能用页面自动签发的游客身份。
     原因：游客态顶栏会出现「游客」徽标 + 「未登录 · 数据待保存」副标题，头像也退化成"游"字。
     这些是给真实用户看的状态提示，出现在官网配图里很掉价；注册后顶栏是「小霍 / 个人中心」，
     才是产品正常的样子。
     本机服务满足 NODE_ENV != production && DISABLE_CAPTCHA=1，所以注册可跳过验证码。 */
  const CRED = { username: 'demo_huo', password: 'Demo-bjtu-2026', nickname: '小交' }
  const post = (path, body, headers) =>
    fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

  let reg = await post('/api/auth/register', { ...CRED, confirmPassword: CRED.password })
  if (reg.status === 409) {
    // 同一个临时库上重跑脚本时会撞到"账号已存在"，退回登录即可
    reg = await post('/api/auth/login', { username: CRED.username, password: CRED.password })
  }
  if (!reg.ok) throw new Error(`准备演示账号失败 ${reg.status}: ${await reg.text()}`)
  const { token } = await reg.json()
  if (!token) throw new Error('注册/登录成功但没拿到 token')
  console.log(`  ✓ 演示账号就绪（${CRED.nickname} / ${CRED.username}），已实名登录态`)
  const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }

  /* 昵称一定要单独再写一次：账号可能上一轮已经注册过（走的是登录分支），
     那种情况下注册时传的 nickname 根本不会生效，截图里还是旧昵称。 */
  const prof = await fetch(`${BASE}/api/auth/profile`, {
    method: 'PUT', headers: H, body: JSON.stringify({ nickname: CRED.nickname })
  })
  if (!prof.ok) throw new Error(`更新演示昵称失败 ${prof.status}: ${await prof.text()}`)

  /* 1) 整表替换课表 */
  const r1 = await fetch(`${BASE}/api/courses/import-replace`, { method: 'POST', headers: H, body: JSON.stringify({ courses: COURSES }) })
  if (!r1.ok) throw new Error(`写入课表失败 ${r1.status}: ${await r1.text()}`)
  console.log(`  ✓ 已写入 ${COURSES.length} 门课程`)

  /* 2) 把任务挂到对应课程上（有课程名与配色，DDL 卡片才好看） */
  const list = await (await fetch(`${BASE}/api/courses`, { headers: H })).json()
  const byName = new Map((Array.isArray(list) ? list : list.courses ?? []).map((c) => [c.name, c.id]))
  const courseOfTask = {
    '高数第三章习题 3.1-3.5': '高等数学A(上)',
    '数据结构实验报告（链表）': '数据结构',
    '大学物理预习报告': '大学物理',
    '概率论与数理统计 期中考试': '概率论与数理统计',
    '交马原小组讨论记录': '马克思主义基本原理'
  }
  /* ⚠️ 任务接口是纯 INSERT，不像课表有 import-replace 那种整表替换 ——
     脚本重跑一次就会把同样的 5 条任务再插一遍。实测第二次跑出来的截图里
     「这周还剩 10 件」、同一条 DDL 在列表里出现两遍。先清空再写，保证可重复执行。 */
  const existing = await (await fetch(`${BASE}/api/tasks`, { headers: H })).json()
  const oldTasks = Array.isArray(existing) ? existing : existing.tasks ?? []
  for (const t of oldTasks) await fetch(`${BASE}/api/tasks/${t.id}`, { method: 'DELETE', headers: H })
  if (oldTasks.length) console.log(`  · 已清理 ${oldTasks.length} 条旧任务（保证幂等）`)

  for (const t of TASKS) {
    const courseId = byName.get(courseOfTask[t.title]) ?? null
    const r = await fetch(`${BASE}/api/tasks`, { method: 'POST', headers: H, body: JSON.stringify({ ...t, courseId }) })
    if (!r.ok) throw new Error(`写入任务失败 ${r.status}: ${await r.text()}`)
  }
  console.log(`  ✓ 已写入 ${TASKS.length} 条 DDL / 考试`)

  /* 3) 三个页面各截一张 */
  /* 页面此时用的还是自动签发的游客 token，先换成演示账号的，截图里才是登录态界面 */
  await evaluate(`localStorage.setItem('bjtu-token', ${JSON.stringify(token)})`)
  /* ⚠️ 必须先把「已引导」标记落库，否则注册账号首次进入会弹全屏新手指引浮层（
     App.tsx：!user.onboarded && !user.isGuest 时 setShowOnboarding(true)），
     整页被浮层盖住 —— 第一次跑就截到了一张满是引导文案的图。
     游客身份不会弹（isGuest 被排除），所以换成注册账号后这个问题才暴露出来。 */
  await fetch(`${BASE}/api/auth/onboarded`, { method: 'POST', headers: H, body: '{}' })
  await cdp.send('Page.reload')
  await sleep(1400)
  await waitMount()
  await sleep(600)

  /* 兜底：万一引导浮层还是出现了，点掉它（标记接口万一失效时靠这条救回来） */
  const dismissed = await evaluate(`(() => {
    const el = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === '开始使用');
    if (!el) return false;
    el.click();
    return true;
  })()`)
  if (dismissed) {
    console.log('  ⚠ 引导浮层出现了，已自动点掉（请检查 /api/auth/onboarded 是否生效）')
    await sleep(700)
  }

  const shots = [
    { file: 'week.png', labels: [] },
    /* 课表页刻意切到「周视图」再截：默认的日视图只显示当天两门课，
       而周视图是一整张三色课表格子，一眼就能看出"这是个课表工具"，比日视图有说服力得多。 */
    { file: 'schedule.png', labels: ['课表', '周视图'] },
    { file: 'ddl.png', labels: ['DDL'] }
  ]

  const clickText = async (label) => {
    const hit = await evaluate(`(() => {
      const label = ${JSON.stringify(label)};
      const same = [...document.querySelectorAll('*')].filter(e => (e.textContent || '').trim() === label);
      const inner = same[same.length - 1];
      if (!inner) return false;
      const target = inner.closest('button, a, [role="tab"], [tabindex]') || inner;
      target.click();
      return true;
    })()`)
    if (!hit) throw new Error(`没找到可点的元素：「${label}」`)
    await sleep(1100)
  }

  for (const s of shots) {
    for (const label of s.labels) await clickText(label)
    const img = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const out = resolve(OUT, s.file)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, Buffer.from(img.data, 'base64'))
    const text = await evaluate(`document.body.innerText.replace(/\\n{2,}/g,'\\n').slice(0,140)`)
    console.log(`  ✓ ${s.file}  ${WIDTH * DSF}×${HEIGHT * DSF}  首行：${text.split('\n')[0] ?? ''}`)
  }
} catch (err) {
  console.error(`✗ ${err.message}`)
  process.exitCode = 1
} finally {
  cdp?.close()
  browser.kill()
}
