import { useMemo, useRef, useState } from 'react'
import { fmtDateCN, parseISODate, toISODate } from '../lib/date'
import { monthGrid, quickDates, WEEKDAY_HEAD } from '../lib/pickerData'
import { buzz } from '../lib/haptics'
import { useDismissable } from '../lib/useDismissable'
import { IconCalendar, IconChevronLeft, IconChevronRight } from '../icons'

interface DatePickerProps {
  /** 已选日期 YYYY-MM-DD */
  value: string
  onChange: (iso: string) => void
  /** 关联 `<label htmlFor>`（触发按钮的 id） */
  id?: string
  /** 未选值时的占位文案 */
  placeholder?: string
}

/**
 * 自研日期选择器（就地展开，不用系统 date 控件）。
 *
 * ## 为什么不能继续用 `<input type="date">`
 * 本 App 的主战场是自家 Android WebView（`android-shell/`）。那里点原生
 * date 输入会弹**系统**日历/滚轮：配色跟深色主题对不上、交互是"滚轮 + 确定"，
 * 部分机型还会把整个页面顶起再落回。用户明确要求换成 App 自己的选择方式。
 *
 * ## 为什么是「就地展开」而不是再叠一层 Modal
 * ① 外层 TaskForm 已经是一个 Modal（Portal + 焦点陷阱 + useBackStep 压了历史）。
 *    再开一层 Portal，焦点陷阱的 `panel.contains(active)` 会把焦点硬拉回外层，
 *    返回键也会变成"两条历史谁先被消费"的时序问题。
 * ② 就地展开时用户仍能看见「标题」「类型」这些已填字段，填到一半改了日期也不会失去上下文。
 * 代价只是面板参与表单滚动 —— 可以接受。
 *
 * ## 交互口径
 * - 周一开头，固定 6 行：切月时面板高度不变，手指不会因为布局跳动点错。
 * - 上/下月的补位格只做视觉占位，不可点（要选下月就按 ›，避免误触）。
 * - 顶部快捷项（今天/明天/后天/本周日/下周一）覆盖 DDL 绝大多数截止场景，
 *   大部分用户根本不用翻日历。
 */
export default function DatePicker({ value, onChange, id, placeholder = '选择日期' }: DatePickerProps) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  useDismissable(open, () => setOpen(false), wrapRef)

  const todayISO = toISODate(new Date())
  /* 面板展示的月份：打开时对齐当前值（没有值就对齐今天）。
     用 state 而不是从 value 推导 —— 用户翻到 12 月看看再关掉，
     这个"正在看哪个月"必须独立于"选了哪天"。 */
  const [view, setView] = useState(() => {
    const d = parseISODate(value || todayISO)
    return { y: d.getFullYear(), m: d.getMonth() + 1 }
  })

  const cells = useMemo(() => monthGrid(view.y, view.m), [view.y, view.m])
  const quicks = useMemo(() => quickDates(todayISO), [todayISO])

  function shiftMonth(delta: number) {
    setView((v) => {
      const m = v.m + delta
      if (m < 1) return { y: v.y - 1, m: 12 }
      if (m > 12) return { y: v.y + 1, m: 1 }
      return { y: v.y, m }
    })
  }

  function pick(iso: string) {
    buzz(8)
    onChange(iso)
    setOpen(false)
  }

  return (
    <div className="picker" ref={wrapRef}>
      <button
        type="button"
        id={id}
        className={`picker-trigger${open ? ' open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          /* 每次打开都把视图对齐到当前值：上次翻到别处、这次再开却盯着旧月份会很困惑 */
          if (!open) {
            const d = parseISODate(value || todayISO)
            setView({ y: d.getFullYear(), m: d.getMonth() + 1 })
          }
          setOpen((o) => !o)
        }}
      >
        <IconCalendar size={17} />
        <span className={value ? 'picker-value' : 'picker-placeholder'}>{value ? fmtDateCN(value) : placeholder}</span>
        <IconChevronRight size={16} className={`picker-arrow${open ? ' open' : ''}`} />
      </button>

      {open && (
        <div className="picker-panel" role="dialog" aria-label="选择日期">
          <div className="picker-quick">
            {quicks.map((q) => (
              <button
                key={q.iso}
                type="button"
                className={`picker-quick-btn${q.iso === value ? ' active' : ''}`}
                onClick={() => pick(q.iso)}
              >
                {q.label}
                <em>{q.hint}</em>
              </button>
            ))}
          </div>

          <div className="picker-head">
            <button type="button" className="icon-btn" aria-label="上一月" onClick={() => shiftMonth(-1)}>
              <IconChevronLeft size={18} />
            </button>
            <b>
              {view.y}年{view.m}月
            </b>
            <button type="button" className="icon-btn" aria-label="下一月" onClick={() => shiftMonth(1)}>
              <IconChevronRight size={18} />
            </button>
          </div>

          <div className="picker-week" aria-hidden="true">
            {WEEKDAY_HEAD.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          <div className="picker-grid" role="grid">
            {cells.map((c) => {
              const selected = c.iso === value
              const isToday = c.iso === todayISO
              return (
                <button
                  key={c.iso}
                  type="button"
                  role="gridcell"
                  /* aria-selected 让读屏能播报"已选"；视觉上的选中态在 .selected */
                  aria-selected={selected}
                  disabled={!c.inMonth}
                  className={[
                    'picker-day',
                    c.inMonth ? '' : 'out',
                    selected ? 'selected' : '',
                    isToday && !selected ? 'today' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => pick(c.iso)}
                >
                  {c.day}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
