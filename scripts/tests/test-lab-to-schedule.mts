/**
 * 实验 → 课表 / DDL 转换规则离线回归：npx tsx scripts/test-lab-to-schedule.mts
 *
 * 为什么单独测：这一层没有任何运行时反馈 —— 算错了不会报错，只会让用户
 * 「按错时间去实验室」。所以把每条判断都钉成断言：
 *   ① 节次映射按用户自己的作息表（改过作息的人不能被写死的学校节次表带偏）；
 *   ② 周次查学期周次表，国庆这种放假周不能把实验推到错误的周；
 *   ③ 学期外的实验不硬塞进课表（返回 null + 原因），由调用方降级为只加 DDL；
 *   ④ 与平台模块里的时段表同值（两处各存一份，必须对拍）。
 */
import {
  LAB_TIME_RANGES,
  buildCourseDraft,
  buildTaskDraft,
  courseDedupeKey,
  isoWeekday,
  labDateISO,
  labTimeRange,
  labTitle,
  mapLabToPeriods,
  resolveLabWeek,
  taskDedupeKey,
  type LabEntry
} from '../../server/src/labToSchedule'
import { PHYSICS_LAB_TIME_RANGES } from '../../server/src/platformPhysicslab'
import { PHYSICS_DEMO_TIMES } from '../../server/src/platformPhydemo'
import { DEFAULT_PERIODS } from '../../server/src/semesterDefaults'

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

/** epoch 秒（UTC+8 当天零点）—— 与平台客户端完全一致的口径 */
function secOf(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d, 0, 0) / 1000) - 8 * 3600
}

/** 2026-2027 秋季：第一教学周 2026-09-07 起，共 16 周（与 semesterDefaults 一致） */
const TERM = { id: '2026-fall', startDate: '2026-09-07', totalWeeks: 16, weeks: null }

/** 带国庆空档的周次表：第 4 周（10/5~10/11）整周无课，之后的周号顺延 */
const TERM_WITH_HOLIDAY = {
  id: '2026-fall',
  startDate: '2026-09-07',
  totalWeeks: 16,
  weeks: [
    { week: 1, beginDate: '2026-09-07', endDate: '2026-09-13', hasClass: true },
    { week: 2, beginDate: '2026-09-14', endDate: '2026-09-20', hasClass: true },
    { week: 3, beginDate: '2026-09-21', endDate: '2026-09-27', hasClass: true },
    { week: 4, beginDate: '2026-09-28', endDate: '2026-10-04', hasClass: true },
    { week: 5, beginDate: '2026-10-12', endDate: '2026-10-18', hasClass: true }
  ]
}

console.log('\n▶ 日期口径：epoch 秒（UTC+8 零点）↔ YYYY-MM-DD')
check('2026-10-23 零点 → 2026-10-23', labDateISO(secOf(2026, 10, 23)) === '2026-10-23', labDateISO(secOf(2026, 10, 23)))
check('跨年 2027-01-01', labDateISO(secOf(2027, 1, 1)) === '2027-01-01', labDateISO(secOf(2027, 1, 1)))
check('闰日 2028-02-29', labDateISO(secOf(2028, 2, 29)) === '2028-02-29', labDateISO(secOf(2028, 2, 29)))

console.log('\n▶ ISO 星期（1=周一 … 7=周日）')
check('2026-10-23 是周五', isoWeekday('2026-10-23') === 5, String(isoWeekday('2026-10-23')))
check('2026-10-25 是周日（不能算成 0）', isoWeekday('2026-10-25') === 7, String(isoWeekday('2026-10-25')))
check('2026-10-26 是周一', isoWeekday('2026-10-26') === 1, String(isoWeekday('2026-10-26')))

console.log('\n▶ 时段表：与两个平台模块同值')
check(
  '物理实验 6 个时段与 platformPhysicslab 一致',
  LAB_TIME_RANGES.physicslab.join(',') === PHYSICS_LAB_TIME_RANGES.join(','),
  LAB_TIME_RANGES.physicslab.join(',')
)
check(
  '演示实验 6 个时段与 platformPhydemo 一致',
  LAB_TIME_RANGES.phydemo.join(',') === PHYSICS_DEMO_TIMES.join(','),
  LAB_TIME_RANGES.phydemo.join(',')
)
check('物理实验第 4 时段 = 13:00-16:20', labTimeRange('physicslab', 4)?.start === '13:00' && labTimeRange('physicslab', 4)?.end === '16:20')
check('表外节次（第 9 节）返回 null，不猜', labTimeRange('physicslab', 9) === null)

console.log('\n▶ 节次映射（按用户 settings.periods）')
const p1 = mapLabToPeriods('13:20', '15:50', DEFAULT_PERIODS)
check('13:20-15:50 → 第 3~4 大节', p1?.startPeriod === 3 && p1?.endPeriod === 4, JSON.stringify(p1))
const p4 = mapLabToPeriods('13:00', '16:20', DEFAULT_PERIODS)
check('13:00-16:20 → 第 3~4 大节', p4?.startPeriod === 3 && p4?.endPeriod === 4, JSON.stringify(p4))
const p6 = mapLabToPeriods('10:10', '12:40', DEFAULT_PERIODS)
check('10:10-12:40 → 第 2~3 大节', p6?.startPeriod === 2 && p6?.endPeriod === 3, JSON.stringify(p6))
const pLate = mapLabToPeriods('20:30', '22:10', DEFAULT_PERIODS)
check('20:30-22:10 → 第 6~7 大节（跨晚间两节）', pLate?.startPeriod === 6 && pLate?.endPeriod === 7, JSON.stringify(pLate))

/* 改过作息的人：中午的课挪到 12:30 开始，13:20 的实验就应该落在第 3 大节而不是第 2 */
const CUSTOM_PERIODS = [
  { index: 1, start: '08:30', end: '10:00' },
  { index: 2, start: '10:20', end: '11:50' },
  { index: 3, start: '12:30', end: '14:00' },
  { index: 4, start: '14:20', end: '15:50' }
]
const pCustom = mapLabToPeriods('13:20', '15:50', CUSTOM_PERIODS)
check('自定义作息下 13:20 仍从第 3 大节起', pCustom?.startPeriod === 3, JSON.stringify(pCustom))
check('空作息表 → null（不瞎猜）', mapLabToPeriods('13:20', '15:50', []) === null)

console.log('\n▶ 周次：查周次表，不线性推算')
const w1 = resolveLabWeek('2026-10-23', [TERM], '2026-fall')
check('2026-10-23 → 第 7 周', w1?.week === 7, JSON.stringify(w1))
check('返回所属学期 id', w1?.termId === '2026-fall')
const holiday = resolveLabWeek('2026-10-07', [TERM_WITH_HOLIDAY], '2026-fall')
check('国庆空档（10-07）→ null，不硬塞', holiday === null, JSON.stringify(holiday))
const afterHoliday = resolveLabWeek('2026-10-14', [TERM_WITH_HOLIDAY], '2026-fall')
check('放假后 10-14 → 第 5 周（周次不被放假日带偏）', afterHoliday?.week === 5, JSON.stringify(afterHoliday))
const before = resolveLabWeek('2026-08-20', [TERM], '2026-fall')
check('开学前 → null', before === null, JSON.stringify(before))
const after = resolveLabWeek('2027-06-01', [TERM], '2026-fall')
check('学期结束后 → null', after === null, JSON.stringify(after))

/* 跨学期：上学期的实验要落到上学期，而不是"本学期第 0 周" */
const TERMS = [
  { id: '2027-spring', startDate: '2027-03-01', totalWeeks: 16, weeks: null },
  { id: '2026-fall', startDate: '2026-09-07', totalWeeks: 16, weeks: null }
]
const cross = resolveLabWeek('2027-03-08', TERMS, '2026-fall')
check('优先当前学期，但跨学期日期落到正确学期', cross?.termId === '2027-spring' && cross?.week === 2, JSON.stringify(cross))

console.log('\n▶ 课程 / DDL 草稿')
const lab: LabEntry = { name: '分光计', date: secOf(2026, 10, 23), period: 4, location: '物理实验楼 302', teacher: '张老师' }
const built = buildCourseDraft('physicslab', lab, {
  periods: DEFAULT_PERIODS,
  terms: [TERM],
  preferredTermId: '2026-fall',
  palette: ['#4f7cff', '#ff6b6b']
})
const course = 'draft' in built && built.draft ? built.draft : null
check('课程草稿生成成功', course !== null, JSON.stringify(built))
check('课程名带来源前缀', course?.name === '物理实验 · 分光计', course?.name)
check('周几 = 周五(5)', course?.dayOfWeek === 5, String(course?.dayOfWeek))
check('周次 = 第 7 周，且起止相同（单周课）', course?.weekStart === 7 && course?.weekEnd === 7)
check('大节 3~4', course?.startPeriod === 3 && course?.endPeriod === 4)
check('地点 / 教师带过来', course?.location === '物理实验楼 302' && course?.teacher === '张老师')
check('归属学期 = 2026-fall', course?.term === '2026-fall')
check('颜色来自色板', !!course && ['#4f7cff', '#ff6b6b'].includes(course.color), course?.color)

const task = buildTaskDraft('physicslab', lab)
check('DDL 标题同样带前缀', task.title === '物理实验 · 分光计', task.title)
check('DDL 日期 = 实验当天', task.dueDate === '2026-10-23', task.dueDate)
check('DDL 截止时间 = 实验开始时刻（"到点该在实验室"）', task.dueTime === '13:00', task.dueTime)
check('DDL 类型 = other、优先级 medium', task.type === 'other' && task.priority === 'medium')
check('DDL 备注含地点与来源', task.notes.includes('地点：物理实验楼 302') && task.notes.includes('物理实验'), task.notes)

const demo = buildTaskDraft('phydemo', { name: '光学', date: secOf(2026, 11, 3), period: 1 })
check('演示实验标题前缀正确', demo.title === '演示实验 · 光学', demo.title)
check('演示实验时段 1 开始 08:10', demo.dueTime === '08:10', demo.dueTime)

const holidayLab = buildCourseDraft('physicslab', { ...lab, date: secOf(2026, 10, 7) }, {
  periods: DEFAULT_PERIODS,
  terms: [TERM_WITH_HOLIDAY],
  preferredTermId: '2026-fall',
  palette: ['#4f7cff']
})
check('放假周的实验 → draft=null 且给出原因', 'draft' in holidayLab && holidayLab.draft === null, JSON.stringify(holidayLab))
check('原因文案包含"教学周"', 'draft' in holidayLab && holidayLab.draft === null && holidayLab.reason.includes('教学周'))

const badPeriod = buildCourseDraft('physicslab', { ...lab, period: 9 }, {
  periods: DEFAULT_PERIODS,
  terms: [TERM],
  preferredTermId: '2026-fall',
  palette: ['#4f7cff']
})
check('表外节次 → draft=null', 'draft' in badPeriod && badPeriod.draft === null)

console.log('\n▶ 去重键与标题')
check(
  '同一实验同周同大节的去重键稳定',
  courseDedupeKey({ name: '物理实验 · 分光计', dayOfWeek: 5, weekStart: 7, startPeriod: 3 }) ===
    courseDedupeKey({ name: '物理实验 · 分光计', dayOfWeek: 5, weekStart: 7, startPeriod: 3 })
)
check(
  '不同周的同一实验不算重复',
  courseDedupeKey({ name: 'A', dayOfWeek: 5, weekStart: 7, startPeriod: 3 }) !==
    courseDedupeKey({ name: 'A', dayOfWeek: 5, weekStart: 9, startPeriod: 3 })
)
check('DDL 去重键含时间', taskDedupeKey({ title: 'A', dueDate: '2026-10-23', dueTime: '16:20' }) === 'A|2026-10-23|16:20')
check('标题里的多余空白被压平', labTitle('physicslab', '  分光计   实验 ') === '物理实验 · 分光计 实验', labTitle('physicslab', '  分光计   实验 '))

console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
