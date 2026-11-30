/**
 * 校园网中继端到端自测：本地起一个假服务器 + 真中继代理 + 真平台客户端。
 *
 * 为什么要这个脚本：中继链路有三段（服务器队列 → 代理 → 学校站点），
 * 任何一段断了，线上表现都只是「数据加载失败」。这个脚本在本机把三段串起来，
 * 用真实账号跑一遍，能立刻定位是「中继没连上」「代理发不出去」还是「页面改版了」。
 *
 * 用法（在校园网内运行）：
 *   PL_USER=<学号> PL_PASS=<口令> npx tsx scripts/test-campus-relay.mts
 *   PV_USER=... PV_PASS=... PD_USER=... PD_PASS=... npx tsx scripts/test-campus-relay.mts
 *
 * ⚠️ 账号口令一律走环境变量，**不要把真实值写进这个文件** ——
 *    它是个会被反复复制粘贴的调试脚本，写死一次就等于永久留在磁盘和 git 历史里。
 *    需要长期保存的口令放本地凭据库：scripts/cred-vault.py。
 *
 * 流程：
 *  1. 起 express（只挂 /poll 与 /result 两个路由，和线上同款处理器）；
 *  2. spawn `node scripts/campus-relay.mjs --server http://127.0.0.1:<port> --token test-token`；
 *  3. 等中继上线（GET 状态轮询），然后调三个平台的 verify + snapshot；
 *  4. 打印耗时与数据摘要，关掉代理退出。
 */
import express from 'express'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { campusRelayPoll, campusRelayResult, relayStatus } from '../../server/src/campusRelay.js'
import { PlatformError } from '../../server/src/platformHttp.js'
import { fetchPhyVlabSnapshot, verifyPhyVlabAccount } from '../../server/src/platformPhyvlab.js'
import { fetchPhysicsLabSnapshot, verifyPhysicsLabAccount } from '../../server/src/platformPhysicslab.js'
import { fetchPhyDemoBookings, verifyPhyDemoAccount } from '../../server/src/platformPhydemo.js'

const TOKEN = 'test-token'
const PORT = 3199
process.env.CAMPUS_RELAY_TOKEN = TOKEN

const here = path.dirname(fileURLToPath(import.meta.url))
const agentPath = path.join(here, '..', 'ops', 'campus-relay.mjs')

const app = express()
app.use(express.json({ limit: '8mb' }))
app.post('/api/campus-relay/poll', async (req, res) => {
  await campusRelayPoll(req, res)
})
app.post('/api/campus-relay/result', (req, res) => {
  campusRelayResult(req, res)
})

const server = app.listen(PORT, '127.0.0.1')

const agent = spawn(process.execPath, [agentPath, '--server', `http://127.0.0.1:${PORT}`, '--token', TOKEN], {
  stdio: ['ignore', 'pipe', 'pipe']
})
agent.stdout.on('data', (d: Buffer) => process.stdout.write(`  [agent] ${d}`))
agent.stderr.on('data', (d: Buffer) => process.stderr.write(`  [agent!] ${d}`))

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitOnline(timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (relayStatus().online) return true
    await sleep(300)
  }
  return false
}

function describe(err: unknown): string {
  if (err instanceof PlatformError) return `[${err.code}] ${err.message}`
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause
    return `${err.name}: ${err.message}${cause ? ` | cause=${cause.code ?? ''} ${cause.message ?? ''}` : ''}`
  }
  return String(err)
}

async function probe(
  label: string,
  cred: { username: string; password: string } | null,
  verify: (c: { username: string; password: string }) => Promise<void>,
  fetchAll: (userId: number, c: { username: string; password: string }) => Promise<unknown>
): Promise<void> {
  console.log(`\n=== ${label} ===`)
  if (!cred) {
    console.log('跳过：未提供凭据')
    return
  }
  const t0 = Date.now()
  try {
    await verify(cred)
    console.log(`登录探测 OK（经中继，${Date.now() - t0}ms）`)
  } catch (err) {
    console.log(`登录探测 FAIL（${Date.now() - t0}ms）→ ${describe(err)}`)
    return
  }
  const t1 = Date.now()
  try {
    const data = await fetchAll(1, cred)
    console.log(`数据拉取 OK（${Date.now() - t1}ms）：${JSON.stringify(data).slice(0, 500)}`)
  } catch (err) {
    console.log(`数据拉取 FAIL（${Date.now() - t1}ms）→ ${describe(err)}`)
  }
}

try {
  console.log(`本地假服务器 127.0.0.1:${PORT}，等待中继上线…`)
  if (!(await waitOnline())) {
    console.log('❌ 中继未上线（看上面的 agent 日志）')
  } else {
    console.log(`✅ 中继已上线：${JSON.stringify(relayStatus())}`)
    const pv = process.env.PV_USER ? { username: process.env.PV_USER, password: process.env.PV_PASS ?? '' } : null
    const pl = process.env.PL_USER ? { username: process.env.PL_USER, password: process.env.PL_PASS ?? '' } : null
    const pd = process.env.PD_USER ? { username: process.env.PD_USER, password: process.env.PD_PASS ?? '' } : null
    await probe('物理在线 phyvlab', pv, verifyPhyVlabAccount, fetchPhyVlabSnapshot)
    await probe('物理实验 59.64.5.228', pl, verifyPhysicsLabAccount, fetchPhysicsLabSnapshot)
    await probe('演示实验 physpace', pd, verifyPhyDemoAccount, fetchPhyDemoBookings)
  }
} finally {
  agent.kill()
  server.close()
  await sleep(300)
  process.exit(0)
}
