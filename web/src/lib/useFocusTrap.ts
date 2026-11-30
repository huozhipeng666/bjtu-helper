/**
 * 焦点陷阱 + 焦点还原。
 *
 * 这份实现是从 `components/Modal.tsx` 里那套已经在线上跑过的内联 useEffect 原样提炼出来的
 * （行为一条没改），目的是让 OnboardingGuide 这类「也是浮层、但没有自己写焦点管理」的组件
 * 复用同一份逻辑 —— 两处各写一份，早晚会各自漂移（改了一边忘了另一边）。
 *
 * 四条行为（改这个文件前请逐条对照）：
 *  ① 激活时记下 `document.activeElement`，下一帧把焦点移进容器：优先第一个可聚焦元素，
 *    没有就聚焦容器本身（容器需要 tabIndex={-1}）；
 *  ② `Tab` / `Shift+Tab` 在容器内循环；焦点跑到容器外（或压根不在里面）时拉回第一个；
 *  ③ `Escape` 调用 `onEscape`（浮层的「关闭 / 跳过」）；
 *  ④ 失活或卸载时把焦点还给原来的元素（判 `isConnected`，元素可能已经被移除）。
 *
 * ⚠️ 第 ④ 条的时机很关键：它发生在 `active` 变 false 的那一次提交的 cleanup 里，
 *    也就是**遮罩还挂在 DOM 上的退场动画期间，焦点就已经还回去了**。这既符合"用户已经
 *    点了关闭"的预期，也让 Modal 能在退场期间安全地给遮罩加 `aria-hidden`（含焦点元素的
 *    祖先加 aria-hidden 会触发浏览器的可访问性告警）。
 */
import { useEffect, useRef, type RefObject } from 'react'

/** 可聚焦元素的选择器（打开时定位焦点、以及 Tab 循环都用它） */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function useFocusTrap(active: boolean, ref: RefObject<HTMLElement>, onEscape?: () => void): void {
  /** 打开前的焦点元素：关闭后要还回去，否则焦点会掉到 body（键盘用户瞬间"迷路"） */
  const restoreRef = useRef<HTMLElement | null>(null)

  /**
   * onEscape 的 ref 镜像。
   *
   * ⚠️ 为什么必须这么写：调用方普遍传内联箭头函数（如 App.tsx 的
   *    `onClose={() => setLoginPrompt(null)}`、引导页的 `onEscape={onDone}`），
   *    父组件每 setState 一次（弹一条 toast、未读数刷新、settings 更新…）都会给出
   *    新的函数身份。如果把 onEscape 放进下面那个 effect 的依赖，effect 就会重跑 ——
   *    重跑意味着把焦点**重新抢到第一个可聚焦元素**：用户在登录弹层里正常输入密码，
   *    App 那边一来一条 toast，密码框就失焦，输入直接丢给 body；同时 restoreRef 被
   *    覆盖成"弹层里的元素"，关闭时也还不到原处。用 ref 后 effect 只依赖 [active]。
   */
  const escapeRef = useRef(onEscape)
  useEffect(() => {
    escapeRef.current = onEscape
  }, [onEscape])

  useEffect(() => {
    if (!active) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null

    /**
     * 容器内的可聚焦元素。
     * 每次调用都重新读 `ref.current` 而不是在 effect 开头捕一份：Modal 是 Portal + 条件挂载，
     * 容器可能比 effect 晚一帧才进 DOM（初次打开时 mounted 刚变 true）。捕一份的话
     * 第二次打开时拿到的是 null，Tab 陷阱会静默失效。
     */
    const focusables = (): HTMLElement[] => {
      const root = ref.current
      if (!root) return []
      return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null)
    }

    /* 延后一帧：Portal 的内容此刻可能还没挂上（mounted 刚变 true） */
    const raf = requestAnimationFrame(() => {
      const root = ref.current
      const list = focusables()
      const target = list[0] ?? root
      target?.focus()
    })

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        escapeRef.current?.()
        return
      }
      if (e.key !== 'Tab') return
      const root = ref.current
      const list = focusables()
      if (list.length === 0) {
        /* 没有任何可聚焦元素：把焦点摁在容器上，别让它跑回背后的页面 */
        e.preventDefault()
        root?.focus()
        return
      }
      const first = list[0]
      const last = list[list.length - 1]
      const current = document.activeElement
      /* 焦点跑到容器外（或压根不在里面）时，也要拉回来 —— 否则陷阱形同虚设 */
      if (!root?.contains(current)) {
        e.preventDefault()
        first.focus()
        return
      }
      if (e.shiftKey && current === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && current === last) {
        e.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      /* 关闭后还原焦点（元素可能已被移除，所以要判 isConnected） */
      const prev = restoreRef.current
      if (prev && prev.isConnected) prev.focus()
    }
  }, [active, ref])
}
