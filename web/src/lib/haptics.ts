/**
 * 触觉反馈：完成任务等关键操作时短震动一下（Android 浏览器支持）。
 * iOS Safari / 桌面端不支持时静默跳过，无副作用。
 *
 * ## 为什么这里要读「减少动态效果」（A-09）
 *
 * 开了 `prefers-reduced-motion: reduce` 的用户（前庭功能障碍、偏头痛、部分自闭症谱系）
 * 对"意外运动"敏感，而震动是最容易引起不适的一类反馈。与其在每个调用点各判一次
 * （9 个调用点散在 5 个文件里，漏一个就白做），不如全部收进这个唯一出口：
 * 调用方一行都不用改，行为统一。
 *
 * ## 为什么缓存 MediaQueryList
 *
 * `matchMedia()` 每次调用都会新建 MediaQueryList 并走一次样式解析，是同步且较慢的 API；
 * 而 buzz 处在本就高频的手势路径上（NavBar 水珠拖拽、picker 选值）。
 * 所以只建一次并缓存，靠挂在它上面的 `change` 监听跟随系统设置变化 ——
 * 用户在系统设置里中途改偏好时立刻生效，不必等下次冷启动。
 *
 * ## 降级
 *
 * 无 `window`（Node / SSR / WebView 早期注入阶段）、无 `matchMedia`、无 `navigator.vibrate`、
 * 或用户拒绝权限 —— 一律静默跳过，绝不抛错、绝不阻塞主流程。
 */

/** 缓存的 reduce 偏好查询；`null` = 还没建过（或环境不支持 matchMedia） */
let reduceQuery: MediaQueryList | null = null
/** 缓存的偏好值，由 `change` 监听维护；buzz 只读这个变量，不再碰 matchMedia */
let reduced = false

/**
 * 拿到（并首次创建）缓存的查询对象，顺便挂**一次** `change` 监听。
 *
 * 为什么要监听而不是每次读 `.matches`：`matchMedia()` 才是慢的那个（新建对象 + 样式解析），
 * `.matches` 本身不贵；但把监听挂上后缓存值会随系统设置**即时**更新，
 * buzz 只剩一次布尔判断，处在拖拽松手这类高频手势路径上也不会成为瓶颈。
 */
function ensureQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  if (reduceQuery) return reduceQuery
  const q = window.matchMedia('(prefers-reduced-motion: reduce)')
  reduceQuery = q
  reduced = q.matches
  /* 用户在系统设置里中途改偏好时，下一次 buzz 立刻按新值走，不必等冷启动。
     Safari 14 之前只有 addListener/removeListener，且回调参数就是 QueryList 本身。 */
  const onChange = (e: MediaQueryListEvent | MediaQueryList) => {
    reduced = e.matches
  }
  if (typeof q.addEventListener === 'function') q.addEventListener('change', onChange)
  else if (typeof q.addListener === 'function') q.addListener(onChange)
  return q
}

/** 当前是否处于「减少动态效果」；环境不支持或读不到时按 false 处理（默认允许震动） */
function prefersReduced(): boolean {
  /* ensureQuery 只建一次，之后这里就是读一个模块级布尔值 */
  return ensureQuery() ? reduced : false
}

/**
 * 触发一次震动。
 *
 * @param pattern 振动模式（毫秒），数字或数字数组，语义与 `navigator.vibrate` 完全一致。
 *                不传 = 默认 10ms。**保留旧签名是为兼容既有 9 个调用点**（它们传 4/6/8/10），
 *                改成 `'light' | 'heavy'` 会让 TimePicker / DDLView / HomeView 等
 *                不在本次改动范围的文件编译不过。
 * @param opts.force 系统开了「减少动态效果」时仍然震动。
 *                   仅用于用户显式要求震动的场景（例如设置页的「测试震动」），
 *                   默认 undefined = 尊重系统偏好、跳过振动。
 */
export function buzz(pattern: number | number[] = 10, opts?: { force?: boolean }): void {
  try {
    if (!opts?.force && prefersReduced()) return
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(pattern)
    }
  } catch {
    /* 忽略：震动只是增强手感，失败不该影响主流程 */
  }
}
