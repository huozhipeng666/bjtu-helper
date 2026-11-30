/**
 * 校园网出口的**选择顺序**回归：npx tsx scripts/test-relay-priority.mts
 *
 * 为什么单独测：2026-10-22 线上出过一次「三个物理平台全线 503」，根因不是站点挂了，
 * 而是出口顺序错了 —— 用户的手机在蜂窝网上，App 的原生桥照样在线（它只是长轮询，
 * 跟能不能访问学校站点无关），于是所有任务都派给了手机，手机到物理实验站 / physpace
 * 的连接被学校防火墙拦掉；而校园网里的中继机器每 25s 取一次任务、一次都没取到，
 * 全程空转。
 *
 * 这类错误**不会报错**：服务端只会看到"上游不可用"，用户只会看到"系统暂时不可用"，
 * 没有任何一行日志指向"出口选错了"。所以必须把顺序钉成断言。
 *
 * ## 现在的顺序是「设备优先、中继机器兜底」（2026-10-22 下午定）
 *
 * 产品理由：这三个站点只对校园网开放，而用户自己就连在校园网里。手机出口不依赖
 * 任何一台常开电脑 —— 用户把笔记本关机，功能照样可用。
 *
 * 工程前提：必须靠「探活 + 熔断」挡住"手机在蜂窝网却仍然在线"的坑，
 * 否则就是上面那次 503 的翻版。所以下面的用例除了顺序，还专门钉住这两条：
 *   ④ 手机熔断后，后续任务**不再派给它**（否则每跳白等 40s）；
 *   ⑤ 探活（force）**能绕过熔断**重新用手机 —— 这是"用户连上校园网 WiFi
 *      点一下重试就好了"的唯一自愈路径，被熔断挡住的话用户会一直看到
 *      "请连接校园网 WiFi"，而他明明已经连了。
 *
 * 实现方式：不启真代理、不打学校站点，直接在本进程里扮演两个出口 ——
 * 调 `campusRelayPoll` / `deviceRelayPoll` 拿任务，再用 `campusRelayResult` /
 * `deviceRelayResult` 回一个**假的**响应体。测的是"任务派给了谁"，不是站点内容。
 */
import {
  campusRelayPoll,
  campusRelayResult,
  deviceRelayPoll,
  deviceRelayResult,
  relayFetch,
  resetCampusRelayForTest
} from '../../server/src/campusRelay'

const TOKEN = 'test-token'
process.env.CAMPUS_RELAY_TOKEN = TOKEN

const USER_ID = 42

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

/** 极简 req/res 替身：只需要 body 与 header，以及把 json 结果捕获下来 */
function makeReq(body: unknown, headers: Record<string, string> = {}) {
  return {
    body,
    header(name: string) {
      return headers[name.toLowerCase()]
    }
  } as never
}

function makeRes<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  const res = {
    json(value: T) {
      resolve(value)
      return res
    },
    status() {
      return res
    }
  }
  return { res: res as never, result: promise }
}

interface RelayTaskView {
  id: string
  url: string
  method: string
  /** 只在**有请求体**时才应该存在（见 campusRelay.RelayTask.bodyB64 的注释） */
  bodyB64?: string
}

/** 让某个出口"上线"并挂起一次取任务，返回它拿到的任务（没有任务则 waitMs 后为 null） */
async function pollOnce(
  kind: 'machine' | 'device',
  waitMs = 3000
): Promise<{ task: RelayTaskView | null }> {
  const { res, result } = makeRes<{ ok: boolean; task: RelayTaskView | null }>()
  if (kind === 'machine') {
    await campusRelayPoll(makeReq({ waitMs }, { 'x-relay-token': TOKEN }), res)
  } else {
    await deviceRelayPoll(makeReq({ waitMs }), res, USER_ID)
  }
  return result
}

function reply(kind: 'machine' | 'device', id: string, body: string, status = 200): void {
  const { res } = makeRes<{ ok: boolean }>()
  const payload = { id, status, headers: {}, bodyB64: Buffer.from(body, 'utf8').toString('base64') }
  if (kind === 'machine') campusRelayResult(makeReq(payload, { 'x-relay-token': TOKEN }), res)
  else deviceRelayResult(makeReq(payload), res, USER_ID)
}

/** 让出口失败：模拟"出口连不上站点"（原生桥的 status 0 + error） */
function replyFailure(kind: 'machine' | 'device', id: string, message = 'connect ECONNREFUSED'): void {
  const { res } = makeRes<{ ok: boolean }>()
  const payload = { id, status: 0, headers: {}, bodyB64: '', error: message }
  if (kind === 'machine') campusRelayResult(makeReq(payload, { 'x-relay-token': TOKEN }), res)
  else deviceRelayResult(makeReq(payload), res, USER_ID)
}

/**
 * 关键点：**"谁在轮询"就等于"谁在线"**（通道的 online 判据是最近一次心跳）。
 * 所以测试里"让某个出口不可用"的正确做法是**根本不替它轮询**，
 * 而不是轮询之后再断言 —— 后者会把通道重新点亮，测出来的结论是假的。
 */
const textOf = (b64: string): string => Buffer.from(b64, 'base64').toString('utf8')

/* ---------------- 用例 ---------------- */

console.log('\n▶ 两个出口都在线：必须走手机（用户自己就在校园网里）')
resetCampusRelayForTest()
{
  const devicePoll = pollOnce('device')
  const machinePoll = pollOnce('machine')
  const fetching = relayFetch({
    url: 'http://59.64.5.228/probe',
    method: 'GET',
    headers: {},
    userId: USER_ID
  })

  const deviceTask = await devicePoll
  check('任务派给手机（不是中继机器）', !!deviceTask.task)
  if (deviceTask.task) reply('device', deviceTask.task.id, 'served-by-device')

  const res = await fetching
  check('拿到的是手机出口的响应', textOf(res.bodyB64) === 'served-by-device', textOf(res.bodyB64))

  /* 机器那头必须始终没拿到任务（拿到就说明顺序又反了） */
  const machineTask = await machinePoll
  check('中继机器全程没有被派活', machineTask.task === null, JSON.stringify(machineTask.task))
}

console.log('\n▶ 手机不在线（没装 App / 页面没挂载）：退到中继机器')
resetCampusRelayForTest()
{
  const machinePoll = pollOnce('machine')
  const fetching = relayFetch({
    url: 'http://59.64.5.228/probe',
    method: 'GET',
    headers: {},
    userId: USER_ID
  })
  const machineTask = await machinePoll
  check('任务派给中继机器', !!machineTask.task)
  if (machineTask.task) reply('machine', machineTask.task.id, 'served-by-machine')
  const res = await fetching
  check('拿到的是机器出口的响应', textOf(res.bodyB64) === 'served-by-machine', textOf(res.bodyB64))
}

console.log('\n▶ 手机在蜂窝网（在线但连接层失败）：换中继机器再试一次')
resetCampusRelayForTest()
{
  const devicePoll = pollOnce('device')
  const machinePoll = pollOnce('machine')
  const fetching = relayFetch({
    url: 'http://physpace.bjtu.edu.cn:8089/phydemo/login',
    method: 'GET',
    headers: {},
    userId: USER_ID
  })

  const deviceTask = await devicePoll
  check('第一跳确实派给了手机', !!deviceTask.task)
  if (deviceTask.task) replyFailure('device', deviceTask.task.id)

  const machineTask = await machinePoll
  check('手机失败后自动降级到中继机器', !!machineTask.task)
  if (machineTask.task) reply('machine', machineTask.task.id, 'served-by-machine')

  const res = await fetching
  check('最终拿到的是机器出口的响应', textOf(res.bodyB64) === 'served-by-machine', textOf(res.bodyB64))
}

console.log('\n▶ 手机刚失败过（熔断中）：后续任务直接跳过它，不再白等 40s')
resetCampusRelayForTest()
{
  /* 先制造一次手机失败，把通道熔断掉 */
  {
    const devicePoll = pollOnce('device')
    const machinePoll = pollOnce('machine')
    const fetching = relayFetch({
      url: 'http://59.64.5.228/a',
      method: 'GET',
      headers: {},
      userId: USER_ID
    })
    const t = await devicePoll
    if (t.task) replyFailure('device', t.task.id)
    const m = await machinePoll
    if (m.task) reply('machine', m.task.id, 'served-by-machine')
    await fetching
  }

  /* 第二次：手机应该**一次都不被问到** */
  const devicePoll = pollOnce('device', 800)
  const machinePoll = pollOnce('machine')
  const fetching = relayFetch({
    url: 'http://59.64.5.228/b',
    method: 'GET',
    headers: {},
    userId: USER_ID
  })

  const machineTask = await machinePoll
  check('熔断后任务直接派给机器', !!machineTask.task)
  if (machineTask.task) reply('machine', machineTask.task.id, 'served-by-machine')

  const res = await fetching
  check('拿到的是机器出口的响应', textOf(res.bodyB64) === 'served-by-machine', textOf(res.bodyB64))

  const deviceTask = await devicePoll
  check('熔断期间手机没有被派活', deviceTask.task === null, JSON.stringify(deviceTask.task))
}

console.log('\n▶ 探活（force）能绕过熔断：用户连上校园网 WiFi 后点重试就能自愈')
resetCampusRelayForTest()
{
  /* 制造熔断 */
  {
    const devicePoll = pollOnce('device')
    const fetching = relayFetch({
      url: 'http://59.64.5.228/a',
      method: 'GET',
      headers: {},
      userId: USER_ID
    })
    const t = await devicePoll
    if (t.task) replyFailure('device', t.task.id)
    /* 没有机器兜底，这次必然失败 —— 正是"用户不在校园网"时的样子 */
    await fetching.catch(() => undefined)
  }

  /* 普通请求：手机仍被熔断，直接报错 */
  let plainFailed = false
  try {
    await relayFetch({
      url: 'http://59.64.5.228/b',
      method: 'GET',
      headers: {},
      timeoutMs: 400,
      userId: USER_ID
    })
  } catch {
    plainFailed = true
  }
  check('熔断期间普通请求不走手机', plainFailed)

  /* 探活请求：force 绕过熔断，重新问到手机 */
  const devicePoll = pollOnce('device')
  const probing = relayFetch({
    url: 'http://59.64.5.228/c',
    method: 'GET',
    headers: {},
    timeoutMs: 2000,
    userId: USER_ID,
    force: true
  })
  const deviceTask = await devicePoll
  check('探活请求重新派给手机', !!deviceTask.task)
  if (deviceTask.task) reply('device', deviceTask.task.id, 'served-by-device')
  const res = await probing
  check('探活拿到手机出口的响应', textOf(res.bodyB64) === 'served-by-device', textOf(res.bodyB64))

  /* 一次成功必须立刻解除熔断 */
  const devicePoll2 = pollOnce('device')
  const after = relayFetch({
    url: 'http://59.64.5.228/d',
    method: 'GET',
    headers: {},
    timeoutMs: 2000,
    userId: USER_ID
  })
  const t2 = await devicePoll2
  check('成功一次后熔断立刻解除', !!t2.task)
  if (t2.task) reply('device', t2.task.id, 'served-by-device')
  await after
}

console.log('\n▶ 一个出口都没上线：立刻报错，不要挂死')
resetCampusRelayForTest()
{
  const t0 = Date.now()
  let message = ''
  try {
    await relayFetch({
      url: 'http://59.64.5.228/probe',
      method: 'GET',
      headers: {},
      timeoutMs: 30_000,
      userId: USER_ID
    })
  } catch (err) {
    message = err instanceof Error ? err.message : String(err)
  }
  const elapsed = Date.now() - t0
  check('抛出可读错误而不是挂死', message.length > 0, message)
  check('错误文案指向校园网出口', /校园网|中继|出口/.test(message), message)
  check('毫秒级返回（没有等满超时）', elapsed < 1000, `${elapsed}ms`)
}

console.log('\n▶ 有出口在线但没人接单：超时并如实报错')
resetCampusRelayForTest()
{
  /* 机器先上线（拿到一次空任务），随后不再轮询 —— 之后的请求没人接，必须超时并报错 */
  await pollOnce('machine', 50)

  /* enqueue 的超时定时器是 unref 的（生产里有 HTTP server 撑着事件循环，这里没有），
     所以测试自己拿一个 interval 把循环按住，否则 await 永远等不到 reject */
  const keepAlive = setInterval(() => undefined, 500)
  let message = ''
  try {
    await relayFetch({
      url: 'http://59.64.5.228/probe',
      method: 'GET',
      headers: {},
      timeoutMs: 300,
      userId: USER_ID
    })
  } catch (err) {
    message = err instanceof Error ? err.message : String(err)
  } finally {
    clearInterval(keepAlive)
  }
  check('抛出可读错误而不是挂死', message.length > 0, message)
  check('错误文案指向校园网出口', /校园网|中继|出口/.test(message), message)
}

console.log('\n▶ GET 任务不能带 bodyB64 字段（安卓桥会因此把 GET 变成 POST）')
resetCampusRelayForTest()
{
  /* 2026-10-22 演示实验 405 的根因：服务端给 GET 任务写了 `bodyB64: null`，
     安卓 org.json 的 optString 把 JSON null 读成字符串 "null"，
     于是桥调了 setDoOutput(true)，HttpURLConnection 把 GET 悄悄改成 POST。
    物理实验站（ASP.NET）能容忍 POST，演示实验的预约页不能 —— 直接 405。 */
  const devicePoll = pollOnce('device')
  const fetching = relayFetch({
    url: 'http://59.64.5.228/probe',
    method: 'GET',
    headers: {},
    userId: USER_ID
  })
  const getTask = await devicePoll
  check('GET 任务里没有 bodyB64 这个键', !!getTask.task && !('bodyB64' in getTask.task), JSON.stringify(getTask.task))
  if (getTask.task) reply('device', getTask.task.id, 'ok')
  await fetching

  const devicePoll2 = pollOnce('device')
  const fetching2 = relayFetch({
    url: 'http://59.64.5.228/probe',
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'a=1',
    userId: USER_ID
  })
  const postTask = await devicePoll2
  check(
    'POST 任务带上了 bodyB64',
    typeof postTask.task?.bodyB64 === 'string' && postTask.task.bodyB64.length > 0,
    JSON.stringify(postTask.task)
  )
  if (postTask.task) reply('device', postTask.task.id, 'ok')
  await fetching2
}

console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
