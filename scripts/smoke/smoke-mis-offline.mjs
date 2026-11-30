/**
 * 验证「学校连不上」时用户看到的提示，而不是 500。
 *
 * 做法：把 MIS origin 指到一个必定连不上的地址（保留端口 9 discard），
 * 观察 /api/auth/mis/session 返回的 status 与文案。
 *
 * 运行：node scripts/smoke-mis-offline.mjs（需先 npm run build -w server）
 */
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const distEntry = join(here, '..', '..', 'server', 'dist', 'index.cjs')
const PORT = 47917
const BASE = `http://127.0.0.1:${PORT}`

const child = spawn(process.execPath, [distEntry], {
  env: {
    ...process.env,
    PORT: String(PORT),
    NODE_ENV: 'production',
    DISABLE_CAPTCHA: '1',
    // 不可路由的地址：连接会很快失败，模拟"学校门户连不上"
    MIS_MIS_ORIGIN: 'http://127.0.0.1:9'
  },
  stdio: ['ignore', 'pipe', 'pipe']
})

let log = ''
child.stdout.on('data', (d) => (log += d.toString()))
child.stderr.on('data', (d) => (log += d.toString()))

async function waitReady(timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/health`)
      if (r.ok) return true
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
}

try {
  if (!(await waitReady())) {
    console.error('服务未启动。日志：\n' + log)
    process.exit(1)
  }

  const r = await fetch(`${BASE}/api/auth/mis/session`)
  const j = await r.json().catch(() => ({}))
  const msg = String(j.error ?? '')

  console.log(`status=${r.status}`)
  console.log(`error=${msg}`)

  const checks = []
  checks.push(['不是 500', r.status !== 500, `status=${r.status}`])
  checks.push(['有可读的中文提示', msg.length > 0 && /[\u4e00-\u9fff]/.test(msg)])
  checks.push(['提到了网络/连接', /网络|连接|超时|维护/.test(msg)])
  checks.push(['没有暴露内部堆栈', !/at\s+\w+\s+\(|node:internal/.test(msg)])

  let bad = 0
  for (const [name, ok, detail] of checks) {
    if (!ok) bad++
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
  }
  if (bad > 0) process.exitCode = 1
  else console.log('\n[PASS] 学校连不上时用户拿到的是可行动的提示')
} finally {
  child.kill()
}
