/**
 * 成绩落库与查询（拆分自 grades.ts，保持 grades.ts 纯网络/解析/统计无 DB 依赖）。
 */
import { db, tx } from './db.js'
import type { CourseType, Grade } from './grades.js'

/**
 * 整批替换某用户的成绩。
 *
 * ⚠️ 调用方必须先确认 `fetchGrades().failedCtypes` 为空。
 *    只成功一类就调用本函数，会把另一类历史成绩全部删掉。
 *
 * @returns 落库条数
 */
export function replaceGrades(userId: number, items: Grade[]): number {
  /* 统一走 tx()（见 db.ts）：异常路径上的回滚由它保证，调用方不必再写 catch/ROLLBACK。 */
  tx(() => {
    db.prepare('DELETE FROM grades WHERE user_id = ?').run(userId)
    const stmt = db.prepare(
      `INSERT INTO grades
         (user_id, grade_key, course_name, course_teacher, course_score, score_text,
          course_credits, course_year, semester, detail, course_type, course_code, synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    )
    for (const g of items) {
      stmt.run(
        userId, g.id, g.courseName, g.courseTeacher, g.courseScore, g.scoreText,
        g.courseCredits, g.courseYear, g.semester, g.detail, g.courseType, g.courseCode
      )
    }
  })
  return items.length
}

interface GradeRow {
  id: number
  grade_key: string
  course_name: string
  course_teacher: string
  course_score: number | null
  score_text: string
  course_credits: number | null
  course_year: string
  semester: string
  detail: string
  course_type: string
  course_code: string
}

/** 列出全部成绩（按学年、学期倒序 —— 最近的在最上面） */
export function listGrades(userId: number): Grade[] {
  const rows = db
    .prepare(
      `SELECT id, grade_key, course_name, course_teacher, course_score, score_text,
              course_credits, course_year, semester, detail, course_type, course_code
       FROM grades
       WHERE user_id = ?
       ORDER BY course_year DESC, semester DESC, id ASC`
    )
    .all(userId) as unknown as GradeRow[]

  return rows.map((r) => ({
    id: r.grade_key,
    courseName: r.course_name,
    courseTeacher: r.course_teacher,
    courseScore: r.course_score,
    scoreText: r.score_text,
    courseCredits: r.course_credits,
    courseYear: r.course_year,
    semester: r.semester,
    detail: r.detail,
    courseType: r.course_type as CourseType,
    courseCode: r.course_code
  }))
}

export function hasGrades(userId: number): boolean {
  const r = db.prepare('SELECT 1 FROM grades WHERE user_id = ? LIMIT 1').get(userId)
  return !!r
}
