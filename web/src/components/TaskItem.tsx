import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Task, Urgency } from '../types'
import { relativeDueText } from '../lib/date'
import { PRIORITY_COLOR, PRIORITY_LABEL } from '../constants'
import { taskTypeLabel } from '../lib/taskType'
import { parseNotesChecklist } from '../lib/taskChecklist'
import { IconCalendar, IconCheck, IconEdit, IconTrash, IconArrowUp, IconArrowDown } from '../icons'

interface TaskItemProps {
  task: Task
  urgency?: Urgency
  onToggle?: (task: Task) => void
  onEdit?: (task: Task) => void
  onDelete?: (task: Task) => void
  /** 逾期任务的快捷「顺延到明天」；非逾期/已完成不显示 */
  onPostpone?: (task: Task) => void
  /**
   * 「加入系统日历提醒」。只有原生壳里才有这个能力（网页拿不到日历权限），
   * 所以由调用方决定是否传 —— 传了才显示那个日历按钮。
   */
  onAddCalendar?: (task: Task) => void
  /** 该条是否已经写进过系统日历（本地标记，仅用于图标点亮） */
  inCalendar?: boolean
  /** 排序微调：上移 */
  onMoveUp?: () => void
  /** 排序微调：下移 */
  onMoveDown?: () => void
  /** 强制不显示右侧截止文案（如列表内重复） */
  hideDueText?: boolean
  /** 点卡片主体（标题/元信息区）打开详情；不传则卡片主体不可点 */
  onOpen?: (task: Task) => void
  /** 该条正处于"完成→收起→移入已完成区"的过渡中 */
  completing?: boolean
  /** 该条刚从待办完成、新落到"已完成区"，播放入场动画（下坠淡入） */
  justDone?: boolean
}

export default function TaskItem({
  task,
  urgency,
  onToggle,
  onEdit,
  onDelete,
  onPostpone,
  onAddCalendar,
  inCalendar,
  onMoveUp,
  onMoveDown,
  hideDueText,
  onOpen,
  completing,
  justDone
}: TaskItemProps) {
  const done = task.status === 'done'
  const checklist = useMemo(() => parseNotesChecklist(task.notes), [task.notes])
  const urgencyText = !hideDueText && urgency ? relativeDueText(task.dueDate, task.dueTime, urgency) : ''
  const cls = [
    'task-item',
    done ? 'done' : '',
    completing ? 'completing' : '',
    justDone ? 'task-done-enter' : ''
  ]
    .filter(Boolean)
    .join(' ')
  const hasActions = !!(onEdit || onDelete || onPostpone || onMoveUp || onMoveDown || (onAddCalendar && !done))

  /**
   * 完成动画的"高度收起"。
   *
   * 为什么需要它（2026-11-23 修）：原来 `.task-item.completing` 只做
   * `translateY + opacity`，**行高一点没变** —— 条目淡出后仍然占着原来的位置，
   * 要等接口回来、refreshKey 触发整表重拉之后那一行才被摘掉。
   * 于是用户看到的是「划掉 → 变透明 → 留一个空洞 → 下面的行突然整体跳上来」，
   * 跳变发生在动画结束之后的某一帧（取决于网络），看起来就是动画做坏了。
   *
   * 现在的做法：外包一层 `.task-collapse`，在 `completing` 变 true 的同一帧内
   * 量出真实高度并锁成固定 px，下一帧改成 0 —— 高度由 CSS transition 补间，
   * 下面的行**跟着一起平滑上移**，接口什么时候回来都不影响观感。
   *
   * 为什么量高度而不是写死一个值：标题最多两行、右侧按钮会换行，行高在
   * 34~90px 之间浮动；写死值在窄屏上会"收一半就停"或"先跳一下再收"。
   *
   * 为什么用 useLayoutEffect：它和 class 变更在同一帧内完成（浏览器还没绘制），
   * 不会出现"先以自动高度画一帧、再跳到锁定高度"的闪烁。
   */
  const wrapRef = useRef<HTMLDivElement>(null)
  /** 锁定的起始高度（px）；null = 不在收起过程中 */
  const [lockHeight, setLockHeight] = useState<string | null>(null)

  useLayoutEffect(() => {
    if (!completing) {
      /* 失败回滚 / 取消完成：解除锁定，让高度回到 auto。
         此时高度会瞬间弹回（transition 对 auto 无效），但那只会发生在
         "接口失败，条目本来就该回来"的场景 —— 比停在 0 高度再也看不到要正确得多。 */
      setLockHeight(null)
      return
    }
    const el = wrapRef.current
    if (!el) return
    /* .task-collapse 是 flow-root（见 styles.css）：内层 .task-item 的 margin-bottom
       被留在盒内，于是 offsetHeight 就是"这一行真正占的高度"。
       不用 scrollHeight：列表里若有展开态/悬浮层，它会把溢出内容也算进来，
       锁定值偏大 —— 收起的前半段看起来像"没动"。 */
    const px = el.offsetHeight
    if (px <= 0) return
    setLockHeight(`${px}px`)
    /* 下一帧再改成 0：同一帧内从 px 改到 0 不会产生 transition，浏览器会直接到位。
       两帧之间浏览器已经按锁定高度画过一次，所以补间起点是确定的。 */
    const raf = requestAnimationFrame(() => setLockHeight('0px'))
    return () => cancelAnimationFrame(raf)
  }, [completing])

  return (
    <div
      ref={wrapRef}
      className={`task-collapse${completing ? ' is-collapsing' : ''}`}
      style={lockHeight !== null ? { height: lockHeight } : undefined}
    >
      <div className={cls}>
        {onToggle && (
          <button
            className={`task-check${done || completing ? ' done' : ''}`}
            onClick={() => onToggle(task)}
            disabled={completing}
            aria-label={done ? '标记为未完成' : '标记为完成'}
          >
            {done || completing ? <IconCheck size={13} /> : ''}
          </button>
        )}
        <div
          className="task-main"
          {...(onOpen
            ? {
                onClick: () => onOpen(task),
                role: 'button',
                tabIndex: 0,
                onKeyDown: (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onOpen(task)
                  }
                },
                'aria-label': `查看「${task.title}」详情`,
                style: { cursor: 'pointer' }
              }
            : {})}
        >
          <div className="task-title">{task.title}</div>
          <div className="task-meta">
            <span className="prio-dot" style={{ background: PRIORITY_COLOR[task.priority] }} title={`优先级：${PRIORITY_LABEL[task.priority]}`} />
            <span className="task-type">{taskTypeLabel(task.type, '其他')}</span>
            {task.courseName && (
              <span className="course-chip">
                <span className="dot" style={{ background: task.color ?? '#5e6673' }} />
                {task.courseName}
              </span>
            )}
            <span>{task.dueTime ? `${task.dueDate} ${task.dueTime}` : task.dueDate}</span>
            {checklist.totalCount > 0 && (
              <span
                className={`task-subprog${checklist.doneCount === checklist.totalCount ? ' all-done' : ''}`}
                title={`子步骤已完成 ${checklist.doneCount}/${checklist.totalCount}`}
              >
                ☑ {checklist.doneCount}/{checklist.totalCount}
              </span>
            )}
          </div>
        </div>
        {(urgencyText || hasActions) && (
          <div className="task-right">
            {urgencyText && <span className={`task-urgent ${urgency}`}>{urgencyText}</span>}
            {hasActions && (
              <div className="task-actions">
                {onMoveUp && (
                  <button className="icon-btn" onClick={onMoveUp} aria-label="上移任务" title="上移">
                    <IconArrowUp size={15} />
                  </button>
                )}
                {onMoveDown && (
                  <button className="icon-btn" onClick={onMoveDown} aria-label="下移任务" title="下移">
                    <IconArrowDown size={15} />
                  </button>
                )}
                {onPostpone && !done && urgency === 'overdue' && (
                  <button className="mini-btn" onClick={() => onPostpone(task)} title="截止日期改为明天">
                    顺延
                  </button>
                )}
                {onAddCalendar && !done && (
                  <button
                    className={`icon-btn cal-btn${inCalendar ? ' is-in' : ''}`}
                    onClick={() => onAddCalendar(task)}
                    aria-label={inCalendar ? '已加入系统日历，点击可更新' : '加入系统日历提醒'}
                    title={inCalendar ? '已加入系统日历（点击可按最新截止时间更新）' : '加入系统日历提醒'}
                  >
                    <IconCalendar size={16} />
                  </button>
                )}
                {onEdit && (
                  <button className="icon-btn" onClick={() => onEdit(task)} aria-label="编辑">
                    <IconEdit size={16} />
                  </button>
                )}
                {onDelete && (
                  <button className="icon-btn danger" onClick={() => onDelete(task)} aria-label="删除">
                    <IconTrash size={16} />
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
