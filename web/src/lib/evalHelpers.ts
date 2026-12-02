import type { Course, Grade } from '../types'

const UNKNOWN_TEACHERS = new Set(['', '未知', '未知教师', '待定', '无', '-', '—', '--'])

/**
 * 清理教务成绩课名前后缀（与 server/src/courseIdentity.ts cleanGradeCourseName、
 * GradesApp.tsx displayName 保持同一口径）。
 */
export function cleanGradeDisplayName(raw: string): string {
  const s = raw.trim()
  if (s.length <= 12) return s
  return s.slice(8, s.length - 4).trim() || s
}

/**
 * 拆分并清洗多教师字段（与 server/src/courseIdentity.ts splitTeacherKeys 同一口径）。
 */
export function splitTeacherNames(raw: string | null | undefined): string[] {
  const parts = String(raw ?? '').split(/[/／、,，;；|｜&]+/)
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    const t = part.replace(/\s+/g, ' ').trim()
    if (!t || UNKNOWN_TEACHERS.has(t) || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

/**
 * 由教务成绩的 courseYear + semester 推导与服务端一致的 termKey / termLabel。
 */
export function gradeTermIdentity(
  courseYear: string,
  semester: string
): { termKey: string; termLabel: string } {
  const yMatch = /(\d{4})\D+(\d{4})/.exec(courseYear) ?? /(\d{4})/.exec(courseYear)
  const semRaw = semester.trim()
  const semNum =
    semRaw === '1' || /(?:^|\D)1(?:\D|$)|一|秋|上/.test(semRaw)
      ? '1'
      : semRaw === '2' || /(?:^|\D)2(?:\D|$)|二|春|下/.test(semRaw)
        ? '2'
        : semRaw === '3' || /(?:^|\D)3(?:\D|$)|三|暑|夏/.test(semRaw)
          ? '3'
          : semRaw

  if (yMatch) {
    const y1 = Number(yMatch[1])
    const y2 = yMatch[2] ? Number(yMatch[2]) : y1 + 1
    const yearPair = `${y1}-${y2}`
    const seasonLabel = semNum === '1' ? '秋' : semNum === '2' ? '春' : semNum === '3' ? '暑' : semRaw
    return {
      termKey: semNum ? `${yearPair}-${semNum}` : yearPair,
      termLabel: seasonLabel ? `${yearPair} ${seasonLabel}` : yearPair
    }
  }
  const raw = [courseYear.trim(), semRaw].filter(Boolean).join('-')
  return { termKey: raw, termLabel: raw }
}

/** 评价创建时间短格式化：YYYY-MM-DD HH:MM -> YYYY-MM-DD */
export function formatEvalDate(raw: string): string {
  const s = String(raw ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  return s
}

/** 打开课程详情弹窗的来源描述（课表课程或成绩条目） */
export type CourseDetailSubject =
  | { source: 'course'; course: Course; termId?: string }
  | { source: 'grade'; grade: Grade }
