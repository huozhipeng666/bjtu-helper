/**
 * bjtu-helper Service Worker —— 离线课表 / 考务支持
 *
 * 策略总览（每一类资源用最适合它的策略，而不是一刀切）：
 *  1. `/assets/*`（Vite 产出的内容哈希文件名）→ **Cache-First**。文件名带哈希即内容不可变，
 *     命中缓存永远是正确且最快的，不需要回源校验。
 *  2. 应用外壳（`/`、`/index.html`、`/manifest.json`、`/icon.svg`）→ **Network-First**。
 *     外壳必须保持新鲜，否则新版本部署后用户会一直看到旧壳（旧的 hash 引用会 404）。
 *  3. 核心只读接口（courses / week / overview / exams / terms / settings）→ **Network-First**，
 *     断网时降级读缓存，这是「离线看课表与考务」的关键。
 *  4. 其它（写接口、上传、跨域）→ 完全不拦截。
 *
 * ⚠️ 所有异步工作都写在 respondWith 的那个 promise 内部。
 *    刻意不用 `event.waitUntil` 做"游离的后台刷新"：waitUntil 只能在事件派发期间**同步**调用，
 *    在 await 之后再调用会抛 InvalidStateError；而 respondWith 本身已经延长了事件生命周期，
 *    把逻辑收进一个 promise 里既正确又好推理。
 */

/* 缓存版本：**改动任何缓存策略都必须 +1**（activate 只删不等于当前名的缓存，不改名则老缓存永不清理）。
   v3（2026-10-05）：路由切分 —— `/` 从"应用外壳"变成了"官网首页"。
   必须升版本：老设备缓存里的 `/` 仍指向应用壳，装了 PWA 的用户从桌面图标进来会看到
   应用而不是首页 —— 而 `/app` 又没被缓存，语义彻底错位。改版本号是唯一能清掉它的方式。
   v4（2026-10-20）：发版换了整份 `/assets`（内容哈希文件名全变）。
   老缓存里的外壳 HTML 引用的是**已经不存在的** `app-CmezRhfk.js` 这类文件名，
   一旦命中缓存就是「HTML 有了、JS 404」→ 页面一片空白，看起来就是"网站打不开"。
   升版本让 activate 把老缓存整体删掉，客户端被迫重新取一份匹配的新外壳。
   v5（2026-10-28）：删掉「二维码工具」应用（17 → 16 个），AppEntryHost 与 app 的
   chunk 哈希全变，同时首页的 QQ 群码从 `/qr/qq-friend.jpg` 换成 `/qr/qq-group.jpg`。
   ⚠️ 以后**每次发版删掉了旧 assets 文件**，都应该顺手 +1；如果保留旧 assets（见 deploy 流程），
      则不必升 —— 但保留旧文件的成本是磁盘，升版本的成本是用户重下一次外壳。
   v6（2026-11-15）：缓存分桶键从「Authorization 头摘要」改成「页面同步的会话作用域」
  （评审 S-01）。**必须升版本**：老缓存里的 `/api/*` 条目全都带着 `__ck=anon`
  （Cookie 认证下派生键恒为 anon），而新代码在页面同步作用域之前也读 anon 桶 ——
  不整体清掉，就等于把"上一个账号的数据"当成"游客桶的合法缓存"继续发出去。
   v8（2026-12-02）：课表 / 考试两个导入弹窗的表单统一改用共享 MisLoginForm，
   chunk 哈希全变（CourseMisImport / ExamMisImport / MisLoginForm / app）；
   不升版本 App 内会继续跑旧 chunk，看不到新表单。
   v10（2026-12-02）：登录与导入弹窗的界面说明文案精简，chunk 全变，必须升版本。
   v9（2026-12-02）：全站吞错误排查收尾（AuthForm / AdminView / MailboxApp），
   chunk 再次全变，必须升版本。
   v11（2026-12-02）：UI 改版（导航与首页重构）。底栏、首页、应用页、课表页、
   DDL 页全部重写，`app` / `HomeView` / `AppsView` / `ProfileView` / `ScheduleView` /
   `DDLView` 的 chunk 哈希全变。**必须升版本**：不升的话，装过 PWA 的用户从桌面图标
   进来仍会命中旧外壳，看到的是旧底栏（本周/课表/DDL/我的）—— 而那套 hash 与新代码
   已经对不上（`#/week` 虽做了兼容映射，界面却仍是旧的），用户会以为"改版没生效"。
   v12（2026-12-09）：iOS 主题（Liquid Glass）一期~三期落地。`app` 与 `ProfileView`
   的 chunk 哈希全变，发版同时删掉了旧 assets。**必须升版本**：`STATIC_PRECACHE`
   里含 `/app`，不升的话装过 PWA 的用户从桌面图标进来会命中缓存里的旧外壳 HTML，
   而它引用的 `app-*.js` 已被删除 —— 表现为白屏，看起来就是"网站打不开"（同 v4 事故）。
   v13（2026-12-09）：iOS 皮肤的玻璃强度调整（环境光加强、卡片/底栏透明度下调）。
   只改了 CSS，但 `app-*.css` 与 `app-*.js` 的哈希都变了，且旧 assets 仍被删除，
   理由同 v12。
   v14（2026-12-09）：导航栏与内容层分离 —— 顶栏/底栏改用更透的 `--nav-glass`
   （原来是和卡片同一个 `--glass-surface`，导致顶栏像"另一块卡片贴在顶部"），
   顶栏分界线改成发丝线，内容区底部留白 96→80px。哈希再次全变，理由同 v12/v13。 */
const CACHE_NAME = 'bjtu-helper-cache-v14'

/** 安装时预缓存的外壳文件；只放必然存在的同源静态文件
    ⚠️ `/` 是首页、`/app` 才是应用本体，两个都要预缓存：
    离线导航兜底走的是 /index.html，但用户直接打开 /app 时也应命中缓存而不是白屏。
    ⚠️ 这张表里**永远不能出现 `/api/` 或 `/uploads/`**：`cache.add` 会带上 Cookie 发
    真实请求，把含个人信息的接口响应写进不分账号的静态预缓存（评审 S-06）。
    拦截逻辑见 isPrecacheable()，安装与页面补发两条路径共用同一道闸。 */
const STATIC_PRECACHE = ['/', '/app', '/index.html', '/manifest.json', '/icon.svg', '/theme-init.js']

/** 预缓存准入：只收同源静态路径，接口与用户上传内容一律拒收。
 *  两处调用（install 的 STATIC_PRECACHE、页面补发的 PRECACHE_URLS）共用，
 *  避免"以后谁往列表里加一条 /api/xxx 就又漏了"。 */
function isPrecacheable(u) {
  if (typeof u !== 'string' || !u.startsWith('/')) return false
  /* 协议相对地址（`//evil.example/x`）也以 `/` 开头，但它是跨域的 */
  if (u.startsWith('//')) return false
  return !u.startsWith('/api/') && !u.startsWith('/uploads/')
}

/** 允许离线降级的只读接口白名单（前缀匹配）
 *
 *  ⚠️ `/api/tasks` 与 `/api/month` 必须在内：这两个是 DDL 页与月视图的数据源，
 *  而"离线看课表与考务"是本产品的明确承诺（见 manifest 的 description）。
 *  此前白名单只有下面 6 条，导致断网时课表能看、点「DDL」却得到一条
 *  `加载失败：Failed to fetch`（浏览器原生英文文案）—— 承诺与实现自相矛盾。
 *  两条都是 GET、按用户隔离。⚠️ 分桶不再靠"从请求头猜"，而是由页面显式同步的
 *  会话作用域（见 sessionScope / scopedKey）—— 此前那句"缓存键已带 token 摘要，
 *  不会串号"在 Cookie 认证下是错的（评审 S-01）。 */
const CACHEABLE_API_PATHS = [
  '/api/courses',
  '/api/week',
  '/api/overview',
  '/api/exams',
  '/api/terms',
  '/api/settings',
  '/api/tasks',
  '/api/month'
]

/** 缓存条目上限：超过就按响应头 Date 淘汰最旧的一批。
 *
 *  为什么需要：`/assets/*` 是 Cache-First 且文件名带 hash，每次发版都会产生新文件；
 *  而 CACHE_NAME 是手工维护的常量（不会每次发版都变），activate 只删"名字不同"的缓存 ——
 *  于是旧版本的 JS/CSS 会**永久累积**。长期使用的设备能攒下几十个版本的产物。
 *  120 条足够覆盖当前版本的全部资源 + 上一两个版本，超出部分都是不会再被引用的死重量。 */
const MAX_CACHE_ENTRIES = 120

/**
 * 开发服务器主机名。
 *
 * ⚠️ 为什么必须在这里自毁，而不能只靠页面侧不注册：
 *   Service Worker 的更新检查与激活是**浏览器自主完成**的，与页面是否调用 register() 无关。
 *   用户浏览器里已装好的旧 SW，仅凭"页面不再注册"清不掉：下一次导航浏览器仍会拉取本文件、
 *   装上新版并 claim 页面，继续以缓存优先拦截 Vite 的 ES 模块流 → React 永远挂不上 →
 *   页面只剩一团黑底色。所以开发域下本文件必须**主动注销自己 + 清空缓存 + 重载标签页**。
 */
const IS_DEV_HOST = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(self.location.hostname)

/* ------------------------------------------------------------------ *
 * 工具
 * ------------------------------------------------------------------ */

/**
 * 会话作用域 —— 由页面通过 postMessage 显式同步（消息类型 `SESSION_SCOPE`）。
 *
 * ⚠️ 历史坑（评审 S-01，2026-11 修）：这里原来是从请求的 `Authorization` 头派生
 *   缓存键（`authKeyOf`）。但 2026-10 认证已改成 **HttpOnly Cookie**，页面 fetch
 *   根本不带那个头 → 派生结果恒为 `'anon'` → 设备上**所有账号共用一个桶**，
 *   A 退出、B 登录后 B 断网打开就能读到 A 的课表 / DDL / 考试。
 *   请求头本就不可靠（它不参与 Cache 匹配，也随时会被认证方案变更打断），
 *   所以不再猜，改成让页面在登录态确定后**显式告知**。
 *
 * 默认值 `'anon'` 是**保守**选择：页面同步之前，读与写都落在 anon 桶 ——
 * 宁可"首次离线看不到"，也绝不"看到别人的"。这是本文件里唯一的安全默认值，
 * 不要为了提升冷启动命中率把它改成别的。
 *
 * ⚠️ 这个变量**活不过 SW 的一次回收**：SW 空闲约 30s 会被浏览器终止，下次被
 *   事件唤醒时脚本重新执行，`sessionScope` 回到 'anon'。这不是 bug，也不能靠
 *   "让 SW 记住"来解 —— SW 没有可靠的跨重启存储（CacheStorage 里存 scope 反而
 *   等于把身份写在能被 DevTools 读到的地方）。正确的补偿在页面侧：App.tsx 的
 *   同步 effect 会在页面重新可见（visibilitychange / pageshow）时再同步一次。
 */
let sessionScope = 'anon'

/** scope 合法形状：小写字母数字，1~32 位（页面侧是 `Math.random().toString(36)` 拼时间戳）。
 *  之所以要白名单式校验：这个值会拼进缓存键的查询串，含 `&` `?` `#` 等分隔符
 *  就能伪造出别的键（例如把 `scope` 写成 `x&__ck=anon` 去读别人的桶）。 */
const SCOPE_RE = /^[a-z0-9]{1,32}$/i

/**
 * 生成带会话维度的缓存键。
 *
 * 为什么不能直接用 URL 当缓存键：请求头**不参与 Cache 匹配**（Cache 只按
 * URL + method + Vary 匹配），所以身份必须体现在 URL 上，否则「A 退出 → B 登录」
 * 后 B 离线会读到 A 的数据。拼一个 `__ck=` 查询参数即可让缓存天然按会话隔离。
 * 注意拼接方式：`url.search` 自带前导 `?`，已有查询串时要用 `&` 续接。
 */
function scopedKey(url) {
  return `${url.pathname}${url.search ? `${url.search}&` : '?'}__ck=${sessionScope}`
}

/** 写缓存：失败绝不影响响应（配额满、私密模式等都会让 put 抛错） */
async function putSafe(key, response) {
  try {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(key, response)
  } catch {
    /* ignore */
  }
}

/** 读缓存：失败一律当未命中 */
async function matchSafe(key) {
  try {
    return (await caches.match(key)) || null
  } catch {
    return null
  }
}

/** 统一的兜底响应：绝不让 respondWith 拿到 undefined（那会变成网络错误，页面直接白屏） */
function jsonFallback(message, status = 503) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  })
}

/* ------------------------------------------------------------------ *
 * 开发环境：自毁，避免拦截 Vite 模块流导致黑屏
 * ------------------------------------------------------------------ */
if (IS_DEV_HOST) {
  self.addEventListener('install', () => {
    self.skipWaiting()
  })

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        try {
          const clients = await self.clients.matchAll({ type: 'window' })
          await self.registration.unregister()
          const keys = await caches.keys()
          await Promise.all(keys.map((k) => caches.delete(k)))
          // 重载受控标签页，让它们彻底脱离这个已注销的 SW
          await Promise.all(clients.map((c) => ('navigate' in c ? c.navigate(c.url) : undefined)))
        } catch {
          /* 自毁失败也不该把异常抛给浏览器 */
        }
      })()
    )
  })
} else {
  /* ---------------------------------------------------------------- *
   * 生产环境
   * ---------------------------------------------------------------- */

  self.addEventListener('install', (event) => {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(CACHE_NAME)
        // 逐个 add 而不是 addAll：addAll 是"全有或全无"，任何一项 404 都会让整次安装失败
        await Promise.all(
          STATIC_PRECACHE.filter(isPrecacheable).map((u) =>
            cache.add(new Request(u, { cache: 'reload' })).catch(() => undefined)
          )
        )
        await self.skipWaiting()
      })()
    )
  })

  self.addEventListener('activate', (event) => {
    event.waitUntil(
      (async () => {
        const keys = await caches.keys()
        await Promise.all(keys.map((k) => (k === CACHE_NAME ? undefined : caches.delete(k))))
        await pruneCache()
        await self.clients.claim()
      })()
    )
  })

  /** 按响应头 Date 淘汰最旧的条目，把缓存总量压到 MAX_CACHE_ENTRIES 以内。
   *  任何一步失败都静默跳过 —— 清理失败绝不该影响激活（否则新版本永远装不上）。 */
  async function pruneCache() {
    try {
      const cache = await caches.open(CACHE_NAME)
      const reqs = await cache.keys()
      if (reqs.length <= MAX_CACHE_ENTRIES) return
      const entries = []
      for (const req of reqs) {
        const res = await cache.match(req)
        const d = res && res.headers.get('Date')
        const t = d ? Date.parse(d) : 0
        entries.push({ req, t: Number.isFinite(t) ? t : 0 })
      }
      entries.sort((a, b) => a.t - b.t)
      const drop = entries.slice(0, entries.length - MAX_CACHE_ENTRIES)
      await Promise.all(drop.map((e) => cache.delete(e.req)))
    } catch {
      /* ignore */
    }
  }

  /**
   * 切到新作用域后，把**其它桶**里的 `/api/*` 条目删掉 —— 只留当前身份那一份。
   *
   * 为什么只在切桶时清：`__ck=` 已经保证读不到别人的条目，但"读不到"不等于
   * "不存在"—— 共用设备上，下一个人只要打开 DevTools 就能从 Cache Storage
   * 里把上一份课表捞出来。切号是唯一能确定"旧身份此后不再需要这些数据"的时刻。
   * 任何一步失败都静默跳过：清理失败绝不该影响登录。
   */
  async function purgeOtherBuckets(keep) {
    try {
      const names = await caches.keys()
      for (const name of names) {
        const cache = await caches.open(name)
        const reqs = await cache.keys()
        const drop = reqs.filter((req) => {
          let u
          try {
            u = new URL(req.url)
          } catch {
            return false
          }
          if (!u.pathname.startsWith('/api/')) return false
          /* 没有 __ck 的历史条目（v5 及更早写入的）一律删：
             它们是在 Cookie 认证下用 'anon' 键写进去的，归属不可知。 */
          const ck = u.searchParams.get('__ck')
          return ck !== keep
        })
        await Promise.all(drop.map((r) => cache.delete(r)))
      }
    } catch {
      /* 配额 / 隐私模式：清理失败不该影响登录 */
    }
  }

  /**
   * 首次访问时 SW 尚未接管导航，JS/CSS 是在 SW 生效**之前**下载的，天然不在缓存里 ——
   * 结果就是"装了 SW，但第一次访问刚结束就断网仍然打不开"。
   * 页面在 SW ready 后会把本次已加载的同源静态资源清单发过来，这里补一次预缓存，
   * 让离线能力从**首次访问结束**起就可用。
   *
   * 同一个监听还承担「页面把当前会话作用域告知 SW」（评审 S-01）：
   * 那是缓存分桶的唯一来源，见 sessionScope 的注释。
   */
  self.addEventListener('message', (event) => {
    const data = event.data
    if (!data || typeof data !== 'object') return

    /* 来源校验（评审 S-06）：只认**同源窗口**发来的消息，其余一律丢弃。
       为什么这里要显式校验：`SESSION_SCOPE` 决定此后**所有** API 请求落到哪个
       缓存桶，是"影响全局路由"的输入，值得单独设闸，不指望上游每一层都没被绕过。

       为什么 `source` 缺失也拒绝（而不是放行）—— 会不会把正常页面的同步挡掉？
       不会。本 SW 只有一个消息来源：页面 `navigator.serviceWorker.controller.postMessage()`，
       按规范这条路径产生的 message 事件 `source` 必为发起页面的 Client（有 `url`）。
       `source` 为 null 只出现在 MessagePort / BroadcastChannel 等由页面显式建通道的
       场景，本项目没有这类用法（全仓 postMessage 只有 pwa.ts 与 swScope.ts 两处）。
       所以严格拒绝不伤任何正常链路，却把"来源不明的分桶指令"整个关掉。 */
    const src = event.source
    if (!src || !('url' in src) || typeof src.url !== 'string') return
    try {
      if (new URL(src.url).origin !== self.location.origin) return
    } catch {
      return
    }

    /* —— 会话作用域同步（与 S-01 合并实现）—— */
    if (data.type === 'SESSION_SCOPE') {
      /* 校验失败一律回落到保守的 'anon'，绝不接受半个合法的 scope：
         这个值要拼进缓存键，含 `&` / `?` / `#` 就能伪造出别人的桶。
         ⚠️ 已知退化：隐私模式禁 localStorage 时页面给的是 `'no-storage'`，
         它不匹配 SCOPE_RE → 固定落 'anon' 桶。此时无法按账号分桶，
         但这与改造前（Cookie 下键恒 anon）等价，且隐私模式退出即清缓存，
         不构成新的泄漏面。 */
      const next = typeof data.scope === 'string' && SCOPE_RE.test(data.scope) ? data.scope : 'anon'
      if (next === sessionScope) return
      sessionScope = next
      /* waitUntil 让浏览器在清理跑完之前不回收 SW。它一定存在（message 在 SW 里
         永远是 ExtendableMessageEvent），但多一层 typeof 判断的代价是零，
         而"这里抛错"会让整条消息静默失败、桶切不过去。 */
      if (typeof event.waitUntil === 'function') event.waitUntil(purgeOtherBuckets(next))
      return
    }

    /* —— 页面补发静态资源清单 —— */
    if (data.type !== 'PRECACHE_URLS' || !Array.isArray(data.urls)) return
    event.waitUntil(
      (async () => {
        /* ⚠️ isPrecacheable 里的 `/api/` 排除是硬要求：`cache.add` 会带上 Cookie
           发真实请求，把接口响应（含个人信息）写进**不按账号分桶**的静态预缓存桶。
           此前这里只判了 `startsWith('/')`，传 `/api/courses` 就能投毒（评审 S-06）。 */
        const urls = data.urls.filter(isPrecacheable).slice(0, 80)
        if (urls.length === 0) return
        const cache = await caches.open(CACHE_NAME)
        await Promise.all(
          urls.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => undefined))
        )
      })()
    )
  })

  self.addEventListener('fetch', (event) => {
    const req = event.request

    // 只处理同源 GET；写请求、上传、跨域一概放行
    if (req.method !== 'GET') return

    let url
    try {
      url = new URL(req.url)
    } catch {
      return
    }
    if (url.origin !== self.location.origin) return

    // 带 Range 的请求（媒体拖动）不做缓存，交给浏览器原始逻辑
    if (req.headers.has('range')) return

    /* —— 1. 核心只读接口：Network-First，断网降级读缓存 —— */
    if (CACHEABLE_API_PATHS.some((p) => url.pathname.startsWith(p))) {
      /* 缓存键带当前会话作用域：作用域由页面 postMessage 同步，
         未同步时是保守的 'anon'（宁可少命中，也不串号）。 */
      const key = scopedKey(url)
      event.respondWith(
        (async () => {
          try {
            const res = await fetch(req)
            /* ⚠️ 只在 200 时写缓存：401/403/500 也可能是"看起来正常"的 JSON ——
               写进去会让下一个离线用户拿到"你未登录"而不是他自己的数据。 */
            if (res && res.status === 200) await putSafe(key, res.clone())
            return res
          } catch {
            const cached = await matchSafe(key)
            return cached || jsonFallback('当前处于离线状态，且本设备还没有可用的缓存数据')
          }
        })()
      )
      return
    }

    // 其余接口与用户上传内容不进缓存（避免把 401/500 或大文件写进去）
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) return

    /* —— 2. 内容哈希资产：Cache-First（文件名带哈希 = 内容不可变） —— */
    if (url.pathname.startsWith('/assets/')) {
      event.respondWith(
        (async () => {
          const cached = await matchSafe(req)
          if (cached) return cached
          try {
            const res = await fetch(req)
            if (res && res.status === 200) await putSafe(req, res.clone())
            return res
          } catch {
            return new Response('', { status: 504, statusText: 'Offline' })
          }
        })()
      )
      return
    }

    /* —— 3. 应用外壳与其它同源 GET：Network-First，离线回退缓存 —— */
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req)
          if (res && res.status === 200 && res.type === 'basic') await putSafe(req, res.clone())
          return res
        } catch {
          const cached = await matchSafe(req)
          if (cached) return cached
          // 导航请求兜底到应用外壳，保证离线打开任意路径都能进 SPA
          if (req.mode === 'navigate') {
            const shell = await matchSafe('/index.html')
            if (shell) return shell
          }
          return new Response('当前处于离线状态，且本页面尚未缓存', {
            status: 504,
            statusText: 'Offline',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          })
        }
      })()
    )
  })
}
