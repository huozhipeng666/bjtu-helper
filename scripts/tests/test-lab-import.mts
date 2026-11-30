/**
 * 实验 → 课表 / DDL 的**落库**回归：npx tsx scripts/test-lab-import.mts
 *
 * 为什么要有这一层（单测已经覆盖了"算得对不对"，这里覆盖"写进去对不对"）：
 *   ① INSERT 的列数与占位符必须与 courses/tasks 的真实表结构一致 —— 这类错误
 *      在类型检查里看不出来，只会在用户点按钮的那一刻抛 SQLITE_ERROR；
 *   ② 幂等去重是**用户会连点**的按钮，重复点必须不产生重复条目；
 *   ③ credits / weeks 这些"实验用不到的列"要显式写 NULL，不能靠默认值碰运气。
 *
 * 用临时 DATA_DIR 起一个全新的库，跑完删掉 —— 不碰 server/data 里的真实数据。
 * ⚠️ DATA_DIR 必须在 import db.ts **之前**设置，所以下面用动态 import。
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

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-lab-import-'))
process.env.DATA_DIR = dataDir

const { db, createGuestUser, getSettings, setSettings } = await import('../../server/src/db')
const { buildCourseDraft, buildTaskDraft } = await import('../../server/src/labToSchedule')
const { applyLabDrafts } = await import('../../server/src/labImport')

/** epoch 秒（UTC+8 当天零点） */
function secOf(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d, 0, 0) / 1000) - 8 * 3600
}

const user = createGuestUser()
const baseSettings = getSettings(user.id)
const settings = {
  ...baseSettings,
  semester: { name: '2026-2027 学年 秋季学期', startDate: '2026-09-07', totalWeeks: 16 },
  terms: [{ id: '2026-fall', name: '2026-2027 学年 秋季学期', startDate: '2026-09-07', totalWeeks: 16, weeks: null }],
  currentTermId: '2026-fall'
}
setSettings(user.id, settings)

const terms = [{ id: '2026-fall', startDate: '2026-09-07', totalWeeks: 16, weeks: null }]
const palette = ['#4f7cff', '#ff6b6b', '#20c997']

const labs = [
  { name: '分光计', date: secOf(2026, 10, 23), period: 4, location: '物理实验楼 302', teacher: '张老师' },
  { name: '示波器', date: secOf(2026, 10, 30), period: 1, location: '物理实验楼 105', teacher: '李老师' }
]

function draftsOf() {
  const courses = []
  const tasks = []
  for (const lab of labs) {
    const built = buildCourseDraft('physicslab', lab, {
      periods: settings.periods,
      terms,
      preferredTermId: '2026-fall',
      palette
    })
    if (!('draft' in built) || !built.draft) throw new Error(`课程草稿生成失败：${lab.name}`)
    courses.push(built.draft)
    tasks.push(buildTaskDraft('physicslab', lab))
  }
  return { courses, tasks }
}

console.log('\n▶ 首次写入')
const { courses, tasks } = draftsOf()
const first = applyLabDrafts(user.id, courses, tasks)
check('课程新增 2 条', first.courses.added === 2 && first.courses.skipped === 0, JSON.stringify(first))
check('DDL 新增 2 条', first.tasks.added === 2 && first.tasks.skipped === 0, JSON.stringify(first))

const courseRows = db.prepare(`SELECT * FROM courses WHERE user_id = ? ORDER BY day_of_week, start_period`).all(user.id) as Record<string, unknown>[]
const taskRows = db.prepare(`SELECT * FROM tasks WHERE user_id = ? ORDER BY due_date`).all(user.id) as Record<string, unknown>[]
check('courses 表实际 2 行', courseRows.length === 2, String(courseRows.length))
check('tasks 表实际 2 行', taskRows.length === 2, String(taskRows.length))

const first1 = courseRows[0] ?? {}
check('课程名带来源前缀', first1.name === '物理实验 · 分光计', String(first1.name))
check('周几 = 周五（2026-10-23）', Number(first1.day_of_week) === 5, String(first1.day_of_week))
check('周次 = 第 7 周（起止相同）', Number(first1.week_start) === 7 && Number(first1.week_end) === 7, `${first1.week_start}~${first1.week_end}`)
check('大节 3~4', Number(first1.start_period) === 3 && Number(first1.end_period) === 4, `${first1.start_period}~${first1.end_period}`)
check('week_type = all', first1.week_type === 'all', String(first1.week_type))
check('归属学期 = 2026-fall', first1.term === '2026-fall', String(first1.term))
check('weeks / credits 显式写 NULL', first1.weeks === null && first1.credits === null, `${first1.weeks} / ${first1.credits}`)
check('地点与教师带过来', first1.location === '物理实验楼 302' && first1.teacher === '张老师')
check('颜色是合法色值', /^#[0-9a-f]{6}$/i.test(String(first1.color)), String(first1.color))

const task1 = taskRows[0] ?? {}
check('DDL 标题带前缀', task1.title === '物理实验 · 分光计', String(task1.title))
check('DDL 类型 other / 状态 pending', task1.type === 'other' && task1.status === 'pending', `${task1.type}/${task1.status}`)
check('DDL 截止时间 = 实验开始（13:00）', task1.due_time === '13:00', String(task1.due_time))
check('DDL 未挂课程（course_id 为 NULL）', task1.course_id === null, String(task1.course_id))

console.log('\n▶ 重复点击（幂等）')
const second = applyLabDrafts(user.id, draftsOf().courses, draftsOf().tasks)
check('第二次课程新增 0、跳过 2', second.courses.added === 0 && second.courses.skipped === 2, JSON.stringify(second))
check('第二次 DDL 新增 0、跳过 2', second.tasks.added === 0 && second.tasks.skipped === 2, JSON.stringify(second))
const afterCourses = (db.prepare(`SELECT COUNT(*) AS c FROM courses WHERE user_id = ?`).get(user.id) as { c: number }).c
const afterTasks = (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE user_id = ?`).get(user.id) as { c: number }).c
check('表里仍然只有 2 条课程', afterCourses === 2, String(afterCourses))
check('表里仍然只有 2 条 DDL', afterTasks === 2, String(afterTasks))

console.log('\n▶ 不同周的同名实验不算重复')
const nextWeek = buildCourseDraft('physicslab', { ...labs[0], date: secOf(2026, 10, 16) }, {
  periods: settings.periods,
  terms,
  preferredTermId: '2026-fall',
  palette
})
const third = applyLabDrafts(user.id, 'draft' in nextWeek && nextWeek.draft ? [nextWeek.draft] : [], [])
check('第 6 周的同一实验被当作新课程写入', third.courses.added === 1, JSON.stringify(third))
check('课程总数变 3', (db.prepare(`SELECT COUNT(*) AS c FROM courses WHERE user_id = ?`).get(user.id) as { c: number }).c === 3)

console.log('\n▶ 空批次不写库')
const empty = applyLabDrafts(user.id, [], [])
check('空批次返回 0/0', empty.courses.added === 0 && empty.tasks.added === 0)

/* ---------------- 取消导入 ----------------
   这段要盯住两件事：
     ① 只删「以平台前缀开头」的行 —— 用户手建的课不能被误删；
     ② course / task 可以分开删，且重复删要返回 0 而不是报错。 */
console.log('\n▶ 取消导入（removeLabDrafts）')
const { removeLabDrafts } = await import('../../server/src/labImport')

/* 手建一门课，名字故意与实验前缀无关，用来验证不会被误删 */
db.prepare(
  `INSERT INTO courses (user_id, name, day_of_week, start_period, end_period) VALUES (?, ?, 1, 1, 2)`
).run(user.id, '高等数学')

const countCourses = () => (db.prepare(`SELECT COUNT(*) AS c FROM courses WHERE user_id = ?`).get(user.id) as { c: number }).c
const countTasks = () => (db.prepare(`SELECT COUNT(*) AS c FROM tasks WHERE user_id = ?`).get(user.id) as { c: number }).c
check('移除前：4 门课 / 2 条 DDL', countCourses() === 4 && countTasks() === 2, `${countCourses()}/${countTasks()}`)

const rmCourseOnly = removeLabDrafts(user.id, 'physicslab', 'course')
check('target=course 只删课程（3 门）', rmCourseOnly.courses === 3 && rmCourseOnly.tasks === 0, JSON.stringify(rmCourseOnly))
check('手建课程未被误删', countCourses() === 1, String(countCourses()))
check('DDL 原封不动', countTasks() === 2, String(countTasks()))

const rmTaskOnly = removeLabDrafts(user.id, 'physicslab', 'task')
check('target=task 只删 DDL（2 条）', rmTaskOnly.courses === 0 && rmTaskOnly.tasks === 2, JSON.stringify(rmTaskOnly))
check('两表都只剩手建的那门课', countCourses() === 1 && countTasks() === 0, `${countCourses()}/${countTasks()}`)

const rmAgain = removeLabDrafts(user.id, 'physicslab', 'both')
check('重复移除返回 0/0（幂等，不报错）', rmAgain.courses === 0 && rmAgain.tasks === 0, JSON.stringify(rmAgain))

/* 演示实验的前缀与物理实验不同，不能互相删到 */
db.prepare(
  `INSERT INTO courses (user_id, name, day_of_week, start_period, end_period) VALUES (?, ?, 1, 1, 2)`
).run(user.id, '演示实验 · 光学')
const rmWrongPlatform = removeLabDrafts(user.id, 'physicslab', 'both')
check('移除物理实验不会碰到演示实验的行', rmWrongPlatform.courses === 0 && countCourses() === 2, JSON.stringify(rmWrongPlatform))
const rmDemo = removeLabDrafts(user.id, 'phydemo', 'both')
check('演示实验按自己的前缀移除', rmDemo.courses === 1 && countCourses() === 1, JSON.stringify(rmDemo))

db.close()
rmSync(dataDir, { recursive: true, force: true })

console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
