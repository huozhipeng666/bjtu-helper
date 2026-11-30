/**
 * 课程与授课教师评价核心业务模块（阶段 1：修读凭证签发与结课成绩分段自动回填）。
 *
 * 设计要点：
 *   1. 写评价资格**只**信任服务端签发的 verified_enrollments 与 grades 表，
 *      绝不以客户端提交的 courses.source 作为凭证；
 *   2. 评价主体以 courseIdentity.ts 归一化键锚定，免疫重导课表导致 courses.id 全量重建；
 *   3. 课程结束后自动从 grades 派生成绩分段（score_band），支持先评课、后出分自动回填。
 */
import { db, tx } from './db.js'
import { listGrades } from './gradesDb.js'
import { toISODate } from './date.js'
import {
  normalizeCourseIdentity,
  normalizeTermFromGrade,
  normalizeTermFromSettings,
  scoreBandOfGrade,
  splitTeacherKeys,
  type ScoreBand
} from './courseIdentity.js'
import { computeCourseScheduleDates, resolveTermEndDate } from './evalWindow.js'
import type { SemesterWeek, Term } from './types.js'

export const COURSE_EVAL_TAGS = [
  '硬核干货',
  '实用性强',
  '内容前沿',
  '入门友好',
  '任务适中',
  '作业偏多',
  '实验耗时',
  '水课省心',
  '适合跨专业',
  '期末闭卷',
  '大作业结课',
  '考核透明'
] as const

export const TEACHER_EVAL_TAGS = [
  '讲课清晰',
  '逻辑严谨',
  '板书/PPT好',
  '互动充分',
  '答疑耐心',
  '温和友善',
  '严格考勤',
  '不怎么点名',
  '捞人给力',
  '给分大方',
  '给分严格',
  '考前划重点'
] as const

export const MAX_TAGS_PER_CARD = 5
export const MAX_COMMENT_LENGTH = 500
export const REPORT_HIDE_THRESHOLD = 3
export const RATE_LIMIT_WRITE_PER_HOUR = 20
export const RATE_LIMIT_VOTE_PER_HOUR = 120
export const RATE_LIMIT_REPORT_PER_HOUR = 20

export type EvaluationTargetType = 'course' | 'teacher'
export type EvaluationStatus = 'visible' | 'auto_hidden' | 'admin_hidden'

export function isEvaluationsEnabled(): boolean {
  return process.env.EVALUATIONS_ENABLED !== '0'
}

export function isEvaluationsReadonly(): boolean {
  return process.env.EVALUATIONS_READONLY === '1'
}

export interface EnrollmentCredentialInput {
  courseCode: string
  courseKey: string
  courseName: string
  teacherKey: string
  termHint: string
  courseStartDate: string
  courseEndDate: string
  termEndDate: string
}

/** 幂等写入/刷新教务修读凭证（按同一凭证键合并最宽开结课区间） */
function upsertVerifiedEnrollments(
  userId: number,
  source: 'bksy' | 'aa',
  entries: EnrollmentCredentialInput[]
): number {
  if (entries.length === 0) return 0
  const merged = new Map<string, EnrollmentCredentialInput>()
  for (const e of entries) {
    if (!e.courseKey) continue
    const k = `${e.courseKey}|${e.teacherKey}|${e.termHint}`
    const prev = merged.get(k)
    if (!prev) {
      merged.set(k, { ...e })
      continue
    }
    if (!prev.courseCode && e.courseCode) prev.courseCode = e.courseCode
    if (e.courseStartDate && (!prev.courseStartDate || e.courseStartDate < prev.courseStartDate)) {
      prev.courseStartDate = e.courseStartDate
    }
    if (e.courseEndDate && (!prev.courseEndDate || e.courseEndDate > prev.courseEndDate)) {
      prev.courseEndDate = e.courseEndDate
    }
    if (e.termEndDate && (!prev.termEndDate || e.termEndDate > prev.termEndDate)) {
      prev.termEndDate = e.termEndDate
    }
  }
  if (merged.size === 0) return 0

  tx(() => {
    const stmt = db.prepare(
      `INSERT INTO verified_enrollments
         (user_id, source, course_code, course_key, course_name, teacher_key, term_hint,
          course_start_date, course_end_date, term_end_date, verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, course_key, teacher_key, term_hint) DO UPDATE SET
         source = excluded.source,
         course_code = CASE WHEN excluded.course_code != '' THEN excluded.course_code ELSE verified_enrollments.course_code END,
         course_name = excluded.course_name,
         course_start_date = CASE
           WHEN excluded.course_start_date != '' AND (verified_enrollments.course_start_date = '' OR excluded.course_start_date < verified_enrollments.course_start_date)
             THEN excluded.course_start_date
           ELSE verified_enrollments.course_start_date
         END,
         course_end_date = CASE
           WHEN excluded.course_end_date != '' AND (verified_enrollments.course_end_date = '' OR excluded.course_end_date > verified_enrollments.course_end_date)
             THEN excluded.course_end_date
           ELSE verified_enrollments.course_end_date
         END,
         term_end_date = CASE
           WHEN excluded.term_end_date != '' THEN excluded.term_end_date
           ELSE verified_enrollments.term_end_date
         END,
         verified_at = datetime('now')`
    )
    for (const e of merged.values()) {
      stmt.run(
        userId,
        source,
        e.courseCode,
        e.courseKey,
        e.courseName,
        e.teacherKey,
        e.termHint,
        e.courseStartDate,
        e.courseEndDate,
        e.termEndDate
      )
    }
  })
  return merged.size
}

/** 从 AA / BKSY 课表抓取结果签发修读凭证 */
export function issueVerifiedEnrollmentsFromSchedule(
  userId: number,
  source: 'bksy' | 'aa',
  courses: Array<{
    name: string
    teacher: string
    courseCode?: string
    dayOfWeek: number
    weekStart: number
    weekEnd: number
    weeks?: number[] | null
  }>,
  term: { id?: string | null; name?: string | null; startDate: string; totalWeeks: number; weeks?: SemesterWeek[] | null }
): number {
  const termIdent = normalizeTermFromSettings(term)
  const fallbackTermEnd = resolveTermEndDate(term)
  const entries: EnrollmentCredentialInput[] = []

  for (const c of courses) {
    const id = normalizeCourseIdentity({ courseCode: c.courseCode, courseName: c.name, fromGrades: false })
    if (!id.courseKey) continue
    const dates = term.startDate
      ? computeCourseScheduleDates(c, term)
      : { courseStartDate: '', courseEndDate: fallbackTermEnd, termEndDate: fallbackTermEnd }
    const teachers = splitTeacherKeys(c.teacher)
    const teacherKeys = teachers.length > 0 ? teachers : ['']
    for (const teacherKey of teacherKeys) {
      entries.push({
        courseCode: id.courseCode,
        courseKey: id.courseKey,
        courseName: id.displayName,
        teacherKey,
        termHint: termIdent.termKey,
        courseStartDate: dates.courseStartDate,
        courseEndDate: dates.courseEndDate,
        termEndDate: dates.termEndDate
      })
    }
  }
  return upsertVerifiedEnrollments(userId, source, entries)
}

/** 从智慧课程平台课程列表（/api/mis/sync）签发修读凭证 */
export function issueVerifiedEnrollmentsFromBksyCourses(
  userId: number,
  courses: Array<{ courseNum: string; name: string; teacherName: string }>,
  semester: { name?: string; beginDate?: string; endDate?: string } | null,
  fallbackTerm?: Pick<Term, 'id' | 'name' | 'startDate' | 'totalWeeks' | 'weeks'>
): number {
  const startDate = semester?.beginDate?.slice(0, 10) || fallbackTerm?.startDate || ''
  const endDate =
    semester?.endDate?.slice(0, 10) || (fallbackTerm ? resolveTermEndDate(fallbackTerm) : '')
  const termIdent = normalizeTermFromSettings({
    id: fallbackTerm?.id,
    name: semester?.name || fallbackTerm?.name,
    startDate
  })

  const entries: EnrollmentCredentialInput[] = []
  for (const c of courses) {
    const id = normalizeCourseIdentity({ courseCode: c.courseNum, courseName: c.name, fromGrades: false })
    if (!id.courseKey) continue
    const teachers = splitTeacherKeys(c.teacherName)
    const teacherKeys = teachers.length > 0 ? teachers : ['']
    for (const teacherKey of teacherKeys) {
      entries.push({
        courseCode: id.courseCode,
        courseKey: id.courseKey,
        courseName: id.displayName,
        teacherKey,
        termHint: termIdent.termKey,
        courseStartDate: startDate,
        courseEndDate: endDate,
        termEndDate: endDate
      })
    }
  }
  return upsertVerifiedEnrollments(userId, 'bksy', entries)
}

interface PendingBandRow {
  id: number
  course_code: string
  course_key: string
  term_key: string
  course_end_date: string
}

/**
 * 同步成绩（replaceGrades）后，自动为「已结课但评价时尚未出分」的历史评价回填 score_band。
 */
export function syncEvaluationScoreBands(
  userId: number,
  todayISO: string = toISODate(new Date())
): { updatedCourse: number; updatedTeacher: number } {
  const grades = listGrades(userId)
  if (grades.length === 0) return { updatedCourse: 0, updatedTeacher: 0 }

  const byCodeTerm = new Map<string, ScoreBand>()
  const byKeyTerm = new Map<string, ScoreBand>()
  const byCodeAny = new Map<string, ScoreBand>()
  const byKeyAny = new Map<string, ScoreBand>()

  for (const g of grades) {
    const band = scoreBandOfGrade(g.courseScore, g.scoreText)
    if (!band) continue
    const id = normalizeCourseIdentity({
      courseCode: g.courseCode,
      courseName: g.courseName,
      fromGrades: true
    })
    const termIdent = normalizeTermFromGrade(g.courseYear, g.semester)
    if (id.courseCode) {
      byCodeTerm.set(`${id.courseCode}|${termIdent.termKey}`, band)
      byCodeAny.set(id.courseCode, band)
    }
    if (id.courseKey) {
      byKeyTerm.set(`${id.courseKey}|${termIdent.termKey}`, band)
      byKeyAny.set(id.courseKey, band)
    }
  }

  const pickBand = (row: PendingBandRow): ScoreBand | null => {
    if (row.course_code) {
      const exact = byCodeTerm.get(`${row.course_code}|${row.term_key}`)
      if (exact) return exact
    }
    if (row.course_key) {
      const byNameTerm = byKeyTerm.get(`${row.course_key}|${row.term_key}`)
      if (byNameTerm) return byNameTerm
    }
    if (row.course_code) {
      const fallbackCode = byCodeAny.get(row.course_code)
      if (fallbackCode) return fallbackCode
    }
    return byKeyAny.get(row.course_key) ?? null
  }

  let updatedCourse = 0
  let updatedTeacher = 0

  tx(() => {
    const courseRows = db
      .prepare(
        `SELECT id, course_code, course_key, term_key, course_end_date
         FROM course_evaluations
         WHERE user_id = ? AND score_band IS NULL AND course_end_date != '' AND course_end_date < ?`
      )
      .all(userId, todayISO) as unknown as PendingBandRow[]

    const updCourse = db.prepare(`UPDATE course_evaluations SET score_band = ? WHERE id = ? AND score_band IS NULL`)
    for (const r of courseRows) {
      const band = pickBand(r)
      if (band) {
        updCourse.run(band, r.id)
        updatedCourse++
      }
    }

    const teacherRows = db
      .prepare(
        `SELECT id, course_code, course_key, term_key, course_end_date
         FROM teacher_evaluations
         WHERE user_id = ? AND score_band IS NULL AND course_end_date != '' AND course_end_date < ?`
      )
      .all(userId, todayISO) as unknown as PendingBandRow[]

    const updTeacher = db.prepare(`UPDATE teacher_evaluations SET score_band = ? WHERE id = ? AND score_band IS NULL`)
    for (const r of teacherRows) {
      const band = pickBand(r)
      if (band) {
        updTeacher.run(band, r.id)
        updatedTeacher++
      }
    }
  })

  return { updatedCourse, updatedTeacher }
}

/**
 * 在 /api/mis/sync 与后台自动更新（persistAutoRefreshMis）成功抓取后统一调用：
 * best-effort 签发 AA/BKSY 修读凭证，并在成绩更新后自动回填历史评价分段。
 */
export function recordMisSyncArtifacts(
  userId: number,
  result: {
    courses: Array<{
      name: string
      teacher: string
      courseCode?: string
      dayOfWeek: number
      weekStart: number
      weekEnd: number
      weeks?: number[] | null
    }>
    semester: { startDate: string | null; totalWeeks: number | null }
    aaError: string | null
    grades: { ok: boolean }
    bksy: {
      ok: boolean
      semester: { name?: string; beginDate?: string; endDate?: string } | null
      courses: Array<{ courseNum: string; name: string; teacherName: string }>
    }
  },
  fallbackTerm: Term
): void {
  if (!result.aaError && result.courses.length > 0) {
    try {
      const startDate = result.semester.startDate || fallbackTerm.startDate
      const totalWeeks = result.semester.totalWeeks || fallbackTerm.totalWeeks
      issueVerifiedEnrollmentsFromSchedule(userId, 'aa', result.courses, {
        id: fallbackTerm.id,
        name: fallbackTerm.name,
        startDate,
        totalWeeks,
        weeks: result.semester.startDate && result.semester.startDate !== fallbackTerm.startDate ? null : fallbackTerm.weeks
      })
    } catch (e) {
      console.warn(`[eval] AA 凭证签发失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  if (result.bksy.ok && result.bksy.courses.length > 0) {
    try {
      issueVerifiedEnrollmentsFromBksyCourses(userId, result.bksy.courses, result.bksy.semester, fallbackTerm)
    } catch (e) {
      console.warn(`[eval] BKSY 凭证签发失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  if (result.grades.ok) {
    try {
      syncEvaluationScoreBands(userId)
    } catch (e) {
      console.warn(`[eval] 成绩分段回填失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
}
