import { useEffect } from 'react'

/** 滚动停止后多久恢复「非滚动」状态。
 *  为什么不是 0：惯性滚动收尾时会零零散散地补几个 scroll 事件，
 *  逐帧开关 backdrop-filter 比一直开着还贵 —— 要等一个稳定窗口再恢复。 */
const SCROLL_IDLE_MS = 120

/**
 * 滚动期间给 `<html>` 打 `data-scrolling` 标记（评审 A-02）。
 *
 * ── 为什么需要 ────────────────────────────────────────────────────
 * 底栏 `.glass-nav` 常驻 `backdrop-filter: blur(14px) saturate(1.5)`：
 * 它要求浏览器把底栏下方的内容先渲进离屏缓冲、做高斯模糊、再合成回来。
 * 底栏是 `position: fixed` 且**永远可见**，所以页面每滚动一帧，它下方的像素
 * 都在变 → 每帧都要重做一次 blur。这是移动端滚动掉帧最典型的来源之一。
 * 而 CSS 侧只需要一句 `html[data-scrolling] .glass-nav { backdrop-filter: none }`
 * 就能把成本最高的一段（滚动中）摘掉，静止时观感完全不变（CSS 由 css-fixer 落）。
 *
 * ── 为什么用属性而不是 :hover / :active ───────────────────────────
 * 滚动不是这两种状态，CSS 选择器表达不了「正在滚动」。
 *
 * ── 为什么监听必须 passive ────────────────────────────────────────
 * 非 passive 的 scroll 监听会让浏览器等 JS 跑完才敢滚动（可能被
 * preventDefault 拦），滚动立刻变得黏滞。本监听只写一个属性、从不取消，
 * 显式声明 passive 才不拖累合成线程。
 */
export function useScrollFlag(): void {
  useEffect(() => {
    const root = document.documentElement
    let timer: ReturnType<typeof setTimeout> | null = null

    const stop = () => {
      timer = null
      delete root.dataset.scrolling
    }

    const onScroll = () => {
      /* 只在首次进入滚动状态时写属性：滚动期间每帧写一次 DOM 属性也会触发
         样式重算，而值本来就是 '1'，重复写没有任何额外信息。 */
      if (!root.dataset.scrolling) root.dataset.scrolling = '1'
      if (timer) clearTimeout(timer)
      timer = setTimeout(stop, SCROLL_IDLE_MS)
    }

    /* `scrollend`（Chrome 114+ / Safari 17.4+）能精确告诉我们滚动结束了，
       比等 120ms 空白期更快恢复玻璃质感；不支持的浏览器只会走上面的定时器兜底，
       所以这个监听失败/不触发都没有副作用。 */
    const onScrollEnd = () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      delete root.dataset.scrolling
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('scrollend', onScrollEnd)

    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('scrollend', onScrollEnd)
      if (timer) clearTimeout(timer)
      /* 卸载时清掉标记：否则（例如热更新或组件重挂）残留的属性会让底栏永远没有玻璃质感 */
      delete root.dataset.scrolling
    }
  }, [])
}
