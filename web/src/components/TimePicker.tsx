import { useMemo, useRef, useState } from 'react'
import { formatTimeValue, minuteOptions, parseTimeValue, QUICK_TIMES } from '../lib/pickerData'
import { buzz } from '../lib/haptics'
import { useDismissable } from '../lib/useDismissable'
import { IconChevronRight, IconClock } from '../icons'

interface TimePickerProps {
  /** 已选时间 `HH:mm`；空串表示「不设具体时间」 */
  value: string
  onChange: (hhmm: string) => void
  id?: string
  /** 空值时的占位文案 */
  placeholder?: string
}

/**
 * 自研时间选择器（就地展开，不用系统 time 控件）。
 *
 * ## 为什么是「小时 24 格 + 分钟 12 格」而不是上下滚轮
 * 滚轮（iOS 的 UIPickerView 那种）要"滚动 + 对齐 + 点确定"，在长表单里非常笨重，
 * 而且 Android WebView 里自己实现滚轮的吸附非常容易和系统滚动打架。
 * 网格则是「一眼看全 + 一次点中」：小时 6 列 × 4 行、分钟 4 列，都在拇指可达范围内，
 * 点第二个格子选择就完成了 —— 比滚轮少两次交互，也不会滚过头。
 *
 * ## 为什么分钟只给 5 分钟档 + 59
 * 60 个分钟格在 375px 宽屏上每格只有 ~20px，必然点错；而「几点几分」的真实精度
 * 需求到 5 分钟就够了。59 单独补是必须的：新建 DDL 的默认截止时间是 `23:59`，
 * 它不在 5 的倍数上 —— 不补进去，面板一打开没有任何分钟格是选中态，
 * 用户会以为当前值丢了。库里历史数据若是 17:37 这种任意分钟，
 * minuteOptions(current) 也会把它补进候选，保证"当前值一定看得见"。
 *
 * ## 空值语义
 * `dueTime` 在服务端允许空串（= 只按日期算截止，通知按当天结束算）。
 * 所以这里必须给一个显式的「不设时间」入口 —— 原生 time 输入想清空只能全选框删除，
 * 手机上几乎没人做得到，等于是"一旦设过时间就再也去不掉"。
 */
export default function TimePicker({ value, onChange, id, placeholder = '不设时间' }: TimePickerProps) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  useDismissable(open, () => setOpen(false), wrapRef)

  const parts = parseTimeValue(value)
  /* 打开面板时的"草稿"：小时/分钟分开记，用户可能只改分钟，
     如果每点一次就直接 onChange 提交，中途会出现 (新小时, 旧分钟) 的中间态落到表单里。 */
  const [draftH, setDraftH] = useState(() => parts?.h ?? 23)
  const [draftM, setDraftM] = useState(() => parts?.m ?? 59)

  const minutes = useMemo(() => minuteOptions(parts?.m), [parts?.m])

  function commit(h: number, m: number) {
    buzz(8)
    onChange(formatTimeValue(h, m))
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
          if (!open) {
            const p = parseTimeValue(value)
            setDraftH(p?.h ?? 23)
            setDraftM(p?.m ?? 59)
          }
          setOpen((o) => !o)
        }}
      >
        <IconClock size={17} />
        <span className={value ? 'picker-value' : 'picker-placeholder'}>{value || placeholder}</span>
        <IconChevronRight size={16} className={`picker-arrow${open ? ' open' : ''}`} />
      </button>

      {open && (
        <div className="picker-panel" role="dialog" aria-label="选择时间">
          <div className="picker-quick">
            {QUICK_TIMES.map((q) => (
              <button
                key={q.value}
                type="button"
                className={`picker-quick-btn${q.value === value ? ' active' : ''}`}
                onClick={() => {
                  const p = parseTimeValue(q.value)
                  if (p) commit(p.h, p.m)
                }}
              >
                {q.label}
              </button>
            ))}
            <button
              type="button"
              className={`picker-quick-btn${value ? '' : ' active'}`}
              onClick={() => {
                buzz(8)
                onChange('')
                setOpen(false)
              }}
            >
              不设时间
            </button>
          </div>

          <div className="picker-time-value" aria-live="polite">
            <span>{formatTimeValue(draftH, draftM)}</span>
            <em>点小时与分钟各选一次</em>
          </div>

          <p className="picker-sub">小时</p>
          <div className="picker-hour-grid" role="group" aria-label="小时">
            {Array.from({ length: 24 }, (_, h) => (
              <button
                key={h}
                type="button"
                className={`picker-hm${h === draftH ? ' selected' : ''}`}
                aria-pressed={h === draftH}
                onClick={() => setDraftH(h)}
              >
                {String(h).padStart(2, '0')}
              </button>
            ))}
          </div>

          <p className="picker-sub">分钟</p>
          <div className="picker-min-grid" role="group" aria-label="分钟">
            {minutes.map((m) => (
              <button
                key={m}
                type="button"
                className={`picker-hm${m === draftM ? ' selected' : ''}`}
                aria-pressed={m === draftM}
                onClick={() => setDraftM(m)}
              >
                {String(m).padStart(2, '0')}
              </button>
            ))}
          </div>

          <div className="picker-foot">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
              取消
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => commit(draftH, draftM)}>
              确定 {formatTimeValue(draftH, draftM)}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
