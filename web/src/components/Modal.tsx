import { useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useBackStep } from '../lib/back'
import { useExitAnimation } from '../lib/useExitAnimation'
import { useFocusTrap } from '../lib/useFocusTrap'

interface ModalProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}

/**
 * 退场动画的**兜底**时长（毫秒）。
 *
 * ⚠️ 真实时长以 CSS 为准：`styles.css` 里 `.modal-overlay.closing` 与 `.modal.closing`
 *    都是 `animation: ... 0.18s`，这边不再复述那个数字（以前这里写死 `CLOSE_MS = 180`
 *    与之双写，CSS 一改 TSX 就不同步）。
 * 这个 400 只在下述异常路径上生效：动画名被改掉、元素被移出文档、页面切后台把动画挂起、
 * 或者系统「减少动态效果」把时长压到 0.01ms 后 `animationend` 因故不来 ——
 * 任何一种情况下都不该让弹层永久占着 DOM（它会盖住整页、挡住点击）。
 *
 * 为什么兜底不用 180：180 正好等于 CSS 的动画时长，一旦主线程忙、`animationend` 晚到几帧，
 * 定时器就会抢在动画结束前把 DOM 摘掉 —— 又回到"动画没播完就消失"的跳变。
 * 兜底必须**明显大于**真实时长才叫兜底（400 ≈ 2×0.18s），正常路径下它一次都不会触发。
 */
const CLOSE_FALLBACK_MS = 400

export default function Modal({ open, title, onClose, children, footer }: ModalProps) {
  /**
   * 退场时序：open 变 false 时不立刻卸载，先让 `.closing` 动画播完再摘 DOM。
   * 以 `animationend` 为准（播完立刻卸载，不早不晚），setTimeout 降级为兜底。
   */
  const { mounted, closing, onAnimationEnd } = useExitAnimation(open, { fallbackMs: CLOSE_FALLBACK_MS })
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  // 移动端返回键关闭弹层
  useBackStep(open, onClose)

  /* 焦点管理 + Esc 关闭。
     为什么需要：弹层打开后焦点仍停在背后的页面里，键盘用户按 Tab 会一路跑到遮罩后面，
     读屏用户则完全不知道"上下文已经变了"。三件事（①移入 ②Tab 循环 ③关闭后归还）
     由 lib/useFocusTrap 统一提供 —— 从本组件原来的内联实现原样提炼，
     现在 OnboardingGuide 也复用同一份，避免两处各写一套各自漂移。 */
  useFocusTrap(open, panelRef, onClose)

  if (!mounted) return null

  /* 为什么必须 Portal 到 body：
     页面内容区 .anim-content 的**直接子元素**带入场动画（keyframes 含 transform）。
     只要祖先存在 transform，它就是 position:fixed 的包含块（containing block），
     弹层的 inset:0 会相对"整块页面内容"而不是视口定位；内容一超过一屏，
     弹层就被顶到列表最底部的视口之外 —— 表现就是"点了按钮完全没反应"。
     挂到 body 后弹层始终相对视口定位，且不受祖先 z-index / overflow 影响。 */
  return createPortal(
    <div
      className={`modal-overlay${closing ? ' closing' : ''}`}
      onClick={() => onClose()}
      /**
       * 退场期间把整层从可访问树上摘掉。
       *
       * 为什么：这时视觉上正在淡出，焦点已由 useFocusTrap 的 cleanup 归还给了触发按钮
       * （临场确认过：它发生在 open 变 false 的那一次提交里，不是等 400ms 兜底卸载时），
       * 但 `.modal-overlay` 还挂在 DOM 上，读屏仍会把整张表单当成可交互内容念出来。
       * 焦点此时已在层外，所以给这层加 aria-hidden 不会触发"隐藏元素内含焦点"的告警。
       * 只写 true、不写 false —— `aria-hidden="false"` 在部分读屏上会多播报一次。
       */
      aria-hidden={closing ? 'true' : undefined}
    >
      <div
        className={`modal${closing ? ' closing' : ''}`}
        ref={panelRef}
        /* dialog 语义：读屏会播报"对话框 + 标题"，而不是把它当成一坨普通内容。
           aria-modal 告诉读屏"背后的内容暂时不可交互"。 */
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        /* 退场动画绑在面板上：overlay 与 panel 都会播，两个都挂在 DOM 上会重复触发；
           子元素（表单里的 chip、按钮）也可能有自己的动画，所以必须判 target 防冒泡误触发。 */
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) onAnimationEnd()
        }}
      >
        <h3 id={titleId}>{title}</h3>
        {children}
        {footer && <div className="modal-actions">{footer}</div>}
      </div>
    </div>,
    document.body
  )
}
