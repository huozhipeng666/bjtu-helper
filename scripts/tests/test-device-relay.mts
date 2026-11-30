/**
 * 「设备直连」通道的端到端自测（不需要手机）。
 *
 * 用 Node 模拟 App 的原生桥：长轮询取任务 → 本地发请求 → 回传字节，
 * 同时触发一次平台快照，验证「手机在校园网内时，服务端能借手机的出口取数据」。
 *
 * 验证的是服务端 + 网页协议的整条链路（队列、用户归属、传输层选择、超时降级），
 * 不验证 Java 那一层（BjtuNetBridge）—— 那只能在真机上跑。
 *
 * 用法（在校园网内运行）：
 *   BJTU_TOKEN=<登录 token> npx tsx scripts/test-device-relay.mts physicslab
 *   BJTU_TOKEN=... BASE_URL=https://bjtuhelper.bond npx tsx scripts/test-device-relay.mts
 *
 * token 从哪来：浏览器登录后 localStorage 的 bjtu_token（或开发者工具里任意请求的
 * Authorization 头）。脚本只用它做「已登录用户」的身份，不碰密码。
 */
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'

const BASE = (process.env.BASE_URL ?? 'https://bjtuhelper.bond').replace(/\/+$/, '')
const TOKEN = process.env.BJTU_TOKEN ?? ''
const only = process.argv[2]

if (!TOKEN) {
  console.error('缺少 BJTU_TOKEN（登录后的 Bearer token）')
  process.exit(2)
}

function api(path: string, body: unknown, timeoutMs = 40_000): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(BASE + path)
    const payload = Buffer.from(JSON.stringify(body), 'utf8')
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          Authorization: `Bearer ${TOKEN}`
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json: any = null
          try { json = JSON.parse(text) } catch { /* 非 JSON */ }
          resolve({ status: res.statusCode ?? 0, json })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
    req.end(payload)
  })
}

interface DeviceResult {
  status: number
  headers: Record<string, unknown>
  bodyB64: string
  error?: string
}

/** 模拟原生桥：发一次请求，返回 status/headers/bodyB64 */
function perform(task: { url: string; method: string; headers: Record<string, string>; bodyB64: string | null }): Promise<DeviceResult> {
  return new Promise((resolve) => {
    const url = new URL(task.url)
    const isTls = url.protocol === 'https:'
    const lib = isTls ? https : http
    const body = task.bodyB64 ? Buffer.from(task.bodyB64, 'base64') : null
    const headers: Record<string, string | number> = { ...task.headers }
    if (body) headers['Content-Length'] = body.length
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (isTls ? 443 : 80),
        path: url.pathname + url.search,
        method: task.method || 'GET',
        headers,
        servername: isTls ? url.hostname : undefined,
        /* 物理在线的老 Apache 需要历史版本重协商 */
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
        timeout: 30_000
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            bodyB64: Buffer.concat(chunks).toString('base64')
          })
        })
      }
    )
    req.on('timeout', () => req.destroy(new Error('超时')))
    req.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code ?? ''
      resolve({ status: 0, headers: {}, bodyB64: '', error: `${code} ${err.message}`.trim() })
    })
    if (body) req.write(body)
    req.end()
  })
}

let stopped = false
let served = 0
const T0 = Date.now()

async function deviceLoop(): Promise<void> {
  while (!stopped) {
    let task: any = null
    try {
      const r = await api('/api/campus-relay/device/poll', { waitMs: 15_000 }, 30_000)
      if (r.status === 401) {
        console.error('token 无效或已过期')
        return
      }
      if (r.json === null) console.log(`  [poll 响应无法解析] HTTP ${r.status}`)
      task = r.json?.task ?? null
    } catch (err) {
      console.log(`  [poll 失败] ${(err as Error).message}`)
      await new Promise((r) => setTimeout(r, 1000))
      continue
    }
    if (stopped) break
    if (!task) continue
    const res = await perform(task)
    served++
    console.log(`  [device +${((Date.now() - T0) / 1000).toFixed(1)}s] ${task.method} ${task.url} → ${res.status} ${res.error ?? ''}`)
    try {
      const ack = await api('/api/campus-relay/device/result', { id: task.id, ...res })
      if (ack.status !== 200) console.log(`    ! 回传失败 HTTP ${ack.status}`)
    } catch (err) {
      console.log(`    ! 回传异常 ${(err as Error).message}`)
    }
  }
}

async function snapshot(platform: string): Promise<void> {
  const t0 = Date.now()
  const url = new URL(`${BASE}/api/platforms/${platform}/snapshot?force=1`)
  const res = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(
      { hostname: url.hostname, port: url.port || 443, path: url.pathname + url.search, method: 'GET', headers: { Authorization: `Bearer ${TOKEN}` }, timeout: 120_000 },
      (r) => {
        const chunks: Buffer[] = []
        r.on('data', (c) => chunks.push(c))
        r.on('end', () => resolve({ status: r.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('timeout', () => req.destroy(new Error('快照超时')))
    req.on('error', reject)
    req.end()
  })
  console.log(`\n=== ${platform} → HTTP ${res.status}（${Date.now() - t0}ms）`)
  console.log(res.text.slice(0, 300))
}

const loop = deviceLoop()
/* 等第一个 poll 抵达服务端，否则快照会先判「出口不在线」而直接报错 */
await new Promise((r) => setTimeout(r, 1500))

const platforms = only ? [only] : ['physicslab', 'phydemo', 'phyvlab']
for (const p of platforms) await snapshot(p)

stopped = true
await Promise.race([loop, new Promise((r) => setTimeout(r, 2000))])
console.log(`\n设备出口共处理 ${served} 个请求`)
process.exit(0)
