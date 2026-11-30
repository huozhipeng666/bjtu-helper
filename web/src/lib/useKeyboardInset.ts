import { useEffect } from 'react'

/** 键盘高度的合理上限（px）。
 *  为什么需要 clamp：iOS 在键盘弹出/收起动画期间会连发多次 `resize`，
 *  中间态可能算出远大于真实键盘的高度（例如旋转屏幕时布局视口与可视视口
 *  短暂不同步），不夹住会让 `.modal` 被压成一条缝、看起来像"页面崩了"。
 *  400px 覆盖到最高的软键盘（含候选栏与工具栏），再高的值一定是计算噪声。 */
const MAX_KB_INSET = 400

/** 键盘是否算"真的弹起来了"的阈值（px）。
 *  20px 左右的差值来自 iOS 地址栏收缩，那不是键盘。 */
const KB_OPEN_THRESHOLD = 120

/**
 * 把「软键盘占掉的高度」写成 CSS 变量 `--kb-inset`（评审 U-02）。
 *
 * ── 为什么必须用 visualViewport ───────────────────────────────────
 * iOS Safari 弹键盘时**不改布局视口**，只有 `visualViewport` 会缩小。
 * 于是 `vh` 单位"看不见键盘"：`.modal { max-height: 90vh }` 会比真正的可见区
 * 还高，焦点所在的输入框被顶到键盘下面（或浏览器强行滚动页面，把 header 推出屏幕）。
 * 布局视口与可视视口的高度差就是键盘遮挡量。
 *
 * ── 为什么写 CSS 变量而不是 React state ───────────────────────────
 * ① 一个变量可以同时喂给 `.modal` / `.sheet-panel` / `.toast` / 底栏，
 *    消费端由 css-fixer 决定，不用为每个元素各写一份 JS；
 * ② 键盘高度是**连续量**，进 state 会让整个 App 在键盘动画期间每帧重渲染
 *    （遵循 docs/功能建议与流畅度优化_20261027.md 已确立的原则：连续量不进 state）。
 *
 * 变量语义：`--kb-inset` = 当前被软键盘（及叠在其上的工具栏）遮住的高度，
 * 键盘收起时为 `0px`。消费端写法形如 `max-height: calc(90dvh - var(--kb-inset))`。
 * 另外会成对维护 `<html data-kb-open>`：仅当遮挡量超过阈值时为真，
 * 供"底栏/悬浮球让位"这类开关式样式使用（不能用 inset > 0 判断，地址栏收缩会误触发）。
 */
export function useKeyboardInset(): void {
  useEffect(() => {
    const vv = window.visualViewport
    /* 不支持 visualViewport 的浏览器（老 WebView、Firefox 桌面版）：
       Android 默认 adjustResize 会直接缩布局视口，本来就没有这个问题；
       其余情况也没有可靠的替代信号，直接不装监听。 */
    if (!vv) return

    const root = document.documentElement
    let raf = 0

    const apply = () => {
      raf = 0
      /* 布局视口高度 − 可视视口高度 − 可视视口上移量 = 被键盘遮住的高度。
         减 offsetTop 是因为 iOS 在输入框贴近底部时会把可视视口整体上推，
         只算高度差会把这一段误算成键盘。 */
      const raw = window.innerHeight - vv.height - vv.offsetTop
      const inset = Math.min(MAX_KB_INSET, Math.max(0, Math.round(raw)))
      root.style.setProperty('--kb-inset', `${inset}px`)
      if (inset > KB_OPEN_THRESHOLD) root.dataset.kbOpen = '1'
      else delete root.dataset.kbOpen
    }

    /* rAF 合并：键盘弹出动画期间 iOS 会连发 resize + scroll，
       逐帧写变量没有意义（同一帧内只有最后一次有效），合并成一次写入。 */
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(apply)
    }

    /* 页面切到后台时键盘必然已收起，但此刻不会再收到 resize ——
       不主动归零的话，回到前台的第一帧会用旧的遮挡量把弹窗压扁。 */
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        if (raf) {
          cancelAnimationFrame(raf)
          raf = 0
        }
        root.style.setProperty('--kb-inset', '0px')
        delete root.dataset.kbOpen
        return
      }
      schedule()
    }

    apply()
    /* passive：这两个监听只读不拦，绝不能拖累键盘动画与页面滚动 */
    vv.addEventListener('resize', schedule, { passive: true })
    vv.addEventListener('scroll', schedule, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      vv.removeEventListener('resize', schedule)
      vv.removeEventListener('scroll', schedule)
      document.removeEventListener('visibilitychange', onVisibility)
      if (raf) cancelAnimationFrame(raf)
      root.style.removeProperty('--kb-inset')
      delete root.dataset.kbOpen
    }
  }, [])
}
