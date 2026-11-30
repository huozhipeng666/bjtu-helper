/**
 * 教学周 + 星期 → 具体日期换算工具（与 server/src/date.ts 保持同一口径）。
 *
 * 优先查 `semester.weeks` 显式周次表：
 *  - 命中教学周且 hasClass=true → 使用该周 beginDate + (weekday - 1)；
 *  - 未命中或 hasClass=false → 判定为放假周/无课周，默认在批量创建中跳过。
 * 缺失周次表时回退线性公式：startDate + (week - 1) * 7 + (weekday - 1)。
 */
import type { Semester } from '../types'
import { addDays, parseISODate, toISODate } from './date'

export interface WeekTarget {
  week: number
  dueDate: string
  isHoliday: boolean
}

export function clampWeekday(weekday: number): number {
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return 1
  return weekday
}

/** 把「第 week 教学周的星期 weekday (1=周一..7=周日)」换算成 YYYY-MM-DD */
export function resolveWeekDate(semester: Semester, week: number, weekday: number): WeekTarget {
  const wd = clampWeekday(weekday)
  const weeks = semester.weeks
  if (Array.isArray(weeks) && weeks.length > 0) {
    const hit = weeks.find((w) => w.week === week)
    if (hit) {
      const dueDate = toISODate(addDays(parseISODate(hit.beginDate), wd - 1))
      return { week, dueDate, isHoliday: !hit.hasClass }
    }
    const dueDate = toISODate(addDays(parseISODate(semester.startDate), (week - 1) * 7 + (wd - 1)))
    return { week, dueDate, isHoliday: true }
  }
  const dueDate = toISODate(addDays(parseISODate(semester.startDate), (week - 1) * 7 + (wd - 1)))
  return { week, dueDate, isHoliday: false }
}

/** 批量展开选中的教学周；skipHoliday=true 时自动剔除放假周 */
export function expandWeeklyTaskDates(
  semester: Semester,
  weeks: readonly number[],
  weekday: number,
  skipHoliday = true
): WeekTarget[] {
  const uniqueSorted = [...new Set(weeks.filter((w) => Number.isInteger(w) && w >= 1 && w <= semester.totalWeeks))].sort(
    (a, b) => a - b
  )
  const out: WeekTarget[] = []
  for (const w of uniqueSorted) {
    const target = resolveWeekDate(semester, w, weekday)
    if (skipHoliday && target.isHoliday) continue
    out.push(target)
  }
  return out
}

/** 生成周次区间数组，step=1 每周，step=2 隔周 */
export function buildWeekRange(startWeek: number, endWeek: number, step: 1 | 2 = 1): number[] {
  const s = Math.max(1, Math.min(startWeek, endWeek))
  const e = Math.max(s, endWeek)
  const out: number[] = []
  for (let w = s; w <= e; w += step) out.push(w)
  return out
}

/** 格式化批量任务标题：默认附带「第 N 周 · 原标题」，支持取消或 {w} 占位符 */
export function formatBatchTaskTitle(baseTitle: string, week: number, withWeekPrefix = true): string {
  const trimmed = baseTitle.trim()
  if (!trimmed) return ''
  if (trimmed.includes('{w}')) return trimmed.replace(/\{w\}/g, String(week))
  return withWeekPrefix ? `第 ${week} 周 · ${trimmed}` : trimmed
}
