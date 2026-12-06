/**
 * 考试整表替换的**手动考试保护**回归：npx tsx scripts/tests/test-exam-replace.mts
 *
 * ## 为什么必须有这个脚本
 *
 * 2026-12-06 修的是一个**正在静默丢用户数据**的 bug，它有两条触发路径，
 * 而且两条都不会报错、只在用户翻 DDL 列表时才发现"我加的那场考试不见了"：
 *
 *   ① `replaceExams` 早期是 `DELETE FROM exams WHERE user_id = ?` 无条件全删。
 *      唯一调用点是「从教务导入考试」，于是用户手动添加的考试（source='manual'）
 *      在每次导入时被删光。
 *   ② 就算只删 `source='mis'`，`createExam` 的 `ON CONFLICT DO UPDATE` 里还写着
 *      `source = excluded.source` —— 教务抓回一门与手动考试**同名同日同时段**的考试时，
 *      会把手动那条的 source 悄悄改成 'mis'，于是**第二轮**同步就被删了。
 *      这条路径更隐蔽：第一轮看起来一切正常（只是 source 变了，用户看不见）。
 *
 * 所以这里必须真写手动考试、真跑两轮同步，再断言手动考试仍然存在且 source 没被改写。
 * 只测一轮会漏掉路径 ②。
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

const dataDir = mkdtempSync(join(tmpdir(), 'bjtu-exam-replace-'))
process.env.DATA_DIR = dataDir

const { createGuestUser } = await import('../../server/src/db')
const { createExam, listExams, replaceExams, examToTask } = await import('../../server/src/lib')

const user = createGuestUser()
const userId = user.id

/* ---------------- 场景一：手动考试不被整表替换删掉（路径 ①） ---------------- */

console.log('\n场景一：手动考试在整表替换后依然存在')

// 用户自己手动加了一场考试
createExam(userId, {
  courseName: '线性代数',
  examDate: '2026-12-20',
  startTime: '09:00',
  endTime: '11:00',
  location: '教室 101',
  source: 'manual'
})

// 教务导入两场完全不相干的考试
replaceExams(
  userId,
  [
    { courseName: '高等数学', examDate: '2026-12-15', startTime: '14:00', endTime: '16:00', location: 'A201' },
    { courseName: '数据结构', examDate: '2026-12-18', startTime: '09:00', endTime: '11:00', location: 'B305' }
  ],
  { createDdl: true }
)

let exams = listExams(userId)
const manual = exams.find((e) => e.courseName === '线性代数')
check('手动考试「线性代数」仍然存在', !!manual)
check('手动考试的 source 仍是 manual', manual?.source === 'manual', `实际：${manual?.source}`)
check('手动考试的考场没有被教务数据覆盖', manual?.location === '教室 101', `实际：${manual?.location}`)
check('两场教务考试都已入库', exams.filter((e) => e.source === 'mis').length === 2)

/* ---------------- 场景二：同名同日同时段不夺走手动考试的 source（路径 ②） ---------------- */

console.log('\n场景二：教务抓到同名同日同时段的考试，两轮同步后手动考试仍在')

// 教务抓回一门与手动考试**同名同日同时段**的考试 —— 会撞上 UNIQUE 唯一键
replaceExams(
  userId,
  [
    { courseName: '线性代数', examDate: '2026-12-20', startTime: '09:00', endTime: '11:00', location: '教务抓的考场' },
    { courseName: '高等数学', examDate: '2026-12-15', startTime: '14:00', endTime: '16:00', location: 'A201' }
  ],
  { createDdl: true }
)

exams = listExams(userId)
const collided = exams.find((e) => e.courseName === '线性代数')
check('撞唯一键后手动考试仍然存在', !!collided)
check('撞唯一键后 source 没有被改写成 mis', collided?.source === 'manual', `实际：${collided?.source}`)

// 关键：再跑第二轮。修复前这里会把已被改写成 'mis' 的手动考试删掉
replaceExams(
  userId,
  [
    { courseName: '高等数学', examDate: '2026-12-15', startTime: '14:00', endTime: '16:00', location: 'A201' }
  ],
  { createDdl: true }
)

exams = listExams(userId)
const afterSecond = exams.find((e) => e.courseName === '线性代数')
check('第二轮同步后手动考试依然存在（防「改 source 后删」）', !!afterSecond)
check('第二轮后手动考试 source 仍是 manual', afterSecond?.source === 'manual', `实际：${afterSecond?.source}`)
check('教务考试按预期被替换为 1 场', exams.filter((e) => e.source === 'mis').length === 1)

/* ---------------- 场景三：task_id 映射保留，不重复生成考试 DDL ---------------- */

console.log('\n场景三：重复导入不会重复生成考试 DDL')

const misBefore = listExams(userId).filter((e) => e.source === 'mis')
const firstTaskIds = misBefore.map((e) => examToTask(userId, e.id)?.taskId).filter((v): v is number => typeof v === 'number')

// 同一天再导入一次完全相同的教务考试
replaceExams(
  userId,
  [{ courseName: '高等数学', examDate: '2026-12-15', startTime: '14:00', endTime: '16:00', location: 'A201' }],
  { createDdl: true }
)

const misAfter = listExams(userId).filter((e) => e.source === 'mis')
const secondTaskIds = misAfter.map((e) => e.taskId).filter((v): v is number => typeof v === 'number')
check('重复导入后考试 DDL 没有变多', secondTaskIds.length === firstTaskIds.length, `前 ${firstTaskIds.length} 后 ${secondTaskIds.length}`)
check('重复导入后 task_id 被正确回填（非空）', secondTaskIds.length > 0)
check(
  '重复导入复用同一批任务 id',
  secondTaskIds.every((id) => firstTaskIds.includes(id)),
  `前 ${JSON.stringify(firstTaskIds)} 后 ${JSON.stringify(secondTaskIds)}`
)

/* ---------------- 场景四：手动考试不会被自动生成 DDL ---------------- */

console.log('\n场景四：自动导入不为手动考试生成 DDL')

const manualNow = listExams(userId).find((e) => e.source === 'manual')
check('手动考试没有被自动转成 DDL', !!manualNow && (manualNow.taskId === null || manualNow.taskId === undefined), `taskId=${manualNow?.taskId}`)

/* ---------------- 收尾 ---------------- */

/* 先关闭 SQLite 连接再删临时目录：Windows 下只要连接还开着，.db 文件就被独占，
   rmSync 会抛 EBUSY 并让整个脚本以非零码退出 —— 断言明明全过，CI 却判失败。 */
try {
  const { db } = await import('../../server/src/db')
  db.close()
} catch {
  /* 关不掉也不影响断言结论，交给下面的兜底清理 */
}
try {
  rmSync(dataDir, { recursive: true, force: true })
} catch {
  /* Windows 下 WAL / -wal / -shm 附属文件可能仍被占用；临时目录留在 %TEMP% 里
     由系统回收即可，不值得为它让测试失败。 */
}

console.log(`\n${failures.length === 0 ? '✅ 全部通过' : '❌ 有失败'}：${passed} 通过，${failures.length} 失败`)
if (failures.length) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
