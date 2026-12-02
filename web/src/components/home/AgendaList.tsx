/**
 * 首页「接下来」列表 —— 课程 / 作业 / 考试混排在同一条时间线上。
 *
 * 为什么要有类型筛选：三类事件的时间尺度不同（课在白天、DDL 常在 23:59、考试是整块），
 * 混在一起时用户常常只想看"还有哪些作业没交"。筛选状态用 useSessionState 存进
 * sessionStorage（与 DDL 页的 ddl.type 同一套机制）—— 切去课表再回来不会丢。
 *
 * 展示上限 5 条：首屏要给「此刻」卡留位置。超出的收进「展开全部」，
 * 不做分页 —— 这一屏是"扫一眼"的地方，不是任务管理器（那是 DDL 页）。
 */
import { useMemo, useState } from 'react'
import type { Course, Task } from '../../types'
import { agendaWhenLabel, type AgendaItem, type AgendaKind } from '../../lib/agenda'
import { useSessionState } from '../../lib/sessionState'
import { IconChevronRight, IconGraduation, IconList, IconPlus } from '../../icons'

/** 筛选值：all = 不筛 */
type KindFilter = 'all' | AgendaKind

const FILTERS: { key: KindFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'course', label: '课' },
  { key: 'task', label: '作业' },
  { key: 'exam', label: '考试' }
]

interface AgendaListProps {
  items: AgendaItem[]
  now: Date
  onEditTask: (task: Task) => void
  onEditCourse: (course: Course) => void
  /** 考试管理入口在 DDL 页（一键添加考试信息也在那里） */
  onGotoDDL: () => void
  /**
   * 空态里的"加一条 DDL"。
   *
   * ⚠️ 空态刻意**不放**「导入课表」：没有课表时，此刻卡（NowCard 的状态 5）
   * 已经给过一次导入入口了，两张卡各放一个一模一样的按钮是纯噪音。
   * 这里只补一个此刻卡没有的动作 —— 记一条 DDL。
   */
  onNewTask?: () => void
}

export default function AgendaList({
  items,
  now,
  onEditTask,
  onEditCourse,
  onGotoDDL,
  onNewTask
}: AgendaListProps) {
  const [kind, setKind] = useSessionState<KindFilter>('home.agendaKind', 'all')
  const [expanded, setExpanded] = useState(false)

  const filtered = useMemo(
    () => (kind === 'all' ? items : items.filter((i) => i.kind === kind)),
    [items, kind]
  )
  const VISIBLE = 5
  const shown = expanded ? filtered : filtered.slice(0, VISIBLE)
  const hidden = filtered.length - shown.length

  function open(item: AgendaItem) {
    if (item.kind === 'course') onEditCourse(item.ref as Course)
    else if (item.kind === 'task') onEditTask(item.ref as Task)
    else onGotoDDL()
  }

  return (
    <section className="home-section">
      <div className="agenda-head">
        <div className="home-eyebrow">接下来</div>
        <div className="agenda-filters" role="tablist" aria-label="按类型筛选议程">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={kind === f.key}
              className={`agenda-chip${kind === f.key ? ' active' : ''}`}
              onClick={() => {
                setKind(f.key)
                /* 换筛选回到 5 条视图：否则「作业」只有 2 条时还挂着"收起"，
                   用户会以为列表加载不全。 */
                setExpanded(false)
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="card agenda-empty">
          <div className="agenda-empty-title">这周还没有安排</div>
          <p className="now-hint">导入课表或记下第一条 DDL，这里就会按时间排好。</p>
          {onNewTask && (
            <div className="now-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={onNewTask}>
                <IconPlus size={15} />
                加一条 DDL
              </button>
            </div>
          )}
        </div>
      ) : filtered.length === 0 ? (
        <div className="card agenda-empty">
          <div className="agenda-empty-title">没有符合条件的安排</div>
          <p className="now-hint">试试切回「全部」。</p>
        </div>
      ) : (
        <div className="card agenda-list">
          {shown.map((item) => {
            const ongoing =
              item.kind === 'course' && item.endAt != null && item.at.getTime() <= now.getTime() && item.endAt.getTime() > now.getTime()
            const examToday = item.kind === 'exam' && item.at.toDateString() === now.toDateString()
            return (
              <button
                key={item.key}
                type="button"
                className={`agenda-row${item.overdueDays ? ' overdue' : ''}`}
                onClick={() => open(item)}
              >
                <span className="agenda-when">{agendaWhenLabel(item, now)}</span>
                <span className="agenda-mark" aria-hidden="true">
                  {item.kind === 'course' ? (
                    <span className="agenda-bar" style={{ background: item.tone || 'var(--accent)' }} />
                  ) : item.kind === 'exam' ? (
                    <IconGraduation size={16} />
                  ) : (
                    <IconList size={16} />
                  )}
                </span>
                <span className="agenda-main">
                  <span className="agenda-title">
                    {item.title}
                    {ongoing && <span className="agenda-tag">正在上</span>}
                    {examToday && <span className="agenda-tag exam">今天</span>}
                  </span>
                  {item.subtitle && <span className="agenda-sub">{item.subtitle}</span>}
                </span>
                <IconChevronRight size={16} className="agenda-go" />
              </button>
            )
          })}

          {hidden > 0 && (
            <button type="button" className="agenda-more" onClick={() => setExpanded(true)}>
              展开全部 {filtered.length} 条
            </button>
          )}
          {expanded && filtered.length > VISIBLE && (
            <button type="button" className="agenda-more" onClick={() => setExpanded(false)}>
              收起
            </button>
          )}
        </div>
      )}
    </section>
  )
}
