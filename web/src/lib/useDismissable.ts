import { useEffect, useRef, type RefObject } from 'react'

/**
 * 内联浮层（日期面板 / 时间面板）的「点外面关掉 + Esc 关掉」。
 *
 * 为什么不用 Modal 那套 Portal + 焦点陷阱：
 *   这两块面板是从表单字段里**就地展开**的，展开时用户还在同一个弹窗里填别的字段。
 *   若做成第二层 Modal（Portal 到 body），会同时踩两个坑：
 *   ① 外层 Modal 的焦点陷阱按 `panel.contains(active)` 判断，面板在 body 上、
 *      不在外层 panel 里 → 每次 Tab 都被硬拉回外层第一个可聚焦元素；
 *   ② 外层 Modal 已经用 useBackStep 压了一条历史，第二层再压一条，用户按
 *      返回键的期望是「收面板」，但栈里两条都可能被消费，行为变得依赖时序。
 *   就地展开没有这两类跨组件耦合，代价只是面板会参与表单的普通滚动。
 *
 * Esc 为什么用捕获阶段 + stopPropagation：
 *   外层 Modal 在 window 上挂的是**冒泡**阶段的 keydown。面板若也挂冒泡，
 *   事件会先到 Modal（注册更早）→ 整个弹窗被关掉，用户只丢了面板却丢了一整张表单。
 *   在 window 的捕获阶段拦下（捕获从最外层往下，必然先于冒泡回到 window），
 *   就能实现「Esc 只关当前这一层」。
 */
export function useDismissable(
  open: boolean,
  onDismiss: () => void,
  wrapRef: RefObject<HTMLElement | null>
): void {
  const cb = useRef(onDismiss)
  cb.current = onDismiss

  useEffect(() => {
    if (!open) return

    const onPointerDown = (e: PointerEvent) => {
      const el = wrapRef.current
      /* 触发按钮本身也在 wrapRef 里，所以点它不会被这里判成「外面」。
         判空要显式写：target 可能是 document / 被移除的节点。 */
      if (el && e.target instanceof Node && !el.contains(e.target)) cb.current()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      cb.current()
    }

    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, wrapRef])
}
