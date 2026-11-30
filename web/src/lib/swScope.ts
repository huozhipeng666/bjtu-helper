import { getLocalSessionScope } from '../api'

/**
 * 把「当前会话作用域」同步给 Service Worker。
 *
 * ── 为什么需要这条通道（评审 S-01）─────────────────────────────────
 * SW 的离线缓存必须按身份分桶，否则同一台设备上「A 退出 → B 登录」之后，
 * B 断网打开就能读到 A 的课表 / DDL / 考试。分桶键原来是 SW 从请求的
 * `Authorization` 头里猜的（`sw.js` 的 authKeyOf），但 2026-10 认证改成
 * HttpOnly Cookie 后页面 fetch 不再带那个头 → 键恒为 `'anon'`，安全声明失效。
 *
 * 现在改成**页面显式告知**：这个文件就是告知动作。作用域取自
 * `getLocalSessionScope()`（localStorage 的 `bjtu-scope`）—— 它是本地随机串，
 * **不是凭据**，服务端不认识它；泄漏没有任何意义，只用来给本地数据分桶。
 *
 * ── 为什么 controller 不存在就直接 return，不排队、不 await ─────────
 * 首访时页面加载早于 SW 接管（`controller === null`），此刻把消息塞进队列
 * 等待没有任何意义：一旦 SW 接管，`controllerchange` 会再同步一次
 * （见 App.tsx 的监听）。而且这是「锦上添花」的旁路 —— 失败最坏是离线命中率
 * 低一点，绝不能因此让登录流程抛出或卡住，所以整个函数是同步、无返回值的。
 */
export function syncSwScope(): void {
  try {
    const sw = navigator.serviceWorker?.controller
    /* 没有 controller = 这个页面不被 SW 接管（首访 / 非安全上下文 / 隐私模式）：
       没有缓存拦截，也就没有串号面 */
    if (!sw) return
    sw.postMessage({ type: 'SESSION_SCOPE', scope: getLocalSessionScope() })
  } catch {
    /* 隐私模式禁 localStorage 或 SW 被禁用：同样没有可串号的缓存，静默跳过 */
  }
}
