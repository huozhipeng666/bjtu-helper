/**
 * 课程评价底座（阶段 1）落库回归：npx tsx scripts/tests/test-eval-credentials.mts
 *
 * 覆盖：
 *   1. db.ts 5 张评价新表与 courses 新列（course_code / source）建表正确；
 *   2. issueVerifiedEnrollmentsFromSchedule 幂等写入、合并跨时段首末课日、拆分多教师；
 *   3. issueVerifiedEnrollmentsFromBksyCourses 签发智慧平台课程凭证；
 *   4. replaceGrades 后调用 syncEvaluationScoreBands：已结课且暂无分段的评价自动回填 score_band，
 *      未结课的评价保持 score_band = NULL。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-eval-stage1-'))
process.env.DATA_DIR = dataDir

const { db, createUser } = await import('../../server/src/db.ts')
const { replaceGrades } = await import('../../server/src/gradesDb.ts')
const {
  issueVerifiedEnrollmentsFromBksyCourses,
  issueVerifiedEnrollmentsFromSchedule,
  syncEvaluationScoreBands
} = await import('../../server/src/evaluations.ts')

const user = await createUser('24120001', 'StrongPass123!', 'user')

const term = {
  id: '2026-fall',
  name: '2026 秋',
  startDate: '2026-09-07',
  totalWeeks: 16,
  weeks: null
}

console.log('\n▶ 课表凭证签发与跨时段日期合并')
{
  const count = issueVerifiedEnrollmentsFromSchedule(
    user.id,
    'bksy',
    [
      {
        name: '大学物理（A)Ⅱ',
        teacher: '王伶俐 / 孙晚华',
        courseCode: 'M108002B',
        dayOfWeek: 1,
        weekStart: 1,
        weekEnd: 8,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8]
      },
      {
        name: '大学物理（A)Ⅱ',
        teacher: '王伶俐',
        courseCode: 'M108002B',
        dayOfWeek: 5,
        weekStart: 9,
        weekEnd: 16,
        weeks: [9, 10, 11, 12, 13, 14, 15, 16]
      },
      {
        name: '体育',
        teacher: '未知教师',
        courseCode: '',
        dayOfWeek: 3,
        weekStart: 1,
        weekEnd: 16,
        weeks: null
      }
    ],
    term
  )
  check('生成 3 条凭证（王伶俐 / 孙晚华 + 体育空教师）', count === 3, String(count))

  const rows = db
    .prepare(`SELECT course_code, course_key, teacher_key, course_start_date, course_end_date FROM verified_enrollments WHERE user_id = ? ORDER BY teacher_key`)
    .all(user.id) as { course_code: string; course_key: string; teacher_key: string; course_start_date: string; course_end_date: string }[]

  const wang = rows.find((r) => r.teacher_key === '王伶俐')
  check('王伶俐保留课号且合并第 1 周周一到第 16 周周五', wang?.course_code === 'M108002B' && wang.course_start_date === '2026-09-07' && wang.course_end_date === '2026-12-25', JSON.stringify(wang))

  const sun = rows.find((r) => r.teacher_key === '孙晚华')
  check('孙晚华独立拆行签发凭证', !!sun && sun.course_key === '大学物理(A)II', JSON.stringify(sun))

  const pe = rows.find((r) => r.course_key === '体育')
  check('未知教师存为空 teacher_key 仅作课程凭证', pe?.teacher_key === '', JSON.stringify(pe))

  // 重复签发应保持幂等行数不变
  issueVerifiedEnrollmentsFromSchedule(user.id, 'bksy', [
    { name: '大学物理(A)II', teacher: '王伶俐', courseCode: 'M108002B', dayOfWeek: 1, weekStart: 1, weekEnd: 16 }
  ], term)
  const totalAfter = (db.prepare(`SELECT COUNT(*) AS c FROM verified_enrollments WHERE user_id = ?`).get(user.id) as { c: number }).c
  check('重复导入不产生重复凭证', totalAfter === 3, String(totalAfter))
}

console.log('\n▶ BKSY 课程列表凭证签发')
{
  const n = issueVerifiedEnrollmentsFromBksyCourses(
    user.id,
    [{ courseNum: 'B020101B', name: '高等数学 A', teacherName: '张老师' }],
    { name: '2026-2027 第一学期', beginDate: '2026-09-07', endDate: '2026-12-27' },
    term
  )
  check('BKSY 列表签发 1 条凭证', n === 1, String(n))
}

console.log('\n▶ 结课后同步成绩自动回填 score_band')
{
  // 插入两条先评后出分的评价：一条已结课（2026-12-25）、一条未结课（2027-01-20）
  db.prepare(
    `INSERT INTO course_evaluations
       (user_id, course_key, course_code, course_name, teacher_key, teacher_name, term_key, term_label,
        course_end_date, edit_deadline, overall_score, gain_score, workload_score, score_band)
     VALUES (?, '大学物理(A)II', 'M108002B', '大学物理（A)Ⅱ', '王伶俐', '王伶俐', '2026-2027-1', '2026 秋',
             '2026-12-25', '2027-02-20', 5, 5, 3, NULL)`
  ).run(user.id)

  db.prepare(
    `INSERT INTO teacher_evaluations
       (user_id, teacher_key, teacher_name, course_key, course_code, course_name, term_key, term_label,
        course_end_date, edit_deadline, overall_score, clarity_score, grading_score, score_band)
     VALUES (?, '王伶俐', '王伶俐', '大学物理(A)II', 'M108002B', '大学物理（A)Ⅱ', '2026-2027-1', '2026 秋',
             '2026-12-25', '2027-02-20', 5, 5, 4, NULL)`
  ).run(user.id)

  db.prepare(
    `INSERT INTO course_evaluations
       (user_id, course_key, course_code, course_name, teacher_key, teacher_name, term_key, term_label,
        course_end_date, edit_deadline, overall_score, gain_score, workload_score, score_band)
     VALUES (?, '高等数学 A', 'B020101B', '高等数学 A', '张老师', '张老师', '2026-2027-1', '2026 秋',
             '2027-01-20', '2027-02-20', 4, 4, 4, NULL)`
  ).run(user.id)

  replaceGrades(user.id, [
    {
      id: 'M108002B|2026-2027|1',
      courseName: 'M108002B大学物理(A)II0101',
      courseTeacher: '王伶俐',
      courseScore: 92,
      scoreText: '92',
      courseCredits: 4,
      courseYear: '2026-2027',
      semester: '1',
      detail: '',
      courseType: 'required',
      courseCode: 'M108002B'
    },
    {
      id: 'B020101B|2026-2027|1',
      courseName: 'B020101B高等数学 A0101',
      courseTeacher: '张老师',
      courseScore: 85,
      scoreText: '85',
      courseCredits: 5,
      courseYear: '2026-2027',
      semester: '1',
      detail: '',
      courseType: 'required',
      courseCode: 'B020101B'
    }
  ])

  const synced = syncEvaluationScoreBands(user.id, '2027-01-05')
  check('仅回填已结课课程与教师评价各 1 条', synced.updatedCourse === 1 && synced.updatedTeacher === 1, JSON.stringify(synced))

  const ce1 = db.prepare(`SELECT score_band FROM course_evaluations WHERE user_id = ? AND course_code = 'M108002B'`).get(user.id) as { score_band: string | null }
  const te1 = db.prepare(`SELECT score_band FROM teacher_evaluations WHERE user_id = ? AND course_code = 'M108002B'`).get(user.id) as { score_band: string | null }
  const ce2 = db.prepare(`SELECT score_band FROM course_evaluations WHERE user_id = ? AND course_code = 'B020101B'`).get(user.id) as { score_band: string | null }
  check('已结课评价自动回填 90+', ce1.score_band === '90+' && te1.score_band === '90+', `${ce1.score_band}/${te1.score_band}`)
  check('未结课评价保持 score_band=NULL', ce2.score_band === null, String(ce2.score_band))
}

db.close()
try { rmSync(dataDir, { recursive: true, force: true }) } catch { /* ignore */ }

console.log(`\n阶段 1 落库回归：${passed} 通过 / ${failures.length} 失败`)
process.exit(failures.length === 0 ? 0 : 1)
