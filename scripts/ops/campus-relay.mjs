#!/usr/bin/env node
/**
 * 校园网中继代理（campus relay agent）。
 *
 * ## 它是干什么的
 *
 * 物理在线（phyvlab）、物理实验（59.64.5.228，2026-10 前是 wlsy）、演示实验（physpace）
 * 这三个站点只对**校园网**开放。部署在公网的服务器到它们的 IP 全端口不通（学校防火墙按来源 IP
 * 放行），学校的 WebVPN 也直接拒绝公网机房 IP。所以需要一台「在校园网里」的机器
 * 主动连出来，替服务器发这些 HTTP 请求。
 *
 * 这个脚本就是那台机器上跑的东西：长轮询服务器取任务 → 本地发请求 → 回传字节。
 * 它**不解析任何页面内容**，只是字节管道；编码由服务端按平台解码。
 *
 * ## 用法
 *
 *   node scripts/campus-relay.mjs --token <CAMPUS_RELAY_TOKEN>
 *   node scripts/campus-relay.mjs --server https://bjtuhelper.bond --token xxx
 *
 * 也可以走环境变量：CAMPUS_RELAY_TOKEN / CAMPUS_RELAY_SERVER
 *
 * 建议挂在校园网内**常开**的机器上（实验室台式机、树莓派、NAS 都行）。
 * 机器一关，应用里三个物理功能就会提示「校园网中继不在线」。
 *
 * ## 为什么用 node:http 而不是 fetch
 *
 * 物理在线的 Apache 会请求「不安全的历史版本 TLS 重协商」，Node 内置 fetch
 * （undici）没暴露 secureOptions，握手会一直挂到超时。node:https 可以直接给
 * `SSL_OP_LEGACY_SERVER_CONNECT`，且要的就是原始字节，正好。
 */
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import crypto from 'node:crypto'

const VERSION = '1.0.0'
const POLL_WAIT_MS = 25_000

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) continue
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      out[key] = next
      i++
    } else {
      out[key] = 'true'
    }
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const SERVER = (args.server || process.env.CAMPUS_RELAY_SERVER || 'https://bjtuhelper.bond').replace(/\/+$/, '')
const TOKEN = args.token || process.env.CAMPUS_RELAY_TOKEN || ''

if (!TOKEN) {
  console.error('[relay] 缺少中继密钥。用法：node scripts/campus-relay.mjs --token <密钥>')
  process.exit(2)
}

function mask(token) {
  return token.length <= 8 ? '****' : `${token.slice(0, 4)}…${token.slice(-4)}`
}

function log(...parts) {
  console.log(`[relay ${new Date().toISOString().slice(11, 19)}]`, ...parts)
}

/** 向中继服务器发一个 JSON POST（服务器是 https 公网站点，走系统证书校验） */
function postJson(path, payload, timeoutMs = 40_000) {
  return new Promise((resolve, reject) => {
    const url = new URL(SERVER + path)
    const body = Buffer.from(JSON.stringify(payload), 'utf8')
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          'X-Relay-Token': TOKEN,
          'X-Relay-Version': VERSION
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let json = null
          try {
            json = JSON.parse(text)
          } catch {
            /* 非 JSON 一般是 nginx 的 502/413 页面 */
          }
          resolve({ status: res.statusCode || 0, json, text })
        })
      }
    )
    req.on('timeout', () => req.destroy(Object.assign(new Error('连接服务器超时'), { code: 'ETIMEDOUT' })))
    req.on('error', reject)
    req.end(body)
  })
}

/**
 * 复用的连接池。
 *
 * 学校站点首次建连常有几秒到十几秒的延迟（防火墙 SYN 代理 / 老设备握手慢），
 * 而一次快照要打十几次请求。开 keep-alive 后只有第一次付这个代价，
 * 后续请求直接复用连接 —— 物理在线一次快照从 1.4s 降到几百毫秒。
 */
const HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 8 })
const HTTPS_AGENT = new https.Agent({
  keepAlive: true,
  maxSockets: 8,
  /* 物理在线的老 Apache 需要历史版本重协商，否则握手挂死 */
  secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT
})

/**
 * 按任务要求访问学校站点。**不跟随重定向** —— 跳转由服务端逐跳处理，
 * 因为「登录成功」的判据本身就是 302 的 Location。
 */
function performRequest(task) {
  return new Promise((resolve, reject) => {
    const url = new URL(task.url)
    const isTls = url.protocol === 'https:'
    const lib = isTls ? https : http
    const body = task.bodyB64 ? Buffer.from(task.bodyB64, 'base64') : null
    const headers = { ...task.headers }
    if (body) headers['Content-Length'] = body.length

    const req = lib.request(
      {
        hostname: url.hostname,
        port: url.port || (isTls ? 443 : 80),
        path: url.pathname + url.search,
        method: task.method || 'GET',
        headers,
        agent: isTls ? HTTPS_AGENT : HTTP_AGENT,
        servername: isTls ? url.hostname : undefined,
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
        timeout: Math.min(task.timeoutMs || 45_000, 90_000)
      },
      (res) => {
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > 12 * 1024 * 1024) {
            req.destroy(Object.assign(new Error('响应体超过 12MB'), { code: 'BODY_TOO_LARGE' }))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          const outHeaders = {}
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) outHeaders[k] = v
          }
          resolve({ status: res.statusCode || 0, headers: outHeaders, body: Buffer.concat(chunks) })
        })
        res.on('error', reject)
      }
    )
    req.on('timeout', () => req.destroy(Object.assign(new Error('访问学校站点超时'), { code: 'ETIMEDOUT' })))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

/** 启动自检：不在校园网里就白跑，早点告诉人 */
function probeTcp(host, port, timeoutMs = 12_000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      resolve(false)
    }, timeoutMs)
    socket.on('connect', () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
}

async function selfCheck() {
  const targets = [
    /* 物理实验站 2026-10 从 wlsy.bjtu.edu.cn 迁到裸 IP 59.64.5.228 */
    ['59.64.5.228', 80],
    ['physpace.bjtu.edu.cn', 8089]
  ]
  const results = await Promise.all(targets.map(([h, p]) => probeTcp(h, p)))
  const ok = results.filter(Boolean).length
  if (ok === 0) {
    log('自检：TCP 探测未通过（学校站点首连延迟很常见，真实请求会自动重试；若一直失败说明不在校园网内）')
  } else if (ok < targets.length) {
    log(`自检：${ok}/${targets.length} 个学校站点 TCP 可达（首连慢属正常）`)
  } else {
    log(`自检通过：${ok}/${targets.length} 个学校站点可达`)
  }
}

async function main() {
  log(`中继代理 v${VERSION} 启动 → ${SERVER}（密钥 ${mask(TOKEN)}）`)
  await selfCheck()
  let idlePolls = 0
  let failures = 0

  for (;;) {
    let poll
    try {
      poll = await postJson('/api/campus-relay/poll', { token: TOKEN, waitMs: POLL_WAIT_MS })
      failures = 0
    } catch (err) {
      failures++
      const wait = Math.min(30_000, 2000 * failures)
      log(`取任务失败（${err.code || err.message}），${wait / 1000}s 后重试`)
      await new Promise((r) => setTimeout(r, wait))
      continue
    }

    if (poll.status === 401) {
      log('❌ 中继密钥被服务器拒绝（CAMPUS_RELAY_TOKEN 不匹配），10s 后重试')
      await new Promise((r) => setTimeout(r, 10_000))
      continue
    }
    if (poll.status !== 200) {
      log(`服务器返回 HTTP ${poll.status}，5s 后重试`)
      await new Promise((r) => setTimeout(r, 5000))
      continue
    }

    const task = poll.json?.task
    if (!task) {
      idlePolls++
      /* 每分钟打一条心跳，方便判断「进程还活着但没活干」 */
      if (idlePolls % 2 === 0) log('空闲中（已连接，等待任务）')
      continue
    }
    idlePolls = 0

    const started = Date.now()
    try {
      const res = await performRequest(task)
      await postJson('/api/campus-relay/result', {
        token: TOKEN,
        id: task.id,
        status: res.status,
        headers: res.headers,
        bodyB64: res.body.toString('base64')
      })
      log(`${task.method} ${task.url} → ${res.status}（${res.body.length}B，${Date.now() - started}ms）`)
    } catch (err) {
      const reason = `${err.code || ''} ${err.message || String(err)}`.trim()
      await postJson('/api/campus-relay/result', {
        token: TOKEN,
        id: task.id,
        status: 0,
        headers: {},
        bodyB64: '',
        error: reason
      }).catch(() => {})
      log(`❌ ${task.method} ${task.url} 失败：${reason}`)
    }
  }
}

process.on('SIGINT', () => {
  log('收到 Ctrl+C，退出')
  process.exit(0)
})

main().catch((err) => {
  console.error('[relay] 致命错误：', err)
  process.exit(1)
})
