import { useMemo, useRef, useState } from 'react'
import type { Course } from '../types'
import { weekdayCN } from '../lib/date'
import { buzz } from '../lib/haptics'
import { useDismissable } from '../lib/useDismissable'
import { IconBook, IconCheck, IconChevronRight, IconSearch } from '../icons'

interface CoursePickerProps {
  /** 选中的课程 id 字符串；空串表示不关联课程 */
  value: string
  courses: readonly Course[]
  onChange: (courseId: string) => void
  id?: string
  placeholder?: string
}

/**
 * 自研关联课程选择器（就地展开，与 DatePicker / TimePicker / TaskTypePicker 同风格）。
 *
 * 不用原生 `<select>`：Android WebView 下 `<select>` 会弹出系统列表，
 * 深浅色主题与字体不可控，且无法显示课程色标与周几元信息。
 */
export default function CoursePicker({
  value,
  courses,
  onChange,
  id,
  placeholder = '无（不关联课程）'
}: CoursePickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  useDismissable(open, () => setOpen(false), wrapRef)

  const selected = useMemo(() => courses.find((c) => String(c.id) === value) ?? null, [courses, value])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return courses
    return courses.filter(
      (c) => c.name.toLowerCase().includes(q) || c.teacher.toLowerCase().includes(q) || weekdayCN(c.dayOfWeek).includes(q)
    )
  }, [courses, query])

  function pick(nextVal: string) {
    buzz(8)
    onChange(nextVal)
    setOpen(false)
    setQuery('')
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
          if (!open) setQuery('')
          setOpen((o) => !o)
        }}
      >
        <IconBook size={17} />
        {selected ? (
          <span className="picker-value course-picker-val">
            <span className="course-picker-dot" style={{ background: selected.color || '#5e6673' }} />
            <span className="course-picker-val-name">{selected.name}</span>
          </span>
        ) : (
          <span className="picker-placeholder">{placeholder}</span>
        )}
        <IconChevronRight size={16} className={`picker-arrow${open ? ' open' : ''}`} />
      </button>

      {open && (
        <div className="picker-panel" role="dialog" aria-label="选择关联课程">
          {courses.length > 6 && (
            <div className="course-picker-search">
              <IconSearch size={15} />
              <input
                type="text"
                className="input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setOpen(false)
                  } else if (e.key === 'Enter') {
                    e.preventDefault()
                  }
                }}
                placeholder="搜索课名或教师"
                aria-label="搜索关联课程"
              />
            </div>
          )}

          <div className="course-picker-list" role="listbox" aria-label="关联课程列表">
            {!query.trim() && (
              <button
                type="button"
                role="option"
                aria-selected={value === ''}
                className={`course-picker-opt${value === '' ? ' active' : ''}`}
                onClick={() => pick('')}
              >
                <span className="course-picker-dot none" />
                <span className="course-picker-opt-main">
                  <span className="course-picker-opt-name">无（不关联课程）</span>
                </span>
                {value === '' && <IconCheck size={15} className="course-picker-check" />}
              </button>
            )}

            {filtered.map((c) => {
              const active = String(c.id) === value
              const meta = [weekdayCN(c.dayOfWeek), c.teacher].filter(Boolean).join(' · ')
              return (
                <button
                  key={c.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`course-picker-opt${active ? ' active' : ''}`}
                  onClick={() => pick(String(c.id))}
                >
                  <span className="course-picker-dot" style={{ background: c.color || '#5e6673' }} />
                  <span className="course-picker-opt-main">
                    <span className="course-picker-opt-name">{c.name}</span>
                    {meta && <span className="course-picker-opt-meta">{meta}</span>}
                  </span>
                  {active && <IconCheck size={15} className="course-picker-check" />}
                </button>
              )
            })}

            {courses.length === 0 && (
              <p className="course-picker-empty">当前学期暂无课程，可先在「课表」导入或添加。</p>
            )}
            {courses.length > 0 && filtered.length === 0 && (
              <p className="course-picker-empty">没有匹配的课程</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
