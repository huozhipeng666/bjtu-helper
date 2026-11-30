/**
 * 退出登录时的本机数据清理。
 *
 * ── 为什么需要单独一个模块 ─────────────────────────────────────────
 * Service Worker 为了让 DDL 页在断网时也能打开，会把 `/api/courses`、`/api/week`
 * 等接口的响应写进 **Cache API**（`web/public/sw.js` 的 CACHEABLE_API_PATHS）。
 * 这些响应本身就是「这个人的课表、考试、DDL」—— 是个人信息，不是静态资源。
 *
 * 缓存键已经按**会话作用域**分桶（`__ck=`），所以「换账号后读到上一个人的数据」不会发生。
 * ⚠️ 订正（评审 S-01）：这里原先写的是「按 token 摘要分桶」，那是错的 ——
 * 认证 2026-10 改成 HttpOnly Cookie 之后，SW 从 `Authorization` 头派生的键恒为 `'anon'`，
 * 所有账号共用一个桶，换号后断网确实会读到上一个人的课表。现在桶键改为由页面
 * postMessage 显式同步（`sw.js` 的 sessionScope + `web/src/lib/swScope.ts`），
 * 页面尚未同步时默认落在 `'anon'` 桶 —— 宁可少命中，不可串号。
 *
 * 但**数据仍然留在这台设备上**：共用电脑、手机被借用、设备丢失时，只要能打开
 * DevTools 或任何读取 Cache Storage 的工具，旧账号的课表依然取得到。
 *
 * 退出登录是用户表达「我不要继续留在这里」最明确的动作，此刻把个人数据一并抹掉
 * 才符合直觉。代价只是下次打开要重新拉一次 —— 而每次启动本来就会拉一次。
 *
 * ── 只删 /api/* ───────────────────────────────────────────────────
 * 应用外壳（JS / CSS / 图标 / 首页）不含个人信息，删掉只会让下次打开变慢，
 * 属于「误伤体验但没换来任何隐私收益」，所以按路径前缀精确过滤。
 */
export async function purgeApiCaches(): Promise<void> {
  if (typeof caches === 'undefined') return
  try {
    const names = await caches.keys()
    await Promise.all(
      names.map(async (name) => {
        const cache = await caches.open(name)
        const requests = await cache.keys()
        await Promise.all(
          requests
            .filter((req) => {
              try {
                return new URL(req.url).pathname.startsWith('/api/')
              } catch {
                return false
              }
            })
            .map((req) => cache.delete(req))
        )
      })
    )
  } catch {
    /* 隐私模式、配额异常、浏览器禁用 CacheStorage：清理失败不该阻断退出流程 */
  }
}
