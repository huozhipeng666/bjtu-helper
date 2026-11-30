#!/usr/bin/env node
/**
 * nginx 配置加固回归：node --import tsx scripts/test-nginx-hardening.mts（verify.mjs 里用 npx tsx 跑）
 *
 * ── 为什么是"读文件断字符串"而不是起 nginx ────────────────────────
 * 本机（Windows）没有 nginx，CI 里也不一定有。但这份配置要钉的性质几乎全是
 * **静态文本性质**：「有没有这一行」「有没有把 $remote_addr 写成追加」「有没有
 * 给 /api/auth/ 单独一个更严的桶」。这些用字符串断言就能完整覆盖，而且能在
 * 提交前几秒钟发现回退 —— 而"没写 limit_conn"这类遗漏不会让 nginx 报错，
 * 只会让防护静默失效，正好是最需要回归的一类。
 *
 * 真正能不能被 nginx 解析，靠部署时那条 `nginx -t`（deploy/publish 流程里已有），
 * 这里不重复造。两者是互补的：这里防"漏配"，那边防"配错语法"。
 *
 * 退出码：0 = 全绿。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

let pass = 0
let fail = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    failures.push(name)
    console.error(`  ❌ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

const ROOT = process.cwd()
const HTTPS = readFileSync(join(ROOT, 'deploy', 'nginx-server.conf'), 'utf8')
const HTTP = readFileSync(join(ROOT, 'deploy', 'nginx-server-http.conf'), 'utf8')

/** 去掉注释行，避免"注释里写了 limit_conn 就算通过"这种假绿 */
function code(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
}

const https = code(HTTPS)
const http = code(HTTP)

/**
 * 找出文本里所有顶层 `server { }` 块。
 *
 * 为什么要"配平括号"而不是正则：配置里 server 内还有 location/if 的花括号，
 * 正则匹配不到块的结尾，只能匹配到下一个 `}` —— 那是错的。
 * 也不建议「从 needle 往前找最近的 `server {`」：当 needle 是 `location ...`
 * 这种本身就是花括号块开头的串时，`lastIndexOf('{')` 会落在 location 自己的括号上。
 * 老老实实从文件头扫一遍、只在 depth 从 0→1 时认定"这是个顶层块"，最稳。
 */
function serverBlocks(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') {
      if (depth === 0) {
        /* 顶层块：往前看这一段声明是不是 server */
        const head = text.slice(Math.max(0, start < 0 ? i - 40 : start), i)
        if (/\bserver\s*$/.test(head)) start = i
        else start = -1
      }
      depth++
    } else if (ch === '}') {
      depth--
      if (depth === 0) {
        if (start >= 0) out.push(text.slice(start, i + 1))
        start = -1
      }
    }
  }
  return out
}

/** 取从 needle 开始的**那个花括号块**（用于断言某个 location 内部挂了什么）。
 *
 * 为什么不能复用 serverBlock()：它的第一优先级是"包含 needle 的 server 块"，
 * 而 location 一定在某个 server 块里 —— 于是拿回来的是整个 server，
 * 断言"这个 location 里没有 nodelay"就会被**隔壁** location 的 nodelay 命中，
 * 变成假红（实测踩过）。这里直接从 needle 处向内配平，只返回该 location 自身。 */
function locationBlock(text: string, needle: string): string {
  const at = text.indexOf(needle)
  if (at < 0) return ''
  const open = text.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') {
      depth--
      if (depth === 0) return text.slice(at, i + 1)
    }
  }
  return text.slice(at)
}

/** 取包含 needle 的那个 server 块；找不到返回 ''（让断言明确地失败） */
function serverBlock(text: string, needle: string): string {
  const hit = serverBlocks(text).find((b) => b.includes(needle))
  if (hit) return hit
  /* needle 本身是某个 location 的名字时，单独返回那个 location 块，
     方便断言"location 内部挂了什么"。 */
  const at = text.indexOf(needle)
  if (at < 0) return ''
  const open = text.indexOf('{', at)
  if (open < 0) return ''
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') {
      depth--
      if (depth === 0) return text.slice(at, i + 1)
    }
  }
  return text.slice(at)
}

console.log('\nnginx 加固回归\n')

/* ── 1. 连接数上限 ───────────────────────────────────────────────
   应用层的限流是"每分钟多少次请求"，管不了"一个 IP 同时挂 500 条慢连接"。
   慢连接（Slowloris / 长轮询刷子）能靠极低成本占满 worker 连接数，
   表现为整站所有人一起变慢 —— 这是 limit_req 完全看不见的维度。 */
console.log('【1】每 IP 并发连接上限（limit_conn）')
{
  check('https 配置定义了 limit_conn_zone', /limit_conn_zone\s+\$binary_remote_addr\s+zone=bjtu_conn:/.test(https))
  /* ⚠️ 必须用 `listen 443 ssl http2` 定位**业务块**：
     加了 default_server 兜底块之后，第一个含 `listen 443 ssl` 的块是兜底块，
     断言会在那里找 limit_conn 而假失败。兜底块刻意不写 limit_conn（它直接拒握手，
     请求根本进不了 HTTP 层，写了也是死配置）。 */
  check('https 业务 server 用了 limit_conn bjtu_conn',
    /limit_conn\s+bjtu_conn\s+\d+;/.test(serverBlock(https, 'listen 443 ssl http2')))
  check('http 过渡配置也定义了 limit_conn_zone', /limit_conn_zone\s+\$binary_remote_addr\s+zone=bjtu_conn:/.test(http))
  check('http 过渡配置也用了 limit_conn', /limit_conn\s+bjtu_conn\s+\d+;/.test(http))
}

/* ── 2. 认证接口独立、更严的限流桶 ────────────────────────────────
   /api/auth/* 是撞库的唯一入口。应用层按「IP+账号」限流，但攻击者换账号名
   就绕过了（IP 桶是 30/min，仍然允许每分钟 30 次不同账号的尝试）。
   nginx 层再叠一个更小的桶，让"换着账号试"的代价先撞到 nginx。
   注意 burst 要留出正常用户的余量：一个页面刷新可能并发打 captcha + login 两次。 */
console.log('\n【2】收凭据的接口挂独立严桶')
{
  check('定义了 bjtu_auth zone', /limit_req_zone\s+\$binary_remote_addr\s+zone=bjtu_auth:/.test(https))
  check('bjtu_auth 比 bjtu_anon 更严（rate 数值更小）', (() => {
    const anon = /zone=bjtu_anon:\S+\s+rate=(\d+)r\/m/.exec(https)
    const auth = /zone=bjtu_auth:\S+\s+rate=(\d+)r\/m/.exec(https)
    return !!anon && !!auth && Number(auth[1]) < Number(anon[1])
  })())

  /* 严桶必须挂在一组"只含收凭据端点"的正则 location 上。
     曾经写成 `location /api/auth/`（整个命名空间），线上日志里 /api/auth/me
     是认证命名空间下命中最多的一条 —— 5r/m 会把共用出口 IP 的宿舍/教学楼
     整片挡在门外。这条断言钉住"严桶≠整个 /api/auth/"。 */
  const strictLoc = /location\s+~\s+\^\/api\/auth\/\(([^)]*)\)\$/.exec(https)
  check('严桶挂在正则 location 上（而非整个 /api/auth/ 前缀）', !!strictLoc)
  const endpoints = (strictLoc?.[1] ?? '').split('|').filter(Boolean)
  check('严桶覆盖了 login', endpoints.includes('login'))
  check('严桶覆盖了 register', endpoints.includes('register'))
  check('严桶覆盖了 password-reset（撞库者会从重置入口试手机号/邮箱）', endpoints.includes('password-reset'))
  check('严桶覆盖了 mis/login（教务登录同样是密码入口）', endpoints.includes('mis/login'))
  /* 最容易误伤的读接口必须**不在**严桶里 */
  check('严桶不包含 /api/auth/me（每次打开 App 都打，包含会整楼 503）', !endpoints.includes('me'))
  check('严桶不包含 profile', !endpoints.includes('profile'))
  check('严桶不包含 captcha（验证码是正常流程第一步）', !endpoints.includes('captcha'))

  /* 严桶所在块确实挂了 bjtu_auth，且**必须** nodelay。
     ⚠️ 这里的方向被线上实测推翻过一次，记下来免得后人再改回去：
     第一版是 rate=5r/m + burst=8 且刻意不写 nodelay（"排队而不是直接 503，
     登录本来就该慢一点"）。上线后 20 连发实测：前 12 条 curl 直接超时返回 000，
     后 7 条才 503。算一下就明白——5r/m = 每 12 秒放一个，burst 里第 8 个请求
     要排 96 秒。低速率 + 排队 ≠ 变慢，而是**把客户端挂死**：用户看到的是转圈
     十几秒毫无反馈，比立刻收到一个"稍后再试"还糟；排队的连接还一直占着 worker。
     所以严的程度必须由 rate 值表达，不能由队列表达。 */
  const strictBlock = locationBlock(https, `location ~ ^/api/auth/(`)
  check('严桶块挂的是 bjtu_auth', /limit_req\s+zone=bjtu_auth/.test(strictBlock))
  check('严桶块带 nodelay（超限立刻 503，不排队挂死客户端）',
    /limit_req[^;]*nodelay/.test(strictBlock))
  check('严桶 burst 留了多人共用出口 IP 的余量（>=10）', (() => {
    const m = /limit_req[^;]*burst=(\d+)/.exec(strictBlock)
    return !!m && Number(m[1]) >= 10
  })())
  const wideBlock = locationBlock(https, 'location /api/auth/ {')
  check('前缀 /api/auth/ 退回 bjtu_anon 宽松桶', /limit_req\s+zone=bjtu_anon/.test(wideBlock))
  check('两个 auth location 都反代到 3001',
    /proxy_pass\s+http:\/\/127\.0\.0\.1:3001/.test(strictBlock) &&
    /proxy_pass\s+http:\/\/127\.0\.0\.1:3001/.test(wideBlock))

  /* 两份 conf 必须一致：一份严一份松，切换 HTTPS/HTTP 时防护就漂了。
     注意不能只比 rate —— burst/nodelay 漂了同样是防护漂。 */
  for (const [label, text] of [['https', https], ['http', http]] as const) {
    check(`${label} 也有同一组正则严桶`, /location\s+~\s+\^\/api\/auth\/\(login\|register\|/.test(text))
    const blk = locationBlock(text, 'location ~ ^/api/auth/(')
    check(`${label} 严桶参数与 https 版一致（rate/burst/nodelay 三项都钉）`,
      /zone=bjtu_auth/.test(blk) && /burst=15/.test(blk) && /nodelay/.test(blk))
    const zone = /zone=bjtu_auth:\S+\s+rate=(\d+)r\/m/.exec(text)
    check(`${label} bjtu_auth rate 是 15r/m（两份不能一个 5 一个 15）`, zone?.[1] === '15')
  }
}

/* ── 3. 443 的 default_server 兜底 ────────────────────────────────
   现在 443 只有 `server_name your-domain.com`，没有 default_server。
   于是「直接用 IP 访问 https」会落到这个唯一的 server 上、并且拿域名证书去握手 →
   证书名不匹配；更糟的是扫描器/爬虫夜里打过来的噪声流量全部落到业务配置里，
   被当成正常请求计入日志与限流桶。
   `ssl_reject_handshake on`（nginx 1.19.4+）让这类请求在 TLS 握手阶段就被拒，
   而且**不需要证书文件** —— 这正是它比"塞一张自签证书"好的地方。 */
console.log('\n【3】443 默认 server 兜底')
{
  check('存在 443 的 default_server 块', /listen\s+443\s+ssl\s+default_server/.test(https))
  check('默认块用 ssl_reject_handshake 直接拒绝握手', /ssl_reject_handshake\s+on;/.test(https))
  check('业务 server 不再是 default_server（避免与兜底块抢），且仍 listen 443 ssl',
    /listen\s+443\s+ssl(?!\s+default_server)[^;]*;/.test(https))
  /* 顺序有讲究：default_server 块要在业务块之后或之前都行，但两个块不能都声明
     default_server —— nginx 会报 "duplicate default server"。这条断言就是钉这个。 */
  const defaults = https.match(/listen\s+443\s+ssl\s+default_server/g) ?? []
  check('443 default_server 只声明一次', defaults.length === 1, `出现 ${defaults.length} 次`)
}

/* ── 4. OCSP stapling ────────────────────────────────────────────
   不开 stapling 时，客户端要自己去 CA 查吊销状态（多一次外部请求，而且那个
   请求在国内经常超时，浏览器就"软失败"放行）。开了之后由我们的 nginx 定期去取，
   客户端握手时直接拿到 —— 既快了，也让吊销检查真正生效。

   ⚠️ 线上实测到一个反例：配置全对，nginx 却打
       "ssl_stapling" ignored, no OCSP responder URL in the certificate
   —— Let's Encrypt 从 2025 年起签发的证书**不再带 AIA OCSP 地址**，于是这条
   指令在 LE 证书上一律空转。所以除了"写了没有"，这里还要钉住"写对了没有"：
   nginx -t 只报 warn 不报错，不主动看日志就会一直以为它生效着。
   保留指令是对的（换商业证书/未来 CA 恢复 OCSP 时立刻可用），
   但**不能**把它当成已生效的安全能力写进报告。 */
console.log('\n【4】OCSP stapling')
{
  check('ssl_stapling on', /ssl_stapling\s+on;/.test(https))
  check('ssl_stapling_verify on', /ssl_stapling_verify\s+on;/.test(https))
  check('配了 resolver（stapling 必须能自己解析 CA 的 OCSP 域名）', /resolver\s+\S+/.test(https))
  check('resolver 带 valid= 缓存参数（否则每 5 分钟一次外部 DNS）', /resolver\s+[^/]*valid=\d+s/.test(https))
  /* 注释里必须诚实标注"LE 证书下可能空转"，否则下一个人读配置会误判已生效。
     ⚠️ 这里必须用原始文本 HTTPS（带注释），不能用 code() 之后的 https ——
     注释已经被滤掉了，拿滤过的文本找注释永远找不到（第一版就错在这）。
     用宽松匹配（同一行内含 OCSP/stapling 与 空转/ignored/不生效 之一）。 */
  const staplingCaveat = HTTPS
    .split('\n')
    .filter((line) => /^\s*#/.test(line))
    .some((line) => /OCSP|stapling/i.test(line) && /空转|ignored|不生效|不发/.test(line))
  check('注释里说明了 LE 证书可能不发 OCSP 地址、该指令会空转', staplingCaveat)
}

/* ── 5. 转发头必须覆盖、不能追加 ──────────────────────────────────
   这条以前踩过：用 $proxy_add_x_forwarded_for 会把客户端自带的 XFF 留在最前面，
   攻击者填一个假 IP 就绕过了 Node 侧所有基于 IP 的限流（验证码 30/min、登录 30/min）。
   现在两份文件都改成了覆盖，这条断言防止将来"顺手改回去"。 */
console.log('\n【5】X-Forwarded-For 必须是覆盖而非追加')
{
  for (const [name, text] of [['https', https], ['http', http]] as const) {
    check(`${name} 配置里没有 $proxy_add_x_forwarded_for`,
      !text.includes('$proxy_add_x_forwarded_for'))
    check(`${name} 配置每处 XFF 都是 $remote_addr`,
      (text.match(/proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/g) ?? []).length >= 1)
  }
}

/* ── 6. 不该回退的既有加固 ──────────────────────────────────────── */
console.log('\n【6】既有加固不回退')
{
  check('两份配置都关闭 server_tokens', /server_tokens\s+off;/.test(https) && /server_tokens\s+off;/.test(http))
  check('两份配置都没有 server_tokens on', !/server_tokens\s+on/.test(https) && !/server_tokens\s+on/.test(http))
  check('https 仍下发 HSTS', /add_header\s+Strict-Transport-Security\s+"max-age=\d+"/.test(https))
  check('https 仍只允许 TLS1.2/1.3', /ssl_protocols\s+TLSv1\.2\s+TLSv1\.3;/.test(https))
  check('https 仍关闭 session ticket', /ssl_session_tickets\s+off;/.test(https))
  check('80 端口仍 301 跳到 https', /return\s+301\s+https:\/\//.test(serverBlock(https, 'listen 80')))
  check('日志仍用 token 掩码格式', /access_log\s+\S+\s+bjtu;/.test(https))
  check('匿名路径限流还在（calendar/uploads/download）',
    ['/api/calendar/', '/uploads/', '/download/'].every((p) => https.includes(`location ${p}`)))
  /* 注释里那句「web/src 目前仍是明文（全项目搜不到 credEnc）」已经过时：
     api.ts:21 早就 import 了 encryptCred，线上 CRED_REQUIRE_ENCRYPTED=1 也在生效。
     留着会误导下次改配置的人以为"还不能开严格态"。
     断言只钉那句明确的错误陈述，不限制"明文"这个词在哪出现 ——
     HSTS 段落里"降级到明文"是正确用法，不能误伤。 */
  check('不再保留"web/src 目前仍是明文 / 搜不到 credEnc"的过时注释',
    !/web\/src 目前仍是明文/.test(HTTPS) && !/全项目搜不到 credEnc/.test(HTTPS))
}

console.log('\n──────── 汇总 ────────')
console.log(`  通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  for (const f of failures) console.error(`  ✗ ${f}`)
  process.exit(1)
}
