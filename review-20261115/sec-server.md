# 服务端安全审查报告（2026-11-15）

- 审查对象：`D:\workbuddy_workspace\bjtuuuyyy\server`（Node.js 22+/Express 4/`node:sqlite`，入口 `server/src/index.ts`，6561 行）
- 审查方式：只读。未修改任何源码文件。本文档是唯一写入物。
- 基线：`npx tsc -p server/tsconfig.json --noEmit` 为 exit 0，故**不将类型问题计入本报告**。
- 结论摘要：**未发现可远程无凭据直接利用的高危漏洞**。认证链、IDOR、SQL 参数化、上传与附件下发、Cookie 属性这几条主线上，历史文档（`docs/安全评估_20261029.md` 的 S1/H1–H9/M1–M14）声称的修复**在当前代码中均可核实**。真正的问题是三类：**（a）昂贵上游接口几乎完全没有限流**、**（b）一处上游可控的出站请求末跳缺少 host 校验**、**（c）少数匿名/低成本接口缺少全局配额**。

---

## 1. 服务端安全模型概述

### 1.1 信任边界

```
浏览器/App ──TLS──> nginx ──HTTP──> Node(127.0.0.1:3001) ──> node:sqlite
                      │                    │
                      │                    ├──> 学校 SSO / 教务 AA / 智慧教学平台（校园网）
                      │                    ├──> 校园邮箱 Coremail
                      │                    ├──> 物理实验三平台（经手机中继）
                      │                    └──> 视觉识别 API（智谱等）
```

- **唯一的网络信任边界在 nginx**。Node 默认 `HOST=127.0.0.1`（`securityHeaders.ts:261-269` `resolveListenHost`，非法值一律回落环回），由 `deploy/nginx-server.conf` 反代。
- nginx 用 `$remote_addr` **覆盖** `X-Real-IP` / `X-Forwarded-For`（`deploy/nginx-server.conf:261/267`），因此应用侧 `req.ip` 与 `isSecureRequest()`（`index.ts:773-777`，读 `x-forwarded-proto`）的可信性完全建立在这条覆盖规则上。**这是全站限流与 Secure 判定的地基**，一旦有人把 nginx 改成追加式 XFF 或直连 3001，限流与 Secure 同时失效。
- `trust proxy` 缺省 `'loopback'`（`index.ts:221-224`）。

### 1.2 认证链路（三条并存）

| 链路 | 凭据 | 落库 | 说明 |
|---|---|---|---|
| 站内账号 | `POST /api/auth/login` | `users.password_hash` = `scrypt(salt:hash)`（`db.ts:950-966`） | 登录恒执行一次 `verifyPassword`（`TIMING_EQUALIZER_HASH`，`index.ts:1412-1465`）消除账号枚举时序 |
| 教务 SSO | `POST /api/auth/mis/login` | 不落库，仅会话池 `mis.ts` | 学号+教务密码 → CAS/SM2，成功后 `provisionStudentAccount` 建/接管本地账号 |
| 游客 | `POST /api/auth/guest` | `users.is_guest=1`，空 `password_hash` | 幂等；`requireRealUser`（`index.ts:950-955`）把游客挡在敏感接口外 |

会话本体：`createSession`（`db.ts:1547-1557`）→ `randomBytes(32).toString('hex')`，**入库只存 `sha256:` 哈希**（`db.ts:1523-1525`），TTL 30 天，登录态最多 5 条（`MAX_ACTIVE_SESSIONS`，LRU 淘汰）。旧明文行由 `resolveSessionKey`（`db.ts:1528-1541`）惰性升级。

令牌出口（`index.ts:679-705` `getToken`）：`Authorization: Bearer` 优先 → 回落 `bjtu_sid` Cookie。Cookie 属性（`index.ts:750-763`）：

```
Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax  [+ Secure 当 isSecureRequest()]
```
不设 `Domain`（host-only）。`readSessionCookie`（`index.ts:717-729`）只接受 `/^[0-9a-f]{16,128}$/i`。

`wantsTokenInBody(req)`（`index.ts:895-897`）= `!x-forwarded-for && !x-real-ip`：**只有直连（未经反代）时才在 JSON body 里回明文 token**，供原生壳使用。这是一个显式的、有注释的取舍，风险在于"直连"本身就绕过了 nginx 的全部防护。

游客数据延续：`bjtu_guest` carry cookie（2 小时，`index.ts:802-835`），`guestTokenFrom`（`index.ts:866-870`）**只认 `X-Guest-Token` 头与 cookie，刻意不回落 `getToken`**，避免把正式会话误当游客会话合并。

### 1.3 数据流中的敏感资产

| 资产 | 存储 | 保护 |
|---|---|---|
| 教务/MIS 密码 | 不入库（仅内存会话 `mis.ts sessions`） | RSA-OAEP 信封传输（`credCrypto.ts`），`CRED_REQUIRE_ENCRYPTED=1` 强制 |
| 独立平台密码 | `independent_accounts.password` | AES-256-GCM `enc:v1:iv:tag:ct`（`credAtRest.ts`），启动清扫明文（`credMigration.ts:69-122`） |
| 站内密码 | `users.password_hash` | scrypt + 16B salt + `timingSafeEqual` |
| 会话令牌 | `sessions.token` | 仅存 sha256 |
| 成绩/课表/作业 | 各业务表 | 全部带 `user_id` 条件 |
| 上传图片 | `server/data/uploads/` | 文件名服务端生成（`${ts36}-${randomBytes(8).hex}.${ext}`），`/uploads/:name` 需有效会话 |
| 备份 | `server/data/backups/` | `deploy/backup-cron.sh` AES-256（见 §4 差异项） |

---

## 2. 问题清单

统计：**高危 0 / 中危 6 / 低危 9（含 2 条待确认）**。

### 2.1 汇总表

| # | 级别 | 位置 | 问题 |
|---|---|---|---|
| H1 | 中（偏高） | `server/src/courseware.ts:237` | 课件下载末跳 URL 来自上游且不校验 host/scheme（SSRF 缺口 + 响应体外吐） |
| M1 | 中 | `server/src/index.ts:2782/2829/2856/2879` | 教务代理接口（登录、拉课表、同步）零限流，仅 `/api/mis/session:2772` 有闸门 |
| M2 | 中 | `server/src/index.ts:5608` + `5571-5593` | `?force=1` 绕过 5 分钟快照缓存且接口无限流 → 强制真实上游（含手机中继）登录 |
| M3 | 中 | `server/src/index.ts:5468` / `5514` | 平台账号保存/校验接口无独立限流，每次请求都打真实上游 → 可作凭据探测放大器 |
| M4 | 中 | `server/src/index.ts:1569-1570` | 找回密码全局桶可被 17 个 IP 打满，之后全站唯一恢复通道对所有人 429 |
| M5 | 中 | `server/src/index.ts:298-301` | body 解析仍是裸前缀匹配（`M6` 只修了 `needsLargeBody`），10MB 解析器先于鉴权执行，nginx `/` 无 `limit_req` |
| M6 | 中 | `server/src/index.ts:1322-1398` | 站内注册不与学号空间隔离 → 可预占真实学号的身份外观 |
| L1 | 低 | `server/src/index.ts:532-551` | `/uploads/:name` 只校验"任意有效会话（含游客）"，无上传者/工单归属 |
| L2 | 低 | `server/src/index.ts:480-485` | 应用日志 `redactPath` 未掩 `/dl/cw|/dl/cwz` 票据（nginx 侧已掩） |
| L3 | 低 | `server/src/mis.ts:342` + `377-381` | 重定向白名单含 `.edu.cn`，任意高校域名可作跳转目标 |
| L4 | 低 | `server/src/index.ts:4782-4810` | `/api/client-errors` 匿名、无全局桶，表可被分布式膨胀 |
| L5 | 低 | `server/src/index.ts:4881-4910` | 游客可提交反馈且成功即发管理员邮件，无全局邮件配额 |
| L6 | 低 | `server/src/vision.ts:584` | 视觉 API 请求未设 `redirect:'manual'`，Bearer 密钥可能随重定向外发 |
| L7 | 低 | `server/src/credAtRest.ts:29-53` | 无 `CRED_PRIVATE_KEY_PEM` 时静态密钥与密文同机同目录（已记录取舍） |
| L8 | 低 | `server/src/ssoSm2.ts:34-58` | 用 `node:vm` 执行 82KB 压缩第三方 JS（供应链可信度问题，非运行期攻击面） |
| L9 | 低（待确认） | `deploy/backup.sh` vs `deploy/backup-cron.sh` | 两份备份脚本并存，未加密的旧版仍在仓库；线上 crontab 指向哪个无法从仓库判定 |

---

### 2.2 逐条展开

#### H1 — 课件下载末跳 URL 不校验 host/scheme（`server/src/courseware.ts:237`）

**触发条件**：需要上游（智慧教学平台 `http://123.121.147.7:88`）的响应可被影响 —— 平台被入侵、校园网内中间人、或 `BKSY_ORIGIN` 被指向恶意主机。**普通用户不能直接控制该 URL**，因此不定为"可远程直接利用"。

**证据**：`bksyDownloadCourseware`（`:215-243`）先 POST 取下载票据，对**票据响应本身**做了 host 校验（`:226` `if (!ticketRes.url.includes(BKSY_HOST)) throw`），但随后：

```ts
// server/src/courseware.ts:229-237
url = parseDownloadTicket(JSON.parse(ticketRes.body))   // 只校验 flag===true && rpUrl 非空
...
const fileRes = await jarFetch(jar, url, { headers: { Referer: BKSY_ORIGIN } })  // ← 无 host/scheme 校验
```

`parseDownloadTicket`（`:201-207`）只做 `flag===true` 与"`rpUrl` 非空"，**不校验 scheme、不校验 host**。`jarFetch`（`mis.ts:505-563`）会为该 URL 的 host 带上 jar 中对应分桶的 Cookie，并把响应体原样返回给调用方 → 最终经 `sendAttachment` 吐给用户。

同仓其余 7 处同类下载**都做了校验**：`bksy.ts:92/232/251/271/384/479/716`、`bksy.ts:754`（作业附件）。**只有这一处漏了**，属于典型的"复制粘贴时少了一行"。

**影响**：
1. 服务端带着用户会话 Cookie 请求任意主机（内网探测、绕过出网限制）；
2. 响应体（最多 4MB，`MAX_RESPONSE_BYTES` 生效于 `jarFetch`）被回吐给用户 → 变成一个"上游可控的 SSRF 代理"；
3. 会污染 `docs/安全评估_20261029.md` 中"SSRF 不存在"的自评（见 §4）。

**修复**（插入位置：`server/src/courseware.ts:236` 之后、`:237` 之前）：

```ts
  /* 与 bksy.ts / 本文件 :226 保持同一口径：票据里的下载地址必须仍属于平台。
     上游给什么就请求什么 = 允许上游把我们带 Cookie 的请求引到任意主机。 */
  const origin = new URL(BKSY_ORIGIN)
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new MisError('平台返回的下载地址无法解析')
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new MisError('平台返回了非法的下载协议')
  }
  if (target.host !== origin.host) {
    throw new MisError('平台返回了异常的下载地址，已中止请求')
  }
```

同一函数返回前（`:238` 之后）再补一次终态校验，防重定向绕过：

```ts
  if (!fileRes.url.includes(BKSY_HOST)) throw new MisError('下载地址跳转到了异常主机，已中止')
```

---

#### M1 — 教务代理接口零限流（`server/src/index.ts:2782 / 2829 / 2856 / 2879`）

**触发条件**：任意已登录的真实用户（游客被 `requireRealUser` 挡住）。

**证据**：全仓 `misAllowed(...)` 只有 3 个调用点 —— `:2614`、`:2620`（都在匿名的 `GET /api/auth/mis/session`）、`:2772`（`POST /api/mis/session`）。而下面这些**每次都打真实学校门户**的接口一个闸门都没有：

| 路由 | 行 | 上游成本 |
|---|---|---|
| `POST /api/mis/login` | 2782 | CAS 完整登录（SM2 + 表单 + 跳转链） |
| `POST /api/mis/courses` | 2829 | 教务 AA 列表页 |
| `POST /api/mis/timetable` | 2856 | 智慧平台课表 + 周次表 |
| `POST /api/mis/sync` | 2879 | `misFetchAll`：一次十余次上游请求、十几秒 |
| `GET /api/report-card` | 3190 | 成绩单 PDF 生成 |
| `GET /api/homework/detail` | 2964 | 作业详情 |
| `GET /api/homework/attachment` | 3014 | 附件 |

`server/src/mis.ts` 内 grep `limit|throttle|cooldown` **零命中**。

**影响**：
1. **放大攻击**：单个账号即可把学校门户的请求量放大到任意倍率，极易触发学校侧风控/封禁 IP，进而**影响全站所有用户**（出口 IP 是共享的）；
2. **资源耗尽**：`misFetchAll` 单次占内存数十 MB、挂十几秒，并发数十即足以拖慢事件循环（`node:sqlite` 是同步 API，阻塞期间全站排队）；
3. 与 `docs/安全评估_20261029.md` 中"`misAllowed` 已覆盖教务入口"的印象不符 —— 覆盖的只是**开会话**，不是**用会话**。

**修复**（插入位置：`server/src/index.ts:2772` 已有的 `misAllowed` 定义之后，复用同一个 Map）：

```ts
/* 用会话的接口同样要配额：开会话有闸门、用会话没有，等于闸门只拦住了第一步。
   上游是共享出口，一个账号的滥用会波及全体用户。 */
const MIS_PROXY_LIMIT = 30        // 每人每小时 30 次上游访问
const MIS_PROXY_WINDOW_MS = 60 * 60 * 1000

function requireMisProxyQuota(userId: number, kind: string): void {
  if (!misAllowed(`proxy:${kind}:u${userId}`, MIS_PROXY_LIMIT, MIS_PROXY_WINDOW_MS)) {
    throw new HttpError(429, '教务访问过于频繁，请稍后再试')
  }
}
```

然后在 4 个路由的 `const userId = uid(req)` 之后各插一行：

```ts
    requireMisProxyQuota(userId, 'login')      // /api/mis/login
    requireMisProxyQuota(userId, 'courses')    // /api/mis/courses
    requireMisProxyQuota(userId, 'timetable')  // /api/mis/timetable
    requireMisProxyQuota(userId, 'sync')       // /api/mis/sync
```

`misAllowed` 内部已挂 `sweepCounterMap`（`:2415`），键数不会无限增长。

---

#### M2 — 快照接口 `?force=1` 绕过缓存且无限流（`server/src/index.ts:5608`）

**触发条件**：任意已登录真实用户。

**证据**：

```ts
// server/src/index.ts:5571-5582  loadPlatformSnapshot
const key = `${userId}:${platform}`
if (!force) {                                    // ← force 时完全跳过缓存
  const cached = snapshotCacheGet(key)
  if (cached !== undefined) return { data: cached, cached: true }
}
const acc = readAccount(userId, platform)
...
const data = await withTransportUser(userId, () => PLATFORM_FETCHERS[platform](userId, acc))
```

路由 `:5608` 直接 `req.query.force === '1'` 透传，**且该路由没有任何 `makeSlidingWindowLimiter`**。

**影响**：三个物理实验平台（`phyvlab`/`physicslab`/`phydemo`）只对校园网开放、出口是用户手机的中继（`campusRelay.ts`），单次抓取成本极高。一个用户循环 `?force=1` 即可：
- 把自己的手机中继通道占满（手机发热/耗电/流量）；
- 反复登录上游，触发平台风控 → 该用户被平台锁定后**功能永久不可用**（需人工解封）；
- 服务端侧 `waitForAnyRelay` 最长等 10s，并发即堆积。

**修复**（插入位置：`server/src/index.ts:5607` 路由上方声明限流器，`:5608` 内首行判定）：

```ts
/* force 绕过缓存是给"用户确实要刷新"用的，不是给循环调用用的：
   每次 force 都会真实登录上游（物理实验平台还要走手机中继）。 */
const snapshotForceLimit = makeSlidingWindowLimiter(10 * 60 * 1000, 3)
```

```ts
app.get('/api/platforms/:platform/snapshot', authenticate, requireRealUser, asyncRoute(async (req, res) => {
  const userId = uid(req)
  const force = req.query.force === '1'
  if (force && snapshotForceLimit.isBlocked(`u${userId}`)) {
    throw new HttpError(429, '刷新过于频繁，请稍后再试')
  }
  ...
  const r = await loadPlatformSnapshot(userId, raw, force)
  if (force) snapshotForceLimit.hit(`u${userId}`)
```

---

#### M3 — 平台账号保存/校验接口无独立限流（`server/src/index.ts:5468` / `5514`）

**触发条件**：任意已登录真实用户。

**证据**：`PUT /api/accounts/:platform`（`:5468-5501`）默认会调用 `ACCOUNT_VERIFIERS[platform]` **真实登录一次上游**（`?verify=0` 可跳过）；`POST /api/accounts/:platform/verify`（`:5514`）本身就是探活。两者都没有 `makeSlidingWindowLimiter`，只受 `requireRealUser` 约束。

**影响**：这等于给攻击者提供了"服务端代打上游登录接口"的免费通道 —— 用本站 IP 对着 Citel / 物理实验平台做口令喷洒，风控记录落在**本站出口 IP** 上，而不是攻击者自己的 IP。账号被封后本站所有用户受影响。

**修复**（插入位置：`server/src/index.ts:5467` 上方）：

```ts
/* 每次保存/校验都是一次真实上游登录，且用的是本站出口 IP：
   不限流 = 让攻击者借用我们的 IP 去打上游的口令。 */
const accountVerifyLimit = makeSlidingWindowLimiter(60 * 60 * 1000, 10)
```

在 `PUT /api/accounts/:platform` 与 `POST /api/accounts/:platform/verify` 的 handler 首行各插：

```ts
    if (accountVerifyLimit.isBlocked(`u${userId}`)) {
      throw new HttpError(429, '账号校验过于频繁，请稍后再试')
    }
    // …成功返回前：accountVerifyLimit.hit(`u${userId}`)
```

---

#### M4 — 找回密码全局桶可被打满，导致全站唯一恢复通道失效（`server/src/index.ts:1569-1570`）

**触发条件**：无需任何账号 —— 匿名接口。

**证据**：`M3` 的修复（先 `isBlocked` 后 `hit`）已经正确落地，但**全局桶的量级与 per-IP 桶不匹配**：

```ts
// server/src/index.ts:1488-1490
const resetReqIpLimit = makeSlidingWindowLimiter(30 * 60 * 1000, 30)      // 30 次 / 30 分钟 / IP
const resetReqGlobalLimit = makeSlidingWindowLimiter(60 * 60 * 1000, 500) // 500 次 / 小时 / 全局
```

`hit` 在字段校验通过后**无条件执行**（`:1569-1570`），账号是否存在都记账。于是 `ceil(500/30) = 17` 个 IP、各发 30 次合法格式请求（`username` ≥3 字符 + 合规 `contact`，无需真实账号），即可在 30 分钟内把全局桶填满，此后**1 小时内所有真实用户的找回密码请求全部 429**。

**影响**：该路由是全站**唯一**的密码恢复通道（学号账号由 SSO 自动创建、本地密码是随机数，见 `:1555-1560` 的注释），打满它等于把所有被锁住的用户彻底锁死 —— 这正是 `M3` 注释里描述的危害，只是换了个触发方式（从"单 IP 刷满"变成"分布式刷满"）。

**修复**方案（二选一，推荐 a）：

**(a) 只对"确实写入了待审记录"的请求记账**（插入位置：`server/src/index.ts:1562-1570`）

```ts
    const u = getUserByUsername(username)
    if (u && !u.isGuest) {
      createPasswordReset(u.id, contact, note)
      /* 只有真正产生了一条待审记录才消耗全局额度：
         不存在的账号不该占用这条全站唯一的恢复通道。 */
      resetReqIpLimit.hit(ip)
      resetReqGlobalLimit.hit('global')
    } else {
      /* 无账号分支仍按 IP 记账（防单 IP 探测），但不碰全局桶 */
      resetReqIpLimit.hit(ip)
    }
```

**(b) 提高全局桶上限**并加一条"已满时优先放行真实账号"的旁路（改动更大，不推荐）。

注意：`(a)` 会重新引入"账号存在性"的**时间侧信道**（存在→`createPasswordReset` 写库，耗时略长），但响应体已经是统一文案（`:1573-1577`），且差异在毫秒级、被 500/h 全局桶掩盖，实践中不可利用。

---

#### M5 — body 解析仍是裸前缀匹配，10MB 解析器先于鉴权执行（`server/src/index.ts:298-301`）

**触发条件**：匿名即可，无需登录。

**证据**：`M6` 的修复只改了 `needsLargeBody`：

```ts
// server/src/index.ts:284-285 —— 已修
function needsLargeBody(path: string): boolean {
  return LARGE_BODY_PATHS.some((p) => path === p || path.startsWith(p + '/'))
}

// server/src/index.ts:298-301 —— 仍是裸前缀
app.use((req, res, next) => {
  if (req.path.startsWith('/api/homework/submit')) return submitJson(req, res, next)
  return needsLargeBody(req.path) ? largeJson(req, res, next) : next()
})
```

Express 的 `req.path` 不做 `..` 归一化，`/api/homework/submit/../x`、`/api/homework/submitXYZ` 都会命中 `submitJson`（`limit:'10mb'`，`:296`）。**解析发生在任何 `authenticate` 之前**（`:302` 的全局 `express.json({limit:'64kb'})` 在鉴权中间件之前注册）。

**影响**：未鉴权路径可塞 10MB JSON。`deploy/nginx-server.conf` 的 `location /` 只有 server 级 `limit_conn 24`、**没有 `limit_req`**（`bjtu_anon` 桶只挂在 `/api/auth/`、`/api/calendar/`、`/uploads/`、`/download/` 这几个 location 上），因此并发 24 × 10MB ≈ 240MB 常驻 + JSON.parse 的 CPU 峰值，足以让单进程 Node 进入 GC 抖动。

**修复**（插入位置：`server/src/index.ts:298`，把首个分支改成与 `needsLargeBody` 同一口径）：

```ts
app.use((req, res, next) => {
  /* 与 needsLargeBody 同口径：精确路径或其后接 `/`。
     `startsWith` 会让 /api/homework/submitXYZ 白拿 10MB 解析器，
     而这个解析器在鉴权之前执行 —— 匿名即可申请 10MB 缓冲。 */
  if (req.path === '/api/homework/submit' || req.path.startsWith('/api/homework/submit/')) {
    return submitJson(req, res, next)
  }
  return needsLargeBody(req.path) ? largeJson(req, res, next) : next()
})
```

并建议在 nginx 侧给 `location /` 补一条粗桶（`deploy/nginx-server.conf:312` 之前）：

```nginx
location / {
    limit_req zone=bjtu_anon burst=20 nodelay;
    ...
}
```

---

#### M6 — 站内注册不与学号空间隔离，可预占真实学号身份外观（`server/src/index.ts:1322-1398`）

**触发条件**：匿名，只需知道目标学号（学号是可枚举/半公开的）。

**证据**：注册只校验 `username.length >= 3`（`:1341`），不区分学号与任意字符串；`nickname` 与 `username` 均可自填。而 SSO 首次登录走 `provisionStudentAccount`（`:2545-2603`）：若该学号**已存在且不是 admin**，会 `hashPassword(randomLocalPassword())` 覆盖密码 + `revokeAllSessions(existing.id)` 夺回控制权。

**影响**：
1. **身份外观抢注**：攻击者用他人学号注册并设置昵称/头像，在共享日历（`share.ts` 的 `share_members.nickname/avatar` 是快照，`addMember:321-329`）、情侣绑定、反馈工单里冒充该同学，直到本人首次 SSO 登录；
2. **投毒缓存**：被预占的账号在本人登录前是攻击者可控的，若该用户此前用过游客账号并 claim，数据会并入攻击者账号；
3. 危害有上限（本人一登录即夺回），故定中危而非高危。历史文档 H4 处理的是"admin 走 SSO 的取舍"，**未覆盖注册口预占**。

**修复**（插入位置：`server/src/index.ts:1341` 附近，注册的用户名校验之后）：

```ts
    /* 学号形态的账号只能由 SSO 创建（provisionStudentAccount）。
       允许本地注册等于允许任何人预占他人的学号身份外观 ——
       共享日历/情侣绑定里的昵称头像快照会顶着被害者的学号展示。 */
    if (/^\d{6,12}$/.test(username)) {
      throw new HttpError(400, '学号请通过「教务登录」首次进入，本站不开放学号注册')
    }
```

若产品上确实需要"先注册后绑定"，退一步至少要：注册时若 `username` 形如学号，把 `nickname` 强制置空（不允许自定义展示名），并在 UI 上标注"未验证"。

---

#### L1 — `/uploads/:name` 无归属校验（`server/src/index.ts:532-551`）

**证据**：只做 `getToken(req)` → `getSessionUser` → `UPLOADS_FILE_RE` 正则 → `res.sendFile`。**任意有效会话（含游客）可读取任意上传图**，与"哪张工单/哪个用户上传"无关。

**影响**：文件名是 128bit 随机（`${ts36}-${randomBytes(8).hex}`），实际保护靠**不可猜**而非访问控制。一旦文件名从别处泄漏（用户贴链接、截图、Referer），任何登录者都能取到反馈截图。作者在 `:515-526` 的注释里已明确指出这一点，但只做了"要登录"。

**修复**（插入位置：`:536` 之后，取到 `user` 与 `name` 之后）：把归属查询下沉到 `feedback.ts`，只允许「自己提交的工单图」或「管理员」：

```ts
  /* 文件名不可猜是"隐蔽性"，不是访问控制。这里补一层归属：
     反馈截图属于工单私有内容，只有工单提交者与管理员能看。 */
  const ownerId = feedbackOwnerByImage(`/uploads/${name}`)   // 新增：查 feedbacks.images
  const isAdmin = user.role === 'admin'
  if (ownerId !== null && ownerId !== user.id && !isAdmin) {
    res.status(404).end()
    return
  }
```

配套在 `server/src/feedback.ts` 增加（`sanitizeImageRefs` 附近）：

```ts
export function feedbackOwnerByImage(ref: string): number | null {
  const row = db
    .prepare(`SELECT user_id FROM feedbacks WHERE images LIKE ? LIMIT 1`)
    .get(`%${ref}%`) as unknown as { user_id: number } | undefined
  return row ? row.user_id : null
}
```

注意 `LIKE` 的 `%` 需转义（参照 `listAllFeedbacks` 的 `ESCAPE '\'` 写法），或改用 `json_each(images)`。

---

#### L2 — 应用日志未掩 `/dl/cw` / `/dl/cwz` 票据（`server/src/index.ts:480-485`）

**证据**：

```ts
function redactPath(path: string): string {
  const feed = path.match(/^\/api\/calendar\/([^/]+)$/)
  if (feed && !['token', 'feed'].includes(feed[1])) return '/api/calendar/***'
  return path      // ← /dl/cw/<ticket> 原样返回
}
```

而 `deploy/nginx-server.conf:50-53` 的 `$bjtu_request_masked` 正则已覆盖 `(api/calendar|dl/cw|dl/cwz)/` —— **H9 只修了 nginx 一侧**，应用层 `console.log('[req] ...')`（`:493-503`）仍会把一次性票据写进 journald。

**影响**：票据 10 分钟有效、且 `consumeDownloadTicket` 已改为取出即删（`:3637-3645`，H2 已修），所以重放窗口很窄；但日志的保留期远长于 10 分钟，且 journald 的读取权限面比数据库更宽。

**修复**（插入位置：`server/src/index.ts:485`，`return path` 之前）：

```ts
  /* 一次性下载票据同样是凭据（它绕过 authenticate），与 ICS token 同等待遇。
     nginx 侧 H9 已掩，应用侧此前漏了 —— 两处口径必须一致。 */
  const dl = path.match(/^\/dl\/cwz?\/([^/]+)$/)
  if (dl) return path.replace(dl[1], '***')
```

---

#### L3 — 重定向白名单含 `.edu.cn`，范围过宽（`server/src/mis.ts:342` / `377-381`）

**证据**：

```ts
const ALLOWED_REDIRECT_SUFFIXES = ['.bjtu.edu.cn', '.edu.cn']
export function isAllowedRedirectHost(host: string): boolean {
  if (host === MIS_HOST || host === CAS_HOST || host === AA_HOST) return true
  return ALLOWED_REDIRECT_SUFFIXES.some((s) => host.endsWith(s))
}
```

**影响**：任意高校域名（`evil.edu.cn` 之类只要拿到 `edu.cn` 下的子域）都能成为跳转目标。Cookie 按 host 分桶（`CookieJar.headerFor`，`mis.ts:146-150`），所以**本站/交大的 Cookie 不会外发**；风险是与上游共用会话时的横向影响，以及"上游被控后把流量引到可控主机"的可能。定低危。

**修复**：把 `.edu.cn` 收窄到实际会跳的高校清单，或改为"只允许 `.bjtu.edu.cn` + 显式枚举的少数外校域名"：

```ts
const ALLOWED_REDIRECT_SUFFIXES = ['.bjtu.edu.cn']
```

若确实需要跨校跳转（如统一认证联盟），改为显式集合：

```ts
const ALLOWED_REDIRECT_HOSTS = new Set<string>(['sso.bjtu.edu.cn', 'cas.bjtu.edu.cn', ...])
```

---

#### L4 — `/api/client-errors` 匿名且无全局桶（`server/src/index.ts:4782-4810`）

**证据**：仅 `clientErrorLimit = makeSlidingWindowLimiter(3600_000, 30)`（per-IP 或 per-user），**无全局桶**；`clip` 截 message 500 / stack 2000 / url 300 / ua 300；`purgeExpired` 保留 30 天（`db.ts:1574-1586`）。超限时静默 `{ok:true}`（这是有意的，避免给攻击者反馈）。

**影响**：单 IP 30/h × 2000B stack ≈ 60KB/h，分布式（1000 IP）≈ 60MB/h，30 天 ≈ 43GB —— 单机 SQLite 会被撑爆并拖慢全库。

**修复**（插入位置：`server/src/index.ts:4780` 之后）：

```ts
/* 匿名接口必须有全局天花板：per-IP 桶挡不住分布式，
   而 client_errors 的保留期是 30 天。 */
const clientErrorGlobalLimit = makeSlidingWindowLimiter(3600_000, 2000)
```

`:4794` 附近加入判定（与既有风格一致，超限静默返回）：

```ts
    if (clientErrorGlobalLimit.isBlocked('global')) { res.json({ ok: true }); return }
    ...
    clientErrorGlobalLimit.hit('global')
```

---

#### L5 — 游客可提交反馈且成功即发管理员邮件（`server/src/index.ts:4881-4910` + `feedback.ts:530-560`）

**证据**：`POST /api/feedback` 只挂 `authenticate`（游客可提交），`feedbackLimit = 10/h/user`；成功后 `notifyAdminsByMail(created)` 是 fire-and-forget（`feedback.ts:530+`），**没有全局邮件配额**。游客创建闸门是 `guestIpLimit` 20/h/IP。

**影响**：单 IP 每小时 ≈ 20 游客 × 10 条 = 200 封管理员邮件，可打爆 SMTP 发信配额（进而导致**找回密码通知、工单回复通知全部失败**），并淹没管理员收件箱。

**修复**（插入位置：`server/src/index.ts:4879` 附近）：

```ts
/* 邮件是有限资源：一次成功的 SMTP 发送失败会连带影响找回密码通知。 */
const feedbackMailLimit = makeSlidingWindowLimiter(3600_000, 30)
```

在 `notifyAdminsByMail(created)` 调用处改为门控：

```ts
    if (!feedbackMailLimit.isBlocked('global')) {
      feedbackMailLimit.hit('global')
      notifyAdminsByMail(created)
    }
```

---

#### L6 — 视觉 API 请求未禁用重定向（`server/src/vision.ts:584`）

**证据**：

```ts
res = await fetch(`${BASE_URL}/chat/completions`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
  ...
})
```

全文无 `redirect` 选项 → 使用 fetch 默认的 `follow`。`BASE_URL` 来自 `VISION_BASE_URL` 环境变量（`:64`），非用户可控，故定低危。

**影响**：若供应商端点或其中间跳转返回 30x 到另一域，`Authorization: Bearer <API_KEY>` 会被一并带过去（undici 在跨源重定向时会剥离 `Authorization`，但**同源不同路径的重定向不会剥离**，且部分供应商使用同域 CDN）。属于纵深防御缺失。

**修复**（插入位置：`server/src/vision.ts:589`，`signal:` 同行）：

```ts
      redirect: 'manual',   // 与 platformHttp / jarFetch 一致：绝不让密钥跟着重定向走
```

并在 `catch` 前补一条 `if (res.type === 'opaqueredirect' || res.status === 0) throw new VisionError('识别服务返回了异常跳转', false)`。

---

#### L7 — 静态密钥与密文同机同目录（`server/src/credAtRest.ts:29-53`）

**证据**：`loadKey()` 在无 `CRED_PRIVATE_KEY_PEM` 时读/写 `join(dataDirPath, 'cred-at-rest.key')`（32B，`mode: 0o600`）。即密钥 `server/data/cred-at-rest.key` 与密文 `server/data/bjtu-helper.db` 在同一目录。

**影响**：任一能读 `server/data/` 的路径（备份泄漏、目录遍历、误提交）都能同时拿到密钥与密文，AES-GCM 退化为一层编码。

**定性**：这与 `docs/安全报告_20261027.md` 的"残余风险：密钥与密文同机"**完全一致，属已记录取舍**，本次审查不加重。仅提示两条可落地改进：(1) 生产强制配 `CRED_PRIVATE_KEY_PEM`；(2) 把 `cred-at-rest.key` 移到 `DATA_DIR` 之外（如 `/etc/bjtu-helper/`），`dataPerms.hardenDataDir` 不覆盖该路径即可。

---

#### L8 — `node:vm` 执行 82KB 压缩第三方 JS（`server/src/ssoSm2.ts:34-58`）

**证据**：`loadSm2()` 用 `vm.createContext(sandbox)` 注入 `console/setTimeout/clearTimeout/Buffer/crypto(webcrypto)/module/exports/define`，把 `window/self/globalThis` 指向 sandbox 自身，然后 `vm.runInContext(SSO_SM2_SOURCE, context, {filename:'sm2.min.js'})`。沙箱**未注入 `require`/`process`**。

**影响**：`node:vm` **不是安全边界**（同进程共享堆），注入的 `Buffer`/`console` 都是真实宿主对象，理论上可经构造函数链触达宿主 `Function`。但：
- `SSO_SM2_SOURCE` 是**仓库内静态常量**（`ssoSm2.source.ts`，由 `scripts/gen-sm2-source.mjs` 从学校下发的 `ssoSm2.min.js` 生成），**运行期不读磁盘**；
- `ssoSm2.min.js`（82867B）无 `sourceMappingURL`，不被运行期加载；
- 触发面 = 脚本内容被改，即供应链投毒，而非运行期外部输入。

**修复建议**（低优先级）：在 `scripts/gen-sm2-source.mjs` 里加一条 sha256 pin —— 生成时校验上游文件哈希，不匹配即失败，防止"学校下发文件被替换后静默重打包"。并在 `DEVELOPMENT.md` 记录该哈希与来源。

---

#### L9 — 两份备份脚本并存，未加密的旧版仍在仓库（待确认）

**证据**：
- `deploy/backup-cron.sh`（125 行）—— **已实现 AES-256 加密 + 回读校验 + 删明文**，与 `docs/安全报告_20261027.md` 的 S-02 一致，且它调用 `scripts/backup-db.mjs`。
- `deploy/backup.sh`（58 行）—— `VACUUM INTO` + 行数校验 + 保留 30 天，**无任何加密**。

**待确认**：线上 crontab 实际调用哪一个。工作区里两份都在，从仓库无法判定。若 crontab 仍指向 `backup.sh`，则 S-02 的修复在线上**未生效**，备份产物是明文数据库（含 23 个用户、成绩、反馈截图路径）。

**需要的确认信息**：`crontab -l` 与 `/etc/cron.d/*` 的实际内容。

**建议修复**：删除 `deploy/backup.sh`（或改名为 `backup.sh.deprecated` 并在头部加醒目注释），只保留 `backup-cron.sh`，消除误引用的可能。

---

## 3. 已核实"没问题"的关键面

以下各项**逐条读过实现并确认安全**，供交叉复核（避免其他审查重复投入）。

### 3.1 IDOR / 横向越权 —— 全部带归属校验

| 模块 | 结论 |
|---|---|
| `server/src/lib.ts` | `listCourses:47` / `getCourse:70`（`WHERE id=? AND user_id=?`）/ `listTasks:81` / `getTask:119` / `listExams:136` / `getExam:142` / `createExam:166` / `deleteExam:193` / `findCourseIdByName:209` / `findExamTask:223` / `examToTask:234-263` / `replaceExams:272-298` / `getMonthData:404` / `getOverview:455` **全部带 `user_id`** |
| `index.ts` courses/tasks/exams/terms | 每个 `:id` 路由都先 `getXxx(userId, id)` 判存在 → 404；UPDATE 的列名来自**内部常量映射**，`WHERE id=? AND user_id=?`；`/api/tasks/reorder`（`:4287`）先全量校验再事务内逐条带 `user_id` |
| `server/src/share.ts` | `requireMembership:239-245`（非成员统一 404，不暴露存在性）+ `requireOwner:271-275`（非群主 403）**覆盖全部 8 个 `/api/share/groups/:id*` 路由**；`removeShareMember:626-640` 额外判 `isSelf \|\| owner` |
| `server/src/plans.ts` | `requirePlanMember:155-161`（`getPlanRow:150` 不按 user 查，但成员资格在 `:159` 断言）+ `respondPlan:340`（发起人不能自己接受）+ `updatePlan:384`（仅发起人可改）+ `cancelPlan:467`（任一方，符合产品语义） |
| `server/src/feedback.ts` | `getFeedbackDetail:309-324` 内 `if (!isAdmin && row.user_id !== viewerId) return null`；`markMessageRead:509-519` 带 `user_id` |
| `server/src/homework.ts` | `listHomeworks:153-163` 带 `user_id`；`getHomeworkDetail:242` / `getHomeworkAttachments:263` / upsert `:314` 全部带 `user_id` |
| `server/src/grades.ts` | `:365` DELETE 带 `user_id`；`:403-406` SELECT 带 `user_id`；`:425` EXISTS 带 `user_id` |
| `server/src/changes.ts` | `:138/159/203` 三处 `data_snapshots` 查询均带 `user_id = ?` |
| `server/src/mis.ts` | `s.userId !== userId` 出现在 `768/1379/1414/1479/1629/1825/1887/1954/2012/2036`；`destroyMisSession:266-273`、`rebindMisSession:298-304` 均校验 |
| `server/src/mailbox.ts` | `requireSession:113-118` 同样校验 `s.userId !== userId` |
| `server/src/recognizeJob.ts` | `getRecognizeJob:56-65` 校验 `job.userId !== userId` |
| `index.ts` 下载票据 | `DownloadTicket` 携带 `userId`+`sid`（`:3596-3606`），`/dl/cw|cwz`（`:3811/3826`）用票据里的 userId 而非请求者身份，`requireSession` 在 `streamCoursewareFile:3416` 内二次校验 |

**特别说明情侣组**：`/api/share/couple/plans*`（`:5298-5349`）的 `groupId` **完全由服务端 `getCoupleGroup(uid)` 推导，前端不传** —— 这是一个刻意的防越权设计，值得保留。

### 3.2 鉴权边界

- **所有 `/api/admin*` 都挂了 `authenticate + requireAdmin`**（含 `/api/admin/client-errors:4812`）。逐条核对 15 条 admin 路由，无遗漏。
- `requireRealUser` 覆盖 homework / grades / report-card / courseware / mailbox / mis / accounts / share / ddl 全部敏感路由。
- 匿名面清单（逐条确认有闸门）：`/api/health`（`publicHealthPayload` 裁剪）、`/api/crypto/key`（仅公钥 JWK）、`/api/auth/captcha`（30/60s）、register/login/password-reset（各自限流）、`/api/auth/guest`（20/h/IP + 3000/日全局）、`/api/auth/mis/session`（60/h/IP + 400/h 全局）、`/api/auth/mis/login`（`misStuNoFailLimit` + `misFanoutGuard`）、`/api/classroom/*`（12/60s）、`/api/calendar/academic`（12/60s）、`/dl/*`（一次性票据）、`/api/calendar/:feed`（48hex token）、`/api/campus-relay/poll|result`（共享密钥 + `timingSafeEqual`）、`/api/client-errors`（30/h，见 L4）。
- `provisionStudentAccount:2600` 新用户 `role: UserRole = 'user'` —— **D3 已修**，首个 SSO 用户不再自动成 admin。首用户判 admin 只发生在 `registerUser`（`db.ts:1010-1055`）的事务内。

### 3.3 会话与 Cookie

- `createSession`（`db.ts:1547-1557`）`randomBytes(32)`，入库 `sha256:` 哈希；`resolveSessionKey`（`:1528-1541`）先查哈希再回落原文并**原地升级**，存量兼容无缺口。
- `MAX_ACTIVE_SESSIONS = 5` + `pruneSessionsForUser`（`:1560-1570`）防会话堆积。
- `revokeAllSessions`（`:2025-2028`）在三处关键点被调用：学号接管（`provisionStudentAccount`）、管理员重置密码（`index.ts:4723-4748`）、批准重置（`consumePasswordResetToken`）。
- Cookie：`HttpOnly; SameSite=Lax`、无 `Domain`（host-only）、`Secure` 由 `isSecureRequest` 决定；`readSessionCookie` 值必须匹配 `/^[0-9a-f]{16,128}$/i`；`clearSessionCookie` 属性与签发一致（`index.ts:766-770`）。
- **未发现会话固定**：登录成功后 `createSession` 生成全新 token，旧游客会话通过 carry cookie 显式过渡（`carryOverGuestSession:844-852`），不存在"复用攻击者预置 token"的路径。
- 令牌不经 query 传递（`getToken` 只认 header + cookie），不会进 access log 的 `p`（日志只记 `originalUrl.split('?')[0]`）也不会进 Referer。

### 3.4 上传与文件服务

- `/api/feedback/upload`（`index.ts:4841-4874`）：per-user 30/h + 全局 300/h（先 `isBlocked` 后 `hit`）→ data URL 正则 → `UPLOAD_ALLOWED` 白名单（png/jpeg/webp）→ 3MB → `checkImageConsistency`（`imageType.ts` 按 magic bytes，PNG/JPEG/WebP 三选一）→ **文件名服务端生成** → 只有落盘成功才记账。
- `sweepOrphanUploads`（`uploads.ts`）：只处理 `uploads/` **第一层普通文件**（`st.isFile()`，不递归、不跟随符号链接），2h 最小年龄，引用来源是 `posts.images` + `feedbacks.images`。头像存 data URL 不入 uploads，不会被误删。
- `sendAttachment`（`index.ts:3690-3751`）：`safeAttachmentContentType` 拒 CR/LF + 22 项 MIME 白名单（**排除 `text/html`、`image/svg+xml`、`application/xhtml+xml`、`text/xml`、`application/xml`**）+ `X-Content-Type-Options: nosniff` + `Content-Disposition: attachment` + `filename*=UTF-8''` 编码 → 无头注入、无浏览器内联渲染。
- `sendTicketError`（`:3754-3770`）拼 HTML 前走 `escapeHtmlBasic`（M5 已修），上游 `err.message` 不能注入标签。
- `consumeDownloadTicket`（`:3637-3645`）：**kind 校验在删除之前**、删除无条件、再看 exp —— H2 已修，"取出即废"语义正确。
- `issueDownloadTicket`（`:3611-3618`）`randomBytes(16)` = 128bit，不可枚举。
- zip 导出：`runZipExportGated`（`:3485-3500`）per-user 1 + 全局 2，`EXPORT_MAX_FILES=200` / `EXPORT_MAX_BYTES=500MB` / `EXPORT_MAX_DEPTH=12`（`coursewareTree.ts:38-42`），`normalizeZipPath`（`zip.ts:89-117`）挡 `..`、Windows 非法字符、保留名、超长段 —— **Zip Slip 不成立**。

### 3.5 注入

- **SQL**：全仓 `prepare()` 模板串里带 `${}` 的仅 4 处，**全部来自内部常量**：`db.ts:650`（`PRAGMA table_info(${table})`，table 是 `ensureCol` 的硬编码字面量）、`db.ts:652/730-732`（`ensureTableRebuild` 内部常量）、`uploads.ts:50`（`[{table:'posts'},{table:'feedbacks'}]` 常量数组）、`feedback.ts:358`（`clause` 只由内部常量条件 `join(' AND ')` 组成，`q` 走 `LIKE ? ESCAPE '\'` 且已转义 `%`/`_`/`\`）。
- 无动态 `ORDER BY` / `LIMIT` 拼接（`/api/feedback/admin` 用了 `toInt` 把 NaN 转 `undefined`，避开 `LIMIT ?` 的 datatype mismatch）。
- 无 `child_process` / `eval` / `new Function`（全仓 grep 零命中）。
- **ICS 注入**：`calendar.ts:15-29` `esc()` 顺序正确 —— 先归一 `\r\n?`→`\n`，再剔 `[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]`，再转义 `\ ; ,`，最后 `\n`→字面 `\n`。用户的 `nickname` 被拼进 `X-WR-CALNAME`，**但已转义**，注入不成立。
- **邮件头注入**：`smtp.ts:132-138` `encodeHeaderValue` 先 `.replace(/[\r\n]+/g,' ')` 折叠再判断 ASCII/走 RFC2047 base64；`escapeHtml:146-153` 覆盖 HTML 正文。
- **multipart 头注入**：`homeworkSubmit.ts:204-205` `safeName`/`safeType` 均剥离 `"` `\` `\r` `\n`（B3 已修）。

### 3.6 SSRF

- `platformFetch`（`platformHttp.ts:409-460`）：每一跳都 `assertRelayReachable`；`allowed = new Set(opts.allowedHosts ?? [hostOf(url)])`；跳转时 `if (!allowed.has(next.host)) throw`；`maxHops = 8`；`redirect: 'manual'`（`sendOnce:307-368`）。
- `absoluteUpstreamUrl`（`:110-123`）：只认 `http:`/`https:`、拒带凭据段、给了 `allowedHosts` 就强制包含。
- 四个平台（citel / phyvlab / physicslab / phydemo）的调用点，URL 要么是内部常量模板，要么经 `absoluteUpstreamUrl` 收敛的上游 href。**用户可控输入（`rpId` / `parentId` / `course.*` / `sid`）全部进 `URLSearchParams` 编码后拼在固定 host 的 path 上，不能改变目标主机。**
- `jarFetch`（`mis.ts:505-563`）：`redirect:'manual'` + 手动跟随即 `isAllowedRedirectHost` 判定在**发下一跳之前**；`readBounded` 32MB 上限。
- `vision.ts` 的 `BASE_URL` 来自环境变量，非用户输入（见 L6 的 redirect 问题）。
- **唯一缺口是 H1**（`courseware.ts:237`，上游可控的末跳）。

### 3.7 密码与密钥

- `hashPassword`/`verifyPassword`（`db.ts:950-966`）：scrypt 异步 + 16B salt + 32B key + `timingSafeEqual`；`stored.split(':')` 缺字段直接 false（游客空 hash 无法通过密码登录）。
- `TIMING_EQUALIZER_HASH`（`index.ts:1412-1465`）：账号不存在也执行一次完整 `verifyPassword`，响应统一 401「账号或密码错误」。
- `passwordPolicy.ts`：长度 8-128、`\p{C}` 控制字符、`WEAK_PASSWORDS`（含 `bjtu2024/2025/2026` 等校园词）、纯数字、全同字符、连续序列、含账号 —— 全部拒绝。
- `credCrypto.ts`：RSA-OAEP-SHA256 + `kid` 防密钥轮换错配 + 190B 明文上限 + 512 字符密文上限 + `CredError('CRED_KEY_STALE')`；`publicKeyInfo()` 只回 `{kid,alg,n,e}`（**不泄漏私钥**）。
- `credAtRest.ts`：AES-256-GCM，`enc:v1:iv:tag:ct`，12B 随机 IV；无前缀明文惰性透传（配合 `credMigration` 清扫）。
- `credMigration.ts:69-122`：启动时 `SELECT ... FROM independent_accounts` 逐行加密回写，单行失败只 `failed++` 不阻塞启动。
- `CRED_REQUIRE_ENCRYPTED=1` 在 `.env.example` 中**默认生效**（未注释），`readCredField`（`credCrypto.ts:171-185`）在开启时拒绝明文回退。
- `publicUser()`（`index.ts:1123-1131`）只回 id/username/nickname/role/avatar/theme/onboarded/accent/isGuest，**不含 `password_hash` / `feed_token`**。
- `.env.example`（149 行全文读过）：**无任何真实密钥/口令**，全部注释掉的示例；生效项只有 `PORT=3001`、`NODE_ENV=production`、`CRED_REQUIRE_ENCRYPTED=1`、`ADMIN_MIS_LOGIN=1`。
- `deploy/bjtu-helper.service`：`User=bjtu`（非 root）、`EnvironmentFile=-/etc/bjtu-helper.env`（密钥不入 unit 文件）、`Environment=` 只有 `NODE_ENV`/`PORT`，有注释论证原因。**无硬编码密钥。**
- 数据库实测（`server/data/bjtu-helper.db`，368640B；复制到可写目录后只读查询，副本已删；**未 dump 任何内容，只计数**）：
  - `users` 23 行（游客 18、admin 2）；
  - `password_hash LIKE '%:%'` 5 行，不含冒号 18 行 —— 与游客数一致，即游客是空/占位 hash，且 `getUserByUsername` 带 `AND is_guest = 0`；
  - `sessions` **18 行全部 `sha256:` 前缀，0 行明文**；
  - `independent_accounts` **0 行**（本机无平台凭据，故 `enc:v1` 覆盖率无法验证 —— 但 `credMigration` 在启动时清扫，逻辑正确）；
  - `password_resets` 0、`share_groups` 0、`client_errors` 0、`homework_details` 0。

### 3.8 头注入与 XSS 相关（服务端侧）

- `securityHeaders.ts:132-157`：CSP（`default-src 'self'`、`object-src 'none'`、`base-uri 'self'`、`frame-ancestors 'self'`、`img-src 'self' data: blob:`）、`nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: SAMEORIGIN`、`Permissions-Policy`、COOP/CORP。HSTS 由 nginx 下发（`nginx-server.conf:235`，`max-age=15552000 always`）。
- `/robots.txt`（`:6276`）、`/sitemap.xml`（`:6291`）、`/`（`:6195`）、`/app`（`:6203`）用 `req.get('host')` 拼接，但：nginx `server_name` 只接指定域名（`nginx-server.conf:181`）、`proxy_set_header Host $host`（`:260`）传的是规范化 host。故仅在"绕过 nginx 直连 3001"时可用（而 3001 默认只听 127.0.0.1）。
- `/download/:file`（`:6245-6269`）：`asked !== m.fileName || /[\\/]/.test(asked)` → 404，再用 `res.download(join(downloadsDir, m.fileName))` 走**清单里的**文件名，路径穿越不成立。
- SPA 兜底白名单 `HTML_ENTRY_PATHS`（`:6320-6334`，M9 已修），其余一律 404 `text/plain`。

### 3.9 错误处理与信息泄漏

- `fail()`（`:601-628`）：`HttpError` 用原状态码与原文案；`MisError`/`PlatformError` 映射到固定码表；**兜底 500 统一「服务器内部错误」**，堆栈只进 `console.error`。
- 错误中间件（`:6342-6369`）：body-parser 的 4xx 转中文文案（`entity.too.large` / `entity.parse.failed`），不泄漏内部路径。
- `/api/health`（`:1165-1205`）：`publicHealthPayload` 默认只回 `{ok, db, mail}`；详情需 `HEALTH_DETAIL_TOKEN`（`timingSafeEqual`）或本机 peer（`healthDetailAllowed:220-244`）。
- 访问日志不含 body / Authorization / query（`:493-503`）；`redactPath` 掩 ICS token（**但漏了下载票据，见 L2**）。

### 3.10 并发与状态机

- `db.ts:915-929` `tx()` = `BEGIN IMMEDIATE` / COMMIT / ROLLBACK，写事务串行化。
- `registerUser`（`db.ts:1010-1055`）在事务内复查重名 + 判首用户（H1 已修）；`hashPassword` 在事务外先算好，不把 scrypt 锁进写事务。
- `consumePasswordResetToken`：`UPDATE ... WHERE id=? AND reset_token_hash=?` 用 `changes===0` 做并发双花互斥。
- `respondPlan`（`plans.ts:351-357`）/ `updatePlan`：`UPDATE ... WHERE id=? AND status=?` + `changes===0` → 409。
- `runZipExportGated`（`index.ts:3485-3500`）：等全局槽期间二次检查 per-user，避免超卖。
- 定时器全部 `.unref()`（`:6436-6500`），不阻塞进程退出。

### 3.11 已确认的异常路径防护

- `report-card`（`:3190-3200`）：`lang` 白名单**写在 try 内**（注释记录了曾经写在外面导致 unhandledRejection + 进程退出的真实事故）。
- `asyncRoute`（`:652-677`）：`headersSent` 后 `res.destroy()`，避免重复写头。
- `uncaughtException` 置 `degraded=true` 后 3 秒 `process.exit(1)`，让 systemd 重启而非带病运行。

---

## 4. 与历史文档的差异

### 4.1 历史修复项复核结果：全部可核实

| 历史项 | 当前代码证据 | 结论 |
|---|---|---|
| S1 忘记密码权力三分 | `index.ts:1532-1581`（忽略 `body.newPassword`）+ `:1592-1617`（approve 发一次性 token）+ `:1643-1671`（complete 消费）+ `db.ts` `consumePasswordResetToken` | **已修复** |
| H1 注册首用户竞态 | `db.ts:1010-1055` 事务内 `COUNT(*) WHERE is_guest=0` | **已修复** |
| H2 下载票据可重放 | `index.ts:3637-3645` kind 校验在前 + 无条件删除 | **已修复** |
| H3 附件 Content-Type | `index.ts:3680-3688` + `ATTACHMENT_SAFE_MIME:3702-3725`（22 项，排除 html/svg） | **已修复** |
| H4 admin 走 MIS SSO | `index.ts:2650-2670` `ADMIN_MIS_LOGIN` 开关 + `[security]` 审计日志；admin 分支不轮换密码不吊销会话 | **已修复（取舍已记录）** |
| H5 会话改 HttpOnly Cookie | `index.ts:750-763` + `web/src/api.ts:22-135`（token 只存内存、清 `LEGACY_TOKEN_KEY`） | **已修复（前后端一致）** |
| M1 重名探测限速 | `index.ts:1305` `registerTakenProbeLimit` 10/h + `takenUsernameError:1309-1316` 用尽后换通用文案 | **已修复** |
| M2 密钥长度 + 统一 404 | `share.ts:40` `SECRET_LEN = 8`、`:368-393` 统一「密钥无效，请与分享者核对」 | **已修复** |
| M3 限流先判后记 | 所有 `makeSlidingWindowLimiter` 调用点均为 `isBlocked` → `hit` 顺序 | **已修复**（但见 M4：全局桶量级仍有问题） |
| M4 防降级最后 admin | `index.ts:4675-4721`（`id === uid(req)` + `countAdmins() <= 1`）、`:4751-4767`（DELETE 同） | **已修复** |
| M5 票据错误页转义 | `index.ts:3754-3770` `escapeHtmlBasic` | **已修复** |
| M6 body 路径精确匹配 | `index.ts:284-285` `needsLargeBody` 已精确 | **部分修复** —— `:298-301` 的首分支仍是裸前缀（见 M5） |
| M7 邮件头 CRLF | `smtp.ts:132-138` 先折叠再编码 | **已修复** |
| M8 `/uploads` 需登录 | `index.ts:532-551` + `:554-556` | **已修复**（归属校验仍缺，见 L1） |
| M9 SPA fallback 白名单 | `index.ts:6320-6334` `HTML_ENTRY_PATHS` | **已修复** |
| M10 `sanitizeImageRefs` | `feedback.ts:211-224` + `UPLOAD_REF_RE` | **已修复** |
| M11 `absoluteUpstreamUrl` | `platformHttp.ts:110-123`，`platformCitel.ts:248/349` 已用 | **已修复** |
| M14 CSP style 白名单 | `securityHeaders.ts:60-79` + `inlineStyleHashes()` | **已修复** |
| B2 campus relay 归属 | `campusRelay.ts:528-554` `entry.owner !== owner` → 403 | **已修复** |
| B3 multipart 头注入 | `homeworkSubmit.ts:204-205` | **已修复** |
| B10 ICS `\r` 注入 | `calendar.ts:15-29` | **已修复** |
| B11 作业附件 HTML | `bksy.ts:739-769` | **已修复** |
| D3 首用户不再自动 admin | `index.ts:2600` `role: UserRole = 'user'` | **已修复** |

**未发现"文档说修了但代码没修"的情形**（M6 属"修了一半"，已单列）。

### 4.2 需要修正历史文档结论的地方

> **`docs/安全评估_20261029.md` 作者自评：「SQL 注入、SSRF、路径穿越、Zip Slip 四类均不存在」。**

本次复核：
- **SQL 注入：成立**（全参数化，4 处模板插值均来自内部常量）。
- **路径穿越：成立**（`/download/:file` 白名单 + `/uploads` 正则 + `normalizeZipPath`）。
- **Zip Slip：成立**（同上，且导出只写不读）。
- **SSRF：不完全成立** —— 存在一处**上游可控**的末跳缺口（本文 **H1**，`server/src/courseware.ts:237`）。虽然攻击者不能直接控制该 URL，但"上游给什么就请求什么"不满足 SSRF 防护的基本要求；且同一仓库其余 8 处同类代码都做了校验，说明这是实现遗漏而非设计决策。**建议把该自评改为「用户可控输入不构成 SSRF；出站请求均经 host 白名单，唯 `bksyDownloadCourseware` 末跳待补」。**

### 4.3 历史文档未覆盖、本次新增的发现

按严重度：**H1**（SSRF 末跳）、**M1**（教务代理接口零限流）、**M2**（snapshot force 无限流）、**M3**（accounts 探活无限流）、**M4**（找回密码全局桶可打满）、**M5**（body 裸前缀残留）、**M6**（注册口预占学号）、**L1–L9**。

其中 **M1/M2/M3** 属同一类系统性问题：**历史审查把注意力放在"入口闸门"（登录、注册、开会话）上，而"用会话打上游"的昂贵接口普遍没配限流**。建议后续审查把"每次请求是否触发上游 I/O"作为限流审查的第一问。

### 4.4 环境/工作区层面的观察（运维建议，非代码漏洞）

1. `deploy/deploy.local.json` 含真实服务器信息 `{"host":"39.97.225.141","user":"root","port":22}`。已被 `.gitignore` 覆盖，但**该仓库不是 git 仓库**（`git ls-files` 报 `fatal: not a git repository`），无法证明历史提交中未出现。建议轮换密钥并在部署机上改用 `deploy.local.example.json` 的 paramiko `RejectPolicy` 指纹校验流程。
2. 根目录 `tmp-enc.mjs`（1023B，读 `/tmp/key.json` + `/tmp/sess.json` 造信封打 `/api/auth/mis/login` 的探测脚本）、`.tmp_leak_qq-friend.jpg`(92KB)、`.tmp_nav1.png`(210KB)、`.tmp_probe.png`(33KB) **不被 `.gitignore` 的 `.tmp/` 规则匹配**（该规则只匹配目录）。建议补 `.tmp_*` 与 `tmp-*.mjs`。
3. `server/data/` 含真实学生数据（`bjtu-helper.db` 368640B + 2 个 118784B 学期快照）。`dataPerms.hardenDataDir`（700/600）与 systemd `UMask=0077` 已覆盖，但工作区里的副本本身就是敏感数据 —— 分发仓库/镜像时应排除。

---

## 5. 未完成项

- **依赖 CVE 精确核对**：`server/pnpm-lock.yaml` 实测锁定 `cheerio@1.2.0` / `cors@2.8.6` / `express@4.22.3`，均为 2026 年较新版本；但本机 `node_modules` 只有 4 个包（express/react/react-dom/typescript），**无法离线解析实际安装版本，也未联网查询**。结论：`package.json` 用 caret（`^4.21.2` 等），重新 `install` 会漂移；lockfile 已钉住，建议 CI 改用 `--frozen-lockfile`。**具体 CVE 编号待确认。**
- **线上 crontab 实际指向**（L9）：需要 `crontab -l` 输出。
- **`cred-at-rest.key` 与 `enc:v1` 覆盖率**：本机 `independent_accounts` 为 0 行，无法验证非空数据的覆盖率；`credMigration` 逻辑正确，但"启动清扫"在存量数据上的效果只能等线上确认。
- **`ssoSm2.min.js` 与学校下发文件的哈希一致性**：需要学校原始文件才能比对。
