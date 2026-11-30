/**
 * 72 小时 / 跨周末集中截止前置预演计算。
 *
 * 与顶部「要赶的 DDL（逾期 + 今日）」互补：
 * 提前把未来 72 小时（尤其周五~周日看到的下周一截止任务）聚合成单卡提示，
 * 让用户提前开工，不依赖不可靠的后台定时通知。
 */
import type { Overview, Task } from '../types'
import { addDays, endOfWeek, parseISODate, toISODate } from './date'

export interface DeadlinePreview {
  items: Task[]
  count: number
  courseCount: number
  crossWeekendCount: number
  /** 周五~周日且存在未来72小时任务时默认展开，其余情况默认折叠以免挤占首屏 */
  defaultExpanded: boolean
}

export function buildDeadlinePreview(overview: Overview | null, todayISO: string): DeadlinePreview | null {
  if (!overview) return null
  const todayDt = parseISODate(todayISO)
  const horizonISO = toISODate(addDays(todayDt, 3))
  const weekEndISO = toISODate(endOfWeek(todayDt))

  const rawPool = overview.soon72h ?? [...overview.today, ...overview.tomorrow, ...overview.thisWeek]
  const seen = new Set<number>()
  const items: Task[] = []
  for (const t of rawPool) {
    if (t.status === 'done') continue
    if (t.dueDate < todayISO || t.dueDate > horizonISO) continue
    if (seen.has(t.id)) continue
    seen.add(t.id)
    items.push(t)
  }

  items.sort(
    (a, b) =>
      a.dueDate.localeCompare(b.dueDate) ||
      (a.dueTime || '23:59').localeCompare(b.dueTime || '23:59') ||
      a.id - b.id
  )

  const dow = todayDt.getDay() // 0=周日, 5=周五, 6=周六
  const isFriToSun = dow === 0 || dow === 5 || dow === 6
  const crossWeekendCount = items.filter((t) => t.dueDate > weekEndISO).length

  if (items.length < 2 && !(isFriToSun && crossWeekendCount > 0)) {
    return null
  }

  const courseKeys = new Set(items.map((t) => t.courseName?.trim()).filter((n): n is string => Boolean(n)))
  return {
    items,
    count: items.length,
    courseCount: courseKeys.size,
    crossWeekendCount,
    defaultExpanded: isFriToSun && items.length >= 2
  }
}
