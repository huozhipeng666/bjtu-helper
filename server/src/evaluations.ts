/**
 * 课程与授课教师评价核心业务模块（阶段 1 + 阶段 2）。
 *
 * 设计要点：
 *   1. 写评价资格**只**信任服务端签发的 verified_enrollments 与 grades 表，
 *      绝不以客户端提交的 courses.source 作为凭证；
 *   2. 评价主体以 courseIdentity.ts 归一化键锚定，免疫重导课表导致 courses.id 全量重建；
 *   3. 课程结束后自动从 grades 派生成绩分段（score_band），支持先评课、后出分自动回填；
 *   4. 阶段 2 补齐：敏感词拦截、标签白名单、双向匿名读取聚合、有用投票去重、
 *      3 人举报自动折叠、后台审核裁决与站内信通知。
 */
import type { SQLInputValue } from 'node:sqlite'
import { db, getSettings, tx } from './db.js'
import { listGrades } from './gradesDb.js'
import type { Grade } from './grades.js'
import { toISODate } from './date.js'
import { HttpError } from './lib.js'
import { sendMessage } from './feedback.js'
import { checkSensitiveContent } from './contentFilter.js'
import {
  normalizeCourseIdentity,
  normalizeTeacherKey,
  normalizeTermFromGrade,
  normalizeTermFromSettings,
  scoreBandOfGrade,
  splitTeacherKeys,
  type ScoreBand
} from './courseIdentity.js'
import {
  computeCourseScheduleDates,
  computeEditDeadline,
  evaluateEvalWindow,
  fallbackTermDatesFromGrade,
  findNextTermStartDate,
  resolveTermEndDate,
  type EvalWindowState
} from './evalWindow.js'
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

export const COURSE_TAG_SET: ReadonlySet<string> = new Set(COURSE_EVAL_TAGS)
export const TEACHER_TAG_SET: ReadonlySet<string> = new Set(TEACHER_EVAL_TAGS)

export const REPORT_REASONS = ['abuse', 'privacy', 'spam', 'inaccurate', 'other'] as const
export type ReportReason = (typeof REPORT_REASONS)[number]
const REPORT_REASON_SET: ReadonlySet<string> = new Set(REPORT_REASONS)

export const MODERATION_ACTIONS = ['hide', 'restore', 'dismiss'] as const
export type ModerationAction = (typeof MODERATION_ACTIONS)[number]

export const MAX_TAGS_PER_CARD = 5
export const MAX_COMMENT_LENGTH = 500
export const MAX_REPORT_DETAIL_LENGTH = 200
export const MAX_MODERATION_NOTE_LENGTH = 200
export const REPORT_HIDE_THRESHOLD = 3
export const RATE_LIMIT_WRITE_PER_HOUR = 20
export const RATE_LIMIT_VOTE_PER_HOUR = 120
export const RATE_LIMIT_REPORT_PER_HOUR = 20

export type EvaluationTargetType = 'course' | 'teacher'
export type EvaluationStatus = 'visible' | 'auto_hidden' | 'admin_hidden'
export type EvaluationSort = 'helpful' | 'newest'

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

/* ==================== 阶段 2：读写、聚合、风控与审核 ==================== */

interface VerifiedEnrollmentRow {
  id: number
  course_code: string
  course_key: string
  course_name: string
  teacher_key: string
  term_hint: string
  course_start_date: string
  course_end_date: string
  term_end_date: string
  verified_at: string
}

interface CourseEvalRow {
  id: number
  user_id: number
  course_key: string
  course_code: string
  course_name: string
  teacher_key: string
  teacher_name: string
  term_key: string
  term_label: string
  course_end_date: string
  edit_deadline: string
  overall_score: number
  gain_score: number
  workload_score: number
  tags: string
  comment: string
  score_band: ScoreBand | null
  status: EvaluationStatus
  helpful_count: number
  report_count: number
  moderated_by: number | null
  moderation_note: string
  created_at: string
  updated_at: string
}

interface TeacherEvalRow {
  id: number
  user_id: number
  teacher_key: string
  teacher_name: string
  course_key: string
  course_code: string
  course_name: string
  term_key: string
  term_label: string
  course_end_date: string
  edit_deadline: string
  overall_score: number
  clarity_score: number
  grading_score: number
  tags: string
  comment: string
  score_band: ScoreBand | null
  status: EvaluationStatus
  helpful_count: number
  report_count: number
  moderated_by: number | null
  moderation_note: string
  created_at: string
  updated_at: string
}

export interface CourseEvalPublicItem {
  id: number
  targetType: 'course'
  authorLabel: '匿名同学'
  termKey: string
  termLabel: string
  teacherKey: string
  teacherName: string
  overallScore: number
  gainScore: number
  workloadScore: number
  tags: string[]
  comment: string
  scoreBand: ScoreBand | null
  status: EvaluationStatus
  helpfulCount: number
  votedByMe: boolean
  reportedByMe: boolean
  isMine: boolean
  canEditMine: boolean
  createdAt: string
  updatedAt: string
}

export interface TeacherEvalPublicItem {
  id: number
  targetType: 'teacher'
  authorLabel: '匿名同学'
  courseCode: string
  courseKey: string
  courseName: string
  teacherKey: string
  teacherName: string
  termKey: string
  termLabel: string
  overallScore: number
  clarityScore: number
  gradingScore: number
  tags: string[]
  comment: string
  scoreBand: ScoreBand | null
  status: EvaluationStatus
  helpfulCount: number
  votedByMe: boolean
  reportedByMe: boolean
  isMine: boolean
  canEditMine: boolean
  createdAt: string
  updatedAt: string
}

export interface CourseEligibilityResult {
  verified: boolean
  canReviewCourse: boolean
  canReviewTeachers: string[]
  termKey: string
  termLabel: string
  window: EvalWindowState
  autoScoreBand: ScoreBand | null
  myCourseReview: CourseEvalPublicItem | null
  myTeacherReviews: Record<string, TeacherEvalPublicItem>
}

function round1(sum: number, count: number): number {
  if (count <= 0) return 0
  return Math.round((sum / count) * 10) / 10
}

function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.filter((x): x is string => typeof x === 'string')
  } catch {
    return []
  }
}

function buildTopTags(rows: { tags: string }[], limit = 6): { tag: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const r of rows) {
    for (const tag of parseTagsJson(r.tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit)
}

function parseTargetType(raw: unknown): EvaluationTargetType {
  if (raw === 'course' || raw === 'teacher') return raw
  throw new HttpError(400, 'targetType 需为 course 或 teacher')
}

function parsePositiveId(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, '评价 ID 非法')
  return n
}

function parseScore(raw: unknown, fieldLabel: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 5) {
    throw new HttpError(400, `${fieldLabel}需为 1 到 5 的整数`)
  }
  return n
}

function parseTags(raw: unknown, whitelist: ReadonlySet<string>, label: string): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new HttpError(400, `${label}格式非法`)
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') throw new HttpError(400, `${label}包含非法标签`)
    const tag = item.trim()
    if (!whitelist.has(tag)) throw new HttpError(400, `不支持的${label}：${tag}`)
    if (!seen.has(tag)) {
      seen.add(tag)
      out.push(tag)
    }
  }
  if (out.length > MAX_TAGS_PER_CARD) {
    throw new HttpError(400, `${label}最多选择 ${MAX_TAGS_PER_CARD} 个`)
  }
  return out
}

function parseComment(raw: unknown): string {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throw new HttpError(400, '评语格式非法')
  const trimmed = raw.trim()
  if (trimmed.length > MAX_COMMENT_LENGTH) {
    throw new HttpError(400, `评语不能超过 ${MAX_COMMENT_LENGTH} 字`)
  }
  const check = checkSensitiveContent(trimmed)
  if (!check.ok) throw new HttpError(400, check.reason)
  return trimmed
}

function courseMatchSql(courseCode: string, courseKey: string): { sql: string; params: SQLInputValue[] } {
  if (courseCode && courseKey) {
    return {
      sql: `(course_key = ? OR (course_code != '' AND course_code = ?))`,
      params: [courseKey, courseCode]
    }
  }
  if (courseCode) {
    return { sql: `course_code = ?`, params: [courseCode] }
  }
  return { sql: `course_key = ?`, params: [courseKey] }
}

/** 结合用户学期设置、教务凭证与成绩记录，核验课程评价资格、时间窗与可用成绩分段 */
function resolveCourseEligibility(
  userId: number,
  input: {
    courseCode?: string
    courseName?: string
    teacherName?: string
    termKey?: string
    termLabel?: string
  },
  todayISO: string
): {
  courseCode: string
  courseKey: string
  displayName: string
  eligibility: CourseEligibilityResult
} {
  const ident = normalizeCourseIdentity({
    courseCode: input.courseCode,
    courseName: input.courseName ?? '',
    fromGrades: false
  })
  if (!ident.courseKey && !ident.courseCode) {
    throw new HttpError(400, '缺少课程名称或课程号')
  }

  const settings = getSettings(userId)
  const terms = settings.terms ?? []
  const requestedTermKey = String(input.termKey ?? '').trim()
  const requestedTermLabel = String(input.termLabel ?? '').trim()

  const match = courseMatchSql(ident.courseCode, ident.courseKey)
  const enrollRows = db
    .prepare(
      `SELECT id, course_code, course_key, course_name, teacher_key, term_hint,
              course_start_date, course_end_date, term_end_date, verified_at
       FROM verified_enrollments
       WHERE user_id = ? AND ${match.sql}
       ORDER BY verified_at DESC, id DESC`
    )
    .all(userId, ...match.params) as unknown as VerifiedEnrollmentRow[]

  const grades = listGrades(userId)
  const matchedGrades: Array<{
    grade: Grade
    courseCode: string
    courseKey: string
    displayName: string
    termKey: string
    termLabel: string
  }> = []

  for (const g of grades) {
    const gId = normalizeCourseIdentity({
      courseCode: g.courseCode,
      courseName: g.courseName,
      fromGrades: true
    })
    const sameCode = !!ident.courseCode && gId.courseCode === ident.courseCode
    const sameKey = !!ident.courseKey && gId.courseKey === ident.courseKey
    if (!sameCode && !sameKey) continue
    const tId = normalizeTermFromGrade(g.courseYear, g.semester)
    matchedGrades.push({
      grade: g,
      courseCode: gId.courseCode,
      courseKey: gId.courseKey,
      displayName: gId.displayName,
      termKey: tId.termKey,
      termLabel: tId.termLabel
    })
  }

  // 解析目标学期键与文案（兼容传入 Term.id 如 '2026-fall' 或规范化学期键 '2026-2027-1'）
  let resolvedTermKey = requestedTermKey
  let resolvedTermLabel = requestedTermLabel

  if (resolvedTermKey) {
    const matchedByIdOrKey = terms.find(
      (t) => t.id === resolvedTermKey || normalizeTermFromSettings(t).termKey === resolvedTermKey
    )
    if (matchedByIdOrKey) {
      const norm = normalizeTermFromSettings(matchedByIdOrKey)
      resolvedTermKey = norm.termKey
      resolvedTermLabel = resolvedTermLabel || matchedByIdOrKey.name?.trim() || norm.termLabel
    }
  }

  const filterEnrollByTerm = (rows: VerifiedEnrollmentRow[], tk: string): VerifiedEnrollmentRow[] => {
    if (!tk) return rows
    const exact = rows.filter((r) => r.term_hint === tk)
    if (exact.length > 0) return exact
    return rows.filter((r) => r.term_hint === '')
  }

  if (!resolvedTermKey) {
    const activeTerm = terms.find((t) => t.id === settings.currentTermId) ?? terms[0]
    const activeTermIdent = activeTerm ? normalizeTermFromSettings(activeTerm) : null
    if (activeTermIdent && enrollRows.some((r) => r.term_hint === activeTermIdent.termKey)) {
      resolvedTermKey = activeTermIdent.termKey
      resolvedTermLabel = resolvedTermLabel || activeTermIdent.termLabel
    } else if (enrollRows[0]?.term_hint) {
      resolvedTermKey = enrollRows[0].term_hint
    } else if (matchedGrades[0]?.termKey) {
      resolvedTermKey = matchedGrades[0].termKey
      resolvedTermLabel = resolvedTermLabel || matchedGrades[0].termLabel
    } else if (activeTermIdent) {
      resolvedTermKey = activeTermIdent.termKey
      resolvedTermLabel = resolvedTermLabel || activeTermIdent.termLabel
    }
  }

  const termEnrollRows = filterEnrollByTerm(enrollRows, resolvedTermKey)
  const termGradeRows = resolvedTermKey
    ? matchedGrades.filter((g) => g.termKey === resolvedTermKey)
    : matchedGrades

  const matchingSettingsTerm = terms.find(
    (t) => normalizeTermFromSettings(t).termKey === resolvedTermKey || t.id === resolvedTermKey
  )
  if (!resolvedTermLabel) {
    resolvedTermLabel =
      matchingSettingsTerm?.name?.trim() ||
      termGradeRows[0]?.termLabel ||
      (resolvedTermKey ? normalizeTermFromSettings({ id: resolvedTermKey, name: resolvedTermKey }).termLabel : '')
  }

  const verified = termEnrollRows.length > 0 || termGradeRows.length > 0

  let courseStartDate = ''
  let courseEndDate = ''
  let termEndDate = ''

  for (const r of termEnrollRows) {
    if (r.course_start_date && (!courseStartDate || r.course_start_date < courseStartDate)) {
      courseStartDate = r.course_start_date
    }
    if (r.course_end_date && (!courseEndDate || r.course_end_date > courseEndDate)) {
      courseEndDate = r.course_end_date
    }
    if (r.term_end_date && (!termEndDate || r.term_end_date > termEndDate)) {
      termEndDate = r.term_end_date
    }
  }

  if (verified && (!courseStartDate || !courseEndDate || !termEndDate)) {
    if (matchingSettingsTerm && matchingSettingsTerm.startDate) {
      if (!courseStartDate) courseStartDate = matchingSettingsTerm.startDate
      const resolvedEnd = resolveTermEndDate(matchingSettingsTerm)
      if (!termEndDate) termEndDate = resolvedEnd
      if (!courseEndDate) courseEndDate = resolvedEnd
    } else if (termGradeRows[0]) {
      const fb = fallbackTermDatesFromGrade(termGradeRows[0].grade.courseYear, termGradeRows[0].grade.semester)
      if (fb) {
        if (!courseStartDate) courseStartDate = fb.courseStartDate
        if (!courseEndDate) courseEndDate = fb.courseEndDate
        if (!termEndDate) termEndDate = fb.termEndDate
      }
    }
  }

  const nextStart = findNextTermStartDate(terms, termEndDate)
  const editDeadline = computeEditDeadline(termEndDate, nextStart)
  const window = evaluateEvalWindow({
    todayISO,
    verified,
    courseStartDate,
    courseEndDate,
    editDeadline
  })

  const teacherSet = new Set<string>()
  for (const r of termEnrollRows) {
    if (r.teacher_key) teacherSet.add(r.teacher_key)
  }
  for (const g of termGradeRows) {
    for (const tk of splitTeacherKeys(g.grade.courseTeacher)) {
      teacherSet.add(tk)
    }
  }

  let autoScoreBand: ScoreBand | null = null
  if (verified && window.courseEnded) {
    for (const g of termGradeRows) {
      const band = scoreBandOfGrade(g.grade.courseScore, g.grade.scoreText)
      if (band) {
        autoScoreBand = band
        break
      }
    }
  }

  const effectiveCode =
    ident.courseCode || termEnrollRows[0]?.course_code || termGradeRows[0]?.courseCode || ''
  const effectiveKey =
    ident.courseKey || termEnrollRows[0]?.course_key || termGradeRows[0]?.courseKey || ''
  const displayName =
    ident.displayName || termEnrollRows[0]?.course_name || termGradeRows[0]?.displayName || effectiveKey

  // 读取本人在当前课程/学期的已提交评价（用于回显草稿或展示锁定状态）
  const mineMatch = courseMatchSql(effectiveCode, effectiveKey)
  const mineCourseSql = resolvedTermKey
    ? `SELECT * FROM course_evaluations WHERE user_id = ? AND ${mineMatch.sql} AND term_key = ? ORDER BY updated_at DESC, id DESC LIMIT 1`
    : `SELECT * FROM course_evaluations WHERE user_id = ? AND ${mineMatch.sql} ORDER BY updated_at DESC, id DESC LIMIT 1`
  const mineCourseParams: SQLInputValue[] = resolvedTermKey
    ? [userId, ...mineMatch.params, resolvedTermKey]
    : [userId, ...mineMatch.params]
  const myCourseRow = db.prepare(mineCourseSql).get(...mineCourseParams) as unknown as CourseEvalRow | undefined

  const mineTeacherSql = resolvedTermKey
    ? `SELECT * FROM teacher_evaluations WHERE user_id = ? AND ${mineMatch.sql} AND term_key = ? ORDER BY updated_at DESC, id DESC`
    : `SELECT * FROM teacher_evaluations WHERE user_id = ? AND ${mineMatch.sql} ORDER BY updated_at DESC, id DESC`
  const myTeacherRows = db
    .prepare(mineTeacherSql)
    .all(...mineCourseParams) as unknown as TeacherEvalRow[]

  const myTeacherReviews: Record<string, TeacherEvalPublicItem> = {}
  for (const tr of myTeacherRows) {
    if (!myTeacherReviews[tr.teacher_key]) {
      myTeacherReviews[tr.teacher_key] = toCourseTeacherEvalItem(tr, userId, todayISO, false, false)
    }
  }

  return {
    courseCode: effectiveCode,
    courseKey: effectiveKey,
    displayName,
    eligibility: {
      verified,
      canReviewCourse: verified && window.canCreate,
      canReviewTeachers: Array.from(teacherSet),
      termKey: resolvedTermKey,
      termLabel: resolvedTermLabel,
      window,
      autoScoreBand,
      myCourseReview: myCourseRow ? toCourseEvalItem(myCourseRow, userId, todayISO, false, false) : null,
      myTeacherReviews
    }
  }
}

function isEditableByAuthor(
  row: { user_id: number; status: EvaluationStatus; edit_deadline: string },
  viewerId: number,
  todayISO: string
): boolean {
  if (row.user_id !== viewerId) return false
  if (row.status === 'admin_hidden') return false
  if (row.edit_deadline && todayISO > row.edit_deadline) return false
  return true
}

function toCourseEvalItem(
  r: CourseEvalRow,
  viewerId: number,
  todayISO: string,
  votedByMe: boolean,
  reportedByMe: boolean
): CourseEvalPublicItem {
  return {
    id: r.id,
    targetType: 'course',
    authorLabel: '匿名同学',
    termKey: r.term_key,
    termLabel: r.term_label || r.term_key,
    teacherKey: r.teacher_key,
    teacherName: r.teacher_name,
    overallScore: r.overall_score,
    gainScore: r.gain_score,
    workloadScore: r.workload_score,
    tags: parseTagsJson(r.tags),
    comment: r.comment,
    scoreBand: r.score_band ?? null,
    status: r.status,
    helpfulCount: r.helpful_count,
    votedByMe,
    reportedByMe,
    isMine: r.user_id === viewerId,
    canEditMine: isEditableByAuthor(r, viewerId, todayISO),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function toCourseTeacherEvalItem(
  r: TeacherEvalRow,
  viewerId: number,
  todayISO: string,
  votedByMe: boolean,
  reportedByMe: boolean
): TeacherEvalPublicItem {
  return {
    id: r.id,
    targetType: 'teacher',
    authorLabel: '匿名同学',
    courseCode: r.course_code,
    courseKey: r.course_key,
    courseName: r.course_name,
    teacherKey: r.teacher_key,
    teacherName: r.teacher_name,
    termKey: r.term_key,
    termLabel: r.term_label || r.term_key,
    overallScore: r.overall_score,
    clarityScore: r.clarity_score,
    gradingScore: r.grading_score,
    tags: parseTagsJson(r.tags),
    comment: r.comment,
    scoreBand: r.score_band ?? null,
    status: r.status,
    helpfulCount: r.helpful_count,
    votedByMe,
    reportedByMe,
    isMine: r.user_id === viewerId,
    canEditMine: isEditableByAuthor(r, viewerId, todayISO),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function fetchUserTargetFlags(
  userId: number,
  targetType: EvaluationTargetType,
  ids: number[]
): { votedIds: Set<number>; reportedIds: Set<number> } {
  const votedIds = new Set<number>()
  const reportedIds = new Set<number>()
  if (ids.length === 0) return { votedIds, reportedIds }
  const placeholders = ids.map(() => '?').join(',')
  const voteRows = db
    .prepare(
      `SELECT target_id FROM evaluation_votes
       WHERE target_type = ? AND user_id = ? AND target_id IN (${placeholders})`
    )
    .all(targetType, userId, ...ids) as { target_id: number }[]
  for (const r of voteRows) votedIds.add(r.target_id)

  const reportRows = db
    .prepare(
      `SELECT target_id FROM evaluation_reports
       WHERE target_type = ? AND reporter_id = ? AND target_id IN (${placeholders})`
    )
    .all(targetType, userId, ...ids) as { target_id: number }[]
  for (const r of reportRows) reportedIds.add(r.target_id)

  return { votedIds, reportedIds }
}

/** 1) 查询课程聚合口碑、教师分项均分、当前用户资格与评价列表 */
export function getCourseEvaluations(
  viewerId: number,
  query: {
    courseCode?: string
    courseName?: string
    teacher?: string
    termKey?: string
    sort?: string
    limit?: number
    offset?: number
  },
  todayISO: string = toISODate(new Date())
) {
  const resolved = resolveCourseEligibility(
    viewerId,
    {
      courseCode: query.courseCode,
      courseName: query.courseName,
      teacherName: query.teacher,
      termKey: query.termKey
    },
    todayISO
  )

  const match = courseMatchSql(resolved.courseCode, resolved.courseKey)
  const sort: EvaluationSort = query.sort === 'newest' ? 'newest' : 'helpful'
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(query.limit) || 20)))
  const offset = Math.max(0, Math.trunc(Number(query.offset) || 0))
  const orderSql = sort === 'newest' ? 'created_at DESC, id DESC' : 'helpful_count DESC, created_at DESC, id DESC'

  const allVisibleCourseRows = db
    .prepare(
      `SELECT * FROM course_evaluations
       WHERE ${match.sql} AND status = 'visible'
       ORDER BY ${orderSql}`
    )
    .all(...match.params) as unknown as CourseEvalRow[]

  let sumOverall = 0
  let sumGain = 0
  let sumWorkload = 0
  for (const r of allVisibleCourseRows) {
    sumOverall += r.overall_score
    sumGain += r.gain_score
    sumWorkload += r.workload_score
  }
  const total = allVisibleCourseRows.length
  const summary = {
    count: total,
    avgOverall: round1(sumOverall, total),
    avgGain: round1(sumGain, total),
    avgWorkload: round1(sumWorkload, total),
    topTags: buildTopTags(allVisibleCourseRows)
  }

  const allVisibleTeacherRows = db
    .prepare(
      `SELECT * FROM teacher_evaluations
       WHERE ${match.sql} AND status = 'visible'
       ORDER BY ${orderSql}`
    )
    .all(...match.params) as unknown as TeacherEvalRow[]

  const teacherAgg = new Map<
    string,
    {
      teacherKey: string
      teacherName: string
      count: number
      sumOverall: number
      sumClarity: number
      sumGrading: number
    }
  >()
  for (const r of allVisibleTeacherRows) {
    const entry = teacherAgg.get(r.teacher_key) ?? {
      teacherKey: r.teacher_key,
      teacherName: r.teacher_name || r.teacher_key,
      count: 0,
      sumOverall: 0,
      sumClarity: 0,
      sumGrading: 0
    }
    entry.count++
    entry.sumOverall += r.overall_score
    entry.sumClarity += r.clarity_score
    entry.sumGrading += r.grading_score
    teacherAgg.set(r.teacher_key, entry)
  }
  const teacherSummaries = Array.from(teacherAgg.values())
    .map((t) => ({
      teacherKey: t.teacherKey,
      teacherName: t.teacherName,
      count: t.count,
      avgOverall: round1(t.sumOverall, t.count),
      avgClarity: round1(t.sumClarity, t.count),
      avgGrading: round1(t.sumGrading, t.count)
    }))
    .sort((a, b) => b.count - a.count || b.avgOverall - a.avgOverall)

  const pagedRows = allVisibleCourseRows.slice(offset, offset + limit)
  const flags = fetchUserTargetFlags(
    viewerId,
    'course',
    pagedRows.map((r) => r.id)
  )
  const items = pagedRows.map((r) =>
    toCourseEvalItem(r, viewerId, todayISO, flags.votedIds.has(r.id), flags.reportedIds.has(r.id))
  )

  /* 教师评价与课程评价各自分页：共用 offset 但互不影响，
     且标记查询只覆盖当前页，避免全量 rows 拉进 IN 列表。 */
  const pagedTeacherRows = allVisibleTeacherRows.slice(offset, offset + limit)
  const teacherFlags = fetchUserTargetFlags(
    viewerId,
    'teacher',
    pagedTeacherRows.map((r) => r.id)
  )
  const teacherItems = pagedTeacherRows.map((r) =>
    toCourseTeacherEvalItem(
      r,
      viewerId,
      todayISO,
      teacherFlags.votedIds.has(r.id),
      teacherFlags.reportedIds.has(r.id)
    )
  )

  return {
    course: {
      courseCode: resolved.courseCode,
      courseKey: resolved.courseKey,
      displayName: resolved.displayName
    },
    summary,
    teacherSummaries,
    eligibility: resolved.eligibility,
    items,
    teacherItems,
    total,
    teacherTotal: allVisibleTeacherRows.length
  }
}

/** 2) 查询教师跨课程聚合口碑 */
export function getTeacherEvaluations(
  viewerId: number,
  query: {
    teacherKey: string
    courseKey?: string
    sort?: string
    limit?: number
    offset?: number
  },
  todayISO: string = toISODate(new Date())
) {
  const teacherKey = normalizeTeacherKey(query.teacherKey)
  if (!teacherKey) throw new HttpError(400, '缺少有效的教师姓名')

  const sort: EvaluationSort = query.sort === 'newest' ? 'newest' : 'helpful'
  const limit = Math.min(50, Math.max(1, Math.trunc(Number(query.limit) || 20)))
  const offset = Math.max(0, Math.trunc(Number(query.offset) || 0))
  const orderSql = sort === 'newest' ? 'created_at DESC, id DESC' : 'helpful_count DESC, created_at DESC, id DESC'

  const allRows = db
    .prepare(
      `SELECT * FROM teacher_evaluations
       WHERE teacher_key = ? AND status = 'visible'
       ORDER BY ${orderSql}`
    )
    .all(teacherKey) as unknown as TeacherEvalRow[]

  let sumOverall = 0
  let sumClarity = 0
  let sumGrading = 0
  const byCourse = new Map<
    string,
    { courseKey: string; courseCode: string; courseName: string; count: number; sumOverall: number }
  >()

  for (const r of allRows) {
    sumOverall += r.overall_score
    sumClarity += r.clarity_score
    sumGrading += r.grading_score
    const ce = byCourse.get(r.course_key) ?? {
      courseKey: r.course_key,
      courseCode: r.course_code,
      courseName: r.course_name,
      count: 0,
      sumOverall: 0
    }
    if (!ce.courseCode && r.course_code) ce.courseCode = r.course_code
    ce.count++
    ce.sumOverall += r.overall_score
    byCourse.set(r.course_key, ce)
  }

  const courseKeyFilter = query.courseKey ? normalizeCourseIdentity({ courseName: query.courseKey }).courseKey : ''
  const filteredRows = courseKeyFilter ? allRows.filter((r) => r.course_key === courseKeyFilter) : allRows
  const pagedRows = filteredRows.slice(offset, offset + limit)
  const flags = fetchUserTargetFlags(
    viewerId,
    'teacher',
    pagedRows.map((r) => r.id)
  )

  return {
    teacher: {
      teacherKey,
      teacherName: allRows[0]?.teacher_name || teacherKey
    },
    summary: {
      count: allRows.length,
      avgOverall: round1(sumOverall, allRows.length),
      avgClarity: round1(sumClarity, allRows.length),
      avgGrading: round1(sumGrading, allRows.length),
      topTags: buildTopTags(allRows),
      courses: Array.from(byCourse.values())
        .map((c) => ({
          courseKey: c.courseKey,
          courseCode: c.courseCode,
          courseName: c.courseName,
          count: c.count,
          avgOverall: round1(c.sumOverall, c.count)
        }))
        .sort((a, b) => b.count - a.count)
    },
    items: pagedRows.map((r) =>
      toCourseTeacherEvalItem(r, viewerId, todayISO, flags.votedIds.has(r.id), flags.reportedIds.has(r.id))
    ),
    total: filteredRows.length
  }
}

export interface UpsertEvaluationBody {
  courseCode?: unknown
  courseName?: unknown
  teacherName?: unknown
  termKey?: unknown
  termLabel?: unknown
  courseReview?: unknown
  teacherReview?: unknown
}

/** 3) 提交或更新双卡评价（同人同学期同课同师幂等 Upsert） */
export function upsertEvaluation(
  userId: number,
  body: UpsertEvaluationBody,
  todayISO: string = toISODate(new Date())
): {
  ok: true
  courseEvaluationId: number | null
  teacherEvaluationId: number | null
  scoreBand: ScoreBand | null
} {
  if (!body.courseReview && !body.teacherReview) {
    throw new HttpError(400, '请至少填写「课程评价」或「授课老师评价」中的一项')
  }

  const courseCodeRaw = typeof body.courseCode === 'string' ? body.courseCode : ''
  const courseNameRaw = typeof body.courseName === 'string' ? body.courseName : ''
  const teacherNameRaw = typeof body.teacherName === 'string' ? body.teacherName : ''
  const termKeyRaw = typeof body.termKey === 'string' ? body.termKey : ''
  const termLabelRaw = typeof body.termLabel === 'string' ? body.termLabel : ''

  let parsedCourse: {
    overallScore: number
    gainScore: number
    workloadScore: number
    tags: string[]
    comment: string
  } | null = null
  if (body.courseReview !== undefined && body.courseReview !== null) {
    if (typeof body.courseReview !== 'object' || Array.isArray(body.courseReview)) {
      throw new HttpError(400, 'courseReview 格式非法')
    }
    const cr = body.courseReview as Record<string, unknown>
    parsedCourse = {
      overallScore: parseScore(cr.overallScore, '课程综合评分'),
      gainScore: parseScore(cr.gainScore, '课程收获度'),
      workloadScore: parseScore(cr.workloadScore, '任务负担度'),
      tags: parseTags(cr.tags, COURSE_TAG_SET, '课程标签'),
      comment: parseComment(cr.comment)
    }
  }

  let parsedTeacher: {
    overallScore: number
    clarityScore: number
    gradingScore: number
    tags: string[]
    comment: string
  } | null = null
  const teacherKeys = splitTeacherKeys(teacherNameRaw)
  const primaryTeacherKey = teacherKeys[0] ?? ''

  if (body.teacherReview !== undefined && body.teacherReview !== null) {
    if (typeof body.teacherReview !== 'object' || Array.isArray(body.teacherReview)) {
      throw new HttpError(400, 'teacherReview 格式非法')
    }
    if (!primaryTeacherKey) {
      throw new HttpError(400, '缺少有效的授课教师姓名')
    }
    const tr = body.teacherReview as Record<string, unknown>
    parsedTeacher = {
      overallScore: parseScore(tr.overallScore, '教师综合满意度'),
      clarityScore: parseScore(tr.clarityScore, '讲课清晰度'),
      gradingScore: parseScore(tr.gradingScore, '给分友好度'),
      tags: parseTags(tr.tags, TEACHER_TAG_SET, '教师标签'),
      comment: parseComment(tr.comment)
    }
  }

  const resolved = resolveCourseEligibility(
    userId,
    {
      courseCode: courseCodeRaw,
      courseName: courseNameRaw,
      teacherName: teacherNameRaw,
      termKey: termKeyRaw,
      termLabel: termLabelRaw
    },
    todayISO
  )

  const { eligibility } = resolved
  if (!eligibility.verified) {
    throw new HttpError(403, eligibility.window.reason || '仅支持通过教务导入或成绩同步的课程发表评价')
  }
  if (!eligibility.window.canCreate) {
    throw new HttpError(403, eligibility.window.reason || '当前不在课程评价开放时间窗内')
  }

  if (parsedTeacher && !eligibility.canReviewTeachers.includes(primaryTeacherKey)) {
    throw new HttpError(403, `未找到该课程授课教师「${primaryTeacherKey}」的修读凭证`)
  }

  const courseTeacherKey = primaryTeacherKey
  const teacherDisplayName = primaryTeacherKey || teacherNameRaw.trim()
  const effectiveTermKey = eligibility.termKey || 'default'
  const effectiveTermLabel = eligibility.termLabel || effectiveTermKey
  const effectiveCourseEnd = eligibility.window.courseEndDate
  const effectiveEditDeadline = eligibility.window.editDeadline
  const scoreBand = eligibility.autoScoreBand

  let courseEvaluationId: number | null = null
  let teacherEvaluationId: number | null = null

  tx(() => {
    if (parsedCourse) {
      const existing = db
        .prepare(
          `SELECT id, status, edit_deadline FROM course_evaluations
           WHERE user_id = ? AND course_key = ? AND teacher_key = ? AND term_key = ?`
        )
        .get(userId, resolved.courseKey, courseTeacherKey, effectiveTermKey) as
        | { id: number; status: EvaluationStatus; edit_deadline: string }
        | undefined

      if (existing) {
        if (existing.status === 'admin_hidden') {
          throw new HttpError(403, '该评价已被管理员下架，无法修改')
        }
        if (existing.edit_deadline && todayISO > existing.edit_deadline) {
          throw new HttpError(403, `已超过本学期评价修改期限（截止 ${existing.edit_deadline}）`)
        }
        db.prepare(
          `UPDATE course_evaluations
           SET course_code = CASE WHEN ? != '' THEN ? ELSE course_code END,
               course_name = ?,
               teacher_name = ?,
               term_label = ?,
               course_end_date = CASE WHEN course_end_date = '' THEN ? ELSE course_end_date END,
               edit_deadline = CASE WHEN edit_deadline = '' THEN ? ELSE edit_deadline END,
               overall_score = ?,
               gain_score = ?,
               workload_score = ?,
               tags = ?,
               comment = ?,
               score_band = COALESCE(?, score_band),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          resolved.courseCode,
          resolved.courseCode,
          resolved.displayName,
          teacherDisplayName,
          effectiveTermLabel,
          effectiveCourseEnd,
          effectiveEditDeadline,
          parsedCourse.overallScore,
          parsedCourse.gainScore,
          parsedCourse.workloadScore,
          JSON.stringify(parsedCourse.tags),
          parsedCourse.comment,
          scoreBand,
          existing.id
        )
        courseEvaluationId = existing.id
      } else {
        const res = db
          .prepare(
            `INSERT INTO course_evaluations
               (user_id, course_key, course_code, course_name, teacher_key, teacher_name,
                term_key, term_label, course_end_date, edit_deadline,
                overall_score, gain_score, workload_score, tags, comment, score_band)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            userId,
            resolved.courseKey,
            resolved.courseCode,
            resolved.displayName,
            courseTeacherKey,
            teacherDisplayName,
            effectiveTermKey,
            effectiveTermLabel,
            effectiveCourseEnd,
            effectiveEditDeadline,
            parsedCourse.overallScore,
            parsedCourse.gainScore,
            parsedCourse.workloadScore,
            JSON.stringify(parsedCourse.tags),
            parsedCourse.comment,
            scoreBand
          )
        courseEvaluationId = Number(res.lastInsertRowid)
      }
    }

    if (parsedTeacher) {
      const existing = db
        .prepare(
          `SELECT id, status, edit_deadline FROM teacher_evaluations
           WHERE user_id = ? AND teacher_key = ? AND course_key = ? AND term_key = ?`
        )
        .get(userId, primaryTeacherKey, resolved.courseKey, effectiveTermKey) as
        | { id: number; status: EvaluationStatus; edit_deadline: string }
        | undefined

      if (existing) {
        if (existing.status === 'admin_hidden') {
          throw new HttpError(403, '该评价已被管理员下架，无法修改')
        }
        if (existing.edit_deadline && todayISO > existing.edit_deadline) {
          throw new HttpError(403, `已超过本学期评价修改期限（截止 ${existing.edit_deadline}）`)
        }
        db.prepare(
          `UPDATE teacher_evaluations
           SET teacher_name = ?,
               course_code = CASE WHEN ? != '' THEN ? ELSE course_code END,
               course_name = ?,
               term_label = ?,
               course_end_date = CASE WHEN course_end_date = '' THEN ? ELSE course_end_date END,
               edit_deadline = CASE WHEN edit_deadline = '' THEN ? ELSE edit_deadline END,
               overall_score = ?,
               clarity_score = ?,
               grading_score = ?,
               tags = ?,
               comment = ?,
               score_band = COALESCE(?, score_band),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          teacherDisplayName,
          resolved.courseCode,
          resolved.courseCode,
          resolved.displayName,
          effectiveTermLabel,
          effectiveCourseEnd,
          effectiveEditDeadline,
          parsedTeacher.overallScore,
          parsedTeacher.clarityScore,
          parsedTeacher.gradingScore,
          JSON.stringify(parsedTeacher.tags),
          parsedTeacher.comment,
          scoreBand,
          existing.id
        )
        teacherEvaluationId = existing.id
      } else {
        const res = db
          .prepare(
            `INSERT INTO teacher_evaluations
               (user_id, teacher_key, teacher_name, course_key, course_code, course_name,
                term_key, term_label, course_end_date, edit_deadline,
                overall_score, clarity_score, grading_score, tags, comment, score_band)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            userId,
            primaryTeacherKey,
            teacherDisplayName,
            resolved.courseKey,
            resolved.courseCode,
            resolved.displayName,
            effectiveTermKey,
            effectiveTermLabel,
            effectiveCourseEnd,
            effectiveEditDeadline,
            parsedTeacher.overallScore,
            parsedTeacher.clarityScore,
            parsedTeacher.gradingScore,
            JSON.stringify(parsedTeacher.tags),
            parsedTeacher.comment,
            scoreBand
          )
        teacherEvaluationId = Number(res.lastInsertRowid)
      }
    }
  })

  return {
    ok: true,
    courseEvaluationId,
    teacherEvaluationId,
    scoreBand
  }
}

function tableNameOf(targetType: EvaluationTargetType): 'course_evaluations' | 'teacher_evaluations' {
  return targetType === 'course' ? 'course_evaluations' : 'teacher_evaluations'
}

/** 4) 删除本人评价（受 edit_deadline 与 admin_hidden 约束；同事务级联清理多态投票和举报） */
export function deleteEvaluation(
  userId: number,
  rawTargetType: unknown,
  rawId: unknown,
  todayISO: string = toISODate(new Date())
): { ok: true } {
  const targetType = parseTargetType(rawTargetType)
  const id = parsePositiveId(rawId)
  const table = tableNameOf(targetType)

  tx(() => {
    const row = db
      .prepare(`SELECT id, user_id, status, edit_deadline FROM ${table} WHERE id = ?`)
      .get(id) as { id: number; user_id: number; status: EvaluationStatus; edit_deadline: string } | undefined
    if (!row) throw new HttpError(404, '评价不存在')
    if (row.user_id !== userId) throw new HttpError(403, '无权删除他人评价')
    if (row.status === 'admin_hidden') throw new HttpError(403, '已被管理员下架的评价不可删除')
    if (row.edit_deadline && todayISO > row.edit_deadline) {
      throw new HttpError(403, `已超过本学期评价修改期限（截止 ${row.edit_deadline}）`)
    }

    db.prepare(`DELETE FROM evaluation_votes WHERE target_type = ? AND target_id = ?`).run(targetType, id)
    db.prepare(`DELETE FROM evaluation_reports WHERE target_type = ? AND target_id = ?`).run(targetType, id)
    db.prepare(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`).run(id, userId)
  })

  return { ok: true }
}

/** 5) 「有用」投票切换（每人每条限 1 票，禁止自赞） */
export function toggleEvaluationVote(
  userId: number,
  rawTargetType: unknown,
  rawId: unknown
): { ok: true; voted: boolean; helpfulCount: number } {
  const targetType = parseTargetType(rawTargetType)
  const id = parsePositiveId(rawId)
  const table = tableNameOf(targetType)

  let voted = false
  let helpfulCount = 0

  tx(() => {
    const row = db
      .prepare(`SELECT id, user_id, status, helpful_count FROM ${table} WHERE id = ?`)
      .get(id) as { id: number; user_id: number; status: EvaluationStatus; helpful_count: number } | undefined
    if (!row) throw new HttpError(404, '评价不存在')
    if (row.status !== 'visible') throw new HttpError(400, '该评价当前不可见，无法投票')
    if (row.user_id === userId) throw new HttpError(400, '不能给自己的评价点赞')

    const existing = db
      .prepare(`SELECT 1 FROM evaluation_votes WHERE target_type = ? AND target_id = ? AND user_id = ?`)
      .get(targetType, id, userId)

    if (existing) {
      db.prepare(`DELETE FROM evaluation_votes WHERE target_type = ? AND target_id = ? AND user_id = ?`).run(
        targetType,
        id,
        userId
      )
      db.prepare(`UPDATE ${table} SET helpful_count = MAX(0, helpful_count - 1) WHERE id = ?`).run(id)
      voted = false
    } else {
      db.prepare(`INSERT INTO evaluation_votes (target_type, target_id, user_id) VALUES (?, ?, ?)`).run(
        targetType,
        id,
        userId
      )
      db.prepare(`UPDATE ${table} SET helpful_count = helpful_count + 1 WHERE id = ?`).run(id)
      voted = true
    }
    const updated = db.prepare(`SELECT helpful_count FROM ${table} WHERE id = ?`).get(id) as { helpful_count: number }
    helpfulCount = updated.helpful_count
  })

  return { ok: true, voted, helpfulCount }
}

/** 6) 举报评价（每人每条限 1 次，不同真实用户达 3 人自动置为 auto_hidden） */
export function reportEvaluation(
  userId: number,
  rawTargetType: unknown,
  rawId: unknown,
  body: { reason?: unknown; detail?: unknown }
): { ok: true; reportCount: number; status: EvaluationStatus } {
  const targetType = parseTargetType(rawTargetType)
  const id = parsePositiveId(rawId)
  const reason = String(body.reason ?? '').trim()
  if (!REPORT_REASON_SET.has(reason)) {
    throw new HttpError(400, '举报原因需为 abuse / privacy / spam / inaccurate / other')
  }
  const detail = String(body.detail ?? '').trim()
  if (detail.length > MAX_REPORT_DETAIL_LENGTH) {
    throw new HttpError(400, `补充说明不能超过 ${MAX_REPORT_DETAIL_LENGTH} 字`)
  }

  const table = tableNameOf(targetType)
  let reportCount = 0
  let status: EvaluationStatus = 'visible'

  tx(() => {
    const row = db
      .prepare(`SELECT id, user_id, status, report_count FROM ${table} WHERE id = ?`)
      .get(id) as { id: number; user_id: number; status: EvaluationStatus; report_count: number } | undefined
    if (!row) throw new HttpError(404, '评价不存在')
    if (row.user_id === userId) throw new HttpError(400, '不能举报自己的评价')
    if (row.status !== 'visible') throw new HttpError(400, '该评价当前不可见，无法举报')

    const dup = db
      .prepare(`SELECT 1 FROM evaluation_reports WHERE target_type = ? AND target_id = ? AND reporter_id = ?`)
      .get(targetType, id, userId)
    if (dup) throw new HttpError(409, '你已经举报过该评价')

    db.prepare(
      `INSERT INTO evaluation_reports (target_type, target_id, reporter_id, reason, detail, status)
       VALUES (?, ?, ?, ?, ?, 'open')`
    ).run(targetType, id, userId, reason, detail)

    /* 以工单表实时计数为准，不信任评价表里的缓存值：
       历史数据或审核裁决可能让缓存失真，实时统计同时让计数自愈。 */
    const active = db
      .prepare(
        `SELECT COUNT(*) AS n FROM evaluation_reports
         WHERE target_type = ? AND target_id = ? AND status IN ('open', 'actioned')`
      )
      .get(targetType, id) as { n: number }
    reportCount = active.n
    status = row.status
    if (reportCount >= REPORT_HIDE_THRESHOLD && row.status === 'visible') {
      status = 'auto_hidden'
      db.prepare(`UPDATE ${table} SET report_count = ?, status = 'auto_hidden', updated_at = datetime('now') WHERE id = ?`).run(
        reportCount,
        id
      )
    } else {
      db.prepare(`UPDATE ${table} SET report_count = ? WHERE id = ?`).run(reportCount, id)
    }
  })

  return { ok: true, reportCount, status }
}

/* ==================== 管理员审核队列与裁决 ==================== */

interface ReportRow {
  id: number
  target_type: EvaluationTargetType
  target_id: number
  reporter_id: number
  reason: ReportReason
  detail: string
  status: 'open' | 'dismissed' | 'actioned'
  handled_by: number | null
  handled_at: string | null
  created_at: string
}

export function listEvaluationReports(query: {
  status?: string
  targetType?: string
  limit?: number
  offset?: number
}) {
  const status = query.status && ['open', 'dismissed', 'actioned'].includes(query.status) ? query.status : 'open'
  const targetType =
    query.targetType === 'course' || query.targetType === 'teacher' ? query.targetType : undefined
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(query.limit) || 30)))
  const offset = Math.max(0, Math.trunc(Number(query.offset) || 0))

  const where: string[] = ['status = ?']
  const params: SQLInputValue[] = [status]
  if (targetType) {
    where.push('target_type = ?')
    params.push(targetType)
  }

  const whereSql = where.join(' AND ')
  const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM evaluation_reports WHERE ${whereSql}`).get(...params) as {
    c: number
  }
  const rows = db
    .prepare(
      `SELECT id, target_type, target_id, reporter_id, reason, detail, status, handled_by, handled_at, created_at
       FROM evaluation_reports
       WHERE ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset) as unknown as ReportRow[]

  const courseIds = Array.from(new Set(rows.filter((r) => r.target_type === 'course').map((r) => r.target_id)))
  const teacherIds = Array.from(new Set(rows.filter((r) => r.target_type === 'teacher').map((r) => r.target_id)))

  const courseMap = new Map<number, CourseEvalRow>()
  if (courseIds.length > 0) {
    const ph = courseIds.map(() => '?').join(',')
    const cRows = db.prepare(`SELECT * FROM course_evaluations WHERE id IN (${ph})`).all(...courseIds) as unknown as CourseEvalRow[]
    for (const c of cRows) courseMap.set(c.id, c)
  }

  const teacherMap = new Map<number, TeacherEvalRow>()
  if (teacherIds.length > 0) {
    const ph = teacherIds.map(() => '?').join(',')
    const tRows = db.prepare(`SELECT * FROM teacher_evaluations WHERE id IN (${ph})`).all(...teacherIds) as unknown as TeacherEvalRow[]
    for (const t of tRows) teacherMap.set(t.id, t)
  }

  const items = rows.map((r) => {
    const target =
      r.target_type === 'course' ? courseMap.get(r.target_id) : teacherMap.get(r.target_id)
    return {
      id: r.id,
      targetType: r.target_type,
      targetId: r.target_id,
      reason: r.reason,
      detail: r.detail,
      status: r.status,
      handledBy: r.handled_by,
      handledAt: r.handled_at,
      createdAt: r.created_at,
      target: target
        ? {
            courseCode: target.course_code,
            courseName: target.course_name,
            teacherName: target.teacher_name,
            termLabel: target.term_label || target.term_key,
            overallScore: target.overall_score,
            tags: parseTagsJson(target.tags),
            comment: target.comment,
            evalStatus: target.status,
            reportCount: target.report_count,
            moderationNote: target.moderation_note
          }
        : null
    }
  })

  return { items, total: totalRow.c }
}

/** 管理员审核裁决：hide（下架并发站内信）| restore（恢复公开）| dismiss（驳回待处理举报） */
export function moderateEvaluation(
  adminId: number,
  rawTargetType: unknown,
  rawId: unknown,
  body: { action?: unknown; note?: unknown }
): { ok: true; status: EvaluationStatus } {
  const targetType = parseTargetType(rawTargetType)
  const id = parsePositiveId(rawId)
  const action = String(body.action ?? '').trim() as ModerationAction
  if (!(MODERATION_ACTIONS as readonly string[]).includes(action)) {
    throw new HttpError(400, '审核动作需为 hide / restore / dismiss')
  }
  const note = String(body.note ?? '').trim()
  if (note.length > MAX_MODERATION_NOTE_LENGTH) {
    throw new HttpError(400, `审核备注不能超过 ${MAX_MODERATION_NOTE_LENGTH} 字`)
  }

  const table = tableNameOf(targetType)
  let authorUserId = 0
  let courseName = ''
  let teacherName = ''
  let nextStatus: EvaluationStatus = 'visible'

  tx(() => {
    const row = db
      .prepare(`SELECT id, user_id, course_name, teacher_name, status FROM ${table} WHERE id = ?`)
      .get(id) as
      | { id: number; user_id: number; course_name: string; teacher_name: string; status: EvaluationStatus }
      | undefined
    if (!row) throw new HttpError(404, '评价不存在')

    authorUserId = row.user_id
    courseName = row.course_name
    teacherName = row.teacher_name

    /* report_count 是工单数的缓存，必须随裁决同步复位：否则「驳回举报」后评价一恢复
       公开，下一次举报就在旧计数上叠加（3+1），立刻再次自动折叠，驳回形同虚设。 */
    const clearAllReports = () => {
      db.prepare(
        `UPDATE evaluation_reports
         SET status = 'dismissed', handled_by = ?, handled_at = datetime('now')
         WHERE target_type = ? AND target_id = ? AND status != 'dismissed'`
      ).run(adminId, targetType, id)
      db.prepare(`UPDATE ${table} SET report_count = 0 WHERE id = ?`).run(id)
    }

    if (action === 'hide') {
      nextStatus = 'admin_hidden'
      db.prepare(
        `UPDATE ${table}
         SET status = 'admin_hidden', moderated_by = ?, moderation_note = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(adminId, note, id)
      db.prepare(
        `UPDATE evaluation_reports
         SET status = 'actioned', handled_by = ?, handled_at = datetime('now')
         WHERE target_type = ? AND target_id = ? AND status = 'open'`
      ).run(adminId, targetType, id)
      const active = db
        .prepare(
          `SELECT COUNT(*) AS n FROM evaluation_reports
           WHERE target_type = ? AND target_id = ? AND status IN ('open', 'actioned')`
        )
        .get(targetType, id) as { n: number }
      db.prepare(`UPDATE ${table} SET report_count = ? WHERE id = ?`).run(active.n, id)
    } else if (action === 'restore') {
      nextStatus = 'visible'
      db.prepare(
        `UPDATE ${table}
         SET status = 'visible', moderated_by = ?, moderation_note = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(adminId, note, id)
      clearAllReports()
    } else {
      nextStatus = row.status === 'auto_hidden' ? 'visible' : row.status
      if (row.status === 'auto_hidden') {
        db.prepare(
          `UPDATE ${table}
           SET status = 'visible', moderated_by = ?, moderation_note = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(adminId, note, id)
      }
      clearAllReports()
    }
  })

  if (action === 'hide' && authorUserId > 0) {
    try {
      const targetDesc =
        targetType === 'teacher' && teacherName ? `${courseName}（${teacherName}）` : courseName
      const title = `你的评价「${targetDesc}」已被管理员下架`
      const msgBody = note
        ? `你发布的${targetType === 'course' ? '课程' : '教师'}评价因违规已被管理员下架，原因：${note}。`
        : `你发布的${targetType === 'course' ? '课程' : '教师'}评价因不符合社区规范已被管理员下架。`
      sendMessage(authorUserId, 'system', title, msgBody)
    } catch (e) {
      console.warn(`[eval] 审核下架站内信投递失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return { ok: true, status: nextStatus }
}
