/**
 * 首页议程：把「课程 / 任务 / 考试」收敛成一条时间线（纯函数，无 React 依赖）。
 *
 * 为什么单独成模块：这三类事件来自三个不同的接口字段，合并时踩的坑各不相同 ——
 *   · 课程有「节次」没有绝对时间，要按当天日期 + startTime/endTime 合成 Date；
 *   · 任务的 dueTime 可能为空（只有日期），缺省要落到 23:59；
 *   · 考试会被"一键转 DDL"复制成一条 Task，不去重就会出现两次。
 * 把这些规则写进组件，等 HomeView 再长到 500 行就没人敢动了。所以：
 * **排序、去重、范围裁剪全部在这里做完，组件只负责渲染。**
 *
 * 与后端的关系：不需要任何新接口。`GET /api/home` 一次就返回
 * `{ week, overview, exams }`，三份数据已经在手（见 server/src/lib.ts）。
 */
import type { Course, Exam, Overview, Task, WeekData } from '../types'
import { daysBetween, parseISODate, toISODate, weekdayCN } from './date'
import { buildExamTimeline } from './examWindow'

export type AgendaKind = 'course' | 'task' | 'exam'

export interface AgendaItem {
  /** 稳定的列表 key：course:12:2026-12-02 / task:34 / exam:56 */
  key: string
  kind: AgendaKind
  /** 排序基准：课程取上课时刻，任务取截止时刻，考试取开考时刻 */
  at: Date
  /** 结束时刻：课程下课 / 考试结束；任务没有 */
  endAt?: Date
  title: string
  /** 地点 / 课程名 / 座位号，已拼好，组件直接渲染 */
  subtitle?: string
  /** 课程色（用于左侧竖条）；任务用所属课程色，可能为空 */
  tone?: string
  /** > 0 表示已逾期，组件据此置顶标红并显示「已逾期 N 天」 */
  overdueDays?: number
  /** 原始对象：点击时按 kind 分发到对应的编辑/详情入口 */
  ref: Course | Task | Exam
}

export interface AgendaInput {
  week: WeekData
  overview: Overview
  exams: Exam[]
  now: Date
  /** 议程右端（含）。默认本周日 23:59 —— 课程与任务都截止到本周末 */
  horizon?: Date
}

/** 把 YYYY-MM-DD + HH:mm 合成 Date；hm 缺失/非法时用 fallback */
function atTime(dateISO: string, hm: string | null | undefined, fallback: string): Date {
  const d = parseISODate(dateISO)
  const raw = hm && hm.includes(':') ? hm : fallback
  const [h, m] = raw.split(':').map(Number)
  d.setHours(Number.isFinite(h) ? h : 0, Number.isFinite(m) ? m : 0, 0, 0)
  return d
}

/**
 * 合并三类事件，返回排好序的完整议程。
 *
 * 上限不在这里做：默认显示几条是**展示决策**，交给 AgendaList（默认 5，展开全部）。
 */
export function buildAgenda({ week, overview, exams, now, horizon }: AgendaInput): AgendaItem[] {
  const nowMs = now.getTime()
  const todayISO = week.days.find((d) => d.isToday)?.date ?? toISODate(now)
  const end = horizon ?? atTime(week.weekEnd, '23:59', '23:59')
  const items: AgendaItem[] = []

  /* ① 考试先建。两个理由：
     a. 同一场考试往往同时存在 Exam 与它生成的 Task（Exam.taskId 指回去），
        要先有这批 id 才能把重复的任务剔掉；
     b. buildExamTimeline 已经处理了「教务只给开考时间」的补窗与坏日期丢弃，
        直接复用，别在这里重写一遍时间逻辑。
     只取最近 3 场，且**不受"本周末"截断** —— 考试可能排在下周，
     用户更需要提前知道「下周三有场考试」，而不是被范围裁掉。 */
  for (const t of buildExamTimeline(exams, now).slice(0, 3)) {
    items.push({
      key: `exam:${t.exam.id}`,
      kind: 'exam',
      at: t.startDt,
      endAt: t.endDt,
      title: t.exam.courseName,
      subtitle:
        [t.exam.location, t.exam.seat ? `座位 ${t.exam.seat}` : ''].filter(Boolean).join(' · ') || undefined,
      ref: t.exam
    })
  }

  const examTaskIds = new Set<number>()
  for (const e of exams) if (e.taskId != null) examTaskIds.add(e.taskId)

  /* ② 课程：判「还没下课」而不是「还没上课」—— 用 startTime > now 会把正在上的课
     排除掉，于是上课期间议程里找不到这门课，此刻卡和议程自相矛盾。
     开始时刻超过议程右端的课程跳过：下周的课归课表页，不该出现在「接下来」。 */
  for (const day of week.days) {
    for (const c of day.courses) {
      const start = atTime(day.date, c.startTime, '00:00')
      const stop = atTime(day.date, c.endTime, '23:59')
      if (stop.getTime() <= nowMs) continue
      if (start.getTime() > end.getTime()) continue
      items.push({
        key: `course:${c.id}:${day.date}`,
        kind: 'course',
        at: start,
        endAt: stop,
        title: c.name,
        subtitle: c.location || c.teacher || undefined,
        tone: c.color,
        ref: c
      })
    }
  }

  /* ③ 任务：五组合并去重、只留未完成。overdue/today/tomorrow/thisWeek 之间会重叠
     （一条今天截止的任务同时属于 today 与 thisWeek），所以必须有 seen。
     截止时刻缺省 23:59 —— 只有日期没有时间的任务，当天 23:59 才是它的真实截止。 */
  const seen = new Set<number>()
  const buckets: Task[][] = [
    overview.overdue,
    overview.today,
    overview.tomorrow,
    overview.thisWeek,
    overview.soon72h ?? []
  ]
  for (const list of buckets) {
    for (const t of list) {
      if (t.status === 'done') continue
      if (examTaskIds.has(t.id) || seen.has(t.id)) continue
      seen.add(t.id)
      const due = atTime(t.dueDate, t.dueTime, '23:59')
      /* 逾期项不受右端裁剪：它是"欠着的账"，逾期多久都得出现 */
      const overdueDays = t.dueDate < todayISO ? Math.max(1, daysBetween(t.dueDate, todayISO)) : undefined
      if (!overdueDays && due.getTime() > end.getTime()) continue
      items.push({
        key: `task:${t.id}`,
        kind: 'task',
        at: due,
        title: t.title,
        subtitle: t.courseName || undefined,
        tone: t.color,
        overdueDays,
        ref: t
      })
    }
  }

  /* ④ 排序：逾期置顶（按截止日升序），其余按时刻升序。
     不能只依赖 at 的天然大小 —— 逾期项本来就在过去、确实会靠前，但
     「上周逾期的 A」与「今天逾期的 B」谁先谁后要显式约定，否则实现一变就漂；
     显式分组后这条规则可以被单测钉住。 */
  items.sort((a, b) => {
    const ao = a.overdueDays ? 0 : 1
    const bo = b.overdueDays ? 0 : 1
    if (ao !== bo) return ao - bo
    return a.at.getTime() - b.at.getTime()
  })

  return items
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 议程左侧的时间文案：已逾期 N 天 / 今天 14:00 / 明天 09:00 / 周四 10:00 / 12月9日 10:00 */
export function agendaWhenLabel(item: AgendaItem, now: Date): string {
  if (item.overdueDays) return `已逾期 ${item.overdueDays} 天`
  const hm = `${pad2(item.at.getHours())}:${pad2(item.at.getMinutes())}`
  const diff = daysBetween(toISODate(now), toISODate(item.at))
  if (diff === 0) return `今天 ${hm}`
  if (diff === 1) return `明天 ${hm}`
  if (diff > 1 && diff < 7) {
    const wd = item.at.getDay() === 0 ? 7 : item.at.getDay()
    return `${weekdayCN(wd)} ${hm}`
  }
  return `${item.at.getMonth() + 1}月${item.at.getDate()}日 ${hm}`
}

/** 课程节次文案：第 3-4 节（单节次写成「第 3 节」） */
export function periodLabel(c: Course): string {
  return c.startPeriod === c.endPeriod ? `第 ${c.startPeriod} 节` : `第 ${c.startPeriod}-${c.endPeriod} 节`
}
