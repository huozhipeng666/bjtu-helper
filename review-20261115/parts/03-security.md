---

## 三、安全隐患清单

> **与历史文档的比对结论**：`docs/` 下 8 份历史评审共登记 S1、H1–H9、M1–M14、B2/B3/B10/B11、D3 等 23 项修复。本次逐项回到代码核实，**全部能在当前工作区找到对应实现，没有「文档说修了但代码没修」的情形**。
> 但历史自评里有一句需要修正：「SQL 注入、SSRF、路径穿越、Zip Slip 四类均不存在」——前 3 类成立，**SSRF 不完全成立**（见 S-07）。
>
> **总判决**：未发现可远程无凭据直接利用的高危漏洞。最严重的一条（S-01）不是攻击者可用，而是**同一台设备上换账号后断网会读到上一个人的数据**——不需要任何攻击能力，日常场景即触发。

### 3.1 汇总表

#### 高（1 条）

| 编号 | 位置 | 风险场景 | CSP 是否缓解 |
|---|---|---|---|
| **S-01** | `web/public/sw.js:88-100` + `web/src/lib/privacyCache.ts:9` + `web/src/api.ts:320-323` + `web/src/App.tsx:816` | SW 缓存键在 Cookie 认证下恒为 `'anon'`，**换账号后断网可读到上一个人的课表/DDL/考试** | 否（不经 DOM） |

#### 中（6 条）

| 编号 | 位置 | 风险场景 | CSP 是否缓解 |
|---|---|---|---|
| S-02 | `web/src/landing/landing.ts:195-199` | 落地页把清单里的 `m.url` 直接赋给 `<a href>`，无同源/协议校验 → 诱导下载恶意 APK | 部分（`javascript:` 被拦，导航跳转不受 CSP 管） |
| S-03 | `web/src/lib/systemBrowser.ts:69-79` | `openInSystemBrowser()` 只校验 `^https?://`，无 host 白名单，3 个调用点 | 否（跨到原生） |
| S-04 | `web/src/lib/deviceRelay.ts:108` | 设备出口把服务端下发的任意 `url` 原样交给原生 HTTP | 否（跨到原生） |
| S-05 | `web/src/App.tsx:816` + `web/src/lib/privacyCache.ts:41-43` | 登出不 `await` 清理 + 异常静默吞掉 → 点完退出立刻关页面则清理做一半 | 否 |
| S-06 | `web/public/sw.js:212-227` | SW `message` 监听不校验 `event.source`/`event.origin`，且 `startsWith('/')` 会把 `/api/*` 放进 `cache.add`（带 Cookie） | 部分（需先有同源执行权） |
| S-07 | `server/src/courseware.ts:237` + `:201-207` | 课件下载末跳 URL 来自上游 `rpUrl`，不校验 scheme/host，`jarFetch` 带着会话 Cookie 请求它并把响应体外吐 → **上游被控即变 SSRF 代理** | — |

#### 低（13 条）

| 编号 | 位置 | 风险场景 |
|---|---|---|
| S-08 | `server/src/index.ts:2782/2829/2856/2879` | 教务代理接口（`mis/login`/`courses`/`timetable`/`sync`）**零限流**；`misAllowed()` 全仓只有 3 个调用点且全在「开会话」上 |
| S-09 | `server/src/index.ts:5608` + `:5571-5593` | 物理实验快照 `?force=1` 完全跳过 5min 缓存且接口无限流 → 反复真实登录上游（走手机中继） |
| S-10 | `server/src/index.ts:5468` / `:5514` | 平台账号保存/校验无独立限流，每次真实打上游 → 借用本站出口 IP 做上游口令喷洒 |
| S-11 | `server/src/index.ts:1569-1570` | 找回密码全局桶 `hit` 无条件执行（账号不存在也记账），全局 500/h ÷ per-IP 30 → **约 17 个 IP 即可打满**，之后全站唯一恢复通道对所有真用户 429 |
| S-12 | `server/src/index.ts:1322-1398` | 注册不与学号空间隔离（只校 `length >= 3`）→ 可预占真实学号的昵称/头像（share 快照会展示），直到本人 SSO 登录被夺回 |
| S-13 | `server/src/index.ts:532` | `/uploads/:name` 只校「任意有效会话（含游客）」，无工单归属校验 |
| S-14 | `server/src/index.ts:480-484` | 应用日志 `redactPath` 未掩 `/dl/cw`、`/dl/cwz` 票据，H9 只修了 nginx 侧 |
| S-15 | `server/src/mis.ts:342` | 重定向白名单含 `.edu.cn` 通配，比实际所需过宽 |
| S-16 | `server/src/index.ts:4782` | `client-errors` 匿名提交只有 per-IP 桶、无全局桶，留 30 天可膨胀表 |
| S-17 | `server/src/index.ts:4881` | 游客可提反馈且成功即发管理员邮件、无全局邮件配额 |
| S-18 | `server/src/vision.ts:584` | 未设 `redirect: 'manual'`，Vision API 的 `Authorization: Bearer` 可能随重定向走 |
| S-19 | 多处（见 3.3） | 前端凭据与剪贴板一组 9 项小问题 |
| S-20 | `server/src/ssoSm2.ts:34`、`server/src/credAtRest.ts:29`、`deploy/backup.sh` vs `backup-cron.sh`、依赖 CVE | 供应链与密钥托管（**依赖 CVE 编号待确认**） |

---

### 3.2 展开：S-01（唯一高危）

**位置**：
- `web/public/sw.js:88-100` —— `authKeyOf()` / `scopedKey()`
- `web/src/lib/privacyCache.ts:9` —— 那句已经失效的安全声明
- `web/src/api.ts:320-323` —— 浏览器路径**从不**设置 `Authorization`
- `web/src/App.tsx:816` —— 登出清理

**成因（这是 2026-10 认证改造的衍生缺陷）**

`sw.js:88-100` 现在的实现还是按 Bearer 时代写的：

```js
function authKeyOf(request) {
  const auth = request.headers.get('Authorization') || ''
  if (!auth) return 'anon'
  let h = 5381
  for (let i = 0; i < auth.length; i++) h = ((h << 5) + h + auth.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
```

而 2026-10 的 H5 评审把浏览器认证改成了 `HttpOnly` Cookie（`api.ts` 的 `getToken()` 只返回**内存** token，浏览器正常路径下恒为空串）：

```ts
// api.ts:320-323
const token = getToken();
if (token) {
  headers.set('Authorization', `Bearer ${token}`);
}
```

于是浏览器发出的每个 `/api/courses` 请求**都不带** `Authorization` → `authKeyOf` 恒返回 `'anon'` → `scopedKey()` 对**所有账号返回同一个缓存键**。SW 缓存了 A 的课表，A 登出、B 登录，B 断网打开 → 命中 A 的缓存。

`privacyCache.ts:9` 那句注释现在是**错误的**，而且比没有注释更危险：

```
 * 缓存键已经按 token 摘要分桶（`__ck=`），所以「换账号后读到上一个人的数据」不会发生。
```

**危害**：跨账号个人信息泄露（课表、DDL、考试、成绩摘要）。这是本产品承诺「离线看课表」的直接副作用，触发条件是**日常场景**（宿舍共用电脑 / 手机借人 → 换号 → 弱网或断网首屏），不需要攻击者具备任何代码执行能力，CSP 也管不到（数据不经 DOM 注入）。

**为什么两次评审都没抓到**：上一次评审（`docs/安全评估_20261029.md`）站在 H5 改动**之前**审 Bearer 方案；本次站在**之后**审 Cookie 方案。中间那次改造只改了 `api.ts` 和 `index.ts`，没有人回头看「哪些地方在从请求里推断身份」。这条规律可复用，见 3.4。

**修复**（三段，必须一起改一起验收）

**第一段：SW 侧改成「由页面显式告知作用域」，不再猜。**

```js
/* web/public/sw.js —— 替换 88-100 行的 authKeyOf / scopedKey */

/**
 * 会话作用域（由页面通过 postMessage 显式同步）。
 *
 * ⚠️ 历史坑：这里原来是从 `Authorization` 请求头派生缓存键。2026-10 认证改成
 *   HttpOnly Cookie 后，浏览器 fetch 不再带那个头，于是键恒为 'anon' ——
 *   设备上所有账号共用一个桶，换号后断网会读到上一个人的课表。
 *   请求头本就不可靠（它不参与 Cache 匹配，也随时可能被认证方案变更打断），
 *   所以改成由页面在登录态确定后**显式**告知。
 *   默认值 'anon' 是**保守**的：在页面同步之前，缓存写入与读取都落在 anon 桶，
 *   宁可"第一次离线看不到"也不要"看到别人的"。
 */
let sessionScope = 'anon'

function scopedKey(url) {
  return `${url.pathname}${url.search ? `${url.search}&` : '?'}__ck=${sessionScope}`
}
```

```js
/* web/public/sw.js —— 替换 212-227 行的 message 监听，加入作用域同步 */

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || typeof data !== 'object') return

  /* 只接受同源窗口发来的消息。虽然"能往这个 SW 发消息"本身就要求同源执行权，
     但显式校验能在 XSS 被收窄后拦掉一层，且成本是零。 */
  if (event.source && event.source !== self) {
    try {
      if (new URL(event.source.url).origin !== self.location.origin) return
    } catch {
      return
    }
  }

  /* —— 会话作用域同步 —— */
  if (data.type === 'SESSION_SCOPE') {
    const next = typeof data.scope === 'string' && /^[a-z0-9]{1,32}$/i.test(data.scope) ? data.scope : 'anon'
    if (next === sessionScope) return
    sessionScope = next
    event.waitUntil(purgeOtherBuckets(next))
    return
  }

  /* —— 原有预缓存逻辑，补上 /api 排除 —— */
  if (data.type !== 'PRECACHE_URLS' || !Array.isArray(data.urls)) return
  event.waitUntil(
    (async () => {
      const urls = data.urls
        .filter(
          (u) =>
            typeof u === 'string' &&
            u.startsWith('/') &&
            /* ⚠️ 必须排除接口路径：`cache.add` 会带上 Cookie 发真实请求，
               把 /api/* 的响应（含个人信息）写进静态预缓存桶，且不按账号分桶。 */
            !u.startsWith('/api/') &&
            !u.startsWith('/uploads/')
        )
        .slice(0, 80)
      if (urls.length === 0) return
      const cache = await caches.open(CACHE_NAME)
      await Promise.all(urls.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => undefined)))
    })()
  )
})

/** 切到新作用域后，把其它桶里的 /api/* 条目删掉 —— 只留当前身份的那一份 */
async function purgeOtherBuckets(keep) {
  try {
    const names = await caches.keys()
    for (const name of names) {
      const cache = await caches.open(name)
      const reqs = await cache.keys()
      const drop = reqs.filter((req) => {
        const u = new URL(req.url)
        if (!u.pathname.startsWith('/api/')) return false
        const ck = u.searchParams.get('__ck')
        return ck !== null && ck !== keep
      })
      await Promise.all(drop.map((r) => cache.delete(r)))
    }
  } catch {
    /* 配额/隐私模式：清理失败不该影响登录 */
  }
}
```

**第二段：页面侧在登录态落定后同步作用域。**

```ts
/* 新增 web/src/lib/swScope.ts */

import { getLocalSessionScope } from '../api'

/**
 * 把当前会话作用域同步给 Service Worker。
 *
 * 调用时机（三个，缺一不可）：
 *   ① 应用启动、拿到 user 之后；② 登录成功之后；③ 登出、作用域轮换之后。
 * 必须在 `user` 已确定之后调用 —— 在未登录时调会先把 'anon' 写进缓存键，
 * 登录后再切一次，白白多付出一次清理。
 */
export function syncSwScope(): void {
  try {
    const sw = navigator.serviceWorker?.controller
    if (!sw) return
    sw.postMessage({ type: 'SESSION_SCOPE', scope: getLocalSessionScope() })
  } catch {
    /* SW 未启用 / 隐私模式：没有缓存，也就没有串号面 */
  }
}
```

```tsx
/* web/src/App.tsx —— 在 user 变化处补一行（约 600-660 行，登录态落定的 effect 内） */

useEffect(() => {
  if (!user) return
  syncSwScope()
}, [user])
```

```tsx
/* web/src/App.tsx:816 —— 登出路径，改成先轮换作用域再清理，且必须 await */

/*
   顺序不可反：先 rotate 再 sync，否则 SW 收到的还是旧作用域，
   清理会把"刚切过去的新桶"当成别人的删掉。
   这里必须 await —— 之前是 `void purgeApiCaches()`，用户点完退出立刻关标签页
   就会让清理做一半，下一个人拿到设备仍能读到 Cache Storage 里的课表。
*/
rotateLocalSessionScope()
await purgeApiCaches()      // 原来是 void purgeApiCaches()
syncSwScope()               // 通知 SW 当前是 'anon' 桶，并删掉旧桶
```

**第三段：删掉那句已经不成立的注释。**

```ts
/* web/src/lib/privacyCache.ts:9 —— 原文 */
 * 缓存键已经按 token 摘要分桶（`__ck=`），所以「换账号后读到上一个人的数据」不会发生。

/* 改为 */
 * 缓存键按**会话作用域**分桶（`__ck=`，由 `lib/swScope.ts` 显式同步给 SW）。
 * ⚠️ 2026-11 修正：2026-10 认证从 Bearer 改成 HttpOnly Cookie 后，SW 侧仍从
 *    `Authorization` 头派生分桶键，而浏览器不再发那个头 → 键恒为 'anon'，
 *    所有账号共用一个桶。此处原注释"不会发生串号"是**错的**，已随 S-01 一并修复。
```

**验收清单**
1. A 登录 → 打开课表 → 断网 → 仍能看到 A 的课表（离线能力没退化）。
2. A 登出 → B 登录 → **断网**打开首页 → 应看到「离线且无缓存」的提示，**绝不能**看到 A 的课表。
3. 登出后立刻关标签页 → 重开 → `caches.keys()` 里 `/api/*` 条目应为 0。
4. DevTools → Application → Cache Storage，确认键名形如 `/api/courses?__ck=abc123`，且换号后 `__ck` 变化。

---

### 3.3 展开：中危与低危

#### S-02 / S-03 / S-04 · 「把外部数据当导航目标」的三个出口 — 中

这三条是同一类问题的三个出口，合起来看比单看更清楚：**应用内已经把「外链必须校验」做对了，但校验收口在不同位置，落地页与原生桥两个出口漏了。**

`web/src/lib/appUpdate.ts:221-227` 是**正确样例**（应用内下载 APK 时的同源校验）：

```ts
// appUpdate.ts:221-227 —— 已正确
const u = new URL(url, location.href)
if (u.origin !== location.origin) throw new Error('下载地址不是本站')
```

**S-02**：`web/src/landing/landing.ts:195-199`

```ts
// landing.ts:195-199
const btn = document.createElement('a')
btn.href = m.url          // ← 无同源、无协议校验
btn.download = ''
```

网络清单（`/download/latest.json` 之类）一旦被中间人篡改、或服务端配置写错，`m.url` 可以是任意地址。`javascript:` 会被浏览器/CSP 拦，但 `https://evil.example/android.apk` 不会——用户点「下载 Android 版」拿到的是恶意 APK。**下载跳转不经 DOM 注入，CSP 管不到。**

修法（与 `appUpdate.ts` 同源）：

```ts
// landing.ts:195 附近
const resolved = new URL(m.url, location.href)
/* 与 lib/appUpdate.ts:221-227 同一条标准：下载目标必须同源。
   落地页的清单来自网络，不校验就等于把「下载什么」的决定权交给了网络。 */
if (resolved.origin !== location.origin) {
  btn.href = '/download/latest'
} else {
  btn.href = resolved.href
}
```

**S-03**：`web/src/lib/systemBrowser.ts:69-79`

```ts
export function openInSystemBrowser(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false    // ← 只有协议校验
  ...window.BjtuNet?.openBrowser?.(url)
}
```

三个调用点：`lib/appUpdate.ts:231`、`components/apps/CoursewareApp.tsx:179`、`:230`。后两者传的是**上游平台下发的课件/附件地址** —— 与 S-07 同源风险，只是外跳发生在客户端。用户可以确认弹窗，但提示里只会写「将在浏览器中打开」，不会暴露主机名。

修法：把允许的宿主收进常量白名单（与 `server/src/platformPhyvlab.ts:106` 的 `url.startsWith(ORIGIN)` 同思路），或至少在调用方传入前用 `safeExternalUrl` 校验并**在确认弹窗里显示主机名**。

**S-04**：`web/src/lib/deviceRelay.ts:108`

设备出口（手机原生 HTTP 桥）把服务端下发的 `task.url` 原样交 `window.BjtuNet.fetch`。**这一条与 S-07 是同一个信任链的两端**：服务端 `campusRelay` 会下发 URL，手机端执行。修 S-07（服务端末跳白名单）即可同时收敛这条；单独加固的话，在 `deviceRelay` 里加「只允许已知上游 host」的断言，让越权在客户端也失败一次。

#### S-05 · 登出清理不 await + 异常静默 — 中

`web/src/App.tsx:816` 是 `void purgeApiCaches()`：不 await、不 catch。`lib/privacyCache.ts:41-43` 的 catch 又是静默的。用户点「退出登录」后立刻关标签页/锁屏，清理流程只走了一半，Cache Storage 里的课表仍在。**与 S-01 叠加时后果放大**：S-01 让所有账号共用一个桶，S-05 让切换时旧数据删不干净。

修法见 S-01 第二段的 `App.tsx:816` 改造（必须 `await`，并且先 rotate 再 purge）。

#### S-06 · SW `message` 监听不校验来源 — 中

`web/public/sw.js:212-227` 的 `message` 监听：不校验 `event.source`/`event.origin`，且对 `u.startsWith('/')` 的 URL 直接 `cache.add` —— 传入 `/api/courses` 就会带上 Cookie 发真实请求并把个人信息写进**不按账号分桶**的静态预缓存。修法同 S-01 第一段（已包含 origin 校验与 `/api/` 排除）。

#### S-07 · 课件下载末跳 URL 不校验 host，构成 SSRF 代理 — 中

**位置**：`server/src/courseware.ts:237`（消费点）+ `:201-207`（`parseDownloadTicket`）

```ts
export function parseDownloadTicket(json: unknown): string {
  const root = (json ?? {}) as Record<string, unknown>
  const accepted = root.flag === true || str(root.flag) === 'true'
  const url = str(root.rpUrl)
  if (!accepted || !url) throw new MisError('平台未返回有效的下载地址（该文件可能未开放下载）')
  return url                    // ← 只判非空，不判 scheme / host
}
```

```ts
// courseware.ts:232-239
const fileRes = await jarFetch(jar, url, { headers: { Referer: BKSY_ORIGIN } })
if (!fileRes.response.ok) throw new MisError(`文件下载失败（HTTP ${fileRes.response.status}）`)
...
return { bytes: fileRes.raw, contentType: ct, fileName }
```

`jarFetch`（`server/src/mis.ts:505`）内部**没有 host 白名单**（只有 `redirect: 'manual'` + 按 host 分桶的 Cookie jar）。所以只要上游 `rpUrl` 返回任意地址，服务端就会去请求它，并把响应体原样回传给用户 —— 一个「上游可注定的 SSRF 读取代理」。**同仓其余 8 处同类代码都做了 `includes(BKSY_HOST)` 之类校验，唯此一处漏**（例如 `courseware.ts:228` 自己就在上面几行校验了 `ticketRes.url.includes(BKSY_HOST)`）。

**风险场景**：学校平台被入侵/被 DNS 劫持/平台侧出现反射型 `rpUrl` 时，攻击者可以把本站当成跳板访问内网（`http://127.0.0.1:...`、`http://10.x.x.x`、云元数据 `169.254.169.254`），响应体直接落进用户下载的文件里。
**危害**：内网端口扫描 / 云元数据读取（可拿到实例凭证）/ 内网服务响应外泄。
**为什么定「中」而不是「高」**：末跳地址不是用户直接可控的，需要先控制上游或中间人，属「前置条件成立后危害很大」的类型。

**修复**：

```ts
// server/src/courseware.ts:201-207 —— 与同文件 :228 的既有标准对齐
export function parseDownloadTicket(json: unknown): string {
  const root = (json ?? {}) as Record<string, unknown>
  const accepted = root.flag === true || str(root.flag) === 'true'
  const url = str(root.rpUrl)
  if (!accepted || !url) throw new MisError('平台未返回有效的下载地址（该文件可能未开放下载）')
  /* 票据 URL 决定服务端下一个请求打哪里 —— 必须与 BKSY_HOST 同源。
     同文件 :228 已经对 ticketRes.url 做过同样的校验，这里漏了：
     少了这一行，上游返回什么地址服务端就去请求什么地址，等于一个 SSRF 读取代理。 */
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new MisError('下载票据地址非法（平台可能已改版）')
  }
  if (!parsed.host.includes(BKSY_HOST)) throw new MisError('下载票据地址不在平台域内，已拒绝')
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new MisError('下载票据地址协议不受支持')
  return url
}
```

```ts
// server/src/courseware.ts:232-239 —— 返回前再校一次最终 URL（防 maxHops 内的合法跳转把 host 换掉）
const fileRes = await jarFetch(jar, url, { headers: { Referer: BKSY_ORIGIN } })
if (!fileRes.url.includes(BKSY_HOST)) throw new MisError('下载被重定向到平台域外，已拒绝')
if (!fileRes.response.ok) throw new MisError(`文件下载失败（HTTP ${fileRes.response.status}）`)
```

#### S-08 · 教务代理接口零限流，入口设了闸门而使用端没设 — 低（系统性盲区）

`server/src/index.ts` 的 `mis/login`(2782)、`courses`(2829)、`timetable`(2856)、`sync`(2879) 直接打学校上游，**没有任何限流**。而 `misAllowed()` 全仓只有 3 个调用点（`:2614`、`:2620`、`:2772`），全在「开会话」这一步上。

**危害**：`misFetchAll` 一次会发出十余次上游请求、耗时十几秒。单个已登录账号可以反复触发，让**本站在学校那边共享的出口 IP** 被风控拉黑 —— 那时全站所有人的课表导入一起失效，而且现象是「学校站点出问题了」，没人会想到是本站在刷。

**修复**：复用同一个 Map，给「使用会话」这一类加独立配额。

```ts
// server/src/index.ts:2401 附近，紧随 misAllowed 定义之后
const MIS_PROXY_LIMIT = 40          // 每分钟 40 次，够正常用户反复点
const MIS_PROXY_WINDOW_MS = 60_000

/**
 * 代理调用的闸门。与「开会话」分开计 —— 开会话是低频动作，
 * 代理调用（courses/timetable/sync）才是真正把请求打到学校上游的地方，
 * 一次可能放大成十余次上游请求。不给它们设闸，等于把本站出口 IP 交给用户去刷。
 */
function requireMisProxyQuota(userId: number, kind: string): void {
  const key = `misproxy:${kind}:${userId}`
  if (!misAllowed(key, MIS_PROXY_LIMIT, MIS_PROXY_WINDOW_MS)) {
    throw new HttpError(429, '操作过于频繁，请稍后再试（同步需要访问学校站点，请勿重复点击）')
  }
}
```

调用点（每条路由进入真实上游之前一行）：`:2829` `requireMisProxyQuota(userId, 'courses')`、`:2856` `'timetable'`、`:2879` `'sync'`、`:2782`（mis/login）用 `'login'`。

> 与 B-M11 的关系：B-M11 修的是 **body 解析**的上限分叉；S-08 修的是**上游调用**的配额。两者都在 `index.ts` 但不同层，不重复。

#### S-09 ~ S-12 · 四条「桶被外人打满」类 — 低

| 编号 | 位置 | 成因 | 修法 |
|---|---|---|---|
| **S-09** | `index.ts:5608` + `:5571-5593` | 物理实验快照 `?force=1` 跳过 5min 缓存，接口本身无限流 → 反复触发真实上游登录（还走手机中继，耗用户流量） | 加 `snapshotForceLimit = makeSlidingWindowLimiter(600_000, 3)`；`force` 只在无缓存时生效 |
| **S-10** | `index.ts:5468` / `:5514` | 平台账号保存/校验每次都真实打上游，无独立限流 → 借本站出口 IP 对上游做口令喷洒（撞库溯源会指向本站） | `accountVerifyLimit = makeSlidingWindowLimiter(3600_000, 10)`，按 userId |
| **S-11** | `index.ts:1569-1570` | `resetReqGlobalLimit`（500/h）与 `resetReqIpLimit`（30/30min）都是「最后记账」，但**账号不存在也记账** → 17 个 IP × 30 次即可把全局桶打满，之后所有真用户 30 分钟进不去（这是全站唯一的密码恢复通道） | 只在 `createPasswordReset` 真的写了待审记录时才 `hit('global')`；IP 桶保持无条件记（防枚举也需要） |
| **S-12** | `index.ts:1322-1398` | 注册只校 `username.length >= 3`，不与学号空间隔离 → 可抢注真实学号，占住昵称/头像，share 快照里会展示给同群成员（冒充） | 注册时若用户名形如学号（纯数字 8~12 位）则拒绝，提示「学号请用教务登录」；或注册后 `provisionStudentAccount` 夺回时把昵称/头像一并重置 |

#### S-13 ~ S-18 · 六条边界收敛 — 低

| 编号 | 位置 | 成因与危害 | 修法 |
|---|---|---|---|
| **S-13** | `index.ts:532` | `/uploads/:name` 只要求「任意有效会话」，不校验该图是否属于查看者的工单 → 任一登录用户（含游客）拿到文件名即可看别人的反馈截图 | 文件名本身是 `[a-z0-9]{1,16}-[0-9a-f]{16}` 随机串（不可枚举），所以实际风险低；若要彻底，给 `feedbacks.images` 建 `(file → owner)` 反查，鉴权时比对 |
| **S-14** | `index.ts:480-484` | `redactPath` 只脱敏 `/api/calendar/<token>`，`/dl/cw/<ticket>`、`/dl/cwz/<ticket>` 这类下载票据会以明文进 ACCESS_LOG（H9 只修了 nginx 侧） | 在 `redactPath` 里补一条：`/^\/dl\/(?:cw|cwz)\/([^/]+)$/` → `/dl/cw/***` |
| **S-15** | `mis.ts:342` | 重定向白名单用 `.edu.cn` 通配，任何 `*.edu.cn` 都放行 → 若学校站点上存在开放重定向，可把携带 ticket 的跳转引到任意 edu.cn 域名 | 收紧到实际用到的 3~4 个 host（`sso.` / `mis.` / `aa.` / `citel.`） |
| **S-16** | `index.ts:4782` | `client-errors` 匿名提交只有 per-IP 桶、无全局桶，表留 30 天 → 分布式小流量可让表膨胀（每行最多 ~3KB） | 加全局桶（例如 5000/h）；或对 `userId === null` 的记录只留 7 天 |
| **S-17** | `index.ts:4881` | 游客可提反馈，成功即 `notifyAdminsByMail` → 无全局邮件配额，可用来刷管理员邮箱/SMTP 配额 | 游客提交不触发邮件；非游客加 `feedbackMailLimit`（如 20/h 全局） |
| **S-18** | `vision.ts:584` | 调用 Vision API 未设 `redirect: 'manual'`，`Authorization: Bearer <VISION_API_KEY>` 可能随 302 发往第三方 | 加 `redirect: 'manual'`；遇 3xx 直接抛错 |

#### S-19 · 前端凭据与剪贴板一组（9 项小问题，合并上报）— 低

| 位置 | 问题 | 修法 |
|---|---|---|
| `ShareView.tsx:482,502`、`CoupleView.tsx:479,992`、`ProfileView.tsx:279` | 5 处直调 `navigator.clipboard`，未走 `lib/clipboard.ts` 降级链 → http 下静默失败（功能后果见 B-H3 / B-M9） | 统一 `import { copyText } from '../lib/clipboard'` |
| `lib/avatar.ts:34-35` | 只校验 MIME，无 `file.size` 上限；`readAsDataURL` 会产生 1.33 倍内存副本 | 加 `if (file.size > 8 * 1024 * 1024) throw` |
| `components/AuthForm.tsx:152-197` | 登录/注册成功与失败都不清 `password` state，组件卸载后才随闭包释放 | 成功分支 `setPassword('')` |
| `api.ts:426` | 错误上报带完整 `location.search`（可能含 `?secret=`、`?token=`） | 上报前剥掉 query，或只报 `pathname` |
| `lib/safeUrl.ts:39-61` | 未做 IDN/punycode 归一化 → `аpple.com`（西里尔字母 а）与 `apple.com` 在肉眼与部分 UI 里不可区分 | 用 `new URL().hostname` 再 `punycode` 归一后比对，或在 UI 上展示 punycode |
| `App.tsx:576,649,838` + `types.ts:43` | `setToken(res.token)` 实收 `undefined`（服务端 Cookie 模式下不返回 token），类型声明却要求 `string` | 改成 `token?: string`，或删掉这三处调用（`getToken()` 已只读内存） |
| `lib/clipboard.ts` vs `lib/markdownExport.ts:32-60` | 复制功能两份实现，行为不一致（后者没有降级链） | 删掉 `markdownExport` 里的那份，改 import |
| `web/public/landing-redirect.js:34` | `location.search.indexOf('home=1')` 子串匹配，`?xhome=1` 也命中 | 改 `new URLSearchParams(location.search).get('home') === '1'` |
| `components/apps/ReportCardApp.tsx:251` | `blob:` 塞 iframe，而 CSP **无 `frame-src`**（回落 `default-src 'self'`）→ **待实测**是否白框 | 先在 CSP 里显式加 `frame-src 'self' blob:`，再实测；若不想放宽，改成新窗口打开 |

#### S-20 · 供应链与密钥托管 — 低（部分待确认）

| 项 | 位置 | 现状与判断 |
|---|---|---|
| **SM2 脚本用 `node:vm` 跑 82KB 压缩 JS** | `server/src/ssoSm2.ts:34`、`ssoSm2.min.js`（82,867 B）、`ssoSm2.source.ts`（84,210 B） | 脚本是**静态内联常量**（`scripts/gen-sm2-source.mjs` 生成），运行期不读盘、不出网，`vm` 沙箱只注入 `console/setTimeout/clearTimeout/Buffer/crypto`。**这是刻意的取舍**（学校官方脚本才能保证 SM2 密文字节级兼容），不是漏洞。可改进项：`scripts/verify-sm2-dist.mjs` 目前只校验「产物里含 SM2 字样」，可再加一条 **源文件的 sha256 固定值**，让「学校脚本被换掉」这件事在 CI 里可发现 |
| **凭据静态加密密钥与密文同机同目录** | `server/src/credAtRest.ts:29-52` | 设了 `CRED_PRIVATE_KEY_PEM` 时从同一把 RSA 私钥派生 AES 密钥（好）；未设时退化为 `dataDirPath/cred-at-rest.key`（0600）。**密钥与 `.db` 在同一目录**：`backup.sh` 只备份 `.db` 不带 key，所以备份外流解不开（正确）；但**拿到整机**则两者都拿到。代码注释已如实记录这个取舍，属设计选择而非缺陷，此处记录以免后人重复讨论 |
| **两个备份脚本并存，线上用哪个无法判定** | `deploy/backup.sh`（`VACUUM INTO`，**未加密**）vs `deploy/backup-cron.sh`（AES-256） | 从仓库无法判定 crontab 指向哪个。若线上跑的是 `backup.sh`，则每天一份**明文全库**落到 `/backup`——与 `credAtRest.ts` 的存在意义直接冲突。**待确认**：请提供 `crontab -l` 输出 |
| **依赖 CVE 编号待确认** | `server/pnpm-lock.yaml`、`web/pnpm-lock.yaml` | 锁文件解析：`body-parser@1.20.9`、`cheerio@1.2.0`、`cors@2.8.6`、`express@4.22.3`、`path-to-regexp@0.1.13`、`qs@6.16.1`、`send@0.19.2`、`serve-static@1.16.3`；web：`esbuild@0.21.5`、`react@18.3.1`、`rollup@4.65.0`、`vite@5.4.21`。**均为较新版本，且 express 已升到 4.22.3】。但沙箱不出网、本机只有 4 个实际安装包，**无法离线核 CVE**。请在能出网的机器上跑 `pnpm audit --prod`（在 `server/` 与 `web/` 各跑一次），把输出贴回，我据此补全 |

---

### 3.4 一条可复用的规律（比单条修复更有价值）

S-01 的成因是：**认证载体（Bearer → HttpOnly Cookie）变更后，所有「从请求里推断身份」的旁路都没跟着改**。本项目里的旁路至少有三类，建议在 `SECURITY.md` 里加一节检查清单，任何认证改造都必须逐条过：

| 旁路类型 | 本项目实例 | 失效表现 |
|---|---|---|
| **离线缓存分桶** | `web/public/sw.js:88-100` 的 `authKeyOf` | 全账号共用一个桶（S-01） |
| **错误上报/埋点归属** | `web/src/api.ts:426`、`/api/client-errors` 的 `userId` 推断 | 上报全落到 `null`，排障时无法按用户聚合 |
| **限流键** | `server/src/index.ts:4782` 的 `u${userId}` vs `ip${ip}` | 登录用户被当成匿名 IP 限流（更严，不危险但行为变了） |

**判别方法**：凡代码里出现 `request.headers.get('Authorization')`、`req.headers.authorization`、`localStorage.getItem('...token')`、`getToken()` 的返回值被当作身份依据——只要浏览器走 Cookie，都是候选。

<!--SECTION-4-MOTION-->
