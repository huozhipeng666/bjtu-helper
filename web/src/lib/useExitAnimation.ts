/**
 * 统一的「退场动画 → 卸载」时序。
 *
 * 为什么不用裸 `setTimeout`（这是全站几处硬等的共同病因，Modal 是第一个改的）：
 *  1. 退场时长写在 CSS 的 `.closing` 规则里（styles.css 的 `.modal-overlay.closing`
 *     / `.modal.closing` 都是 0.18s），JS 再硬编码一份必然双写漂移：改一处忘另一处，
 *     要么动画没播完就卸载（视觉上"跳变"），要么播完了还占着 DOM（挡住下面的点击）；
 *  2. 系统开了「减少动态效果」时，全局兜底会把时长压到 0.01ms，动画几乎立刻结束 ——
 *     此时再硬等 180ms 就是白等，用户会觉得"点了关闭，卡了半秒才消失"；
 *  3. 动画被 `display:none`、元素被移出文档、页面切后台导致动画挂起时，
 *     `animationend` 可能永远不来，所以必须留一个兜底定时器 ——
 *     但它只在异常路径上生效，正常路径一次都不该用到。
 *
 * 用法（`open` 是"应该开着吗"，不是"正在退场"）：
 *   const { mounted, closing, onAnimationEnd } = useExitAnimation(open, { fallbackMs: 400 })
 *   if (!mounted) return null
 *   <div className={closing ? ' closing' : ''} onAnimationEnd={() => onAnimationEnd()}>
 *
 * 语义：
 *  · `open` 变 false → `closing` 置 true，`mounted` 保持 true（DOM 不动，退场动画播起来）；
 *  · 收到 `onAnimationEnd`（绑到 `.closing` 元素上）→ 立刻 `mounted=false` 卸载；
 *  · 同时保留 `fallbackMs`（默认 400ms）兜底：动画名拼错 / 被 reduce 关掉后永久不卸载的保险；
 *  · `open` 变 true → 复位（`mounted=true`、`closing=false`），快速重开不会残留退场态。
 *
 * ⚠️ `onAnimationEnd` 只在**退场期间**有效：元素入场时自己也在播动画
 *    （styles.css 的 `.modal` 有 `sheetUp 0.2s`、`.modal-overlay` 有 `overlayIn 0.18s`），
 *    入场动画的 animationend 同样会打到同一个回调上。不判 `closing` 就会"一打开就卸载"。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export interface ExitAnimationOptions {
  /**
   * 兜底时长（毫秒），必须明显大于 CSS 里 `.closing` 的动画时长。
   * 只在 `animationend` 没来时启用，正常路径用不到。
   */
  fallbackMs?: number
}

export interface ExitAnimationState {
  /** 是否还挂在 DOM 上（false 时调用方应 return null） */
  mounted: boolean
  /** 是否处于退场中（决定要不要挂 `.closing` 类、要不要对读屏隐藏） */
  closing: boolean
  /** 绑到正在播退场动画的元素上，播完即卸载 */
  onAnimationEnd: () => void
}

const DEFAULT_FALLBACK_MS = 400

export function useExitAnimation(open: boolean, opts: ExitAnimationOptions = {}): ExitAnimationState {
  const fallbackMs = opts.fallbackMs ?? DEFAULT_FALLBACK_MS
  const [mounted, setMounted] = useState(open)
  const [closing, setClosing] = useState(false)
  /** 卸载只允许发生一次：overlay 与 panel 的 animationend、兜底定时器可能同时赶到 */
  const doneRef = useRef(false)
  /** 事件回调里要读的"当前是否在退场"，用 ref 镜像避免把 closing 塞进回调依赖 */
  const closingRef = useRef(false)

  const finish = useCallback(() => {
    /* 入场动画的 animationend 也会走到这里（见文件头），必须挡住 */
    if (!closingRef.current) return
    if (doneRef.current) return
    doneRef.current = true
    setMounted(false)
    setClosing(false)
  }, [])

  /* ① open 变 true：复位。快速重开（在退场动画中途又打开）必须清掉 closing，
        否则新内容一进来就开始播退场动画，闪一下又消失。 */
  useEffect(() => {
    if (!open) return
    doneRef.current = false
    closingRef.current = false
    setMounted(true)
    setClosing(false)
  }, [open])

  /* ② open 变 false 且还挂着：进入退场态（DOM 留着，让 CSS 动画播完） */
  useEffect(() => {
    if (open || !mounted) return
    closingRef.current = true
    setClosing(true)
  }, [open, mounted])

  /* ③ 兜底：只在退场期间计时。真实时长以 CSS animation 为准，这里只是"animationend 不来"的保险 */
  useEffect(() => {
    if (!closing) return
    const t = window.setTimeout(finish, fallbackMs)
    return () => window.clearTimeout(t)
  }, [closing, fallbackMs, finish])

  return { mounted, closing, onAnimationEnd: finish }
}
