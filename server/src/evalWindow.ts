/**
 * 课程评价时间窗与修改截止期限纯函数工具。
 *
 * ⚠️ 本文件刻意不 import './db.js'，供单元测试直接引用。
 *
 * 已确认业务规则：
 *   1. 开课后满 7 天才开放评价（`todayISO >= addDays(courseStartDate, 7)`）；
 *   2. 课程结束后自动读取并展示用户成绩分段（`todayISO > courseEndDate`）；
 *   3. 本学期课程结束后允许修改/删除评价，但仅限下学期开课前（且最多预留 60 天）：
 *      `editDeadline = min(nextTermStartDate - 1 天, termEndDate + 60 天)`；
 *      未配置下学期时按 `termEndDate + 60 天` 兜底。
 */
import type { SemesterWeek, Term } from './types.js'
import { addDays, parseISODate, toISODate } from './date.js'

export const EVAL_OPEN_AFTER_DAYS = 7
export const EVAL_EDIT_GRACE_DAYS = 60

export type EvalWindowPhase = 'unverified' | 'before_open' | 'open' | 'expired'

export interface EvalWindowState {
  verified: boolean
  phase: EvalWindowPhase
  canCreate: boolean
  canEdit: boolean
  courseEnded: boolean
  openDate: string
  courseStartDate: string
  courseEndDate: string
  editDeadline: string
  reason: string
}

/** 计算指定教学周与星期对应的 YYYY-MM-DD；优先查显式周次表，无表则线性推算 */
export function resolveCourseWeekDayDate(
  term: Pick<Term, 'startDate' | 'weeks'>,
  weekNum: number,
  dayOfWeek: number
): string {
  const safeWeek = Math.max(1, Math.floor(weekNum))
  const safeDow = dayOfWeek >= 1 && dayOfWeek <= 7 ? dayOfWeek : 1
  const weeks = term.weeks
  if (Array.isArray(weeks) && weeks.length > 0) {
    const hit = weeks.find((w: SemesterWeek) => w.week === safeWeek)
    if (hit?.beginDate) {
      return toISODate(addDays(parseISODate(hit.beginDate), safeDow - 1))
    }
  }
  if (!term.startDate) return ''
  return toISODate(addDays(parseISODate(term.startDate), (safeWeek - 1) * 7 + (safeDow - 1)))
}

/** 计算学期结束日（最后教学周的周日 YYYY-MM-DD） */
export function resolveTermEndDate(term: Pick<Term, 'startDate' | 'totalWeeks' | 'weeks'>): string {
  const total = Math.max(1, term.totalWeeks || 16)
  const weeks = term.weeks
  if (Array.isArray(weeks) && weeks.length > 0) {
    const valid = weeks
      .filter((w) => w.week >= 1 && w.week <= total && w.endDate)
      .sort((a, b) => a.endDate.localeCompare(b.endDate))
    if (valid.length > 0) return valid[valid.length - 1].endDate
  }
  if (!term.startDate) return ''
  return toISODate(addDays(parseISODate(term.startDate), total * 7 - 1))
}

/** 根据课程排课信息与学期设置，计算首课日、末课日与学期末日 */
export function computeCourseScheduleDates(
  course: { weekStart: number; weekEnd: number; weeks?: number[] | null; dayOfWeek: number },
  term: Pick<Term, 'startDate' | 'totalWeeks' | 'weeks'>
): { courseStartDate: string; courseEndDate: string; termEndDate: string } {
  const explicit = Array.isArray(course.weeks) && course.weeks.length > 0 ? course.weeks : null
  const firstWeek = explicit ? Math.min(...explicit) : Math.max(1, course.weekStart || 1)
  const lastWeek = explicit ? Math.max(...explicit) : Math.max(firstWeek, course.weekEnd || firstWeek)
  const dow = course.dayOfWeek >= 1 && course.dayOfWeek <= 7 ? course.dayOfWeek : 1

  const courseStartDate = resolveCourseWeekDayDate(term, firstWeek, dow)
  const courseEndDate = resolveCourseWeekDayDate(term, lastWeek, dow)
  const termEndDate = resolveTermEndDate(term)
  return {
    courseStartDate,
    courseEndDate: courseEndDate || termEndDate,
    termEndDate: termEndDate || courseEndDate
  }
}

/**
 * 为缺乏 Settings.terms 记录的教务成绩推算学期起止日（兜底校准时间窗）：
 *   - 第 1 学期（秋）：y1-09-01 ~ (y1+1)-01-20
 *   - 第 2 学期（春）：(y1+1)-02-25 ~ (y1+1)-07-05
 *   - 第 3 学期（暑）：(y1+1)-07-06 ~ (y1+1)-08-20
 */
export function fallbackTermDatesFromGrade(
  courseYear: string,
  semester: string
): { courseStartDate: string; courseEndDate: string; termEndDate: string } | null {
  const m = /(\d{4})/.exec(courseYear)
  if (!m) return null
  const y1 = Number(m[1])
  const semRaw = semester.trim()
  if (semRaw === '1' || /(?:^|\D)1(?:\D|$)|一|秋|上/.test(semRaw)) {
    const start = `${y1}-09-01`
    const end = `${y1 + 1}-01-20`
    return { courseStartDate: start, courseEndDate: end, termEndDate: end }
  }
  if (semRaw === '2' || /(?:^|\D)2(?:\D|$)|二|春|下/.test(semRaw)) {
    const start = `${y1 + 1}-02-25`
    const end = `${y1 + 1}-07-05`
    return { courseStartDate: start, courseEndDate: end, termEndDate: end }
  }
  if (semRaw === '3' || /(?:^|\D)3(?:\D|$)|三|暑|夏/.test(semRaw)) {
    const start = `${y1 + 1}-07-06`
    const end = `${y1 + 1}-08-20`
    return { courseStartDate: start, courseEndDate: end, termEndDate: end }
  }
  return null
}

/** 从用户所有学期中查找紧随 `termEndDate` 之后开学的下一个学期开学日 */
export function findNextTermStartDate(
  terms: Pick<Term, 'startDate'>[] | undefined,
  termEndDate: string
): string | null {
  if (!Array.isArray(terms) || !termEndDate) return null
  const candidates = terms
    .map((t) => String(t.startDate ?? '').trim())
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d > termEndDate)
    .sort()
  return candidates[0] ?? null
}

/**
 * 计算本学期评价修改截止日：
 *   下学期开学前一天（若有）与 结课后 60 天 取较早者。
 */
export function computeEditDeadline(termEndDate: string, nextTermStartDate?: string | null): string {
  if (!termEndDate) return ''
  const graceEnd = toISODate(addDays(parseISODate(termEndDate), EVAL_EDIT_GRACE_DAYS))
  if (nextTermStartDate && /^\d{4}-\d{2}-\d{2}$/.test(nextTermStartDate) && nextTermStartDate > termEndDate) {
    const beforeNext = toISODate(addDays(parseISODate(nextTermStartDate), -1))
    return beforeNext < graceEnd ? beforeNext : graceEnd
  }
  return graceEnd
}

/** 评估当前时间下某门课的评价读写时间窗状态 */
export function evaluateEvalWindow(input: {
  todayISO: string
  verified: boolean
  courseStartDate: string
  courseEndDate: string
  editDeadline: string
}): EvalWindowState {
  const { todayISO, verified, courseStartDate, courseEndDate, editDeadline } = input
  const openDate = courseStartDate
    ? toISODate(addDays(parseISODate(courseStartDate), EVAL_OPEN_AFTER_DAYS))
    : ''
  const courseEnded = !!courseEndDate && todayISO > courseEndDate

  if (!verified) {
    return {
      verified: false,
      phase: 'unverified',
      canCreate: false,
      canEdit: false,
      courseEnded,
      openDate,
      courseStartDate,
      courseEndDate,
      editDeadline,
      reason: '仅支持通过教务导入或成绩同步的课程发表评价，纯手动或拍照添加的课程暂不可评'
    }
  }

  if (openDate && todayISO < openDate) {
    return {
      verified: true,
      phase: 'before_open',
      canCreate: false,
      canEdit: false,
      courseEnded: false,
      openDate,
      courseStartDate,
      courseEndDate,
      editDeadline,
      reason: `开课满一周后开放评价（${openDate} 起）`
    }
  }

  if (editDeadline && todayISO > editDeadline) {
    return {
      verified: true,
      phase: 'expired',
      canCreate: false,
      canEdit: false,
      courseEnded: true,
      openDate,
      courseStartDate,
      courseEndDate,
      editDeadline,
      reason: `已超过本学期评价修改期限（截止 ${editDeadline}）`
    }
  }

  return {
    verified: true,
    phase: 'open',
    canCreate: true,
    canEdit: true,
    courseEnded,
    openDate,
    courseStartDate,
    courseEndDate,
    editDeadline,
    reason: ''
  }
}
