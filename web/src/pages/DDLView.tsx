import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Course, Task, TaskType, Urgency } from '../types'
import { clearDoneTasks, deleteTask, getCourses, getTasks, reorderTasks, toggleTask, updateTask } from '../api'
import { addDays, endOfWeek, toISODate } from '../lib/date'
import { exportTasksIcs } from '../lib/icsExport'
import { sectionOf, sectionTasks, urgencyOfSection, type SectionKey } from '../lib/ddlSections'
import { useSessionState } from '../lib/sessionState'
import { buzz } from '../lib/haptics'
import { BUILTIN_TASK_TYPES, isBuiltinTaskType, taskTypeLabel } from '../lib/taskType'
import {
  addTaskToCalendar, calendarPermissionState, hasNativeCalendarBridge,
  markTaskInCalendar, openCalendarPermissionSettings, readTasksInCalendar
} from '../lib/calendarBridge'
import TaskList from '../components/TaskList'
import { TaskListSkeleton } from '../components/Skeleton'
import TaskDetailModal from '../components/TaskDetailModal'
import ExamMisImport from '../components/ExamMisImport'
import { IconPlus, IconBook } from '../icons'

interface DDLViewProps {
  refreshKey: number
  onMutated: () => void
  onEditTask: (task: Task) => void
  onAddTask: () => void
  onToast?: (msg: string) => void
  /** 需要登录的入口（考务导入）：返回 true 可继续，false 表示已弹出登录层 */
  onRequireLogin?: () => boolean
  /** 登录完成后由 App 发出的一次性信号：自动打开考务导入弹窗 */
  autoOpenImport?: 'exam' | null
  onAutoOpenHandled?: () => void
}

type StatusFilter = 'all' | 'overdue' | 'today' | 'week' | 'done'

const STATUS_TABS: { key: StatusFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'overdue', label: '逾期' },
  { key: 'today', label: '今日' },
  { key: 'week', label: '本周' },
  { key: 'done', label: '已完成' }
]

/* 今日截止排在已逾期前面：先看今天要交什么，再翻历史的逾期账 */
const SECTIONS: { key: SectionKey; label: string }[] = [
  { key: 'today', label: '今日截止' },
  { key: 'overdue', label: '已逾期' },
  { key: 'tomorrow', label: '明天' },
  { key: 'thisWeek', label: '本周稍后' },
  { key: 'later', label: '更晚' }
]

/**
 * 完成动画时长（ms）：运行期从 CSS 变量 `--collapse-dur` 读，而不是 JS 再写一份 460。
 *
 * 为什么：`.task-item.completing` 的 animation 时长由 CSS 决定，用户在系统里开
 * "减少动态效果"时 CSS 侧会把它压到 0 —— 若 JS 仍硬等 460ms，视觉上任务已经消失，
 * 接口却要 460ms 后才发，用户看到"勾了没反应"（审查 A-07）。
 * 读不到变量（CSS 尚未定义 / 被裁剪）时回退 460，保证不依赖 CSS 也能工作。
 */
function collapseDurationMs(): number {
  const fallback = 460
  try {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--collapse-dur').trim()
    if (!raw) return fallback
    const n = Number.parseFloat(raw)
    if (!Number.isFinite(n) || n < 0) return fallback
    // CSS 时长可能写成 0.46s 或 460ms，两种都要认
    return raw.endsWith('ms') ? n : n * 1000
  } catch {
    return fallback
  }
}

export default function DDLView({
  refreshKey,
  onMutated,
  onEditTask,
  onAddTask,
  onToast,
  onRequireLogin,
  autoOpenImport,
  onAutoOpenHandled
}: DDLViewProps) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  /* 评审 C1（2026-10-23）：三个筛选器用 sessionStorage 持久化 —— 切 tab 重挂后还原，
     不再「筛到某门课 → 切走 → 回来回到全部」。 */
  const [statusFilter, setStatusFilter] = useSessionState<StatusFilter>('ddl.status', 'all')
  const [courseFilter, setCourseFilter] = useSessionState<number | 'all'>('ddl.course', 'all')
  const [typeFilter, setTypeFilter] = useSessionState<TaskType | 'all'>('ddl.type', 'all')
  const [misOpen, setMisOpen] = useState(false)
  /** 详情弹窗正在展示的任务 id。任务对象按 id 实时从 tasks 里查：刷新后内容自动跟上，任务被删则弹窗自动关 */
  const [detailId, setDetailId] = useState<number | null>(null)
  /** 原生壳里才有「写系统日历」的能力（网页拿不到日历权限），没有桥就不显示相关入口 */
  const nativeCalendar = hasNativeCalendarBridge()
  /** 网页端批量导出 .ics 的进行态（原生壳走自动写入，不显示这个按钮） */
  const [icsBusy, setIcsBusy] = useState(false)
  /** 已经写进过系统日历的任务 id（本地标记，只用于点亮列表里的日历图标） */
  const [calIds, setCalIds] = useState<number[]>(() => (nativeCalendar ? readTasksInCalendar() : []))

  /** 打开考务导入。游客被 onRequireLogin 拦下，登录完成后由 autoOpenImport 补开 */
  function openExamImport() {
    if (onRequireLogin && !onRequireLogin()) return
    setMisOpen(true)
  }

  /**
   * 纯浏览器没有日历权限，只能把 DDL 导出成 .ics 交给系统日历导入。
   * 只导待办：已完成的任务没必要再占日历。
   */
  async function handleExportIcs() {
    if (icsBusy) return
    setIcsBusy(true)
    try {
      const r = await exportTasksIcs(tasks.filter((t) => t.status === 'pending'))
      onToast?.(
        r.count > 0
          ? `已导出 ${r.count} 条 DDL，用系统日历打开 .ics 即可导入提醒`
          : '没有可导出的待办 DDL'
      )
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '日历导出失败')
    } finally {
      setIcsBusy(false)
    }
  }

  /** 消费 App 的一次性「登录完了，把考务导入打开」信号 */
  useEffect(() => {
    if (autoOpenImport !== 'exam') return
    setMisOpen(true)
    onAutoOpenHandled?.()
  }, [autoOpenImport, onAutoOpenHandled])
  const [error, setError] = useState('')
  /** 首次加载完成前显示骨架屏；之后的刷新（增删改）不再打断列表 */
  const [loaded, setLoaded] = useState(false)
  /** 正在播放"完成动画"的任务 id 集合：划掉 → 收起，延迟后再真正切 done。
   *  用集合而不是单个 id：460ms 内连勾两条时单值会被后一条覆盖，前一条的动画 class
   *  被瞬间摘掉（条目"跳一下再消失"），正是审查 B-H2 里"两个勾选动画互砍"的表象。 */
  const [completingIds, setCompletingIds] = useState<Set<number>>(() => new Set())
  /**
   * 刚从待办切到 done、落在已完成区的任务 id：给它一个下坠入场动画。
   *
   * 2026-11-23 由单个 id 改成集合 —— 与 B-H2 同一个坑的另一个入口：
   * 600ms 内连勾两条时，第二条的 `setJustDoneId(id2)` 会把第一条的入场标记顶掉，
   * 第一条那个 `task-done-enter` class 在动画播到一半时被摘除，条目**瞬间落到终态**
   * （本来该平滑落位，看起来是"闪一下"）。
   */
  const [justDoneIds, setJustDoneIds] = useState<Set<number>>(() => new Set())
  /* 定时器必须按任务 id 分桶：原来是单槽 ref，460ms 内连勾两条时第二次赋值覆盖了
     第一次的 timer id，第一条的 clearTimeout 永远清不到它 —— 后果是两次 toggleTask
     并发提交、卸载清理只清得到最后一条、卸载后仍会 setState（React 警告 / 泄漏）。 */
  const completingTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  const justDoneTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  /* 卸载后到点的 timer 仍会进入回调：只靠 clearTimeout 挡不住"已经触发、正在 await
     网络请求"的那一条，所以再加一个挂载标志，在写 state 前守卫。 */
  const mountedRef = useRef(true)

  // 组件卸载时清掉未触发的定时器，避免 setState 在卸载后执行
  useEffect(() => {
    /* 必须在 body 里置 true：dev 的 StrictMode 会「挂载 → 卸掉 → 再挂载」一遍，
       只在 ref 初始化时写 true 的话，二次挂载后标志仍是 false，勾选会被永远吞掉。 */
    mountedRef.current = true
    /* 进 effect 时先把两个 Map 的引用拿在手上再交给 cleanup：
       cleanup 里直接读 xxxRef.current 会被 exhaustive-deps 判为"清理时 ref 可能已变"，
       而我们本来要清的就是同一个 Map 实例（ref 容器不变，只换内容）。 */
    const completing = completingTimers.current
    const justDone = justDoneTimers.current
    return () => {
      mountedRef.current = false
      completing.forEach((id) => clearTimeout(id))
      completing.clear()
      justDone.forEach((id) => clearTimeout(id))
      justDone.clear()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    /* 用 AbortController 真正取消在途请求：cancelled 只保证「不写状态」，请求仍会在后台跑完、白占带宽 */
    const ac = new AbortController()
    Promise.all([getTasks(undefined, ac.signal), getCourses(ac.signal)])
      .then(([t, c]) => {
        if (!cancelled) {
          setTasks(t)
          setCourses(c)
          setError('')
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : '加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
      ac.abort()
    }
  }, [refreshKey])

  // 课程筛选自愈：选中的课程被删除后（id 失效），回落「全部课程」，避免整页空白
  useEffect(() => {
    if (typeof courseFilter === 'number' && !courses.some((c) => c.id === courseFilter)) {
      setCourseFilter('all')
    }
  }, [courseFilter, courses, setCourseFilter])

  const todayISO = toISODate(new Date())
  const weekEndISO = toISODate(endOfWeek(new Date()))

  /**
   * 类型筛选条的可选项 = 内置三种 ∪ **这批任务里实际出现过的自定义类型**。
   *
   * 为什么不直接用账号的类型池：池子里可能有建了却一条都没用过的类型，
   * 点进去是空列表 —— 筛选条上出现一个永远筛不出东西的按钮，用户会以为功能坏了。
   * 反过来只看任务：某个类型的历史任务还在、但池子里已被删掉，它仍然该能被筛出来。
   * 所以「任务里真正出现过的」才是最诚实的口径，也更省一次 /api/settings 请求。
   */
  const typeChoices = useMemo(() => {
    const seen = new Map<string, number>()
    for (const t of tasks) seen.set(t.type, (seen.get(t.type) ?? 0) + 1)
    const custom = [...seen.keys()].filter((v) => !isBuiltinTaskType(v)).sort()
    /* 兜底：sessionStorage 里记着一个现在已经筛不出任何任务的类型（比如最后一台
       用它的设备已删除），仍把它列出来，否则筛选项失效、列表却停在空态，
       用户看不到是哪个筛选在生效。 */
    if (typeFilter !== 'all' && !seen.has(typeFilter)) custom.push(typeFilter)
    return [
      ...BUILTIN_TASK_TYPES.filter((v) => seen.has(v)).map((v) => ({ value: v as string, label: taskTypeLabel(v) })),
      ...custom.map((v) => ({ value: v, label: taskTypeLabel(v) }))
    ]
  }, [tasks, typeFilter])

  const { groups, done, overdueCount, urgencyById } = useMemo(() => {
    const base = tasks.filter(
      (t) => (courseFilter === 'all' || t.courseId === courseFilter) && (typeFilter === 'all' || t.type === typeFilter)
    )
    return sectionTasks(base, todayISO, weekEndISO)
  }, [tasks, courseFilter, typeFilter, todayISO, weekEndISO])

  // 过滤显示：已完成的筛选项只展示「已完成」列表，待办分组一律收起
  const filteredSections = useMemo(
    () =>
      SECTIONS.filter((s) => {
        if (statusFilter === 'done') return false
        if (statusFilter === 'overdue') return s.key === 'overdue'
        if (statusFilter === 'today') return s.key === 'today'
        if (statusFilter === 'week') return s.key === 'overdue' || s.key === 'today' || s.key === 'tomorrow' || s.key === 'thisWeek'
        return true
      }).filter((s) => groups.get(s.key)!.length > 0),
    [statusFilter, groups]
  )

  const showDone = statusFilter === 'all' || statusFilter === 'done'
  const doneList = useMemo(() => (showDone ? done : []), [showDone, done])
  const openDetail = useCallback((t: Task) => setDetailId(t.id), [])

  const sectionItems = useMemo(() => {
    const map = new Map<SectionKey, { task: Task; urgency: Urgency; completing: boolean }[]>()
    for (const s of filteredSections) {
      map.set(
        s.key,
        groups.get(s.key)!.map((t) => ({
          task: t,
          urgency: urgencyById.get(t.id) ?? 'upcoming',
          completing: completingIds.has(t.id)
        }))
      )
    }
    return map
  }, [filteredSections, groups, urgencyById, completingIds])

  const doneItems = useMemo(
    () => doneList.map((t) => ({ task: t, justDone: justDoneIds.has(t.id) })),
    [doneList, justDoneIds]
  )

  /** 详情弹窗展示的任务与其紧迫度（已完成不给紧迫度） */
  const detailTask = detailId !== null ? (tasks.find((t) => t.id === detailId) ?? null) : null
  const detailUrgency: Urgency | undefined =
    detailTask && detailTask.status !== 'done' ? urgencyOfSection(sectionOf(detailTask.dueDate, todayISO, weekEndISO)) : undefined

  /**
   * 完成/取消完成。
   * - 取消完成（done→pending）：立即切换，不做动画。
   * - 标记完成（pending→done）：先给该条播"划掉 → 向下收起"的完成动画（completingIds），
   *   动画结束后才真正调接口；刷新后该任务落到"已完成区"，再由 justDoneIds 给它一个
   *   从上方轻微下坠的入场动画，视觉上就是"从待办区沉到底部已完成区"。
   */
  async function handleToggle(t: Task) {
    // 动画进行中防重复（只挡同一条）
    if (completingIds.has(t.id)) return
    if (t.status === 'done') {
      try {
        await toggleTask(t.id)
        onMutated()
      } catch (err) {
        onToast?.(err instanceof Error ? err.message : '更新状态失败，请重试')
      }
      return
    }
    // 先播完成动画（时长从 CSS 读，见 collapseDurationMs），随后真正切换
    buzz(10)
    setCompletingIds((prev) => {
      const next = new Set(prev)
      next.add(t.id)
      return next
    })
    const myId = t.id
    // 同一条重复点击时先清旧的，避免同一个 id 留两个 timer
    const stale = completingTimers.current.get(myId)
    if (stale) clearTimeout(stale)
    const timer = setTimeout(async () => {
      completingTimers.current.delete(myId)
      try {
        await toggleTask(myId)
        if (!mountedRef.current) return
        /* 2026-11-23：**先本地乐观翻转状态，再撤 completing 标记**，两件事在同一次
           React 批处理里完成 —— 否则中间会出现"行还在待办区、但 completing 已撤"的
           一帧：高度锁解除、条目从"收起为 0"瞬间弹回原高度（肉眼看到的是一次闪烁），
           等下一次 /api/tasks 回来才真正消失。
           乐观更新与 onMutated 的重新拉取同批提交，接口慢也只是"已完成后按服务端
           数据校正"，不会闪。 */
        setTasks((prev) => prev.map((x) => (x.id === myId ? { ...x, status: 'done' } : x)))
        /* 两条任务并发完成时，回调各自只清自己那一条：
           原来无条件 setCompletingId(null) 会把别人正在播的动画一起砍掉。 */
        setCompletingIds((prev) => {
          if (!prev.has(myId)) return prev
          const next = new Set(prev)
          next.delete(myId)
          return next
        })
        // 成功时在已完成区入场（集合：连勾多条时各自保留，见 justDoneIds 的注释）
        setJustDoneIds((prev) => {
          const next = new Set(prev)
          next.add(myId)
          return next
        })
        onMutated()
        const oldJustDone = justDoneTimers.current.get(myId)
        if (oldJustDone) clearTimeout(oldJustDone)
        justDoneTimers.current.set(
          myId,
          setTimeout(() => {
            justDoneTimers.current.delete(myId)
            if (!mountedRef.current) return
            setJustDoneIds((prev) => {
              if (!prev.has(myId)) return prev
              const next = new Set(prev)
              next.delete(myId)
              return next
            })
          }, 600)
        )
      } catch (err) {
        // 失败回滚：解除完成中标记，保留原待办状态，并给出提示
        if (!mountedRef.current) return
        setCompletingIds((prev) => {
          if (!prev.has(myId)) return prev
          const next = new Set(prev)
          next.delete(myId)
          return next
        })
        onToast?.(err instanceof Error ? err.message : '完成任务失败，请检查网络')
      }
    }, collapseDurationMs())
    completingTimers.current.set(myId, timer)
  }
  async function handleDelete(t: Task) {
    if (!window.confirm(`确定删除「${t.title}」吗？`)) return
    try {
      await deleteTask(t.id)
      onMutated()
      onToast?.(`已删除「${t.title}」`)
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '删除失败')
    }
  }
  async function handleReorder(ids: number[]) {
    try {
      await reorderTasks(ids)
      onMutated()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '更新排序失败')
    }
  }

  /** 逾期任务一键顺延：截止日期改成明天，截止时间保持不变 */
  async function handlePostpone(t: Task) {
    try {
      const tomorrow = toISODate(addDays(new Date(), 1))
      await updateTask(t.id, { dueDate: tomorrow })
      onMutated()
      onToast?.(`「${t.title}」已顺延到明天`)
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '顺延失败')
    }
  }

  /** 一键清空已完成：确认后删除全部 done 任务 */
  async function handleClearDone() {
    if (done.length === 0) return
    if (!window.confirm(`确定清空 ${done.length} 条已完成的任务吗？此操作不可恢复。`)) return
    try {
      const r = await clearDoneTasks()
      onMutated()
      onToast?.(`已清空 ${r.deleted} 条已完成任务`)
    } catch (e) {
      onToast?.(e instanceof Error ? e.message : '清空失败')
    }
  }

  /**
   * 单条 DDL → 系统日历（带提醒）。
   *
   * 只有原生壳里才有这个能力：网页拿不到系统日历权限，浏览器里连按钮都不显示。
   * 没授权时**由 App 自己弹系统授权框**，事件先排队，用户点「允许」后原生侧自动补写；
   * 同一条 DDL 反复点不会重复 —— 原生侧按任务 id 更新那一条事件。
   */
  function handleAddCalendar(t: Task) {
    const r = addTaskToCalendar(t)
    if (r.ok) {
      markTaskInCalendar(t.id)
      setCalIds(readTasksInCalendar())
      onToast?.(r.status === 'updated' ? '已按最新截止时间更新日历提醒' : '已加入系统日历提醒')
      return
    }
    if (r.status === 'pending') {
      onToast?.('已弹出日历授权框：点「允许」后这条 DDL 会自动写进日历')
      return
    }
    if (r.status === 'blocked') {
      const go = window.confirm(
        '日历权限被拒绝，系统不会再弹授权框。\n需要到「设置 → 应用 → 交大小助手 → 权限」里手动打开日历权限。\n\n是否现在前往设置？'
      )
      if (go) openCalendarPermissionSettings()
      return
    }
    onToast?.(`加入日历失败：${r.message}`)
  }

  return (
    <div>
      <div className="ddl-head">
        {/* 计数塞进标题下方（11.5px 灰字），而不是与状态 tab 挤同一行：
            五个状态 tab（全部/逾期/今日/本周/已完成）在 390px 上本来就占满整行，
            再塞一段计数会把「已完成」挤出可视区 —— 那等于把一个筛选入口藏起来。
            纵向叠在标题下面只多 14px，却省掉原来独立的一整行。 */}
        <div className="ddl-head-main">
          <div className="page-title" style={{ margin: '14px 2px 0' }}>DDL</div>
          <div className="ddl-count-sub">
            {tasks.length} 条
            {overdueCount > 0 && <em> · {overdueCount} 条逾期</em>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          {/* 「一键添加考试信息」文案长，在 375px 窄屏上会把标题挤到换行。
              改成纯图标按钮：语义交给 aria-label + title（读屏与长按提示都还在），
              视觉上与主操作「添加任务」形成"次要 → 主要"的清晰层级。 */}
          <button
            type="button"
            className="btn btn-ghost btn-sm btn-icon"
            onClick={openExamImport}
            aria-label="一键添加考试信息"
            title="一键添加考试信息"
          >
            <IconBook size={17} />
          </button>
          <button className="btn btn-primary btn-sm" onClick={onAddTask}>
            <IconPlus size={16} />
            添加任务
          </button>
        </div>
      </div>

      <div className="filter-tabs">
        {STATUS_TABS.map((s) => (
          <button key={s.key} className={`filter-tab${statusFilter === s.key ? ' active' : ''}`} onClick={() => setStatusFilter(s.key)}>
            {s.label}
          </button>
        ))}
      </div>

      {/* 课程筛选：横向滚动 + 两侧渐隐。
          课程多的时候（一学期 12 门以上很常见）原来会换行两三次，
          把类型筛选和列表一起挤到屏幕外。 */}
      <div className="chips chips-fade">
        <button className={`chip${courseFilter === 'all' ? ' active' : ''}`} onClick={() => setCourseFilter('all')}>
          全部课程
        </button>
        {courses.map((c) => (
          <button key={c.id} className={`chip${courseFilter === c.id ? ' active' : ''}`} onClick={() => setCourseFilter(c.id)}>
            <span className="dot" style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: c.color, marginRight: 5 }} />
            {c.name}
          </button>
        ))}
      </div>

      {/* 类型筛选条：**仅当这批 DDL 里真的出现了自定义类型时才显示**。
          只有作业/考试/其他三种时它没有信息量 —— 状态 tab 已经把「逾期/今日/本周」
          筛得很细，再叠一排三选一只会挤掉课程筛选条的位置。
          自定义类型一旦出现，它就有用了：用户建「竞赛」「实验报告」的动机正是
          想把它们分开看，没有筛选的话这些分类只影响列表上那个小标签。 */}
      {typeChoices.some((o) => !isBuiltinTaskType(o.value)) && (
        <div className="chips">
          <button className={`chip${typeFilter === 'all' ? ' active' : ''}`} onClick={() => setTypeFilter('all')}>
            全部类型
          </button>
          {typeChoices.map((o) => (
            <button key={o.value} className={`chip${typeFilter === o.value ? ' active' : ''}`} onClick={() => setTypeFilter(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
      )}

      {nativeCalendar && (
        <p className="ddl-cal-hint">
          {calendarPermissionState() === 'blocked'
            ? '日历权限已被拒绝：点任务右侧的日历图标可前往系统设置开启'
            : '点任务右侧的日历图标：App 会申请日历权限，并在截止前提醒你；已授权时新增的 DDL 会自动写入。'}
        </p>
      )}

      {/* 浏览器拿不到系统日历权限，导出 .ics 是唯一能真正落到系统日历的路径。
          CITEL 作业自动导入的 DDL 也在这里一起导出，不需要按来源分别处理。 */}
      {!nativeCalendar && (
        <div className="ddl-cal-hint ddl-cal-export">
          <span>网页端无法直接写入系统日历。导出后用系统日历打开，即可按平台截止时间提醒。</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={icsBusy} onClick={() => void handleExportIcs()}>
            {icsBusy ? '导出中…' : '导出 DDL 日历'}
          </button>
        </div>
      )}

      {error && <div className="card">加载失败：{error}</div>}
      {!error && !loaded && <TaskListSkeleton rows={4} />}
      {!error && loaded && tasks.length === 0 && <div className="card" style={{ color: 'var(--text-2)' }}>还没有任务，点右上角「添加任务」记下第一条截止时间</div>}
      {!error && loaded && tasks.length > 0 && filteredSections.length === 0 && doneList.length === 0 && (
        <div className="card" style={{ color: 'var(--text-2)' }}>没有符合筛选条件的任务</div>
      )}

      {!error &&
        filteredSections.map((s) => (
          <div key={s.key} style={{ marginBottom: 16 }}>
            <div className="section-head" style={{ margin: '8px 2px 10px' }}>
              <h2 style={{ fontSize: 15 }}>{s.label}</h2>
              <span style={{ color: 'var(--text-3)', fontSize: 12.5 }}>{groups.get(s.key)!.length} 项</span>
            </div>
            <TaskList
              items={sectionItems.get(s.key) ?? []}
              onReorder={handleReorder}
              onToggle={handleToggle}
              onEdit={onEditTask}
              onDelete={handleDelete}
              onPostpone={handlePostpone}
              onAddCalendar={nativeCalendar ? handleAddCalendar : undefined}
              inCalendarIds={calIds}
              onOpen={openDetail}
            />
          </div>
        ))}

      {!error && showDone && doneList.length > 0 && (
        <div key="done" style={{ marginBottom: 16 }}>
          <div className="section-head" style={{ margin: '8px 2px 10px' }}>
            <h2 style={{ fontSize: 15 }}>已完成</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ color: 'var(--text-3)', fontSize: 12.5 }}>{doneList.length} 项</span>
              <button className="mini-btn" onClick={handleClearDone} title="删除全部已完成任务">
                清空
              </button>
            </div>
          </div>
          <TaskList
            items={doneItems}
            onReorder={handleReorder}
            onToggle={handleToggle}
            onEdit={onEditTask}
            onDelete={handleDelete}
            onOpen={openDetail}
          />
        </div>
      )}

      {misOpen && (
        <ExamMisImport
          onClose={() => setMisOpen(false)}
          onImported={(r) => {
            setMisOpen(false)
            onMutated()
            onToast?.(`已导入 ${r.imported} 场考试，自动生成 DDL ${r.taskCreated} 条（复用 ${r.taskReused} 条）`)
          }}
        />
      )}

      {/*
        点卡片主体弹出的任务详情。完成/编辑时先关弹窗：完成动画要播在列表里，
        编辑则会叠开 TaskForm，两层弹窗叠着既挡视线又抢焦点。
        删除/顺延/加日历不先关：删除等确认成功后任务消失、弹窗自动关；
        顺延后任务还在（挪去明天分组），弹窗里的截止时间会实时更新。 */}
      {detailId !== null && (
        <TaskDetailModal
          task={detailTask}
          urgency={detailUrgency}
          onClose={() => setDetailId(null)}
          onToggle={(t) => {
            setDetailId(null)
            handleToggle(t)
          }}
          onEdit={(t) => {
            setDetailId(null)
            onEditTask(t)
          }}
          onDelete={handleDelete}
          onPostpone={handlePostpone}
          onAddCalendar={nativeCalendar ? handleAddCalendar : undefined}
          inCalendar={detailTask ? calIds.includes(detailTask.id) : false}
          onTaskUpdated={(updated) => {
            setTasks((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
          }}
          onToast={onToast}
        />
      )}
    </div>
  )
}
