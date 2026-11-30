# 前端（浏览器侧）安全审查报告

- **审查对象**：`web/`（React 18.3 + TypeScript + Vite，约 46000 行）+ `web/public/`（SW / theme-init / landing-redirect / landing-fx）+ `web/landing.html`
- **审查日期**：2026-11-15
- **审查方式**：只读静态审查（源码 + 服务端对拍），未修改任何源码
- **基线**：`tsc -p web/tsconfig.json --noEmit` = exit 0，本报告不含类型错误
- **结论先行**：前端**没有可被远程触发的 XSS**。React 侧字符串注入面近乎为零（全仓唯一 `dangerouslySetInnerHTML` 是服务端生成的验证码 SVG，字符集固定），CSP 又是 `script-src 'self'` 无 `unsafe-inline`/`unsafe-eval`。本轮 15 条问题中**没有一条**能直接达成"跨站执行脚本"。真正的风险集中在三类：**① 跨账号数据残留（SW 缓存键在 Cookie 认证下退化为常量）**、**② 把外部/服务端数据当导航目标（href / openUrl / 原生 HTTP 桥）**、**③ 隐私清理的可靠性（未 await + 静默失败）**。

---

## 一、信任边界与数据流

### 1.1 三类信任域的划分

| 信任域 | 内容 | 前端的态度 |
|---|---|---|
| **可信**（同源构建产物） | `web/src/**` 编译产物、`/theme-init.js`、`/sw.js`、`/landing-*.js` | 直接执行。这是 CSP `script-src 'self'` 的"self"，也是整个模型的地基 |
| **不可信但受控**（本站服务端返回的业务数据） | 课表 / DDL / 考试 / 反馈正文 / 头像 / 昵称 / 群成员 / 课件列表 / APK 清单 | React 自动转义（`{value}` / `{...props}`）；URL 类字段走 `lib/safeUrl.ts`；头像走服务端格式 + 真实字节双校验 |
| **完全不可信**（外部或跨信任域流转） | 学校平台抓来的 HTML/href、`/downloads/manifest.json`、`campus-relay` 下发的 relay 任务 URL、剪贴板内容、本地缓存/备份文件 | 需要显式校验。**本轮的多数问题都出在这里** |

### 1.2 关键数据流（按敏感度）

```
① 密码流（最高敏）
   用户键盘 → React useState（组件内）
     → lib/credEnvelope.ts encryptCred()  RSA-OAEP-256 信封
     → POST /api/auth/*  body 只含 {credEnc:{kid,ct}}
     → 服务端解密 → scrypt → 内存
   ✔ 全程不进 localStorage / 不进 URL / 不进 console / 不进剪贴板
   ✘ 唯一例外：lib/credEnvelope.ts 任何失败（无 crypto.subtle、公钥取不到、明文>190 字节）
     都返回 {} → 调用方**降级明文**发送。这是设计上的"可用性优先"，见 §3.4

② 会话流
   服务端 Set-Cookie: bjtu_sid（HttpOnly; SameSite=Lax; https 时 Secure）
     → 浏览器自动携带，前端读不到
     → web/src/api.ts memoryToken 通常为 ''（wantsTokenInBody 在经 nginx 时返回 false）
   ✔ 无 localStorage 明文 token（H5 已修，见 §3.1）
   ✘ 副作用：SW 的 authKeyOf() 依赖 Authorization 头 → 恒为 'anon'（见 M-01）

③ 个人信息流（课表/DDL/考试）
   服务端 → Cache API（sw.js /api/courses 等 8 条路径，Network-First）
     → 断网时 matchSafe() 命中
   ✘ 缓存键不分账号（M-01）；登出清理不 await + 静默失败（M-04）

④ 凭据外发流（跨信任域）
   前端 → window.BjtuApp.openUrl(url)   （M-02）
   前端 → window.BjtuDownload.saveBase64(...)
   前端 → window.BjtuNet.fetch(json)    （M-03）
   ⚠ 桥方法本身不做调用方鉴权，安全边界完全等于"页面里有没有 XSS"
```

### 1.3 原生桥的形态（重要，决定了 postMessage 那一节为什么是空的）

全仓**没有任何 `window.addEventListener('message', ...)`**。原生桥不是 postMessage，而是注入到 `window` 上的**同步方法**：

```
web/src/lib/systemBrowser.ts:60   window.BjtuApp
web/src/lib/widgetBridge.ts       window.BjtuWidget.update / supported
web/src/lib/notifyBridge.ts       window.BjtuNotify.sync
web/src/lib/calendarBridge.ts     window.BjtuCalendar ?? window.AndroidCalendar
web/src/lib/saveFile.ts           window.BjtuDownload.saveBase64
web/src/lib/deviceRelay.ts        window.BjtuNet.fetch  +  window.__bjtuNetResult（回调用全局函数）
```

这带来一个双面结论：

- **正面**：不存在 `event.origin` / `event.source` 校验缺失的问题——因为没有监听器。`web/` 内也**零 `postMessage`**（唯一一处是 `lib/pwa.ts:22` 页面 → SW 的单向发送）。
- **反面**：桥是**无鉴权的全局能力**。任何能在本站上下文执行一行 JS 的东西（真 XSS、恶意浏览器扩展、`addJavascriptInterface` 注入、调试期 DevTools），可直接调 `BjtuDownload.saveBase64` 往 `/sdcard/Download` 写任意文件、调 `BjtuNet.fetch` 向任意内网地址发请求、调 `BjtuApp.openUrl` 拉起任意站点。**这道门只有"页面里不出现 XSS"一把锁**。因此本报告对 XSS 汇聚点的结论（零远程可达）不是"可以放松"的理由，恰恰相反：它是整个原生侧安全的前提条件，应写进评审守则。

---

## 二、问题清单

### 2.1 汇总表

| # | 严重度 | 位置 | 问题 | CSP 是否缓解 |
|---|---|---|---|---|
| **H-01** | **高** | `web/public/sw.js:88-100` + `web/src/lib/privacyCache.ts:9` + `web/src/App.tsx:816` | SW 缓存键在 Cookie 认证下恒为 `'anon'`，换账号后断网可读到上一个人的课表/DDL/考试 | 否（不经 DOM，CSP 无感） |
| **M-01** | 中 | `web/src/landing/landing.ts:195-199` | 落地页把网络清单里的 `m.url` 直接赋给 `<a href>`，无同源/协议校验 | 部分（`javascript:` 被 `script-src` 拦，但诱导下载 APK 不因此降低） |
| **M-02** | 中 | `web/src/lib/systemBrowser.ts:69-79` | `openInSystemBrowser()` 只校验 `^https?://`，无 host 白名单，且是导出函数 | 否（跨到原生，CSP 不管） |
| **M-03** | 中 | `web/src/lib/deviceRelay.ts:108` + `server/src/campusRelay.ts` | 设备出口把服务端下发的任意 `url` 原样交给原生 HTTP，无前端白名单 | 否（跨到原生） |
| **M-04** | 中 | `web/src/App.tsx:816` + `web/src/lib/privacyCache.ts:41-43` | 登出时 `void purgeApiCaches()` 不 await，且异常被吞，隐私清理不可靠 | 否 |
| **M-05** | 中 | `web/public/sw.js:212-227` | SW 的 `message` 监听不校验 `event.source`/`event.origin` | 部分（需先有同源 JS 执行权，届时危害已更大） |
| **L-01** | 低 | `ShareView.tsx:482,502` / `CoupleView.tsx:479,992` / `ProfileView.tsx:279` | 5 处直接 `navigator.clipboard.writeText`，未走 `lib/clipboard.ts` 降级链，HTTP 环境功能失效 | 否 |
| **L-02** | 低 | `web/src/lib/avatar.ts:34-35` | `compressAvatar` 只校验 MIME，无 `file.size` 上限 | 否 |
| **L-03** | 低 | `web/src/components/AuthForm.tsx:152-197` | 登录/注册成功后不清 `password` state，与另两处表单口径不一致 | 否 |
| **L-04** | 低 | `web/src/api.ts:426` | `reportClientError` 上报 `location.search` 全量 query | 否 |
| **L-05** | 低 | `web/src/lib/safeUrl.ts:39-61` | 未做 IDN/punycode 归一化，同形字域名可做钓骗链接 | 否 |
| **L-06** | 低 | `web/src/App.tsx:576,649,838` + `web/src/types.ts:43` | `setToken(res.token)` 在浏览器路径实收 `undefined`，靠"服务端裁剪字段"的隐式契约 | 否 |
| **L-07** | 低 | `lib/clipboard.ts` vs `lib/markdownExport.ts:32-60` | 复制功能两份实现，行为不一致 | 否 |
| **L-08** | 低 | `web/src/components/apps/ReportCardApp.tsx:251` | `blob:` URL 塞进 `<iframe>`，而 CSP 无 `frame-src` → **待确认**是否会白框 | — |
| **L-09** | 低 | `web/public/landing-redirect.js:34` | `location.search.indexOf('home=1')` 子串匹配，`?xhome=1` 也豁免 | 否 |

> 说明：**没有"高"级别的 XSS**。H-01 之所以定高，是因为它突破的是"账号隔离"这条隐私边界，且触发条件是现实场景（共用设备 + 断网/弱网首屏），不需要攻击者具备任何代码执行能力。

---

### 2.2 展开

#### H-01（高）SW 缓存键在 Cookie 认证下退化为常量，换账号后离线可读到上一个人的数据

**位置**
- `web/public/sw.js:88-95` `authKeyOf(request)`
- `web/public/sw.js:98-100` `scopedKey(url, request)`
- `web/public/sw.js:247-258` Network-First 的 catch 分支
- `web/src/lib/privacyCache.ts:9` 的注释（已失效的判断）
- `web/src/api.ts:99-114` `getToken()`；`web/src/api.ts:320-323`；`server/src/index.ts:895-897` `wantsTokenInBody`

**证据链**

```js
// web/public/sw.js:88-95
function authKeyOf(request) {
  const auth = request.headers.get('Authorization') || ''
  if (!auth) return 'anon'          // ← 绝大多数请求走这里
  /* djb2 ... */
}
// web/public/sw.js:98-100
function scopedKey(url, request) {
  return `${url.pathname}${url.search ? `${url.search}&` : '?'}__ck=${authKeyOf(request)}`
}
```

```ts
// web/src/api.ts:320-323
const token = getToken();
if (token) { headers.set('Authorization', `Bearer ${token}`); }   // token 为空则不设
```

而 `getToken()`（`web/src/api.ts:99-114`）在 H5 改造之后**通常返回空串**：token 只活在 `memoryToken` 里，页面刷新即消失，唯一可能填上它的是登录响应的 `res.token`——但服务端在经 nginx 时根本不回这个字段：

```ts
// server/src/index.ts:895-897
function wantsTokenInBody(req) {
  return !req.headers['x-forwarded-for'] && !req.headers['x-real-ip']
}
```

线上请求必带 `X-Forwarded-For`，因此注册/登录/游客/MIS 登录的响应体里**没有 `token`**，浏览器侧 `setToken(res.token)` 实际写入 `undefined`（详见 L-06）。

**结论**：`scopedKey()` 的 `__ck` 恒等于 `'anon'`，所有账号共享同一个缓存键。`web/src/lib/privacyCache.ts:9` 那句"缓存键已经按 token 摘要分桶，所以换账号后读到上一个人的数据不会发生"在 H5 之后已经是**错误的安全声明**——比没有注释更危险，因为它会让后继维护者跳过真正需要的清理。

**触发条件**（三个都要满足，但都不苛刻）
1. 共用设备：A 登录用过，缓存里有 A 的 `/api/courses`、`/api/week`、`/api/exams`、`/api/tasks`、`/api/month`；
2. A 登出（或直接关标签页——此时 `purgeApiCaches` 可能没跑完，见 M-04）；
3. B 登录后首屏**断网或接口超时**，走 `sw.js:255-258` 的 `catch` → `matchSafe(key)` → 命中 A 的缓存。

**影响**：向 Б 泄露 A 的完整课表、考试安排、DDL 清单（含课程名、教室、教师、任务标题与备注）。这是内容级隐私泄露，不是"可能泄露"——离线首屏正是本项目 SW 存在的**主要目的**，因此命中概率不低。

**CSP 关系**：无关。数据不经过 DOM 注入，是浏览器存储层直接返回给 `fetch`。

**修复（三步，缺一不可）**

```js
// ① web/public/sw.js：把账号维度换成"页面显式告知的会话作用域"
//    删掉 authKeyOf，改用 SW 启动时由页面同步过来的 scope（不进 URL、不进请求头，
//    只活在 SW 的模块级变量里；SW 重启后从 Cache 里的一个哨兵键恢复）。
let sessionScope = 'anon'

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data) return
  /* 只信任我们自己页面：origin 必须同源，且 source 必须是受控的 WindowClient。
     注意 WebView 里 origin 可能是 'null' 或 'file://' —— 此时**拒绝**，
     宁可退回 anon 分桶也不要跨账号串。 */
  if (event.origin !== self.location.origin) return
  if (!event.source || event.source.type !== 'window') return

  if (data.type === 'SESSION_SCOPE' && typeof data.scope === 'string') {
    /* scope 由 api.ts 的 getLocalSessionScope() 生成，仅 [a-z0-9-]、≤64 字节 */
    if (/^[a-z0-9-]{1,64}$/.test(data.scope)) {
      sessionScope = data.scope
      event.waitUntil(dropForeignBuckets())
    }
    return
  }
  if (data.type === 'PRECACHE_URLS' && Array.isArray(data.urls)) { /* 原有逻辑 */ }
})

function scopedKey(url) {
  return `${url.pathname}${url.search ? `${url.search}&` : '?'}__ck=${sessionScope}`
}

/** 切换作用域时，立刻删掉不属于当前作用域的 API 缓存项 */
async function dropForeignBuckets() {
  const cache = await caches.open(CACHE_NAME)
  const reqs = await cache.keys()
  await Promise.all(
    reqs
      .filter((r) => {
        const u = new URL(r.url)
        if (!u.pathname.startsWith('/api/')) return false
        return (u.searchParams.get('__ck') || 'anon') !== sessionScope
      })
      .map((r) => cache.delete(r))
  )
}
```

```ts
// ② web/src/lib/pwa.ts：注册/接管后把当前作用域同步给 SW
import { getLocalSessionScope } from '../api'

function pushSessionScope(reg: ServiceWorkerRegistration) {
  const sw = reg.active || reg.waiting || reg.installing
  sw?.postMessage({ type: 'SESSION_SCOPE', scope: getLocalSessionScope() })
}

// controllerchange 回调里、以及每次 rotateLocalSessionScope() 之后都要推一次
navigator.serviceWorker?.addEventListener('controllerchange', () => {
  void navigator.serviceWorker.ready.then(pushSessionScope)
})
```

```ts
// ③ web/src/lib/privacyCache.ts：把注释改对，并让调用方能感知失败
/**
 * ⚠️ 2026-11-15 更正：此前这里写"缓存键按 token 摘要分桶，换账号不会串"——
 *    那只在 Bearer 头认证时代成立。改用 HttpOnly Cookie 后，浏览器发起的 fetch
 *    不带 Authorization 头，sw.js 的 authKeyOf() 一律返回 'anon'，所有账号共用
 *    同一个缓存键。现在改为由页面 postMessage 显式同步 sessionScope（见 sw.js）。
 *    本函数仍然是必要的第二道保险：不要依赖 SW 那边一定干净。
 */
export async function purgeApiCaches(): Promise<{ ok: boolean; removed: number }> {
  if (typeof caches === 'undefined') return { ok: true, removed: 0 }
  let removed = 0
  try {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const req of await cache.keys()) {
        try {
          if (new URL(req.url).pathname.startsWith('/api/')) {
            if (await cache.delete(req)) removed++
          }
        } catch { /* 单条失败不中断整体 */ }
      }
    }
    return { ok: true, removed }
  } catch {
    return { ok: false, removed }
  }
}
```

**验收方法**：DevTools → Application → Cache Storage，用账号 A 登录并断网加载首页，确认键里出现 `__ck=<A 的 scope>`；登出 → 登录 B → 断网刷新，确认不再出现 A 的课表，且 Cache Storage 里 A 的键已被删。

---

#### M-01（中）落地页把网络清单里的 URL 直接赋给 `<a href>`，无同源/协议校验

**位置**：`web/src/landing/landing.ts:195-199`

```ts
const btn = document.getElementById('apkBtn')
if (btn instanceof HTMLAnchorElement) {
  btn.href = m.url                                  // ← m 来自 /downloads/manifest.json
  btn.setAttribute('download', `交大小助手-v${m.versionName}.apk`)
}
```

**对比**：应用内的同一条路径做了严格校验——`web/src/lib/appUpdate.ts:221-227`：

```ts
const resolved = absoluteUrl(manifest.url || '/download/latest')
let url = resolved
try {
  if (new URL(resolved).origin !== window.location.origin) url = absoluteUrl('/download/latest')
} catch { url = absoluteUrl('/download/latest') }
```

落地页是**独立入口**（`web/landing.html`，原生 DOM，无 React 转义保护），却漏了这一步。

**触发条件**：`/downloads/manifest.json` 可被改写——服务器失陷、CDN/反代错误配置、发版脚本写错、或将来把清单挪到可写目录。落地页每次加载都会 `fetch` 它（`landing.ts:183`，`cache:'no-cache'`）。

**影响**：首页"下载 APK"按钮指向任意外站。用户点下去下载并安装的是**攻击者签名的安装包**——这一步发生在浏览器之外，任何 CSP、任何前端校验都管不到。

**CSP 关系（必须写清，避免夸大）**：CSP 只能拦 `javascript:` 伪协议的执行（`script-src 'self'` 且无 `unsafe-inline`，`<a href="javascript:...">` 点击不执行）。**但对于"诱导下载恶意 APK"，CSP 不提供任何缓解**——导航不受 `connect-src`/`img-src` 约束，`<a download>` 是合法导航。因此这条的危害**不因 CSP 降低**，属"受 CSP 缓解的只有脚本执行那一半"。

**修复**：抽一个两侧共用的校验，落地页也调它。

```ts
// web/src/lib/safeUrl.ts 追加
/** 只允许"本站同源的绝对地址或站内相对路径"，用于下载/安装包这类必须同源的目标 */
export function sameOriginUrlOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > 2048) return null
  if (/[\u0000-\u001f\u007f]/.test(text)) return null
  let u: URL
  try {
    u = new URL(text, window.location.origin)
  } catch {
    return null
  }
  if (u.origin !== window.location.origin) return null
  return u.toString()
}
```

```ts
// web/src/landing/landing.ts:195-199 改为
const btn = document.getElementById('apkBtn')
if (btn instanceof HTMLAnchorElement) {
  /* 清单来自网络，等同于不可信输入：只接受同源地址，否则保留 HTML 里
     写死的 /download/latest（服务端 302 到最新包，安全性由服务端保证）。 */
  const safe = sameOriginUrlOrNull(m.url)
  if (safe) {
    btn.href = safe
    btn.setAttribute('download', `交大小助手-v${m.versionName}.apk`)
  }
}
```

> 附带建议：`landing.ts:192` 的 `shaEl.textContent = m.sha256` 是安全的（textContent），但建议顺手加 `/^[0-9a-f]{64}$/i` 校验——`setupCopySha` 已经有这个正则（`landing.ts` 复制 SHA 段落），不一致会让用户复制到一个非法值。

---

#### M-02（中）`openInSystemBrowser()` 无 host 白名单，且是导出函数

**位置**：`web/src/lib/systemBrowser.ts:69-79`

```ts
export function openInSystemBrowser(url: string): boolean {
  if (!canOpenSystemBrowser()) return false
  if (!/^https?:\/\//i.test(url)) return false      // ← 只校验 scheme
  try {
    const r = window.BjtuApp!.openUrl!(url)
    return r !== false
  } catch { return false }
}
```

**现状不是"已经可利用"，而是"防线位置不对"**：
- 当前 3 个调用点里，`web/src/lib/appUpdate.ts:231` 的入参已经在 `:221-227` 做过同源校验；
- `web/src/components/apps/CoursewareApp.tsx:179`、`:230` 用 `absoluteUrl(t.path)`，`t.path` 来自服务端票据响应。
- 但它是一个**导出的公共函数**，签名承诺的是"传什么都行"。下一个人写 `openInSystemBrowser(userSuppliedLink)` 时不会有任何提示。

**与历史文档的关系**：`docs/安全评估_20261029.md` 的 **H6** 记录了"原生 `BjtuApp.openUrl()` 只校验 scheme 不校验 host"，修复落在 Android 壳（`isAppHostUrl()` + `APP_HOSTS` + `.bjtuhelper.bond` 后缀）。**前端这一侧当时没有一起收口**——现在是"前端放行任意 https，靠原生兜底"。原生兜住了，所以这不是漏洞；但一旦原生白名单被放宽（历史上 H7 就是从 `*.edu.cn` 放宽出来的同类事故），前端就成了唯一防线，而它现在是空的。

**修复**：把"允许外部打开的域"显式列出来，并让 `openInSystemBrowser` 成为唯一的出口。

```ts
// web/src/lib/systemBrowser.ts
/**
 * 允许交给系统浏览器打开的域。
 * ⚠ 与 android-shell 的 APP_HOSTS 必须保持一致（那边是最终防线，这边是第二道）。
 *   只在"确实要下发给系统浏览器/下载器"的场景加进来，不要为了省事加通配。
 */
const SYSTEM_BROWSER_HOSTS = new Set<string>([
  'bjtuhelper.bond',
  'www.bjtuhelper.bond'
])
const SYSTEM_BROWSER_SUFFIX = '.bjtuhelper.bond'

function isAllowedExternalHost(u: URL): boolean {
  if (SYSTEM_BROWSER_HOSTS.has(u.hostname)) return true
  return u.hostname.endsWith(SYSTEM_BROWSER_SUFFIX)
}

export function openInSystemBrowser(url: string): boolean {
  if (!canOpenSystemBrowser()) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  /* 只允许 https（不再放行 http：明文下发安装包等于给了中间人一次机会） */
  if (u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  const sameOrigin = u.origin === window.location.origin
  if (!sameOrigin && !isAllowedExternalHost(u)) return false
  try {
    const r = window.BjtuApp!.openUrl!(u.toString())
    return r !== false
  } catch {
    return false
  }
}
```

**注意一个兼容性问题**：改成只放行 https 后，`http://` 的下载链接会返回 `false`，调用方（`deliverApk`）会回落到原生 `saveBase64` 路径——这条路径有 sha256 强校验（`appUpdate.ts:250-264`），实际上是**更安全**的降级，可以接受。上线前请确认生产清单里的 `m.url` 是 https。

---

#### M-03（中）设备出口把服务端下发的任意 URL 原样交给原生 HTTP，无前端白名单

**位置**：`web/src/lib/deviceRelay.ts:107-108`（服务端侧：`server/src/campusRelay.ts:629-735` `relayFetch`、`server/src/platformHttp.ts:307-338`）

```ts
// web/src/lib/deviceRelay.ts:108
net.fetch(JSON.stringify({ id, ...req, timeoutMs: limit }))
//  req = { url, method, headers, bodyB64 } —— 全部来自 /api/campus-relay/device/poll
```

```ts
// web/src/lib/deviceRelay.ts:16-18（文件头自述的协议）
//   服务端把「要访问哪个 URL」放进这位用户的任务队列，这里长轮询取任务：
//   POST /api/campus-relay/device/poll → { task: { id, url, method, headers, bodyB64 } | null }
```

**为什么这是问题**：这是一条"**服务端说什么，手机就发什么**"的通道。全仓 grep `assertAllowedRelayUrl` / `isAllowedRelayUrl` **零命中**——服务端没有目标白名单，前端也没有。

当前是安全的，因为：
1. `relayFetch` 的 `url` 由平台内部构造（`platformHttp.ts` 里拼的学校站点地址），不是用户直传；
2. Android 侧 `BjtuNetBridge` 已改为**精确 host/hostPort 枚举**（H7 修复），只剩 4 个物理平台站点。

但这条链的信任假设是"服务端任务队列永远不会被污染"。一旦服务端出现路径穿越、SSRF、任务队列越权（比如某天新增一个"用户可以指定 url"的中继接口），手机就会变成**打内网的跳板**：`BjtuNet` 里能访问 `192.168.x.x`、`10.x.x.x`、云元数据地址，响应还会原样回传给服务端落库。

**CSP 关系**：完全无关，这是原生 HTTP。

**修复**：在两端各加一道"目标必须是白名单里的学校站点"。

```ts
// web/src/lib/deviceRelay.ts 顶部
/**
 * 设备出口只允许访问这几个站点（与服务端 campusRelay 的 RELAY_TARGETS、
 * 以及 android-shell BjtuNetBridge 的精确枚举三方对齐）。
 * 任何一方放宽而不改其它两方，都会让手机变成任意目标的内网跳板。
 */
const ALLOWED_RELAY_HOSTS = new Set<string>([
  'phy.bjtu.edu.cn',
  'vlab.bjtu.edu.cn',
  'demo.bjtu.edu.cn',
  'citel.bjtu.edu.cn'
])

function isAllowedRelayUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return false
    if (u.username || u.password) return false
    return ALLOWED_RELAY_HOSTS.has(u.hostname)
  } catch {
    return false
  }
}
```

```ts
// 在把任务交给原生之前拒绝（deviceRelay.ts 的 poll 回包处理处）
if (!task || !isAllowedRelayUrl(task.url)) {
  /* 不可信目标：不要静默丢弃（那样服务端会一直重派），
     立刻回一个显式失败，让服务端熔断这条通道并记录。 */
  await request('/api/campus-relay/device/result', {
    method: 'POST',
    body: JSON.stringify({ id: task?.id ?? '', error: 'BLOCKED_TARGET' })
  }).catch(() => undefined)
  continue
}
```

> 建议同时做：服务端 `relayFetch` 的出队处加同一条白名单（不变量应写在产生数据的地方，而不是消费数据的地方）。这条属服务端，本报告不展开，请在服务端侧跟进。

---

#### M-04（中）登出时 `purgeApiCaches()` 不 await 且异常被吞，隐私清理不可靠

**位置**：`web/src/App.tsx:816`；`web/src/lib/privacyCache.ts:41-43`

```ts
// web/src/App.tsx:816
void purgeApiCaches()        // ← 不 await，函数返回后继续同步执行下面十几行
```

```ts
// web/src/lib/privacyCache.ts:41-43
} catch {
  /* 隐私模式、配额异常、浏览器禁用 CacheStorage：清理失败不该阻断退出流程 */
}
```

**两个独立的可靠性缺口**

1. **未 await**：`purgeApiCaches()` 内部有 `await caches.keys()`、`await cache.open()`、`await cache.delete()` 三层异步。`void` 之后主流程立刻继续 `cancelAllNotifications()`、`setUser(null)`、路由回游客态。如果用户此时关闭标签页（登出后最常见的行为），浏览器会在页面卸载时中止未完成的 Cache 写操作——**清理做了一半**。配合 H-01（缓存键不分账号），残留的就是上一个账号的完整课表。
2. **静默失败**：`catch {}` 里什么都不做。`caches.delete()` 在配额满、私密模式、存储被清理策略拒绝时都会抛。现在这些情况**没有任何信号**，用户看到"已退出登录"，实际数据还在。

**为什么注释里的理由不成立**："清理失败不该阻断退出流程"是对的，但"阻断"≠"不做完"。正确做法是**不阻断 UI，但要等待并上报结果**。

**修复**

```ts
// web/src/lib/privacyCache.ts —— 改为返回结构化结果（见 H-01 的 ③，此处只补 UI 侧）
```

```ts
// web/src/App.tsx:816 附近
    /* 隐私清理必须等待结果：这里不是"顺便清理"，而是用户按下"退出"时
       唯一能表达"我不要数据留在这台设备上"的动作。失败要告诉用户，
       否则他以为清理了，实际还留着（Cache API 的失败在所有浏览器里都是静默的）。 */
    const purged = await purgeApiCaches()
    if (!purged.ok) {
      console.warn('[privacy] 本机缓存清理未完成，已删除 %d 项', purged.removed)
    }
```

```ts
// 如果 logout() 不方便改成 async（它可能被同步事件处理器调用），
// 至少保证"页面卸载前有机会完成"：
    void purgeApiCaches().then((r) => {
      if (!r.ok) console.warn('[privacy] 本机缓存清理未完成', r.removed)
    })
    /* 让卸载等待它：pagehide 是最后一个可靠时机 */
    window.addEventListener(
      'pagehide',
      () => { void purgeApiCaches() },
      { once: true }
    )
```

**验收**：DevTools → Application → Cache Storage，登录状态下断网加载首页让 API 缓存写入，点退出，**立刻**关标签页再重开，检查 Cache Storage 里 `/api/*` 是否已空。

---

#### M-05（中低）SW 的 `message` 监听不校验 `event.source` / `event.origin`

**位置**：`web/public/sw.js:212-227`

```js
self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || data.type !== 'PRECACHE_URLS' || !Array.isArray(data.urls)) return
  event.waitUntil((async () => {
    const urls = data.urls
      .filter((u) => typeof u === 'string' && u.startsWith('/'))   // ← 只校验形状
      .slice(0, 80)
    const cache = await caches.open(CACHE_NAME)
    await Promise.all(urls.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => undefined)))
  })())
})
```

**问题**：`event.origin` / `event.source` 都没看。任何能让 SW 收到消息的上下文都可以让它预缓存 80 个任意同源路径。

**实际可利用性（诚实评估）**：
- 要发这条消息，攻击者**必须已经在本站源里有 JS 执行权**——而按本报告 §3 的结论，远程达成这一点需要先绕过 `script-src 'self'` 且无 `unsafe-inline`，目前没有找到路径。
- 因此这条**不是独立的攻击入口**，而是"XSS 达成之后的放大器"：可让 SW 把 `/api/courses`、`/api/week` 等 8 条个人数据接口**一次性拉进 Cache**（`cache.add` 用当前用户的 Cookie），从而在断网状态下长期可读，甚至在用户登出（若 M-04 未清干净）后仍可读。
- 另外可做**存在性探测**：`cache.add` 成功/失败可作为 oracle，但页面侧拿不到这个信号（`catch(() => undefined)` 吞掉了），所以这条价值不大。

**定级为中低**：不应作为独立漏洞夸大，但修复成本只有 3 行。

**修复**

```js
self.addEventListener('message', (event) => {
  /* 只接受我们自己页面的预缓存请求。
     ⚠ WebView 里 event.origin 可能是 'null' 或 'file://'：
       这种来源一律拒绝 —— 我们没有任何"从 file:// 页面驱动 SW"的正当场景。 */
  if (event.origin !== self.location.origin) return
  if (!event.source || event.source.type !== 'window') return

  const data = event.data
  if (!data || data.type !== 'PRECACHE_URLS' || !Array.isArray(data.urls)) return
  /* 白名单化：只允许静态资源前缀，而不是"任意以 / 开头的同源路径"。
     后者会把 /api/courses 这类个人数据接口也放进来（cache.add 会带上 Cookie）。 */
  const ALLOWED = ['/assets/', '/theme-init.js', '/icon.svg', '/manifest.json']
  const urls = data.urls
    .filter((u) => typeof u === 'string' && u.length <= 512)
    .filter((u) => ALLOWED.some((p) => u === p || u.startsWith(p)))
    .slice(0, 80)
  if (urls.length === 0) return
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME)
    await Promise.all(urls.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => undefined)))
  })())
})
```

> 顺带确认页面侧发送点 `web/src/lib/pwa.ts:22` 的过滤条件（`/assets/` 或 `/theme-init.js`）与上面白名单一致即可，无需改动。

---

#### L-01（低）5 处直接调 `navigator.clipboard`，未走降级链

**位置**
- `web/src/pages/ShareView.tsx:482`（复制群组密钥）、`:502`（复制邀请文案）
- `web/src/pages/CoupleView.tsx:479`、`:992`（复制情侣密钥）
- `web/src/pages/ProfileView.tsx:279`（复制 ICS 订阅地址，用了 `?.` 但无回退）

**背景**：`web/src/lib/clipboard.ts` 的文件头记录了 2026-10-14 的事故——HTTP 明文环境下 `navigator.clipboard` **是 `undefined`**，`await navigator.clipboard.writeText()` 直接抛 TypeError。该模块实现的降级链是 `navigator.clipboard` → `textarea + execCommand('copy')` → `false`。

上面 5 处都**没有走它**：
```ts
// web/src/pages/ShareView.tsx:481-486
try {
  await navigator.clipboard.writeText(detail.group.secret)
  onToast('密钥已复制')
} catch {
  onToast('复制失败，请长按密钥手动复制')
}
```
有兜底文案（用户体验上不至于卡死），但功能直接失效。**尤其值得注意的是这里复制的是群组/情侣密钥**——那是访问他人课表数据的凭据，用户复制失败后很可能改用截图或微信转发，反而是更差的隐私路径。

**修复**：统一走 `copyText`。

```ts
// web/src/pages/ShareView.tsx
import { copyText } from '../lib/clipboard'

async function copySecret() {
  if (!detail) return
  const ok = await copyText(detail.group.secret)
  onToast(ok ? '密钥已复制' : '复制失败，请长按密钥手动复制')
}
```

`CoupleView.tsx:479/992`、`ProfileView.tsx:279` 同样替换。建议在 eslint 里加一条禁则，防止第 6 处再出现：

```jsonc
// eslint 自定义规则思路（或用 no-restricted-syntax）
// 禁止在 lib/clipboard.ts 之外直接引用 navigator.clipboard
```

---

#### L-02（低）`compressAvatar()` 无文件体积上限

**位置**：`web/src/lib/avatar.ts:34-35`

```ts
export function compressAvatar(file: File, maxDim = MAX_DIM, quality = 0.82): Promise<string> {
  if (!file.type.startsWith('image/')) return Promise.reject(new Error('请选择图片文件'))
  // ← 没有 file.size 检查
```

**触发条件**：用户选中一个几百 MB 的文件（改扩展名即可让 `file.type` 变成 `image/*`，`accept="image/*"` 只是提示，不构成校验——见 `ProfileView.tsx:398`、`CoursePhotoImport.tsx:153,164`、`FeedbackForm.tsx:179`）。

**影响**：
- `createImageBitmap(file)` 会先整体读入内存再解码 → 手机端可能直接 OOM 崩溃标签页；
- 兜底路径 `legacyCompress`（`avatar.ts:55-78`）走 `FileReader.readAsDataURL(file)`，会把整个文件 base64 化后**再占 1.33 倍内存**——这是最坏的那条路；
- 三个调用点的 `maxDim` 分别是 256 / 1600 / 1280，缩放发生在解码**之后**，救不了内存峰值。

**影响等级评估**：这是**自我 DoS**（用户自己选的恶意文件），不构成对他人的攻击面。真正需要修的理由是健壮性：一张 50MB 的 HEIC 就足以让中端机白屏。

**修复**

```ts
// web/src/lib/avatar.ts
/** 单张图片的原始体积上限。手机直出照片通常 3~12MB，HEIC 例外；
 *  50MB 以上的"图片"只可能是用户误选或恶意构造 —— 在解码之前就拒绝，
 *  否则 FileReader/createImageBitmap 会先把整个文件读进内存。 */
export const MAX_INPUT_BYTES = 50 * 1024 * 1024

export function compressAvatar(file: File, maxDim = MAX_DIM, quality = 0.82): Promise<string> {
  if (!file.type.startsWith('image/')) return Promise.reject(new Error('请选择图片文件'))
  if (file.size <= 0) return Promise.reject(new Error('文件为空'))
  if (file.size > MAX_INPUT_BYTES) {
    return Promise.reject(new Error(`图片过大（${(file.size / 1048576).toFixed(1)}MB），请选择 50MB 以内的图片`))
  }
  /* …原逻辑… */
}
```

---

#### L-03（低）`AuthForm` 登录/注册成功后不清密码 state，与另两处表单口径不一致

**位置**：`web/src/components/AuthForm.tsx:152-197`

```ts
try {
  if (mode === 'login') {
    const res = await login(username.trim(), password)
    onAuthed(res.token, res.user)
    return                      // ← password 仍留在组件 state 里
  }
  const res = await register({ /* … */ password, confirmPassword /* … */ })
  onAuthed(res.token, res.user)
} catch (err) {
  /* 失败路径也不清：只有"验证码错误"分支会清 captchaCode */
}
```

**对比**（同一仓库里另外两处的正确做法）：
- `web/src/components/apps/MisLoginForm.tsx:134` 提交后立即 `setPassword('')`
- `web/src/components/apps/PlatformAccountGate.tsx:87,104` 成功/失败都 `setPassword('')`
- `AuthForm.tsx:145` 的 MIS 失败分支也做了 `setMisPassword('')`

**为什么算安全问题（而不只是洁癖）**：成功路径依赖"组件卸载后 state 被 GC"来回收明文密码。但 `AuthForm` 在 `App.tsx:649` 那条路径下（重新认证弹层）**不一定卸载**——如果后续改动让它保持挂载，明文密码就会在 React fiber 里一直躺着，可被 DevTools / React DevTools 的 props/state 面板直接读出。失败路径则更明确：用户输错密码后明文字符串仍在内存中，直到下一次输入才被覆盖。

**修复**

```ts
async function handleSubmit(e: FormEvent) {
  /* …校验不变… */
  setLoading(true)
  try {
    if (mode === 'login') {
      const res = await login(username.trim(), password)
      /* 明文密码用完立刻抹掉，不依赖"组件会被卸载"这个假设 ——
         同一个仓库里 MisLoginForm / PlatformAccountGate 就是这么做的，
         这里不跟上会让审计口径出现缺口。 */
      setPassword('')
      onAuthed(res.token, res.user)
      return
    }
    const res = await register({ /* … */ })
    setPassword('')
    setConfirmPassword('')
    onAuthed(res.token, res.user)
  } catch (err) {
    setPassword('')
    setConfirmPassword('')
    /* …原有错误处理… */
  } finally {
    setLoading(false)
  }
}
```

---

#### L-04（低）`reportClientError` 上报完整 query string

**位置**：`web/src/api.ts:426`

```ts
body: JSON.stringify({
  message: key,
  stack: String(stack ?? '').slice(0, 2000),
  url: location.pathname + location.search,      // ← 含完整 query
  ua: navigator.userAgent
}),
```

**现状核查**：全仓 grep 未发现把 sid / secret / token 放进页面 URL 的地方——
- `ShareView` / `CoupleView` 的密钥走 React state 与剪贴板，**不进 URL**；
- `ProfileView.tsx:201` 的 ICS 地址是拼出来展示的字符串，不在 `location` 里；
- `App.tsx:134-147 parseTabHash()` 只解析白名单 tab。

**残余风险**：这条通道把"任何未来放进 URL 的东西"无差别上报到 `/api/client-errors` 并落库（`keepalive:true` 保证关页也能发出去）。一旦将来有人做了 `?sid=xxx` 这种写法（比如把票据链接改成 query 形式，这在 H2 修复过程中是有可能发生的），错误上报就成了凭据落库的旁路，而且**没人会想到去查那里**。

**修复**：上报前剥掉疑似敏感的 query 键。

```ts
// web/src/api.ts
/** 上报时剥掉疑似凭据的 query 参数：错误日志是"长期留存、多人可看"的地方，
 *  任何将来被塞进 URL 的令牌都会在这里变成永久记录。宁可少一点上下文。 */
const SENSITIVE_QUERY = /^(sid|secret|token|ticket|password|key|code|sig)$/i

function scrubUrl(): string {
  try {
    const u = new URL(location.href)
    for (const k of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY.test(k)) u.searchParams.set(k, '***')
    }
    return u.pathname + (u.search || '')
  } catch {
    return location.pathname
  }
}
```

```ts
url: scrubUrl(),
```

---

#### L-05（低）`safeExternalUrl` 未做 IDN / punycode 归一化

**位置**：`web/src/lib/safeUrl.ts:39-61`

**现状**：协议的校验是完备的——`ALLOWED_PROTOCOLS` 只有 `http:`/`https:`、拒 `user:pass@`、端口限 `''/80/443`、拒控制字符、限长 2048。这些覆盖了 `javascript:`、`data:`、`blob:`、`//evil.com`、`\t` 换行绕过等经典手法（`new URL()` 会静默剥控制字符，所以 `safeUrl.ts:48` 的显式检查是必要的，写得好）。

**未覆盖的一点**：`u.hostname` 不做 Unicode 归一化，因此下面这类地址会**通过**校验并渲染成可点链接：

```
https://bjtu.ｅdu.cn/          （全角 ｅ）
https://bjtu.еdu.cn/           （西里尔 е，U+0435）
https://xn--bjtu-xxx.edu.cn/   （攻击者注册的真 punycode 域）
```

浏览器地址栏会把 IDN 显示成 punycode 或经浏览器自身的 IDN 策略处理，但**页面上的链接文字**完全由本项目控制。

**这是"信任边界"而不是"注入"问题**：`safeExternalUrl` 只承诺"这个 URL 不会执行脚本/不会带凭据出站"，没有承诺"这个域名看起来不像学校站点"。真正决定风险的是调用点是否**把域名当成了信任信号**。

**核查结论**：当前两个调用点（`CitelApp.tsx:161`、`PhyVlabApp.tsx:181-182`）都把 `href` 与**链接文字分开渲染**（文字来自服务端给的标题），不存在"用域名冒充学校站点"的钓骗形态。因此**当前无可利用性**，列为低危备查。

**建议**（成本很低，防止将来误用）：

```ts
// web/src/lib/safeUrl.ts
/** 纯 ASCII hostname 检查：本项目的外链只应指向学校站点（全是 ASCII 域名）。
 *  出现非 ASCII 说明是 IDN，正常业务里不该出现 —— 直接拒绝比事后解释便宜。 */
function isAsciiHostname(host: string): boolean {
  return /^[a-z0-9.-]+$/i.test(host)
}
// 在 safeExternalUrl 里紧跟 protocol 校验之后加：
  if (!isAsciiHostname(u.hostname)) return null
```

> 注意 `u.hostname` 在 `new URL()` 之后对 IDN 已经转成了 punycode（`xn--` 开头），所以上面这条**拦不住**攻击者自己注册的 punycode 域。它只能拦住"用户看到的是 Unicode 但实际是 punycode"这一种。真正要做的是**不要在前端用域名做信任判断**——这一点应写进评审守则，而不是靠一个正则。

---

#### L-06（低）`setToken(res.token)` 在浏览器路径实收 `undefined`，靠隐式契约

**位置**：`web/src/App.tsx:576`、`:649`、`:838`；`web/src/types.ts:42-45`；`server/src/index.ts:895-897`

```ts
// web/src/types.ts:42-45
export interface AuthResponse {
  token: string;      // ← 类型上非可选
  user: User;
}
```

```ts
// server/src/index.ts:895-897
function wantsTokenInBody(req) {
  return !req.headers['x-forwarded-for'] && !req.headers['x-real-ip']
}
```

**实际行为**：浏览器经 nginx 访问时，注册/登录/游客/MIS 登录的响应体里**没有 `token` 字段**（`wantsTokenInBody` 为 false）。前端拿到的是 `{ user }`，`res.token` 为 `undefined`，`setToken(undefined)` 把 `memoryToken` 置成 `undefined`（`api.ts:123` 的 `memoryToken = token` 不做校验）。

运行时无害（`getToken()` 里 `if (memoryToken)` 对 `undefined` 为假），但这是：
1. **类型撒谎**：`token: string` 与实际不符，`tsc` 不会报（因为服务端响应是 `as AuthResponse` 强转的）；
2. **正是 H-01 的根因**：SW 的 `authKeyOf` 拿不到头，前端也不知道自己"没有 token"；
3. 一旦有人为了修 H-01 而去 `getToken()` 里读 `memoryToken`，会得到一个 `undefined` 而不是空串，容易写出 `token.length` 这种崩溃。

**修复**（两处，配合 H-01 一起改）

```ts
// web/src/types.ts
export interface AuthResponse {
  /** 仅直连（无反向代理转发头，如本机脚本/Android 壳）时返回。
   *  浏览器经 nginx 时**不存在**该字段 —— 会话靠 HttpOnly Cookie。
   *  前端不要依赖它；需要"我是不是已登录"请用 user 或 /api/auth/* 探测。 */
  token?: string;
  user: User;
}
```

```ts
// web/src/api.ts:122-130
export function setToken(token: string | undefined | null): void {
  memoryToken = typeof token === 'string' ? token : '';
  try { localStorage.removeItem(LEGACY_TOKEN_KEY); } catch { /* 忽略 */ }
}
```

> 类型收窄后 `App.tsx:576/649/838` 不需要改（传 `string | undefined` 现在合法），但 `tsc` 会提示其它读取 `res.token.length` 的地方——目前没有，属安全改动。

---

#### L-07（低）剪贴板功能两份实现，行为不一致

**位置**：`web/src/lib/clipboard.ts`（47 行）与 `web/src/lib/markdownExport.ts:32-60`

两者都是"复制文本"，但：
- `clipboard.ts`：三级降级（`navigator.clipboard` → `textarea + execCommand` → `false`），**不判 `isSecureContext`**；
- `markdownExport.ts:34`：先判 `window.isSecureContext` 才用 `navigator.clipboard`，然后也有自己的 `textarea` 降级。

差异在于语义判断口径（一个信"API 在不在"，一个信"上下文安不安全"）。当前两种都能工作，但**未来改一处忘另一处**是必然的（这个仓库已经出现过同类问题：`AuthForm` 与 `MisLoginForm` 的密码清理口径不一致，见 L-03）。

**修复**：删掉 `markdownExport.ts` 里的那份，改为 `import { copyText } from './clipboard'`；并把 `isSecureContext` 判断合并进 `clipboard.ts` 唯一实现。

---

#### L-08（低，**待确认**）`blob:` URL 塞进 `<iframe>`，而 CSP 没有 `frame-src`

**位置**：`web/src/components/apps/ReportCardApp.tsx:247-251`

```tsx
{previewUrl && (
  <section className="apps-group">
    <div className="profile-section-title">预览</div>
    {/* 用 iframe 而非 <embed>：Safari / 微信内置浏览器对 <embed> 的 PDF 支持不一致 */}
    <iframe className="pdf-frame" src={previewUrl} title="成绩单预览" />
```

`previewUrl` 是 `URL.createObjectURL(blob)` 产物（`ReportCardApp.tsx:113`，blob 类型 `application/pdf`）。

**CSP 现状**（`server/src/securityHeaders.ts:41-53`）：有 `default-src 'self'`、`object-src 'none'`、`frame-ancestors 'self'`，**但没有 `frame-src` 也没有 `child-src`**（全仓 grep 零命中）。iframe 的来源因此回落到 `default-src 'self'`。

**待确认的点**：`blob:` URL 是否算 `'self'`？
- 按 CSP3 规范，`blob:` / `filesystem:` URL 的 origin **继承创建者的 origin**，因此在多数 Chromium/Firefox 实现里 `'self'` 会匹配 `blob:https://本站/<uuid>`；
- 但 Safari（尤其 WebKit 老版本）历史上对 `blob:` 与 `'self'` 的匹配有不一致，且本项目 `ReportCardApp` 的注释明确提到"微信内置浏览器/Safari 对 PDF 支持不一致"。

**我无法在只读审查中实测**（需要跑起服务并打开成绩单页）。这**大概率是功能问题（白框）而非安全问题**——最坏结果是用户看不到预览、需要注意"请直接点下载"。但如果生产环境确实白框，说明 CSP 与代码之间有未记录的冲突，值得在下一轮 CISO 巡检里作为一条待办。

**建议**：实测一次，根据结果二选一。

```ts
// 方案 A：如果实测白框，给 CSP 显式放行 blob: 的 frame
// server/src/securityHeaders.ts 的 CSP_BASE 追加
"frame-src 'self' blob:",

// 方案 B（更推荐）：不碰 CSP，改用 <object> 的降级或直接提示下载
// 但注意 object-src 'none' 会拦 <object>/<embed>，所以实际只能走 A 或"只提供下载按钮"
```

> 附带正面结论：`previewUrl` 的 `revokeObjectURL` 做得对——`ReportCardApp.tsx:112`（重新拉取前）、`:158`（退出会话）、`:215`（切换语言）三处都 revoke 了。全仓 3 个 `createObjectURL` 调用点我逐个核对过，**没有泄漏**。

---

#### L-09（低）`landing-redirect.js` 用 `indexOf` 做参数豁免

**位置**：`web/public/landing-redirect.js:34`

```js
if (location.search.indexOf('home=1') >= 0) return    // 豁免：留在落地页
```

**问题**：子串匹配，`?xhome=1`、`?home=10`、`?foo=home=1` 都会命中豁免。

**影响**：仅影响"落地页是否自动跳转到 `/app`"，**不构成安全问题**——跳转目标硬编码为 `/app`（`landing-redirect.js` 里无任何参数可控的跳转），不存在开放重定向。列在这里只是因为它是"用子串匹配做逻辑判断"的同类坏味道，和 DDL 页那些正则校验（都写得很严谨）形成反差。

**修复**（一行）：

```js
if (new URLSearchParams(location.search).get('home') === '1') return
```

---

## 三、已核实安全的关键面

以下项目**逐项读过实现**，不是"文档说有就信"。写在这里的目的是：下一轮审查不必重复验证，且能在有人改动时立刻发现对本节的偏离。

### 3.1 会话与凭据（最强的一块）

| 项 | 结论 | 证据 |
|---|---|---|
| Token 存储 | **不落 localStorage**。`getToken()` 首次读到老 token 会搬到内存并 `removeItem`；`setToken` 只写内存 | `api.ts:99-114`、`:122-130`、`:132-139` |
| 会话载体 | HttpOnly Cookie `bjtu_sid`，`SameSite=Lax`，https 时加 `Secure`。JS 读不到 | `server/src/index.ts:708`、`:750-763`；前端 `api.ts:328` 显式 `credentials:'same-origin'` |
| Cookie 值校验 | 服务端手写解析并要求 `/^[0-9a-f]{16,128}$/i` | `server/src/index.ts:717-729` |
| 密码传输 | 全部 7 个凭据入口都走 RSA-OAEP-256 信封：`anonMisLogin`(667)、`misLogin`(690)、`register`(1073，含 confirmPassword)、`login`(1096，加密时 body **只有** `{credEnc}`)、`createAdminUser`(1397)、`resetAdminUserPassword`(1413)、`saveAccount`(1924) | `api.ts` 各处 + `lib/credEnvelope.ts` |
| 换钥重试 | 只对 `400 + 'CRED_KEY_STALE'` 重试一次，重试前 `resetCredKeyCache()`，且**重新加密** | `api.ts:160-180` |
| 表单层驻留 | `MisLoginForm` 提交后立即清空；`PlatformAccountGate` 成功/失败都清空 | `MisLoginForm.tsx:134`、`PlatformAccountGate.tsx:87,104` |
| 日志 | **全仓只有一处 `console.*`**（`ErrorBoundary.tsx:39` 打印 `error` 与 `componentStack`），不含任何凭据 | grep 结果 |
| 本地快照 | `userCache` 只存 `id/username/nickname/avatar/isGuest/theme/accent`，**刻意不存 role**；读回时校验 `scope` 摘要 + 字段类型 | `lib/userCache.ts:60-100` |
| 分桶标识 | `bjtu-scope` 用 `Math.random()+Date.now`，非密码学强度但**只用于分桶、不是凭据**（注释明确） | `api.ts:66-90` |

**唯一例外**（已在 §1.2 标注）：`credEnvelope.encryptCred()` 失败时返回 `{}`，调用方降级明文。这是**可用性优先的已知取舍**——反过来说，任何让 `crypto.subtle` 不可用或公钥接口失败的手段，都能把密码降级成明文（在 HTTPS 保护下仍是密文，所以实际风险受 TLS 兜底）。若将来要求"宁可不登录也不发明文"，需要把 `encryptCred` 的 `{}` 改成抛错。**当前不建议改**（会在 HTTP 环境或公钥接口抖动时把所有人挡在门外），但应写进 SECURITY.md 的已知取舍。

### 3.2 DOM 注入面（结论：零远程可达的 XSS）

全仓扫描 `dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document.write|eval(|new Function|srcdoc|javascript:`，`web/src` 内真实命中仅 3 处：

| 命中 | 判定 |
|---|---|
| `components/AuthForm.tsx:374` `dangerouslySetInnerHTML={{__html: captcha.svg}}` | **无注入面**。服务端 `server/src/captcha.ts:119-163 renderCaptchaSvg()` 的输出只由数字坐标 + 固定色值 + `glyphPath()` 构成；`code` 来自 `makeCaptchaCode()`，字符集固定不含 `<>&"'`（`captcha.ts:116` 注释）。风险前提是"字符集不变"，建议加单元测试锁死 |
| `landing/landing.ts:203` `list.innerHTML = ''` | **仅清空**，无注入 |
| `landing/landing.ts:195-199` `btn.href = m.url` | **URL 赋值，不是 HTML 注入** → 已单列为 M-01 |

其余命中全部在 `web/dist/assets/*.js`（构建产物）里，以及 `safeUrl.ts:28,46`、`api.ts:1274`、`CitelApp.tsx:159` 的**注释文字**。

**即使 captcha 那条被攻破（假设服务端字符集被改成含 `<`）**：注入的 `<script>` 会被 `script-src 'self'`（无 `unsafe-inline`）拦下；`<img onerror>` 这类事件处理器同样受 `script-src` 管辖，拦下；`<image href="https://evil">` 这类**外带**会被 `img-src 'self' data: blob:` 拦下；残留风险仅剩 `<foreignObject>` 导致的**视觉破坏**（页面变形/覆盖层钓骗），因为 `style-src-attr 'unsafe-inline'` 放开了内联 `style` 属性。**受 CSP 缓解，剩余风险=页面变形/钓骗，不可外带数据。**

### 3.3 URL 与导航

| 项 | 结论 |
|---|---|
| `safeUrl.ts` 协议/端口/凭据/控制字符校验 | **完备**，覆盖 `javascript:`/`data:`/`blob:`/`//host`/`user:pass@`/非标端口/换行绕过。唯一缺 IDN 归一化（L-05） |
| `safeExternalUrl` 使用点 | 仅 2 处（`CitelApp.tsx:161`、`PhyVlabApp.tsx:181-182`），均 `target="_blank" rel="noreferrer"` |
| `safeSameOriginPath` 使用点 | 2 处（`AdminFeedback.tsx:303`、`FeedbackDetail.tsx:70`），用于反馈截图 `<a href><img src>` |
| `target="_blank"` | 全仓 **13 处，全部带 `rel="noreferrer"`** → 反向 tabnabbing 面闭合 |
| `window.open(` / `location.href=` / `location.assign` / `location.replace` | **全仓零命中**（唯一是 `api.ts:30` 注释里的示例文本）。导航出口收得极干净 |
| `#join=` 深链 | **当前代码不存在**。`App.tsx:134-147 parseTabHash()` 只解析 `HASH_TABS=['week','schedule','ddl','profile']` 与 `'apps'`+`findEntry(sub)` 白名单，其他一律回落 `'week'`。全仓 grep `join=|shareToken|inviteCode` 无命中 → **任务书里提到的 `#join=...` 诱导跳转在当前版本不成立**，可作为"历史关注点现已不存在"记录 |
| 应用内哈希同步 | `App.tsx:471` `history.replaceState(null,'',h)`，`h` 由白名单生成 |
| 落地页跳转 | `landing-redirect.js` 目标硬编码 `/app`，无参数可控 → 无开放重定向（仅 L-09 的子串匹配小瑕疵） |

### 3.4 文件、图片与 canvas

| 项 | 结论 |
|---|---|
| `createObjectURL` / `revokeObjectURL` | 全仓 3 个 create：`saveFile.ts:145`（`finally` 里 `setTimeout(…, 10_000)` 后 revoke）、`saveFile.ts:170`（导出给调用方，注释明确契约）、`ReportCardApp.tsx:113`（112/158/215 三处 revoke）。**无泄漏** |
| 分享图 `shareImage.ts` | 纯 `ctx.fillText` + 色块，**无 `drawImage` 外部图** → 无 canvas taint、无注入面；`toBlob` 失败回退 `toDataURL→atob→Uint8Array` |
| 二维码 `qrcode.ts` | **自实现编码器**（481 行），注释明确"CSP 是 `script-src 'self'`，不能引任何 CDN"——这是供应链纪律的正面样本 |
| 头像服务端校验 | 双层：格式 `^data:image\/(png\|jpeg\|webp);base64,[A-Za-z0-9+/=]+$` + `checkImageConsistency()` 真实字节嗅探 + `AVATAR_MAX_CHARS` 上限（`server/src/index.ts:1824-1838`）。前端 `src={user.avatar}` 不再校验，但 `img-src 'self' data: blob:` 会拦住任意外链 → **受 CSP 缓解，剩余风险=页面变形** |
| 文件名清洗 | `saveFile.ts:175 sanitizeFileName` 去 `/\:*?"<>\|`、去控制字符、去前导点、截 120 字符 |
| 原生保存桥字节上限 | `MAX_BRIDGE_BYTES=24MB`，超限提示改用浏览器下载 |
| CSV 导出 | `ShareView.tsx:80-86` 正确做了 RFC4180 转义（`/[",\n]/` → 双引号包裹 + `""`），加 BOM 防 Excel 乱码 |

### 3.5 第三方与供应链

| 项 | 结论 |
|---|---|
| `web/index.html` | **无任何内联 `<script>`**；`<script src="/theme-init.js">` 同源外置（文件头解释了为什么不内联——避免为它开 `unsafe-inline`）；meta 只有 theme-color/description/apple-* |
| `web/landing.html` | 4 个脚本全部外置同源（`landing-redirect.js` / `theme-init.js` / `landing-fx.js` / `landing.ts`），无 CDN |
| `vite.config.ts` | 双入口；`target:'es2020'`；**无 CDN、无 `define` 注入密钥**；dev proxy 仅本地 |
| `vite-env.d.ts` | **仅一行** `/// <reference types="vite/client" />` → 无自定义 env 泄漏面 |
| `styles.css` | 无 `@import`、无 `url(http…` → 无外链样式/字体（`font-src 'self' data:` 也对得上） |
| `theme-init.js` | `bjtu-accent` 经 `/^\d{1,3}$/` + `<=359` 双重校验才 `setProperty('--accent-h')` → 无 CSS 注入面 |
| `theme.ts` | `isAccentHue()` 正则 + `applyAccent` 二次校验，同样无注入面 |

### 3.6 前端侧鉴权假设（预期设计，非缺陷）

`AdminView` 的可见性**只**由 `user.role === 'admin'` 决定（`ProfileView.tsx:470` 是唯一入口，`App.tsx:1114-1118` 决定是否渲染）。页面内所有敏感操作（建号 `AdminView.tsx:151`、改角色 `:164`、重置密码）直接打 `/api/admin/*`，前端无二次校验。

**这是正确的**。`App.tsx:159-160` 的注释说得很准：

> 这里只是前端的引导：真正的拦截在服务端 requireRealUser（返回 403）。前端藏按钮挡不住任何人。

**唯一需要提醒的是反向风险**：不要为了省一次请求而在前端缓存 `role`。`userCache.ts` 已经刻意不存 role（§3.1），这条纪律要保持——一旦 role 进了 localStorage，任何人改一下就能看到管理界面（虽然操作仍会被 403，但会泄露界面结构、错误文案、字段名）。

---

## 四、与历史文档的差异

### 4.1 文档说修了、代码里也确实修好了（本轮验证，无需重报）

`docs/安全评估_20261029.md:642-737` 声称 S1 + H1~H9 + M1~M14 共 24 项已修并部署。抽验前端相关项：

| 编号 | 文档说法 | 本轮验证 |
|---|---|---|
| **H5** | 会话改 HttpOnly Cookie，token 不再进 localStorage | ✅ `api.ts:99-139` 只有内存 + 兼容读老 token 后删除；服务端 `index.ts:750-763` 确认 HttpOnly |
| **H6** | `BjtuApp.openUrl` 加 `isAppHostUrl()` | ✅ 原生侧已修；但**前端侧未同步收口** → 本报告 M-02 |
| **M10** | `sanitizeImageRefs()` 三处过滤 | ✅ 前端 `safeSameOriginPath` 包裹 `AdminFeedback.tsx:303`、`FeedbackDetail.tsx:70` |
| **M11** | 前端新增 `safeUrl.ts` | ✅ 81 行，校验完备（仅缺 IDN，L-05） |
| **M12** | APK 安装前校验 sizeBytes + 必填 sha256 + 同源回退 | ✅ `appUpdate.ts:221-264` 全部到位，且"无 sha256 就抛错拒绝应用内安装"比文档描述的更严 |
| **M14** | `style-src-elem` 改哈希白名单 | ✅ `securityHeaders.ts:60-79` 三条指令 + 老浏览器 `style-src 'unsafe-inline'` 回落 |

### 4.2 文档里已过时/已失效的判断（必须更正）

| 位置 | 原文 | 现状 |
|---|---|---|
| **`web/src/lib/privacyCache.ts:9`** | "缓存键已经按 token 摘要分桶（`__ck=`），所以「换账号后读到上一个人的数据」不会发生" | ❌ **已失效**。该结论成立于 Bearer 头认证时代；H5 改用 Cookie 后，`sw.js:88-95 authKeyOf()` 拿不到 `Authorization` 头，恒返回 `'anon'`。→ 本报告 **H-01**（高） |
| **`docs/安全报告_20261027.md` 4.5 节** | CSP 为 `script-src 'self'` + 单个 sha256；`style-src 'unsafe-inline'` 是"唯一残留宽松项" | 已被 M14 取代（`style-src-elem` 哈希化）。**另有一项文档从未提及的宽松点**：`style-src-attr 'unsafe-inline'` 仍在，且 CSP **无 `frame-src`** → 见 L-08 |
| **任务书提到的 `#join=...` 深链解析** | 隐含"存在 query/hash 诱导跳转的风险点" | ❌ **当前代码不存在**。`parseTabHash()` 是白名单式；全仓无 `#join`/`shareToken`/`inviteCode` 解析。这项关注点已随实现变化而消失 |
| **`docs/安全评估_20261029.md:43-49` "明确未覆盖"** | "未覆盖 200+ 前端组件的穷举渲染路径（已抽查 5 处）" | ✅ **本轮补上了这个空白**：全仓 grep 注入原语，逐一判定；结论是零远程可达 XSS（§3.2） |

### 4.3 本轮新发现、历史文档未覆盖的（6 条）

| # | 位置 | 为什么以前的审查没发现 |
|---|---|---|
| **H-01** | `sw.js:88-100` | 这是 **H5 修复的衍生缺陷**：H5 改了认证载体（Bearer → Cookie），但 SW 的缓存键派生逻辑没跟着改。两次审查分别是"改之前"和"改之后但没看 SW"，中间正好漏掉 |
| **M-01** | `landing.ts:197` | 落地页是独立的原生 DOM 入口（非 React），历次审查都聚焦 `web/src/components/**`。M12 修了应用内 `deliverApk`，但落地页那份是**另写的**一份逻辑 |
| **M-02** | `systemBrowser.ts:69-79` | H6 修在原生侧，前端 `openInSystemBrowser` 被当成"只是转发"，没人检查它的前置条件 |
| **M-04** | `App.tsx:816` | "登出流程"在历次审查里被当成 UI 逻辑，`void` 一个返回 Promise 的函数没有被当成清理不完整 |
| **L-03** | `AuthForm.tsx:152-197` | 同一仓库三份密码表单，只有两份做了清理；审查时若只看被点名的文件就发现不了口径不一致 |
| **L-06** | `types.ts:43` vs `index.ts:895` | 类型撒谎（`token: string` 实际 `undefined`）不触发 `tsc`，且运行时无害，静态审查最容易被放过 |

---

## 五、修复优先级建议

| 优先级 | 项 | 理由 |
|---|---|---|
| **P0（本周）** | H-01、M-04 | 两者是**同一个问题的两半**（缓存不分账号 + 清理不可靠），必须一起改、一起验收。改完 A→B 换号断网测试。这是本报告唯一的"真实世界可触发的隐私泄露" |
| **P1（本迭代）** | M-01、M-02、M-03 | 都是"把外部数据当导航/请求目标"。三处修法同构（白名单 + 同源校验），一起做成本最低 |
| **P1** | M-05 | 3 行代码，且是 H-01 的加固项（防止 XSS 达成后把个人数据接口缓存下来） |
| **P2（随版本）** | L-01、L-07 | 同一根因（剪贴板降级链未统一），一起做：删掉 `markdownExport` 里的重复实现，5 处调用点改 `copyText` |
| **P2** | L-02、L-03、L-06 | 健壮性 + 口径一致性，改动都很小（各 ≤10 行） |
| **P2** | L-04、L-05、L-09 | 防御性加固，防止将来误用 |
| **P3（需实测）** | L-08 | 先跑一次成绩单预览，确认是否白框再决定改 CSP 还是改实现 |

### 一个横向建议

本报告最值得沉淀的不是某一处代码，而是这条规律：**认证载体变更会静默打断所有"从请求里推断身份"的旁路**。H5 改了 Bearer → Cookie，受影响的不止 `api.ts`，还有 `sw.js` 的缓存键、`reportClientError` 的鉴权头、未来的任何 analytics/埋点。

建议在 `SECURITY.md` 加一节"认证载体变更检查清单"，任何改动会话机制的人必须逐项确认：

```
□ 所有从 request 里读 Authorization 的地方（含 Service Worker、Web Worker）
□ 所有从 localStorage/sessionStorage 读 token 的地方
□ 所有缓存键、去重键、分桶键的派生逻辑
□ 错误上报 / 埋点 / 日志里带的鉴权头
□ 登出路径的清理清单（是否覆盖新增的存储层）
```

---

**报告结束。** 审查过程中未修改任何源码文件；本文件是本轮唯一写入。
