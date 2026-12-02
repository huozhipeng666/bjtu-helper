/**
 * 首页（2026-12-02 重构）—— 只回答一个问题：我现在该干什么。
 *
 * 三段式，每段只回答一个问题、数据来源各不相同：
 * ┌ 此刻      我现在应该在哪 / 还有多久        week.days 的课程时间
 * ├ 接下来    之后几天有什么事                 课程 + overview + exams 合并（见 lib/agenda.ts）
 * └ 本周      这周整体进度如何                 overview.counts
 *
 * 旧版首页在 544 行里排了九个区块（大数字 / 下一节课 / DDL 横幅 / 72 小时预演 /
 * 考试冲刺 / 空课表引导 / 三张统计卡 / 今日课程 / 本周时间线 / 本周小结），
 * 同一件事被讲了三遍：今天的课在「下一节」「今日课程」「本周时间线」各出现一次，
 * DDL 在「横幅」「预演」「时间线」各出现一次。首屏只放得下前两块，看完一周要滑三屏。
 *
 * 这次不是"把旧区块排得更紧"，而是**删掉重复的表达**：
 *   · 「这周还剩 N 件」大数字 → 并入本周概览的「待办」
 *   · 72 小时集中截止预演   → 议程已覆盖未来 72 小时
 *   · 考试冲刺卡           → 考试进议程（还带考场与座位号）
 *   · 今日课程列表         → 此刻卡 + 议程已覆盖
 *   · 本周时间线（7 天）   → 看整周去课表页，那里才是对的容器
 *   · 本周小结             → 回顾性信息，不指导行动
 *
 * 取数仍然是**一个** GET /api/home（week + overview + exams 一次拿全），
 * 不新增接口、不改数据库 —— 后端早就把三份数据备好了。
 */
import { useEffect, useMemo, useState } from 'react'
import type { Course, Exam, Overview, Settings, Task, WeekData } from '../types'
import { getHome } from '../api'
import { weekdayCN } from '../lib/date'
import { buildAgenda } from '../lib/agenda'
import NowCard from '../components/home/NowCard'
import AgendaList from '../components/home/AgendaList'
import WeekGlance from '../components/home/WeekGlance'
import { HomeSkeleton } from '../components/Skeleton'

interface HomeViewProps {
  settings: Settings | null
  refreshKey: number
  onMutated: () => void
  onEditTask: (task: Task) => void
  onEditCourse: (course: Course) => void
  onGotoSchedule: () => void
  onGotoDDL: () => void
  /** 空课表时的一键导入（智慧课程平台），由 App 打开课表导入弹窗 */
  onImportCourses: () => void
  /** 空 DDL 时直接新建一条（游客由 App 引导登录） */
  onNewTask?: () => void
  /** 全局 toast（保留给后续交互失败提示；当前只有日程跳转，不产生写操作） */
  onToast?: (msg: string) => void
}

function greeting(): string {
  const h = new Date().getHours()
  if (h >= 5 && h < 11) return '早上好'
  if (h >= 11 && h < 13) return '中午好'
  if (h >= 13 && h < 18) return '下午好'
  if (h >= 18 && h < 23) return '晚上好'
  return '夜深了'
}

export default function HomeView({
  refreshKey,
  onEditTask,
  onEditCourse,
  onGotoSchedule,
  onGotoDDL,
  onImportCourses,
  onNewTask
}: HomeViewProps) {
  const [week, setWeek] = useState<WeekData | null>(null)
  const [overview, setOverview] = useState<Overview | null>(null)
  const [exams, setExams] = useState<Exam[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    /* 用 AbortController 真正取消在途请求：cancelled 只保证「不写状态」，
       请求仍会在后台跑完、白占带宽。 */
    const ac = new AbortController()
    /* 一个请求拿全「本周 + 概览 + 考试」：三个并发请求会多两个往返、
       服务端多两次鉴权，而且 week 与 overview 各自带一份任务数据（重复传输）。 */
    getHome(undefined, ac.signal)
      .then(({ week: w, overview: o, exams: ex }) => {
        if (!cancelled) {
          setWeek(w)
          setOverview(o)
          setExams(ex)
          setError('')
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : '加载失败')
      })
    return () => {
      cancelled = true
      ac.abort()
    }
  }, [refreshKey])

  /* 30 秒 tick：驱动「此刻」卡的剩余分钟、进度条与议程里「今天/明天」的分界。
     不用逐帧动画 —— 分钟级信息，一秒一次是白烧电。 */
  const [currentMs, setCurrentMs] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setCurrentMs(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const now = useMemo(() => new Date(currentMs), [currentMs])

  /** 本周一节课都没有 ⇒ 课表是空的。不能用"今天没课"判断：周日/放假周当天没课很正常。 */
  const hasAnyCourse = useMemo(
    () => !!week && week.days.some((d) => d.courses.length > 0 || (d.inactiveCourses?.length ?? 0) > 0),
    [week]
  )

  const weekPending = useMemo(
    () => (week ? week.days.reduce((acc, d) => acc + d.tasks.filter((t) => t.status !== 'done').length, 0) : 0),
    [week]
  )

  const agenda = useMemo(
    () => (week && overview ? buildAgenda({ week, overview, exams, now }) : []),
    [week, overview, exams, now]
  )

  /** 标题行：教学周 + 今天几号。用 week.days 里 isToday 那一天，
      不用 week.date —— 它只是本次请求的锚点日期（审查 B-M7）。 */
  const weekLabel = useMemo(() => {
    if (!week) return ''
    if (week.weekState === 'holiday') return '放假周'
    if (week.weekState === 'before') return '开学前 · 按第 1 周预览'
    if (week.weekState === 'after') return `本学期已结课（共 ${week.semester.totalWeeks} 周）`
    return `第 ${week.weekNumber} 教学周`
  }, [week])

  const today = week?.days.find((d) => d.isToday) ?? null
  const todayLabel = today
    ? `${weekdayCN(today.weekday)} ${Number(today.date.slice(5, 7))}月${Number(today.date.slice(8, 10))}日`
    : (() => {
        const d = new Date(currentMs)
        return `${weekdayCN(d.getDay() === 0 ? 7 : d.getDay())} ${d.getMonth() + 1}月${d.getDate()}日`
      })()

  if (error) return <div className="card">加载失败：{error}</div>
  if (!week || !overview) return <HomeSkeleton />

  return (
    <div className="home-page">
      {/* 问候语 + 教学周 + 日期压成一行：旧版这里是三段（问候 / 32px 大数字 / 周次副标题），
          占掉首屏 110px，而信息量只有"现在几点、第几周"。 */}
      <header className="home-head">
        <span className="home-greet">{greeting()}</span>
        <span className="home-sep" aria-hidden="true">·</span>
        <span className="home-week">{weekLabel}</span>
        <span className="home-sep" aria-hidden="true">·</span>
        <span className="home-date">{todayLabel}</span>
      </header>

      <NowCard
        week={week}
        now={now}
        hasAnyCourse={hasAnyCourse}
        onOpenCourse={onEditCourse}
        onGotoSchedule={onGotoSchedule}
        onImportCourses={onImportCourses}
      />

      {/* 议程始终渲染：没有内容时它给出「这周还没有安排 + 加一条 DDL」，
          比留一大片空白更像一个完整的页面（此刻卡已经负责"导入课表"那一步）。 */}
      <AgendaList
        items={agenda}
        now={now}
        onEditTask={onEditTask}
        onEditCourse={onEditCourse}
        onGotoDDL={onGotoDDL}
        onNewTask={onNewTask}
      />

      <WeekGlance counts={overview.counts} weekPending={weekPending} />
    </div>
  )
}
