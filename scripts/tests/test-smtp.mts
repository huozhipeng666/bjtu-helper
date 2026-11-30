/**
 * 手写 SMTP 客户端的协议回归测试。
 *
 * 为什么要测：smtp.ts 是从零手写的协议实现（为保持服务端"自包含单文件、零依赖"），
 * 里面有几处很容易写错、且错了只在真实发信时才暴露的地方：
 *   1. 多行应答的结束判定（`250-` 续行 vs `250 ` 结束行）—— 判错会让后续命令整体错位；
 *   2. STARTTLS 升级后必须重发 EHLO（升级前的能力列表不算数）；
 *   3. AUTH PLAIN 的一次往返 vs AUTH LOGIN 的两次往返；
 *   4. DATA 阶段必须用 CRLF.CRLF 收尾，正文是 base64（规避 dot-stuffing 与 UTF-8 编码问题）；
 *   5. 未配置 SMTP 时必须**静默跳过**而不是抛错 —— 发信是反馈流程的附加动作，
 *      配不上邮件不该让用户提交反馈失败。
 * 用一个假 SMTP 服务器把前四条逐一跑通，比"等上线后收不到邮件"划算得多。
 *
 * 用法（三种模式各跑一次；smtp.ts 会缓存配置，一个进程只能测一种）：
 *   npx tsx scripts/test-smtp.mts unconfigured      # 不依赖网络与证书
 *   npx tsx scripts/test-smtp.mts starttls-login    # 587 明文 + STARTTLS + AUTH LOGIN
 *   npx tsx scripts/test-smtp.mts secure-plain      # 465 隐式 TLS + AUTH PLAIN
 *
 * TLS 模式依赖 openssl 生成自签证书；没有 openssl 时这两种模式会跳过（返回 0），不阻断 CI。
 * 证书只用于本地回环，NODE_TLS_REJECT_UNAUTHORIZED=0 仅在本进程内生效。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createNetServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer as createTlsServer, TLSSocket } from 'node:tls'

const mode = process.argv[2] ?? 'unconfigured'
const AUTH_USER = 'sender@test.edu'
const AUTH_PASS = 'app-password'

let failed = 0
function expect(name: string, actual: unknown, want: unknown) {
  const ok = actual === want
  if (!ok) failed++
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok ? '' : `  实际=${JSON.stringify(actual)} 期望=${JSON.stringify(want)}`}`)
}
function finish() {
  console.log(failed === 0 ? '\n全部通过 ✅' : `\n${failed} 项失败 ❌`)
  process.exit(failed === 0 ? 0 : 1)
}

/* ---------------- 模式：未配置（不需要证书与服务器） ---------------- */
if (mode === 'unconfigured') {
  delete process.env.SMTP_HOST
  delete process.env.ADMIN_NOTIFY_EMAIL
  const { sendMail, isMailConfigured, mailStatus } = await import('../../server/src/smtp.js')
  expect('未配置时 isMailConfigured=false', isMailConfigured(), false)
  expect('未配置时 mailStatus.configured=false', mailStatus().configured, false)
  const r = await sendMail({ to: ['a@b.c'], subject: 'x', text: 'y' })
  expect('未配置时 sendMail 返回 sent=false（不抛错）', r.sent, false)
  expect('未配置时给出原因', typeof r.reason === 'string' && r.reason.length > 0, true)
  finish()
}

/* ---------------- TLS 模式：准备证书 ---------------- */
const certDir = mkdtempSync(join(tmpdir(), 'bjtu-smtp-cert-'))
try {
  execFileSync(
    'openssl',
    [
      'req', '-x509', '-newkey', 'rsa:2048',
      '-keyout', join(certDir, 'key.pem'),
      '-out', join(certDir, 'cert.pem'),
      '-days', '2', '-nodes',
      '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1'
    ],
    { stdio: 'ignore' }
  )
} catch {
  console.log('ℹ 未找到 openssl，跳过 SMTP TLS 协议测试（不影响其它校验）')
  rmSync(certDir, { recursive: true, force: true })
  process.exit(0)
}

const key = readFileSync(join(certDir, 'key.pem'))
const cert = readFileSync(join(certDir, 'cert.pem'))
/* 自签证书不会被 Node 默认信任；只在本测试进程内关掉校验 */
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'

/** 假服务器记录到的会话内容 */
const received = { from: '', rcpts: [] as string[], data: '', auth: '' }
const EXPECT_PLAIN = mode === 'secure-plain'

/**
 * 一轮 SMTP 会话（TLS 建立之后调用）。
 * 刻意**包含多行 EHLO 应答**（250- 续行），因为那正是最容易判错的地方。
 *
 * greet=false 用于 STARTTLS 升级后的第二次会话：真实 SMTP 在 TLS 握手完成后
 * **不再重发 220 欢迎语**，客户端会直接发 EHLO。多发一次会让客户端
 * 把欢迎语当成 EHLO 的应答（本测试第一版就是这么写错的）。
 */
function handleSession(socket: Socket | TLSSocket, alreadySecure: boolean, greet = true) {
  let buffer = ''
  let inData = false
  const dataLines: string[] = []
  /* AUTH LOGIN 是多轮交互，必须用状态机在**同一个** data 循环里推进。
     第一版用嵌套 socket.once('data') 写，结果它和外层循环抢同一个 socket：
     客户端发来的 base64 用户名被外层当成命令回了 502，认证直接失败。 */
  let authStage: 'none' | 'user' | 'pass' = 'none'
  let authUser = ''

  const send = (s: string) => socket.write(s + '\r\n')

  /* 两种模式各只声明一种认证方式，好把 PLAIN（一次往返）与 LOGIN（两次往返）
     两条分支都真正跑到。真实服务端通常两种都声明，客户端会优先 PLAIN。 */
  const authCap = EXPECT_PLAIN ? '250-AUTH PLAIN' : '250-AUTH LOGIN'
  const caps = alreadySecure
    ? ['250-SIZE 10485760', authCap, '250 SMTPUTF8']
    : ['250-STARTTLS', '250 SIZE 10485760']

  if (greet) send('220 fake.local ESMTP ready')

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    for (;;) {
      const idx = buffer.indexOf('\r\n')
      if (idx < 0) break
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)

      if (inData) {
        if (line === '.') {
          inData = false
          received.data = dataLines.join('\r\n')
          send('250 2.0.0 Ok: queued as FAKE123')
        } else {
          dataLines.push(line)
        }
        continue
      }

      /* AUTH LOGIN 的后续轮次：收到的这一行是 base64，不是命令 */
      if (authStage === 'user') {
        authUser = Buffer.from(line.trim(), 'base64').toString('utf8')
        authStage = 'pass'
        send('334 UGFzc3dvcmQ6')
        continue
      }
      if (authStage === 'pass') {
        const p = Buffer.from(line.trim(), 'base64').toString('utf8')
        authStage = 'none'
        if (authUser === AUTH_USER && p === AUTH_PASS) send('235 2.7.0 Authentication successful')
        else send('535 5.7.8 Authentication failed')
        continue
      }

      const upper = line.toUpperCase()
      if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
        for (const c of caps) send(c)
      } else if (upper.startsWith('STARTTLS')) {
        if (alreadySecure) {
          send('503 Already secure')
          continue
        }
        send('220 2.0.0 Ready to start TLS')
        // 升级为 TLS：从此刻起双方走加密通道
        socket.removeAllListeners('data')
        const tls = new TLSSocket(socket, { isServer: true, key, cert })
        tls.once('secure', () => {
          // 升级后重开会话处理（对应客户端应重发 EHLO）；不再发欢迎语
          handleSession(tls, true, false)
        })
        return
      } else if (upper.startsWith('AUTH PLAIN')) {
        received.auth = 'PLAIN'
        const token = line.split(' ')[2] ?? ''
        const decoded = Buffer.from(token, 'base64').toString('utf8')
        const [, u, p] = decoded.split('\u0000')
        if (u === AUTH_USER && p === AUTH_PASS) send('235 2.7.0 Authentication successful')
        else send('535 5.7.8 Authentication failed')
      } else if (upper.startsWith('AUTH LOGIN')) {
        received.auth = 'LOGIN'
        authStage = 'user'
        send('334 VXNlcm5hbWU6')
      } else if (upper.startsWith('MAIL FROM')) {
        received.from = line.replace(/^MAIL FROM:\s*/i, '')
        send('250 2.1.0 Ok')
      } else if (upper.startsWith('RCPT TO')) {
        received.rcpts.push(line.replace(/^RCPT TO:\s*/i, ''))
        send('250 2.1.5 Ok')
      } else if (upper === 'DATA') {
        inData = true
        dataLines.length = 0
        send('354 End data with <CR><LF>.<CR><LF>')
      } else if (upper.startsWith('QUIT')) {
        send('221 2.0.0 Bye')
        socket.end()
      } else {
        send('502 Command not implemented')
      }
    }
  })
}

const port = EXPECT_PLAIN ? 4465 : 4587
const server = EXPECT_PLAIN
  ? createTlsServer({ key, cert }, (s) => handleSession(s, true))
  : createNetServer((s) => handleSession(s, false))
await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))

/* 配置必须在 import smtp.ts **之前**设置：模块内会缓存解析结果 */
process.env.SMTP_HOST = '127.0.0.1'
process.env.SMTP_PORT = String(port)
process.env.SMTP_SECURE = EXPECT_PLAIN ? '1' : '0'
process.env.SMTP_USER = AUTH_USER
process.env.SMTP_PASS = AUTH_PASS
process.env.SMTP_FROM = AUTH_USER
process.env.ADMIN_NOTIFY_EMAIL = 'admin1@test.edu,admin2@test.edu'

const { sendMail, isMailConfigured, mailStatus } = await import('../../server/src/smtp.js')

console.log(`模式：${mode}（端口 ${port}）`)
expect('配置已识别', isMailConfigured(), true)
expect('mailStatus 收件人数（逗号分隔已拆分去重）', mailStatus().recipients, 2)

const subject = '新反馈 · Bug 报错 · 课表导入失败（中文主题）'
const body = '第一行\n第二行 . 以点开头的内容\n第三行'
const res = await sendMail({
  to: ['admin1@test.edu', 'admin2@test.edu'],
  subject,
  text: body,
  html: '<p>第一行</p>'
})

expect('发送成功', res.sent, true)
expect('MAIL FROM', received.from, `<${AUTH_USER}>`)
expect('RCPT TO 数量', received.rcpts.length, 2)
expect('RCPT TO 首个', received.rcpts[0], '<admin1@test.edu>')
expect('认证方式', received.auth, EXPECT_PLAIN ? 'PLAIN' : 'LOGIN')

/* DATA 是 base64 编码的 MIME，解码后核对主题与正文是否原样送达 */
const raw = received.data
const decodedParts = raw
  .split(/\r\n--/)
  .map((p) => {
    const i = p.indexOf('\r\n\r\n')
    if (i < 0) return ''
    const b64 = p.slice(i + 4).replace(/\s/g, '')
    try {
      return Buffer.from(b64, 'base64').toString('utf8')
    } catch {
      return ''
    }
  })
  .join('\n')

expect('主题做 RFC2047 编码（中文不乱码）', raw.includes('Subject: =?UTF-8?B?'), true)
expect('正文含第一行', decodedParts.includes('第一行'), true)
expect('以点开头的行未被 dot-stuffing 破坏', decodedParts.includes('第二行 . 以点开头的内容'), true)
expect('multipart 边界存在', raw.includes('multipart/alternative'), true)
expect('收件人头完整', raw.includes('To: admin1@test.edu, admin2@test.edu'), true)

server.close()
rmSync(certDir, { recursive: true, force: true })
finish()
