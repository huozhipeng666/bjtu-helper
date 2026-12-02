#!/usr/bin/env node
/**
 * 纯函数单测（零依赖，跑在 tsx 上）。
 *
 * 为什么单独有这一套：scripts/ 里已有的 test-*.mjs 全是 **API 级**回归
 * （起服务 → 打接口 → 断言），覆盖的是"服务端对不对"。而前端最容易在重构中
 * 悄悄改坏的是那些**纯计算**：周次展开、冲突判定、日期换算、考试窗口。
 * 它们没有副作用、不需要浏览器、跑一次不到 100ms —— 是最该被单测锁住的部分。
 *
 * 为什么不引 vitest/jest：这两个会给仓库加几十个传递依赖，而本项目
 * "服务器上只需要 Node" 的部署原则同样适用于本地工具链。这里的断言手写，
 * 失败时直接打印期望/实际，够用且零成本。
 *
 * ⚠️ 下面所有期望值都是**按当前实现的既有约定**写的（不是"我以为应该怎样"）。
 * 例如 expandWeeks 在区间非法时会防御性地返回 [s] 而不是空数组 ——
 * 那是 weeks.ts 里明确注释过的设计，测试就该锁住它，而不是把它"改对"。
 *
 * 用法：npm run test:units（已被 scripts/verify.mjs 收录）
 */
import { expandWeeks, compressWeeks, weekSummary } from '../../web/src/lib/weeks.ts'
import {
  toISODate, parseISODate, addDays, startOfWeek, daysBetween, getUrgency, weekdayCN, fmtDateCN
} from '../../web/src/lib/date.ts'
import { detectConflict, courseWeeks, formatPeriods } from '../../web/src/lib/conflicts.ts'
import { examWindow, countdownOf, buildExamTimeline, dtAt, DEFAULT_EXAM_MINUTES } from '../../web/src/lib/examWindow.ts'
import { effectiveWeeks, courseToEvents, examToEvents, buildCalendar } from '../../web/src/lib/icsExport.ts'
import {
  homeworkToMarkdown,
  homeworkListToMarkdown,
  homeworkFilename
} from '../../web/src/lib/markdownExport.ts'
import {
  cleanGradeDisplayName,
  splitTeacherNames,
  gradeTermIdentity,
  formatEvalDate
} from '../../web/src/lib/evalHelpers.ts'
import {
  parseRecipients,
  composeHtml,
  normalizeComposeInput,
  ComposeInputError
} from '../../server/src/mailCompose.ts'
import {
  parseHomeStatusJson,
  homeStatusFlags,
  HomeStatusParseError
} from '../../server/src/homeStatus.ts'
import {
  parseAcademicCalendar,
  mondayFromMicrosoftDate,
  teachingWeekOf,
  weekAtDate,
  semesterContaining,
  firstTeachingMonday,  totalTeachingWeeks,
  AcademicCalendarParseError
} from '../../server/src/academicCalendar.ts'
import {
  buildZip, zipDirEntry, crc32, normalizeZipPath
} from '../../server/src/zip.ts'
import {
  flattenExportTree, collectEmptyDirs, safeSegment, joinExportPath
} from '../../server/src/coursewareTree.ts'
import {
  ClassroomOccupancyParseError, occupancyKindFromStyle, occupancyAt,
  parseClassroomOccupancyTable, parseSemesterOptions, parseAcademicWeeks
} from '../../server/src/classroomOccupancy.ts'
import {
  cleanGradeCourseName,
  normalizeCourseCode,
  normalizeCourseIdentity,
  normalizeTermFromGrade,
  normalizeTermFromSettings,
  scoreBandOfGrade,
  splitTeacherKeys
} from '../../server/src/courseIdentity.ts'
import {
  computeCourseScheduleDates,
  computeEditDeadline,
  evaluateEvalWindow,
  fallbackTermDatesFromGrade
} from '../../server/src/evalWindow.ts'
import {
  checkSensitiveContent,
  resetSensitiveWordsCache
} from '../../server/src/contentFilter.ts'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import type { CoursewareNode } from '../../web/src/types.ts'
import type { Course, Exam, Period, Term } from '../../web/src/types.ts'
import { swipeAxis, clampSwipeOffset, settleSwipe } from '../../web/src/lib/gesture.ts'
import { centersEqual } from '../../web/src/lib/measure.ts'
import { sectionOf, sectionTasks } from '../../web/src/lib/ddlSections.ts'
import { monthGrid, quickDates, parseTimeValue, formatTimeValue, minuteOptions } from '../../web/src/lib/pickerData.ts'
import {
  normalizeCustomTaskType, isValidTaskType, normalizeTaskTypeList, buildTaskTypeOptions,
  taskTypeLabel, MAX_TASK_TYPE_LEN, MAX_TASK_TYPES
} from '../../web/src/lib/taskType.ts'
import {
  parseNotesChecklist, toggleChecklistLine, appendChecklistItems, removeChecklistLine, extractPlainNoteLines
} from '../../web/src/lib/taskChecklist.ts'
import {
  resolveWeekDate, expandWeeklyTaskDates, buildWeekRange, formatBatchTaskTitle
} from '../../web/src/lib/weekDate.ts'
import { buildDeadlinePreview } from '../../web/src/lib/ddlPreview.ts'
import type { Overview, Semester, Task } from '../../web/src/types.ts'

let pass = 0
let fail = 0

function ok(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.log(`  ❌ ${name}${detail ? ` —— ${detail}` : ''}`)
  }
}

function eq(name: string, actual: unknown, expected: unknown, detail = ''): void {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  ok(name, a === e, detail || `期望 ${e}，实际 ${a}`)
}

/* ---------------- 周次展开 / 压缩 ---------------- */

console.log('\n【周次】expandWeeks / compressWeeks')
eq('1-4 全周', expandWeeks(1, 4, 'all'), [1, 2, 3, 4])
eq('1-4 单周', expandWeeks(1, 4, 'odd'), [1, 3])
eq('1-4 双周', expandWeeks(1, 4, 'even'), [2, 4])
eq('起始为双数时的单周（2-7 单周）', expandWeeks(2, 7, 'odd'), [3, 5, 7])
eq('起始为单数时的双周（3-8 双周）', expandWeeks(3, 8, 'even'), [4, 6, 8])
/* 防御性约定：区间非法时不返回空数组，而是返回一个合法周号（见 weeks.ts 注释） */
eq('区间非法（end < start）→ 防御性返回单周', expandWeeks(5, 4, 'all'), [4])
eq('起始为 0 → 抬到第 1 周', expandWeeks(0, 3, 'all'), [1, 2, 3])
eq('压缩连续区间', compressWeeks([1, 2, 3, 4, 5]), '1-5')
eq('压缩单点', compressWeeks([3]), '3')
eq('压缩混合', compressWeeks([1, 2, 3, 7, 9, 10]), '1-3,7,9-10')
eq('压缩前先去重排序', compressWeeks([3, 1, 2, 2]), '1-3')
eq('压缩空数组', compressWeeks([]), '')
eq('weekSummary 区间口径', weekSummary({ weeks: null, weekStart: 1, weekEnd: 16, weekType: 'all' }), '1-16周')
eq('weekSummary 单双周', weekSummary({ weeks: null, weekStart: 1, weekEnd: 16, weekType: 'odd' }), '1-16周（单）')
eq(
  'weekSummary 精确周集合',
  weekSummary({ weeks: [1, 3, 5], weekStart: 1, weekEnd: 5, weekType: 'odd' }),
  '1,3,5周'
)
ok(
  'expandWeeks 与 compressWeeks 往返一致',
  compressWeeks(expandWeeks(1, 16, 'odd')) === '1,3,5,7,9,11,13,15'
)

/* ---------------- 日期 ---------------- */

console.log('\n【日期】toISODate / parseISODate / addDays / startOfWeek')
eq('toISODate 补零', toISODate(new Date(2026, 0, 5)), '2026-01-05')
eq('parseISODate 往返', toISODate(parseISODate('2026-09-07')), '2026-09-07')
eq('addDays 跨月', toISODate(addDays(parseISODate('2026-08-31'), 1)), '2026-09-01')
eq('addDays 跨年', toISODate(addDays(parseISODate('2026-12-31'), 1)), '2027-01-01')
eq('addDays 负数', toISODate(addDays(parseISODate('2026-03-01'), -1)), '2026-02-28')
/* 2026-09-07 是周一（本项目默认开学日）；startOfWeek 应回到它自己 */
eq('startOfWeek 周一', toISODate(startOfWeek(parseISODate('2026-09-07'))), '2026-09-07')
eq('startOfWeek 周日回退到本周一', toISODate(startOfWeek(parseISODate('2026-09-13'))), '2026-09-07')
eq('daysBetween 同一天', daysBetween('2026-09-07', '2026-09-07'), 0)
eq('daysBetween 跨月', daysBetween('2026-08-31', '2026-09-07'), 7)
eq('weekdayCN 1 = 周一', weekdayCN(1), '周一')
eq('fmtDateCN', fmtDateCN('2026-09-07'), '2026年9月7日 周一')

/* ---------------- DDL 紧急度 ---------------- */

console.log('\n【DDL】getUrgency')
const WEEK_END = '2026-10-18'
eq('逾期', getUrgency('2026-10-15', '2026-10-17', WEEK_END), 'overdue')
eq('今天到期', getUrgency('2026-10-17', '2026-10-17', WEEK_END), 'today')
eq('明天到期', getUrgency('2026-10-18', '2026-10-17', WEEK_END), 'tomorrow')
/* 周日是本周最后一天，所以"本周内"这一档只能落在 weekEnd 之前的某天。
   这里把 weekEnd 放宽到 10-25，10-19 才落在 thisWeek 而不是 upcoming。 */
eq('本周内（周末之前）', getUrgency('2026-10-19', '2026-10-17', '2026-10-25'), 'thisWeek')
eq('超出本周', getUrgency('2026-10-26', '2026-10-17', WEEK_END), 'upcoming')

/* ---------------- 课程冲突 ---------------- */

console.log('\n【冲突】courseWeeks / detectConflict / formatPeriods')
const baseCourse = {
  name: 'A',
  dayOfWeek: 1,
  startPeriod: 1,
  endPeriod: 2,
  weekStart: 1,
  weekEnd: 16,
  weekType: 'all' as const,
  weeks: null as number[] | null
}
eq('courseWeeks 走区间口径', courseWeeks(baseCourse).length, 16)
ok('同一时段 + 周次相交 → 冲突', detectConflict(baseCourse, { ...baseCourse, name: 'B' }) !== null)
ok(
  '同一时段但周次不相交 → 不冲突',
  detectConflict(baseCourse, { ...baseCourse, name: 'B', weeks: [17, 18], weekStart: 17, weekEnd: 18 }) === null
)
ok('不同星期 → 不冲突', detectConflict(baseCourse, { ...baseCourse, name: 'B', dayOfWeek: 2 }) === null)
ok('节次不重叠 → 不冲突', detectConflict(baseCourse, { ...baseCourse, name: 'B', startPeriod: 3, endPeriod: 4 }) === null)
ok('节次部分重叠 → 冲突', detectConflict(baseCourse, { ...baseCourse, name: 'B', startPeriod: 2, endPeriod: 3 }) !== null)
eq('formatPeriods 单节', formatPeriods(3, 3), '3 节')
eq('formatPeriods 区间', formatPeriods(1, 4), '1-4 节')

/* ---------------- 考试窗口 ---------------- */

console.log('\n【考试】dtAt / examWindow / countdownOf')
eq('dtAt 无时间 → 当天 09:00', dtAt('2026-10-20', '').getHours(), 9)
eq('dtAt 有时间 → 按给定时刻', dtAt('2026-10-20', '14:30').getMinutes(), 30)

const exam = {
  id: 1,
  courseName: '高等数学',
  examDate: '2026-10-20',
  startTime: '09:00',
  endTime: '',
  location: '逸夫楼 302',
  seat: '',
  note: '',
  source: 'manual' as const,
  /* Exam 的两个只读字段：这里只是构造测试数据，取值不影响被测逻辑 */
  taskId: null,
  createdAt: '2026-10-01 00:00:00'
}
const w = examWindow(exam)
ok('examWindow 返回起止时刻', !!w && !!w.startDt && !!w.endDt)
eq(
  '缺 endTime 时按默认时长补窗口',
  w ? Math.round((w.endDt.getTime() - w.startDt.getTime()) / 60_000) : -1,
  DEFAULT_EXAM_MINUTES
)
eq('补出来的结束时刻标记为推算', w?.endEstimated, true)
const w2 = examWindow({ ...exam, endTime: '11:30' })
eq('给了 endTime → 不推算', w2?.endEstimated, false)
eq('endTime 早于 startTime → 回落到推算', examWindow({ ...exam, endTime: '08:00' })?.endEstimated, true)
eq('没有日期 → null（防御非法数据）', examWindow({ ...exam, examDate: '' }), null)

const at = (h: number, m: number) => new Date(2026, 9, 20, h, m, 0)
/* ⚠️ 时间线里的 isOngoing / diffMs 是**按传入的 now 预先算好**的，
   所以每换一个时刻都要重新 build —— 不能拿 8:00 建好的对象去问 9:30 的状态。 */
const tl = (h: number, m: number) => buildExamTimeline([exam], at(h, m))[0]
eq('未来考试进时间线', buildExamTimeline([exam], at(8, 0)).length, 1)
eq('开考前 1 小时 → today 档', countdownOf(tl(8, 0), at(8, 0)).level, 'today')
eq('开考前 30 分钟 → soon 档', countdownOf(tl(8, 30), at(8, 30)).level, 'soon')
eq('正在考试 → ongoing 档', countdownOf(tl(9, 30), at(9, 30)).level, 'ongoing')
ok(
  'ongoing 文案带"正在考试"',
  countdownOf(tl(9, 30), at(9, 30)).label.includes('正在考试'),
  countdownOf(tl(9, 30), at(9, 30)).label
)

/* ---------------- 课表/考试导出 .ics ---------------- */

console.log('\n【日历导出】icsExport')
/* 这些是**纯生成**函数：只拼字符串，不碰 DOM、不下载。
   所以能在 Node 里跑，也正因如此才值得单测 ——
   参数化错一个字符（RRULE 的 COUNT、EXDATE 的日期、时区后缀），
   用户导入日历后发现"少了 3 节课"或"每节课都偏移 8 小时"，
   而这种问题在浏览器里根本没法靠眼睛发现。 */

const tzTerm: Term = { id: '2026-fall', name: '2026 秋', startDate: '2026-09-07', totalWeeks: 18 }
const tzPeriods: Period[] = [
  { index: 1, start: '08:00', end: '09:50' },
  { index: 2, start: '10:10', end: '12:00' },
  { index: 3, start: '14:10', end: '16:00' }
]
const mkCourse = (over: Partial<Course>): Course => ({
  id: 1,
  name: '高等数学',
  teacher: '张三',
  location: '思源楼 101',
  dayOfWeek: 1,
  weekStart: 1,
  weekEnd: 16,
  weekType: 'all',
  startPeriod: 1,
  endPeriod: 2,
  color: '#4f7cff',
  ...over
})

/* 周次口径：精确集合优先于区间 + 单双周（必须与服务端 filterCoursesByWeek 一致） */
eq('精确周集合优先', effectiveWeeks(mkCourse({ weeks: [1, 3, 5] })), [1, 3, 5])
eq('区间全周', effectiveWeeks(mkCourse({ weekStart: 1, weekEnd: 4 })), [1, 2, 3, 4])
eq('区间单周', effectiveWeeks(mkCourse({ weekStart: 1, weekEnd: 6, weekType: 'odd' })), [1, 3, 5])
eq('区间双周', effectiveWeeks(mkCourse({ weekStart: 2, weekEnd: 8, weekType: 'even' })), [2, 4, 6, 8])
eq('空 weeks 数组回落到区间', effectiveWeeks(mkCourse({ weeks: [], weekStart: 2, weekEnd: 3 })), [2, 3])

/* 连续周 → 单个 RRULE；不展开成 N 个 VEVENT */
const contEvents = courseToEvents([mkCourse({ weekStart: 1, weekEnd: 16 })], tzPeriods, tzTerm)
eq('连续 16 周 → 1 个事件', contEvents.events.length, 1)
eq('连续 16 周 → COUNT=16', contEvents.events[0].rrule, 'FREQ=WEEKLY;COUNT=16')
ok('连续周不产生 EXDATE', contEvents.events[0].exdates === undefined, JSON.stringify(contEvents.events[0].exdates))

/* 单周 → INTERVAL=2，COUNT 按发生次数折算（1..15 的单周是 8 次，不是 15 次） */
const oddEvents = courseToEvents([mkCourse({ weekStart: 1, weekEnd: 15, weekType: 'odd' })], tzPeriods, tzTerm)
eq('单周 1..15 → INTERVAL=2 且 COUNT=8', oddEvents.events[0].rrule, 'FREQ=WEEKLY;INTERVAL=2;COUNT=8')

/* 有洞（放假周）→ 用 EXDATE 排掉，不能只写 COUNT */
const holedEvents = courseToEvents([mkCourse({ weeks: [1, 2, 3, 6, 7] })], tzPeriods, tzTerm)
eq('有洞时 COUNT=跨度', holedEvents.events[0].rrule, 'FREQ=WEEKLY;COUNT=7')
eq('有洞时 EXDATE 排掉第 4、5 周', holedEvents.events[0].exdates?.length, 2)
/* ⚠️ EXDATE 必须是 DATE-TIME 且时刻与 DTSTART 逐字相同（RFC5545 §3.8.5.1）。
   写成 `20260928`（DATE）时，严格客户端会**忽略**这条排除，
   放假周的课照常出现在日历里 —— 文件能导入、也不报错，只有用户会发现"多了两节课"。 */
eq(
  'EXDATE 与 DTSTART 同为 DATE-TIME（含 08:00）',
  holedEvents.events[0].exdates,
  ['20260928T080000', '20261005T080000']
)
ok(
  'EXDATE 值类型与 DTSTART 一致',
  holedEvents.events[0].exdates?.every((x) => /T\d{6}$/.test(x)) === true,
  JSON.stringify(holedEvents.events[0].exdates)
)

/* 节次缺失 → 跳过而不是按 00:00 导出 */
const skippedEvents = courseToEvents([mkCourse({ startPeriod: 99 })], tzPeriods, tzTerm)
eq('节次缺失 → 跳过该课', skippedEvents.events.length, 0)
eq('节次缺失 → 计入 skipped', skippedEvents.skipped, 1)

/* 时间戳：绝不能带 Z（带 Z 会在别的时区整体偏移 8 小时） */
const firstEvent = courseToEvents([mkCourse({})], tzPeriods, tzTerm).events[0]
ok('DTSTART 不带 Z', !firstEvent.startISO.endsWith('Z'), firstEvent.startISO)
eq('第 1 周周一第 1 节 → 20260907T080000', firstEvent.startISO, '20260907T080000')
eq('结束时间取第 2 节末 → 20260907T120000', firstEvent.endISO, '20260907T120000')

/* 第 2 周的同一门课应该落在 0914（周一 + 7 天） */
const week2Event = courseToEvents([mkCourse({ weeks: [2] })], tzPeriods, tzTerm).events[0]
eq('第 2 周周一 → 20260914T080000', week2Event.startISO, '20260914T080000')

/* 周三的课：dayOfWeek=3 → 周一 + 2 天 */
const wedEvent = courseToEvents([mkCourse({ dayOfWeek: 3, weeks: [1] })], tzPeriods, tzTerm).events[0]
eq('周三 → 20260909T080000', wedEvent.startISO, '20260909T080000')

/* buildCalendar 的结构完整性 */
const fullCal = buildCalendar(contEvents.events, '测试课表')
ok('有 VCALENDAR 头', fullCal.startsWith('BEGIN:VCALENDAR'))
ok('有 VCALENDAR 尾', fullCal.trimEnd().endsWith('END:VCALENDAR'))
ok('含 X-WR-CALNAME', fullCal.includes('X-WR-CALNAME:测试课表'))
eq('VEVENT 成对出现', (fullCal.match(/BEGIN:VEVENT/g) || []).length, (fullCal.match(/END:VEVENT/g) || []).length)
ok('用 CRLF 换行', fullCal.includes('\r\n'))

/* 折行：RFC5545 要求每行 ≤75 字节，中文 3 字节/字 */
const foldedCal = buildCalendar(
  [{ uid: 'x@y', title: '超长课程名称'.repeat(10), startISO: '20260907T080000', endISO: '20260907T095000' }],
  '折行测试'
)
const allLines = foldedCal.split('\r\n')
const maxBytes = Math.max(...allLines.map((l) => new TextEncoder().encode(l).length))
ok('折行后每行 ≤75 字节', maxBytes <= 75, `最长 ${maxBytes} 字节`)
ok('续行以空格开头', allLines.some((l) => l.startsWith(' ')))

/* 考试：没公布时间 → 全天事件 + "时间待定"，绝不能按 00:00 建定时事件 */
const baseExam: Exam = {
  id: 7,
  courseName: '线性代数',
  examDate: '2026-01-07',
  startTime: '09:00',
  endTime: '11:00',
  location: '思源楼 201',
  seat: 'A12',
  note: '',
  source: 'mis',
  taskId: null,
  createdAt: '2026-01-01T00:00:00.000Z'
}
const timedExam = examToEvents([baseExam])[0]
eq('有时间的考试 → 不是全天事件', timedExam.allDay, undefined)
eq('考试开始 20260107T090000', timedExam.startISO, '20260107T090000')
eq('考试结束 20260107T110000', timedExam.endISO, '20260107T110000')
eq('考试标题', timedExam.title, '线性代数 考试')

const noTimeExam = examToEvents([{ ...baseExam, startTime: '', endTime: '' }])[0]
eq('无时间 → 全天事件', noTimeExam.allDay, true)
ok('无时间标题标注待定', noTimeExam.title.includes('时间待定'), noTimeExam.title)
eq(
  '无时间 → 日期区间只有 1 天',
  [noTimeExam.startISO.slice(0, 8), noTimeExam.endISO.slice(0, 8)],
  ['20260107', '20260108']
)

const noEndExam = examToEvents([{ ...baseExam, endTime: '' }])[0]
eq('有开始无结束 → 默认 2 小时', noEndExam.endISO, '20260107T110000')

/* 提醒块：0 分钟不应产生 VALARM；整点用 PT{n}H，半小时用 PT{n}M */
const noAlarmCal = buildCalendar(
  [{ uid: 'a@b', title: 't', startISO: '20260907T080000', endISO: '20260907T090000', reminderMinutes: 0 }],
  'x'
)
ok('提醒 0 分钟 → 无 VALARM', !noAlarmCal.includes('BEGIN:VALARM'))
const halfHourCal = buildCalendar(
  [{ uid: 'a@b', title: 't', startISO: '20260907T080000', endISO: '20260907T090000', reminderMinutes: 30 }],
  'x'
)
ok('提醒 30 分钟 → TRIGGER:-PT30M', halfHourCal.includes('TRIGGER:-PT30M'), halfHourCal)
const twoHourCal = buildCalendar(
  [{ uid: 'a@b', title: 't', startISO: '20260907T080000', endISO: '20260907T090000', reminderMinutes: 120 }],
  'x'
)
ok('提醒 120 分钟 → TRIGGER:-PT2H', twoHourCal.includes('TRIGGER:-PT2H'), twoHourCal)

/* 转义：逗号/分号/换行必须转义，否则日历客户端会把一格拆成两格 */
const escCal = buildCalendar(
  [{ uid: 'a@b', title: 'A,B;C\nD', startISO: '20260907T080000', endISO: '20260907T090000' }],
  'x'
)
ok('标题里的逗号分号换行被转义', escCal.includes('SUMMARY:A\\,B\\;C\\nD'), escCal)

/* ---------------- Markdown 导出 ---------------- */
/* 只测纯函数部分：copyText/saveText 依赖 DOM 与下载通道，在 node 里跑不了，
   而那部分是"胶水"，真正会算错的是这里的字符串拼装。 */

const mdOne = homeworkToMarkdown({
  courseName: '编译原理',
  title: '第一次作业',
  homeworkType: 0,
  endTime: '2026-10-25 23:00:00',
  score: '',
  submitted: false,
  subStatus: '',
  content: '请实现词法分析器。'
})
ok('单个作业 → 一级标题是作业名', mdOne.startsWith('# 第一次作业'), mdOne)
ok('单个作业 → 含课程名', mdOne.includes('课程：编译原理'))
ok('单个作业 → 未提交显式写出', mdOne.includes('状态：未提交'), mdOne)
ok('单个作业 → 正文原样保留', mdOne.includes('请实现词法分析器。'))
ok('单个作业 → 空成绩不产生空行', !mdOne.includes('成绩：'), mdOne)

/* 已提交 + 有成绩：两者都要出现，不能因为 subStatus 为空就丢掉括号 */
const mdSub = homeworkToMarkdown({
  courseName: 'x',
  title: 'y',
  homeworkType: 2,
  endTime: '',
  score: '95',
  submitted: true,
  subStatus: '',
  content: ''
})
ok('已提交 → 状态写已提交', mdSub.includes('状态：已提交'), mdSub)
ok('类型 2 → 实验报告', mdSub.includes('类型：实验报告'), mdSub)
ok('无正文 → 占位而不是空段', mdSub.includes('_平台未提供作业说明_'), mdSub)
ok('无截止 → 不写截止行', !mdSub.includes('截止：'), mdSub)

/* 整份清单：未交在前 + 按课程分节 + 勾选框 */
const mdList = homeworkListToMarkdown(
  [
    {
      courseName: '数据结构',
      title: '实验三',
      homeworkType: 2,
      endTime: '2026-11-01 23:00:00',
      score: '',
      submitted: true,
      subStatus: '已批阅',
      content: ''
    },
    {
      courseName: '数据结构',
      title: '实验四',
      homeworkType: 2,
      endTime: '2026-10-28 23:00:00',
      score: '',
      submitted: false,
      subStatus: '',
      content: ''
    },
    {
      courseName: '编译原理',
      title: '作业一',
      homeworkType: 0,
      endTime: '2026-10-26 23:00:00',
      score: '',
      submitted: false,
      subStatus: '',
      content: ''
    }
  ],
  '本学期'
)
ok('清单 → 统计条数', mdList.includes('共 3 条'), mdList)
ok('清单 → 统计未提交数', mdList.includes('其中 2 条未提交'), mdList)
ok('清单 → 按课程分节', mdList.includes('## 数据结构') && mdList.includes('## 编译原理'), mdList)
ok('清单 → 未交用空框', mdList.includes('- [ ] 实验四'), mdList)
ok('清单 → 已交用勾选框', mdList.includes('- [x] 实验三'), mdList)
/* 未交必须排在已交前面：这是"打开就知道要做什么"的关键 */
ok(
  '清单 → 未交排在已交前',
  mdList.indexOf('实验四') < mdList.indexOf('实验三'),
  mdList
)

/* 文件名：非法字符要替换，超长要截断（Windows 路径上限会直接写失败） */
eq('文件名 → 去掉冒号斜杠', homeworkFilename('编译:原理/实验', '第一次'), '编译_原理_实验-第一次.md')
ok(
  '文件名 → 超长截断到 80 字符以内',
  homeworkFilename('课'.repeat(100), '标题'.repeat(40)).length <= 83,
  String(homeworkFilename('课'.repeat(100), '标题'.repeat(40)).length)
)

/* ============================================================
   写信 / 回复（server/src/mailCompose.ts）
   ============================================================

   这一组锁的是**投递前的最后一道闸**：投递不可撤销，地址写错一个字符
   邮件就已经发出去了。所以每条校验都要有测试，防止以后"顺手放宽"。
   纯函数不碰网络，可以直接 import server 的模块。 */

eq('收件人 → 逗号分号中文标点换行都切', parseRecipients('a@x.com,b@x.com；c@x.com，d@x.com\ne@x.com').length, 5)
eq('收件人 → trim 掉前后空格', parseRecipients('  a@x.com  ')[0], 'a@x.com')
eq('收件人 → 去重不区分大小写', parseRecipients('A@x.com,a@x.com').length, 1)
/* 保留首次出现的原始大小写：显示给用户看的是他自己敲的那个 */
eq('收件人 → 去重保留首次写法', parseRecipients('A@x.com,a@x.com')[0], 'A@x.com')
eq('收件人 → 空串得空数组', parseRecipients('   ,  ;  ').length, 0)

eq('正文化 HTML → 换行变 br', composeHtml('第一行\n第二行'), '第一行<br>第二行')
eq('正文化 HTML → 转义尖括号', composeHtml('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;')
/* `&` 必须先转：反过来的话 `&lt;` 会被二次转成 `&amp;lt;`，收件人看到字面量 */
eq('正文化 HTML → & 只转一次', composeHtml('a & b < c'), 'a &amp; b &lt; c')
eq('正文化 HTML → CRLF 归一', composeHtml('a\r\nb'), 'a<br>b')
eq('正文化 HTML → 单 CR 也归一', composeHtml('a\rb'), 'a<br>b')

const norm = normalizeComposeInput({ to: 'a@x.com; b@x.com', cc: 'c@x.com', subject: '  你好  ', body: 'x' })
eq('归一化 → 收件人切好', norm.to.length, 2)
eq('归一化 → 主题 trim', norm.subject, '你好')
eq('归一化 → cc 单独保留', norm.cc[0], 'c@x.com')
eq('归一化 → bcc 缺省为空数组', norm.bcc.length, 0)

/* 这一条是核心：空收件人必须拦，否则投递会失败在平台侧且错误码晦涩 */
ok(
  '归一化 → 空收件人抛错',
  (() => { try { normalizeComposeInput({ to: ' ', subject: 'x', body: 'y' }); return false } catch (e) { return e instanceof ComposeInputError } })(),
  '应抛 ComposeInputError'
)
ok(
  '归一化 → 地址缺 @ 抛错',
  (() => { try { normalizeComposeInput({ to: 'not-an-email', subject: 'x', body: 'y' }); return false } catch { return true } })(),
  '应抛错'
)
ok(
  '归一化 → 域名无点抛错',
  (() => { try { normalizeComposeInput({ to: 'a@localhost', subject: 'x', body: 'y' }); return false } catch { return true } })(),
  '应抛错'
)
/* 主题允许为空：网易/QQ 都允许，只是弹提示，不该硬拦 */
ok(
  '归一化 → 主题可为空',
  (() => { try { normalizeComposeInput({ to: 'a@x.com', subject: '   ', body: 'y' }); return true } catch { return false } })(),
  '空主题应放行'
)
ok(
  '归一化 → 超 50 人抛错',
  (() => {
    const many = Array.from({ length: 51 }, (_, i) => `a${i}@x.com`).join(',')
    try { normalizeComposeInput({ to: many, subject: 'x', body: 'y' }); return false } catch { return true }
  })(),
  '应抛错'
)

/* ---------------- 首页账户状态解析（server/src/homeStatus.ts） ----------------
 * 口径来自上游 `data/home/HomeStatusJsonParser.kt`：三字段缺一即整体失败。
 * 这几条测的是"会不会把缺失当成 0"，那是这个功能唯一危险的地方。
 */

eq('首页状态 → 观察到的字符串形态', 'HOME_OK', (() => {
  try {
    const s = parseHomeStatusJson('{"net_fee":"12.50","ecard_yuer":"88.00","newmail_count":"2"}')
    return s.newMailCount === '2' && s.campusCardBalance === '88.00' && s.networkBalance === '12.50'
      ? 'HOME_OK' : 'HOME_MISMATCH'
  } catch { return 'HOME_THREW' }
})())

/* 平台有时返回 JSON 数字。要求：按原始字面量转字符串，不改写显示文本。
   `String(88.00)` 会得到 "88"，把平台原本的两位小数抹掉 —— 那是不允许的。 */
eq('首页状态 → 数字不改写显示文本', '19.5', (() => {
  try {
    return parseHomeStatusJson('{"net_fee":0,"ecard_yuer":19.5,"newmail_count":3}').campusCardBalance
  } catch { return 'THREW' }
})())

ok('首页状态 → 缺字段抛错（{}）', (() => {
  try { parseHomeStatusJson('{}'); return false } catch (e) { return e instanceof HomeStatusParseError }
})(), '空对象必须抛 HomeStatusParseError')

ok('首页状态 → 非 JSON 抛错', (() => {
  try { parseHomeStatusJson('not-json'); return false } catch (e) { return e instanceof HomeStatusParseError }
})(), '非 JSON 必须抛 HomeStatusParseError')

ok('首页状态 → 空字符串字段算缺失', (() => {
  try {
    parseHomeStatusJson('{"net_fee":"1","ecard_yuer":"   ","newmail_count":"0"}')
    return false
  } catch (e) { return e instanceof HomeStatusParseError && e.field === 'ecard_yuer' }
})(), '空白余额必须判缺失，不能当成 0 元')

ok('首页状态 → 数组根判错', (() => {
  try { parseHomeStatusJson('[1,2,3]'); return false } catch (e) { return e instanceof HomeStatusParseError }
})(), '根是数组必须抛错')

/* 派生标记：阈值来自上游 HomeStatus.kt（<20 低余额、==0 流量耗尽） */
eq('首页状态 → 有新邮件', true, homeStatusFlags({
  newMailCount: '3', campusCardBalance: '88.00', networkBalance: '12.50'
}).hasNewMail)
eq('首页状态 → 0 封不算新邮件', false, homeStatusFlags({
  newMailCount: '0', campusCardBalance: '88.00', networkBalance: '12.50'
}).hasNewMail)
eq('首页状态 → 19.99 算低余额', true, homeStatusFlags({
  newMailCount: '0', campusCardBalance: '19.99', networkBalance: '12.50'
}).campusCardLow)
eq('首页状态 → 20.00 不算低余额', false, homeStatusFlags({
  newMailCount: '0', campusCardBalance: '20.00', networkBalance: '12.50'
}).campusCardLow)
eq('首页状态 → 网费 0 判耗尽', true, homeStatusFlags({
  newMailCount: '0', campusCardBalance: '88.00', networkBalance: '0'
}).networkEmpty)
/* 负数余额是数据异常，不该显示成"流量用尽" */
eq('首页状态 → 网费负数不判耗尽', false, homeStatusFlags({
  newMailCount: '0', campusCardBalance: '88.00', networkBalance: '-1'
}).networkEmpty)
/* 非数字文本一律不猜 */
eq('首页状态 → 非数字文本不猜', false, homeStatusFlags({
  newMailCount: '未知', campusCardBalance: '未知', networkBalance: '未知'
}).hasNewMail)
eq('首页状态 → 非数字文本不判低余额', false, homeStatusFlags({
  newMailCount: '0', campusCardBalance: '未知', networkBalance: '未知'
}).campusCardLow)
/* 字段名要能在错误信息里指认是哪一个，否则前端只能说"格式异常" */
eq('首页状态 → 错误带字段名', 'net_fee', (() => {
  try { parseHomeStatusJson('{"newmail_count":"1","ecard_yuer":"2"}'); return 'NO_THROW' }
  catch (e) { return e instanceof HomeStatusParseError ? e.field : 'WRONG_ERR' }
})())

/* ---------------- 学业日历（权威教学周） ---------------- */

console.log('\n【校历】parseAcademicCalendar / mondayFromMicrosoftDate')

/* 微软 JSON 日期的 `+0800` 必须参与运算：不加的话 00:00+0800 是前一天 16:00 UTC，
   取出来就整体早一天 —— 那一周的周一变成周日，整张校历错位。
   下面两条**刻意成对**：同一个毫秒值，带偏移得 09-07，不带得 09-06。
   如果哪天有人"简化"掉偏移逻辑，第一条就会挂。 */
eq('校历 → 微软日期 +0800 取周一', '2026-09-07', mondayFromMicrosoftDate('/Date(1788710400000+0800)/'))
eq('校历 → 偏移缺失退回 UTC（会比 +0800 早一天）', '2026-09-06', mondayFromMicrosoftDate('/Date(1788710400000)/'))
/* URL 解码后 `+` 可能变成空格（application/x-www-form-urlencoded 的遗留行为） */
eq('校历 → 偏移前有空格也能解析', mondayFromMicrosoftDate('/Date(1788710400000 +0800)/'), '2026-09-07')
/* 更狠的一种：`+` 变成空格之后**符号也没了**，只剩 `0800`。
   早前的正则要求偏移必须带 `+`/`-`，这种输入整条匹配失败返回 null，
   调用方 `if (!monday) continue` 会静默跳过整周 —— 表现为"某几周凭空消失"。
   没有符号时按东八区（正偏移）解释。 */
eq('校历 → 符号丢失（只剩 0800）仍按 +0800 解析', mondayFromMicrosoftDate('/Date(1788710400000 0800)/'), '2026-09-07')
eq('校历 → 负偏移照常', mondayFromMicrosoftDate('/Date(1788710400000-0500)/'), '2026-09-06')
eq('校历 → 非日期串返回 null', null, mondayFromMicrosoftDate('2026-09-07'))
eq('校历 → 空串返回 null', null, mondayFromMicrosoftDate(''))

eq('校历 → 周标签解析', 6, teachingWeekOf('第6教学周'))
eq('校历 → 带空格的教学周', 12, teachingWeekOf('第 12 教学周'))
eq('校历 → 「休」不是教学周', null, teachingWeekOf('休'))
eq('校历 → 空串不是教学周', null, teachingWeekOf(''))
/* 「第3周」不是教学周标签 —— 夏季段那种"第N周"不是 `第N教学周`，不能被当成教学周 */
eq('校历 → 缺「教学」二字不算', null, teachingWeekOf('第3周'))

/* 最小可用校历页：一个学期，3 周（教学 / 休 / 空） */
const CAL_HTML = `<html><body>
<input type="hidden" id="hidJson" value="%5B%7B%22Id%22%3A49%2C%22Json%22%3A%5B%7B%22DT%22%3A%22%5C%2FDate(1788710400000%2B0800)%5C%2F%22%2C%22Week%22%3A%22%E7%AC%AC1%E6%95%99%E5%AD%A6%E5%91%A8%22%7D%2C%7B%22DT%22%3A%22%5C%2FDate(1789315200000%2B0800)%5C%2F%22%2C%22Week%22%3A%22%E4%BC%91%22%7D%2C%7B%22DT%22%3A%22%5C%2FDate(1789920000000%2B0800)%5C%2F%22%2C%22Week%22%3A%22%22%7D%5D%7D%5D" />
<input type="hidden" id="hidTitle_49" value="第一学期（2026-2027学年）" />
</body></html>`

const calSems = parseAcademicCalendar(CAL_HTML)
eq('校历 → 解析出学期数', 1, calSems.length)
eq('校历 → 标题', '第一学期（2026-2027学年）', calSems[0].title)
eq('校历 → 学年串', '2026-2027', calSems[0].academicYear)
eq('校历 → 学期号（秋=1）', 1, calSems[0].term)
eq('校历 → 周数', 3, calSems[0].weeks.length)
eq('校历 → 第1周 kind', 'teaching', calSems[0].weeks[0].kind)
eq('校历 → 第1周 教学周号', 1, calSems[0].weeks[0].teachingWeek)
eq('校历 → 第1周 周一', '2026-09-07', calSems[0].weeks[0].monday)
eq('校历 → 第1周 周日', '2026-09-13', calSems[0].weeks[0].sunday)
/* 「休」= 本来该上课但放假；空串 = 压根不是学期内。混成一值就判断不了"本周放假" */
eq('校历 → 「休」判 holiday', 'holiday', calSems[0].weeks[1].kind)
eq('校历 → 「休」没有教学周号', null, calSems[0].weeks[1].teachingWeek)
eq('校历 → 空标签判 gap', 'gap', calSems[0].weeks[2].kind)

/* 教学周号跳过放假周 —— 这是本模块存在的根本理由：
   「第 1 周」和「第 3 周」之间的日期上有一周是「休」，它不占教学周号。 */
eq('校历 → totalTeachingWeeks 取最大号', 3, totalTeachingWeeks({
  id: 1, title: '', academicYear: '', term: 1,
  weeks: [
    { teachingWeek: 1, kind: 'teaching', monday: '2026-09-07', sunday: '2026-09-13', raw: '第1教学周' },
    { teachingWeek: null, kind: 'holiday', monday: '2026-09-14', sunday: '2026-09-20', raw: '休' },
    { teachingWeek: 3, kind: 'teaching', monday: '2026-09-21', sunday: '2026-09-27', raw: '第3教学周' }
  ]
}))

/* firstTeachingMonday 要跳过前面的 gap/holiday —— 那是"开学前"，不是第一周 */
eq('校历 → 第一个教学周的周一', '2026-09-21', firstTeachingMonday({
  id: 1, title: '', academicYear: '', term: 1,
  weeks: [
    { teachingWeek: null, kind: 'gap', monday: '2026-09-07', sunday: '2026-09-13', raw: '' },
    { teachingWeek: 3, kind: 'teaching', monday: '2026-09-21', sunday: '2026-09-27', raw: '第3教学周' }
  ]
}))

/* weekAtDate 用闭区间；边界日（周一/周日）都要命中 */
eq('校历 → 周一命中', 1, weekAtDate(calSems[0], '2026-09-07')?.teachingWeek ?? null)
eq('校历 → 周日命中', 1, weekAtDate(calSems[0], '2026-09-13')?.teachingWeek ?? null)
eq('校历 → 范围外返回 null', null, weekAtDate(calSems[0], '2026-12-31'))

/* semesterContaining 按"今天落在哪一周"判断，不按标题字面匹配 ——
   1 月还属于秋季学期，字面匹配会错 */
eq('校历 → 命中当前学期', 49, semesterContaining(calSems, '2026-09-10')?.id ?? 0)
eq('校历 → 全不命中返回 null', null, semesterContaining(calSems, '2030-01-01'))

/* 脏数据：DT 为空的周项只跳过该项，不能让整页作废 ——
   否则"本周第几周"会直接不可用 */
ok('校历 → 单周 DT 坏掉只跳过', (() => {
  const html = CAL_HTML.replace('%7B%22DT%22%3A%22%5C%2FDate(1788710400000%2B0800)', '%7B%22DT%22%3A%22bad')
  try { return parseAcademicCalendar(html)[0].weeks.length === 2 } catch { return false }
})())

ok('校历 → 缺 hidJson 抛 ParseError', (() => {
  try { parseAcademicCalendar('<html></html>'); return false }
  catch (e) { return e instanceof AcademicCalendarParseError && e.reason === 'missing-hidjson' }
})(), '学校模板改版必须能被识别成 missing-hidjson')

ok('校历 → hidJson 非数组抛 not-array', (() => {
  const html = '<input id="hidJson" value="%7B%7D" />'
  try { parseAcademicCalendar(html); return false }
  catch (e) { return e instanceof AcademicCalendarParseError && e.reason === 'not-array' }
})(), '根不是数组必须抛 not-array')

ok('校历 → hidJson 坏 JSON 抛 bad-json', (() => {
  const html = '<input id="hidJson" value="%5B%7B" />'
  try { parseAcademicCalendar(html); return false }
  catch (e) { return e instanceof AcademicCalendarParseError && e.reason === 'bad-json' }
})(), '坏 JSON 必须抛 bad-json')

ok('校历 → 空数据抛 empty', (() => {
  const html = '<input id="hidJson" value="%5B%5D" />'
  try { parseAcademicCalendar(html); return false }
  catch (e) { return e instanceof AcademicCalendarParseError && e.reason === 'empty' }
})(), '空数组必须抛 empty，不能返回空列表让调用方以为"今天不在学期内"')

/* 属性顺序颠倒也要认 —— 学校页面 value 写在 id 前面过 */
ok('校历 → value 在 id 前也能解析', (() => {
  const html = CAL_HTML.replace('id="hidJson" value=', 'value=').replace(
    /(<input type="hidden" )value="([^"]*)"(\s*\/>)/,
    '$1value="$2" id="hidJson"$3'
  )
  try { return parseAcademicCalendar(html)[0].title === '第一学期（2026-2027学年）' } catch { return false }
})(), '两种属性顺序都要能解析')

/* ================= ZIP 打包（课件整目录导出） ================= */

/* 从包里读回中央目录，验证结构真的能被解压工具识别 */
function readZipEntries(buf: Buffer): Array<{ name: string; method: number; crc: number; size: number; data: Buffer }> {
  const out: Array<{ name: string; method: number; crc: number; size: number; data: Buffer }> = []
  let i = 0
  while (i + 4 <= buf.length && buf.readUInt32LE(i) === 0x04034b50) {
    const method = buf.readUInt16LE(i + 8)
    const crc = buf.readUInt32LE(i + 14)
    const csize = buf.readUInt32LE(i + 18)
    const usize = buf.readUInt32LE(i + 22)
    const nameLen = buf.readUInt16LE(i + 26)
    const extraLen = buf.readUInt16LE(i + 28)
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8')
    const dataStart = i + 30 + nameLen + extraLen
    const raw = buf.subarray(dataStart, dataStart + csize)
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw)
    out.push({ name, method, crc, size: usize, data })
    i = dataStart + csize
  }
  return out
}

ok('ZIP → CRC32 与标准测试向量一致', crc32(Buffer.from('123456789')) === 0xcbf43926, 'CRC32("123456789") 必须是 0xCBF43926')

ok('ZIP → 空串 CRC 为 0', crc32(Buffer.alloc(0)) === 0, '空输入的 CRC32 必须是 0')

ok('ZIP → 单文件可完整读回', (() => {
  const bytes = Buffer.from('hello 世界', 'utf8')
  const z = buildZip([{ path: 'a.txt', data: bytes }])
  const got = readZipEntries(z.bytes)
  return got.length === 1 && got[0].name === 'a.txt' && got[0].data.equals(bytes) && got[0].crc === crc32(bytes)
})(), '打包后中央目录、CRC、内容都要对得上')

ok('ZIP → 结尾有 EOCD 签名', (() => {
  const z = buildZip([{ path: 'a.txt', data: Buffer.from('x') }])
  return z.bytes.readUInt32LE(z.bytes.length - 22) === 0x06054b50
})(), '解压工具靠 EOCD 定位中央目录，缺了会报"包末尾损坏"')

ok('ZIP → 条目数写进 EOCD', (() => {
  const z = buildZip([
    { path: 'a.txt', data: Buffer.from('a') },
    { path: 'b/c.txt', data: Buffer.from('b') }
  ])
  const eocd = z.bytes.length - 22
  return z.bytes.readUInt16LE(eocd + 8) === 2 && z.bytes.readUInt16LE(eocd + 10) === 2
})(), '本盘条目数与总条目数都要是 2')

/* 重复内容压得动 → 必须走 deflate，否则大文本课件包会大一倍 */
ok('ZIP → 可压缩内容走 deflate', (() => {
  const z = buildZip([{ path: 'big.txt', data: Buffer.from('abc'.repeat(5000)) }])
  const got = readZipEntries(z.bytes)
  return z.deflated === 1 && z.stored === 0 && got[0].method === 8
})(), '重复文本必须被压缩，且 method 标 8')

/* 已压缩过的内容（真随机字节）压完更大 → 必须回落 store */
ok('ZIP → 压不动的内容回落 store', (() => {
  /* ⚠️ 别用「线性同余」这类伪随机：它有周期性，deflate 能压到一半。
     真正的不可压缩样本要从 crypto 取。 */
  const random = randomBytes(4096)
  const z = buildZip([{ path: 'r.bin', data: random }])
  const got = readZipEntries(z.bytes)
  return got[0].method === 0 && got[0].data.equals(random) && z.stored === 1
})(), '压缩后更大时必须存原样，不能比原文件还大')

ok('ZIP → UTF-8 文件名带 EFS 标志', (() => {
  const z = buildZip([{ path: '第一章/讲义.pdf', data: Buffer.from('x') }])
  const flags = z.bytes.readUInt16LE(6)
  const nameLen = z.bytes.readUInt16LE(26)
  const name = z.bytes.subarray(30, 30 + nameLen).toString('utf8')
  return (flags & 0x0800) !== 0 && name === '第一章/讲义.pdf'
})(), '中文路径必须置 bit11（EFS），否则 Windows 解压成乱码')

ok('ZIP → 目录条目以 / 结尾且为空', (() => {
  const z = buildZip([zipDirEntry('空目录'), { path: 'a.txt', data: Buffer.from('a') }])
  const got = readZipEntries(z.bytes)
  return got[0].name === '空目录/' && got[0].size === 0 && got[0].data.length === 0
})(), '空文件夹必须单独写条目，否则解压后消失')

ok('ZIP → 拒绝 .. 路径（Zip Slip）', (() => {
  try { buildZip([{ path: '../evil.txt', data: Buffer.from('x') }]); return false }
  catch { return true }
})(), '带 .. 的路径可能写到解压目录之外，必须直接拒绝')

ok('ZIP → 前导 / 被剥掉（不写入绝对路径）', (() => {
  const p = normalizeZipPath('/etc/passwd')
  return p === 'etc/passwd' && !p.startsWith('/')
})(), '绝对路径必须变成相对路径，否则解压会写到系统目录')

ok('ZIP → 拒绝盘符路径', (() => {
  /* `C:/x` 的分段是 ['C:', 'x']，冒号会被替换，结果不会落在盘符上 */
  const p = normalizeZipPath('C:/x.txt')
  return !/^[A-Za-z]:/.test(p)
})(), '盘符路径在 Windows 上会被当绝对路径，必须消掉冒号')

ok('ZIP → Windows 非法字符被替换', (() => {
  const p = normalizeZipPath('第3章: 复习*?')
  return !/[<>:"|?*]/.test(p) && p.includes('第3章')
})(), ': * ? 在 Windows 上无法建文件，必须换成下划线')

ok('ZIP → 全角冒号不替换', (() => {
  const p = normalizeZipPath('第3章：复习')
  return p === '第3章：复习'
})(), '全角字符合法，不该被改成下划线')

ok('ZIP → Windows 设备名被改写', normalizeZipPath('CON') === '_CON', 'CON/PRN/NUL 在 Windows 上无法创建')

ok('ZIP → 重名文件被拒绝', (() => {
  try { buildZip([
    { path: 'a.txt', data: Buffer.from('1') },
    { path: 'A.TXT', data: Buffer.from('2') }
  ]); return false } catch { return true }
})(), '大小写不同的同名文件在 Windows 上会互相覆盖，必须挡住')

ok('ZIP → 反斜杠按分隔符处理', normalizeZipPath('a\\b\\c.txt') === 'a/b/c.txt', '浏览器/Windows 传来的 \\ 要归一成 /')

ok('ZIP → 末尾点和空格被去掉', (() => {
  const p = normalizeZipPath('dir./file .txt')
  return !p.includes('dir./') && p.startsWith('dir/')
})(), 'Windows 会吃掉目录名末尾的点，随后与相邻目录重名')

ok('ZIP → 多于 65535 条目报错', (() => {
  const many = Array.from({ length: 65536 }, (_, i) => ({ path: `f${i}.txt`, data: Buffer.alloc(0) }))
  try { buildZip(many); return false } catch { return true }
})(), '不实现 ZIP64 就不能写超过 65535 项')

ok('ZIP → 1980 前的时间钳到 1980', (() => {
  const z = buildZip([{ path: 'a.txt', data: Buffer.from('x'), mtime: new Date(1970, 0, 1) }])
  const date = z.bytes.readUInt16LE(12)
  const year = ((date >> 9) & 0x7f) + 1980
  return year >= 1980
})(), 'DOS 时间年份从 1980 起算，写更早的会得到乱码日期')

/* ---------- 目录树摊平（导出前的选择逻辑） ---------- */

function node(over: Partial<CoursewareNode>): CoursewareNode {
  return {
    id: '1', name: 'x', kind: 'file', rpId: 'rp1', ext: 'pdf', size: '1MB',
    teacherName: '', inputTime: '', downloadCount: 0, canDownload: true, ...over
  }
}

ok('导出 → 文件保留目录层级', (() => {
  const t = flattenExportTree([node({ id: 'f1', name: '讲义.pdf' })], '第1章')
  return t.files.length === 1 && t.files[0].path === '第1章/讲义.pdf'
})(), 'zip 内路径必须带祖先目录，否则解压后全堆在根目录')

ok('导出 → 未开放下载进 skipped 且不进 files', (() => {
  const t = flattenExportTree([
    node({ id: 'a', name: 'ok.pdf' }),
    node({ id: 'b', name: 'no.pdf', canDownload: false })
  ])
  return t.files.length === 1 && t.skipped.length === 1 && t.skipped[0] === 'no.pdf'
})(), '跳过的文件要单独报告，不能静默丢弃')

ok('导出 → 文件名为空时回落 id', (() => {
  const t = flattenExportTree([node({ id: 'abc', name: '   ' })])
  return t.files.length === 1 && t.files[0].path === 'abc'
})(), '名字全空白会导致路径为空，必须有个兜底')

ok('导出 → 名字里的斜杠被替换', (() => {
  const t = flattenExportTree([node({ id: 'f', name: 'a/b.pdf' })])
  return t.files[0].path === 'a_b.pdf'
})(), '名字带 / 会让文件跑到别的目录下')

ok('导出 → 缺 rpId 的文件被忽略', (() => {
  const t = flattenExportTree([node({ id: 'f', name: 'a.pdf', rpId: '' })])
  return t.files.length === 0
})(), '没有 rpId 就拿不到票据，硬塞进去只会在下载阶段失败')

ok('导出 → 根目录文件不带前导斜杠', (() => {
  const t = flattenExportTree([node({ id: 'f', name: 'a.pdf' })])
  return t.files[0].path === 'a.pdf'
})(), '包内路径不能以 / 开头')

ok('导出 → 子目录进 dirs 不进 files', (() => {
  const t = flattenExportTree([node({ id: 'd1', name: '第1章', kind: 'folder' })])
  return t.files.length === 0 && t.dirs.length === 1 && t.dirs[0] === '第1章'
})(), '文件夹不能当文件下载')

ok('导出 → 有文件的目录不算空', (() => {
  const empty = collectEmptyDirs([{ path: '第1章/讲义.pdf' }], ['第1章'])
  return empty.length === 0
})(), '目录里有文件时不能再写目录条目，否则解压工具可能报重复')

ok('导出 → 空子目录被保留', (() => {
  const empty = collectEmptyDirs([{ path: '第1章/讲义.pdf' }], ['第1章', '第1章/待补充'])
  return empty.length === 1 && empty[0] === '第1章/待补充'
})(), '空文件夹必须在 zip 里留条目，否则解压后消失')

ok('导出 → 多层祖先都算非空', (() => {
  const empty = collectEmptyDirs([{ path: 'a/b/c/x.pdf' }], ['a', 'a/b', 'a/b/c'])
  return empty.length === 0
})(), '深层文件的每一层祖先都算非空')

ok('导出 → safeSegment 兜底空名', safeSegment('   ', 'id9') === 'id9', '名字全空白会让路径为空')

/* ---------------- 教室占用（room_view 解析） ---------------- */

console.log('\n【教室占用】occupancyKindFromStyle / parseClassroomOccupancyTable')

eq('底色 → 空闲（#fff）', occupancyKindFromStyle('background-color: #fff'), 'free')
eq('底色 → 空闲（#FFFFFF 大写）', occupancyKindFromStyle('background-color: #FFFFFF'), 'free')
eq('底色 → 排课', occupancyKindFromStyle('background-color: #e46868'), 'scheduled')
eq('底色 → 调课', occupancyKindFromStyle('background-color: #9e6868'), 'rescheduled')
eq('底色 → 考试', occupancyKindFromStyle('background-color: #394ed6'), 'exam')
eq('底色 → 实验', occupancyKindFromStyle('background-color: #77bf6d'), 'experiment')
eq('底色 → 其他安排', occupancyKindFromStyle('background-color: #d8cc56'), 'other')
eq('认不出的新底色 → unknown（不猜成空闲）', occupancyKindFromStyle('background-color: #123456'), 'unknown')
eq('没有 background-color → 空闲', occupancyKindFromStyle(''), 'free')

/** 生成一个 49 格的占用行；`styleOf` 决定每格底色。 */
function occRow(header: string, styleOf: (weekday: number, period: number) => string): string {
  let cells = ''
  for (let weekday = 1; weekday <= 7; weekday++) {
    for (let period = 1; period <= 7; period++) {
      cells += `<td title="星期${'一二三四五六日'[weekday - 1]} 第${period}节" style="${styleOf(weekday, period)}"></td>`
    }
  }
  return `<tr><td>${header}</td>${cells}</tr>`
}

const OCC_HTML_FULL = `<table><tbody>${occRow('SY101 (90)', () => 'background-color: #fff')}${occRow(
  'DQ105 (40)',
  (w, p) => (w === 3 && p === 5 ? 'background-color: #e46868' : 'background-color: #fff')
)}</tbody></table>`

const occFull = parseClassroomOccupancyTable(OCC_HTML_FULL)
eq('两间教室都解析出来', occFull.rooms.length, 2)
eq('教室名', occFull.rooms[0].room, 'SY101')
eq('容量', occFull.rooms[0].capacity, 90)
eq('每行 49 格', Object.keys(occFull.rooms[0].cells).length, 49)
eq('空闲格', occupancyAt(occFull.rooms[0], 1, 1), 'free')
eq('第二间教室周三第 5 节是排课', occupancyAt(occFull.rooms[1], 3, 5), 'scheduled')
eq('第二间教室周三第 6 节是空闲', occupancyAt(occFull.rooms[1], 3, 6), 'free')

/* 单元格位置以 title 为准，不是数组下标 —— 上游测试专门锁定了这条。 */
ok('格子按 title 定位而不是顺序', (() => {
  const cells: string[] = []
  for (let i = 1; i <= 49; i++) {
    cells.push(i === 2
      ? '<td title="星期日 第7节" style="background-color: #394ed6"></td>'
      : '<td title="星期一 第1节" style="background-color: #fff"></td>')
  }
  const r = parseClassroomOccupancyTable(`<table><tr><td>SY101 (90)</td>${cells.join('')}</tr></table>`)
  const room = r.rooms[0]
  return occupancyAt(room, 7, 7) === 'exam' && occupancyAt(room, 1, 2) === 'free'
})(), '服务器不保证列顺序，第 2 格的 title 可能写着星期日第 7 节')

ok('title 缺失时退化为顺序铺开', (() => {
  const cells: string[] = []
  for (let i = 1; i <= 49; i++) cells.push('<td style="background-color: #77bf6d"></td>')
  const r = parseClassroomOccupancyTable(`<table><tr><td>SY101 (90)</td>${cells.join('')}</tr></table>`)
  const room = r.rooms[0]
  return occupancyAt(room, 7, 7) === 'experiment' && occupancyAt(room, 1, 1) === 'experiment'
})(), '第 49 格应落到星期日第 7 节')

ok('表头行被跳过', (() => {
  const th = `<tr><th>教室</th>${'<th>节</th>'.repeat(49)}</tr>`
  const r = parseClassroomOccupancyTable(`<table>${th}${occRow('SY101 (90)', () => '#fff')}</table>`)
  return r.rooms.length === 1
})(), '带 th 的表头行不能当成教室行')

ok('空表是合法空结果', (() => {
  const r = parseClassroomOccupancyTable('<table><tbody></tbody></table>')
  return r.rooms.length === 0
})(), '没排课的楼返回空表不算错误')

ok('完全没有表格 → table-missing', (() => {
  try {
    parseClassroomOccupancyTable('<main>none</main>')
    return false
  } catch (err) {
    return err instanceof ClassroomOccupancyParseError && err.reason === 'table-missing'
  }
})(), '用于区分「被踢回登录页」与「这栋楼没教室」')

ok('格子数不足 → malformed-row', (() => {
  try {
    parseClassroomOccupancyTable('<table><tr><td>SY101 (90)</td><td>格</td></tr></table>')
    return false
  } catch (err) {
    return err instanceof ClassroomOccupancyParseError && err.reason === 'malformed-row'
  }
})(), '49 格是硬要求，少了就是页面变了')

ok('教室名解析不出 → malformed-row', (() => {
  const cells = '<td style="background-color:#fff"></td>'.repeat(49)
  try {
    parseClassroomOccupancyTable(`<table><tr><td>   </td>${cells}</tr></table>`)
    return false
  } catch (err) {
    return err instanceof ClassroomOccupancyParseError && err.reason === 'malformed-row'
  }
})(), '行首空白不能悄悄变成空教室名')

eq('教室名本身带括号也能解析', (() => {
  const cells = '<td style="background-color:#fff"></td>'.repeat(49)
  const r = parseClassroomOccupancyTable(`<table><tr><td>机房(A) (60)</td>${cells}</tr></table>`)
  return r.rooms[0].room
})(), '机房(A)', '贪婪匹配会把名字连同容量一起吞掉')

eq('容量缺失记 0 而不编造', (() => {
  const cells = '<td style="background-color:#fff"></td>'.repeat(49)
  const r = parseClassroomOccupancyTable(`<table><tr><td>SY101</td>${cells}</tr></table>`)
  return r.rooms[0].capacity
})(), 0)

/* ---------------- 教室占用：学期下拉 ---------------- */

console.log('\n【教室占用】parseSemesterOptions')

const OCC_SELECT = `<select name="zxjxjhh">
  <option value="2026-2027-2-2">2026-2027-2</option>
  <option value="2026-2027-1-2">2026-2027-1</option>
  <option value="2025-2026-2-2" selected>2025-2026-2</option>
</select>`

const occSel = parseSemesterOptions(OCC_SELECT)
eq('学期全量按页面顺序', occSel?.all.map((o) => o.label), ['2026-2027-2', '2026-2027-1', '2025-2026-2'])
eq('当前学期按 selected 判定（不是第一项）', occSel?.selected, { id: '2025-2026-2-2', label: '2025-2026-2' })

eq('selected 是布尔属性也能认', parseSemesterOptions(
  '<select name="zxjxjhh"><option value="2025-2026-2-2" selected>2025-2026-2</option></select>'
)?.selected, { id: '2025-2026-2-2', label: '2025-2026-2' })

eq('脚本回填当前学期（线上主要方式）', parseSemesterOptions(
  '<select name="zxjxjhh"><option value="2026-2027-1-2">2026-2027-1</option><option value="2025-2026-2-2">2025-2026-2</option></select>' +
  '<script>$("[name=zxjxjhh]").val("2025-2026-2-2");</script>'
)?.selected, { id: '2025-2026-2-2', label: '2025-2026-2' })

eq('没有 select → null', parseSemesterOptions('<div>none</div>'), null)

/* ---------------- 教室占用：校历周日期 ---------------- */

console.log('\n【教室占用】parseAcademicWeeks')

/** 造一个校历页：hidJson（URL 编码）+ hidTitle_<Id>。 */
function calPage(id: number, title: string, rows: Array<{ week: string; dt: string }>): string {
  const json = JSON.stringify([{ Id: id, Json: rows.map((r) => ({ DT: r.dt, Week: r.week })) }])
  return `<input type="hidden" name="hidJson" id="hidJson" value="${encodeURIComponent(json)}" />` +
    `<input type="hidden" id="hidTitle_${id}" value="${title}" />`
}

/** 2026-09-07 00:00 北京时间的 UTC 毫秒。 */
const MS_2026_09_07 = Date.UTC(2026, 8, 6, 16, 0, 0)

const calWeeks = parseAcademicWeeks(calPage(49, '第一学期（2026-2027学年）', [
  { week: '第1教学周', dt: `/Date(${MS_2026_09_07}+0800)/` },
  { week: '休', dt: `/Date(${MS_2026_09_07 + 7 * 86400000}+0800)/` },
  { week: '第2教学周', dt: `/Date(${MS_2026_09_07 + 14 * 86400000}+0800)/` }
]))
eq('学期 label 与 aa 下拉文本文一致', [...calWeeks.keys()], ['2026-2027-1'])
eq('「休」那周被跳过，不占 zc 编号', calWeeks.get('2026-2027-1')?.map((w) => w.week), [1, 2])
eq('周一日期按北京时间取', calWeeks.get('2026-2027-1')?.[0].monday, '2026-09-07')
eq('周日 = 周一 + 6 天', calWeeks.get('2026-2027-1')?.[0].sunday, '2026-09-13')

const springWeeks = parseAcademicWeeks(calPage(48, '第二学期（2025-2026学年）', [
  { week: '第1教学周', dt: `/Date(${MS_2026_09_07}+0800)/` },
  { week: '第18教学周', dt: `/Date(${MS_2026_09_07 + 17 * 86400000}+0800)/` },
  { week: '第1周', dt: `/Date(${MS_2026_09_07 + 18 * 86400000}+0800)/` }
]))
eq('第二学期 label', [...springWeeks.keys()], ['2025-2026-2'])
eq('夏季段第1周 → zc=19（18+1）', springWeeks.get('2025-2026-2')?.map((w) => w.week), [1, 18, 19])

ok('时间戳里的空格也能解析', (() => {
  /* 同一个毫秒值，写成带空格的 `+0800` 必须和紧凑写法得到同一天。 */
  const spaced = parseAcademicWeeks(calPage(1, '第一学期（2026-2027学年）', [
    { week: '第1教学周', dt: `/Date(${MS_2026_09_07} +0800)/` }
  ]))
  return spaced.get('2026-2027-1')?.[0].monday === '2026-09-07'
})(), 'application/x-www-form-urlencoded 解码会把 + 变空格，空格在串中间')

ok('偏移符号被整体替换后（+0800 → 「 0800」）不丢周', (() => {
  /* 2026-10-23 回归：hidJson 预处理把字面 `+` 全替换成空格，剩下的偏移**没有符号**。
     旧正则要求 `[+-]\d{4}` → 整条匹配失败 → 静默跳过该周。 */
  const nosign = parseAcademicWeeks(calPage(1, '第一学期（2026-2027学年）', [
    { week: '第1教学周', dt: `/Date(${MS_2026_09_07} 0800)/` }
  ]))
  return nosign.get('2026-2027-1')?.[0].monday === '2026-09-07'
})(), '缺符号按东八区解释，与 academicCalendar.mondayFromMicrosoftDate 同口径')

eq('hidJson 缺失 → 空 Map（不抛）', parseAcademicWeeks('<div>none</div>').size, 0)
eq('hidJson 坏 JSON → 空 Map（不抛）', parseAcademicWeeks(
  '<input type="hidden" name="hidJson" value="%7Bnope" />'
).size, 0)

/* ---------------- 手势：左滑删除的方向锁与吸附 ----------------
   2026-10-27 流畅度改造：SwipeRow 从「每个 touchmove 都 setState」改成
   「手势期间只写 ref / 直接改 style，松手才提交一次状态」。判定逻辑一旦
   分散在事件回调里就没法测，所以抽成三个纯函数锁住行为 —— 这几个期望值
   全部沿用改造前的既有语义（例如「恰好滑过一半就展开」），不是新约定。 */

console.log('\n【手势】swipeAxis / clampSwipeOffset / settleSwipe')

eq('位移低于阈值 → 方向未定', swipeAxis(3, -4), null)
eq('横向占优 → x', swipeAxis(12, 5), 'x')
eq('纵向占优 → y', swipeAxis(5, -12), 'y')
eq('恰好到达阈值即算越过', swipeAxis(8, 0), 'x')
eq('自定义阈值：10px 在 12px 阈值下仍未定', swipeAxis(10, 0, 12), null)

eq('向左滑：位移原样跟手', clampSwipeOffset(0, -30, 76), -30)
eq('向左滑过头：夹在 -actionWidth', clampSwipeOffset(0, -120, 76), -76)
eq('向右滑：停在 0，不露出左侧空白', clampSwipeOffset(0, 30, 76), 0)
eq('已展开时右滑：从 -actionWidth 起算，不越过 0', clampSwipeOffset(-40, 30, 76), -10)
eq('已展开再左滑：仍夹在 -actionWidth', clampSwipeOffset(-76, -20, 76), -76)

eq('滑过一半 → 吸附展开', settleSwipe(-40, 76), { open: true, offset: -76 })
eq('未到一半 → 回弹收起', settleSwipe(-20, 76), { open: false, offset: 0 })
eq('恰好一半 → 展开（沿用 <= 判定）', settleSwipe(-38, 76), { open: true, offset: -76 })
eq('actionWidth 为 0 → 永不展开', settleSwipe(-10, 0), { open: false, offset: 0 })

/* ---------------- 底栏测量去重 ----------------
   NavBar 的 ResizeObserver 每次回调都会拿到一组新的浮点 centers。此前无论
   有没有变化都 setState，等于每次尺寸抖动都重渲染整条底栏（含 4 个 tab 与
   涟漪层）。centersEqual 让「亚像素级抖动」不再触发渲染。 */

console.log('\n【测量】centersEqual')

ok('完全相同 → 相等', centersEqual([1, 2, 3], [1, 2, 3]))
ok('抖动小于 0.5px → 视为相等（不重渲染）', centersEqual([100, 200], [100.4, 199.7]))
ok('抖动超过 0.5px → 不等（必须重渲染）', !centersEqual([100, 200], [100.6, 200]))
ok('长度不同 → 不等', !centersEqual([1, 2], [1, 2, 3]))
ok('自定义容差 1px', centersEqual([0], [0.9], 1))
ok('空数组 → 相等', centersEqual([], []))

/* ---------------- DDL 分组 ----------------
   从 DDLView 里抽出来的纯计算：原来它散在渲染函数中，勾选一条任务引起的
   每次重渲染都要把全部任务重新分档一遍（并且 urgency 还要再算一次）。
   抽成纯函数后一次算完、可直接测。分档边界与旧实现逐条一致。 */

console.log('\n【DDL 分组】sectionOf / sectionTasks')

const mkTask = (id: number, dueDate: string, status: Task['status'] = 'pending'): Task => ({
  id,
  title: `任务${id}`,
  type: 'homework',
  dueDate,
  priority: 'medium',
  status
})

/* 2026-10-27 是周二，本周日 = 2026-11-01 */
eq('昨天截止 → 逾期', sectionOf('2026-10-26', '2026-10-27', '2026-11-01'), 'overdue')
eq('今天截止 → 今日', sectionOf('2026-10-27', '2026-10-27', '2026-11-01'), 'today')
eq('明天截止 → 明天', sectionOf('2026-10-28', '2026-10-27', '2026-11-01'), 'tomorrow')
eq('本周内更晚 → 本周稍后', sectionOf('2026-11-01', '2026-10-27', '2026-11-01'), 'thisWeek')
eq('超出本周 → 更晚', sectionOf('2026-11-02', '2026-10-27', '2026-11-01'), 'later')

const sectioned = sectionTasks(
  [
    mkTask(1, '2026-10-26'),
    mkTask(2, '2026-10-27'),
    mkTask(3, '2026-10-28'),
    mkTask(4, '2026-10-30'),
    mkTask(5, '2026-11-20'),
    mkTask(6, '2026-10-20', 'done'),
    mkTask(7, '2026-10-26'),
    mkTask(8, '2026-10-26', 'done')
  ],
  '2026-10-27',
  '2026-11-01'
)
eq('逾期档按原顺序收齐（含已逾期但已完成的不进这里）', sectioned.groups.get('overdue')?.map((t) => t.id), [1, 7])
eq('今日档', sectioned.groups.get('today')?.map((t) => t.id), [2])
eq('明天档', sectioned.groups.get('tomorrow')?.map((t) => t.id), [3])
eq('本周稍后档', sectioned.groups.get('thisWeek')?.map((t) => t.id), [4])
eq('更晚档', sectioned.groups.get('later')?.map((t) => t.id), [5])
eq('已完成单独一组，且保持原顺序', sectioned.done.map((t) => t.id), [6, 8])
eq('逾期计数只数未完成', sectioned.overdueCount, 2)
eq('待办计数不含已完成', sectioned.pendingCount, 6)
eq('无任务的空数组 → 五档都在且为空', [...sectionTasks([], '2026-10-27', '2026-11-01').groups.keys()], [
  'today',
  'overdue',
  'tomorrow',
  'thisWeek',
  'later'
])

/* ---------------- 自研选择器的纯数据层（lib/pickerData.ts） ----------------
 * 这一组是 2026-11-09 改「DDL 表单换成自研日期/时间选择器」时补的。
 * 月历排布是这次改造里唯一有真实出错风险的算法（跨月补位、周一开头、闰年、月末），
 * 而它完全是纯函数 —— 抽出来锁住，组件改样式就不会碰到"日期算错"。
 */

console.log('\n【选择器】monthGrid 月历排布')
{
  /* 2026-11-01 是周日 → 它所在周的周一是 2026-10-26，
     所以 11 月面板的第一格是 10-26，而 11-01 落在第 7 格（下标 6）。 */
  const g = monthGrid(2026, 11)
  eq('固定 6 行 × 7 列 = 42 格', g.length, 42)
  eq('第一格是本周周一（10-26）', g[0].iso, '2026-10-26')
  eq('第一格不属于 11 月', g[0].inMonth, false)
  eq('11 月 1 日落在下标 6', g[6].iso, '2026-11-01')
  eq('11 月 1 日属于本月', g[6].inMonth, true)
  eq('11 月 1 日是周日（weekday=7）', g[6].weekday, 7)
  eq('11 月 30 日在下标 35', g[35].iso, '2026-11-30')
  eq('之后是 12 月 1 日', g[36].iso, '2026-12-01')
  eq('12 月 1 日不属于 11 月', g[36].inMonth, false)
  eq('最后格是 12-06', g[41].iso, '2026-12-06')
  eq('本月格数 = 11 月天数 30', g.filter((c) => c.inMonth).length, 30)
}
{
  /* 闰年 2 月：2024-02-01 是周四，29 天。这条专门防"2 月当 28 天"的老 bug。 */
  const g = monthGrid(2024, 2)
  eq('闰年 2 月有 29 个本月格', g.filter((c) => c.inMonth).length, 29)
  eq('闰年 2 月 29 日存在', g.some((c) => c.iso === '2024-02-29' && c.inMonth), true)
  eq('闰年 2 月首格是 2024-01-29（周一）', g[0].iso, '2024-01-29')
}
{
  /* 2026-02-01 是周日 → 首格 2026-01-26；平年 2 月 28 天。 */
  const g = monthGrid(2026, 2)
  eq('平年 2 月有 28 个本月格', g.filter((c) => c.inMonth).length, 28)
  eq('平年没有 2 月 29 日', g.some((c) => c.iso === '2026-02-29'), false)
}
{
  /* 跨年：12 月面板里必须出现次年 1 月的补位格（年份要进位，不能写成 2026-01）。 */
  const g = monthGrid(2026, 12)
  eq('12 月首格是 2026-11-30（周一）', g[0].iso, '2026-11-30')
  ok('12 月面板含次年 1 月补位格', g.some((c) => c.iso.startsWith('2027-01-')))
}
{
  /* 每一格都必须是合法 YYYY-MM-DD 且日期连续 —— addDays / 时区处理写错时，
     这里会立刻出现重复或跳号。 */
  const g = monthGrid(2026, 3)
  const allIso = g.map((c) => c.iso)
  eq('42 格互不重复', new Set(allIso).size, 42)
  ok('全部是合法 ISO 日期', allIso.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)))
  let contiguous = true
  for (let i = 1; i < g.length; i++) {
    if (daysBetween(g[i - 1].iso, g[i].iso) !== 1) contiguous = false
  }
  ok('相邻两格恰好差一天（含跨月）', contiguous)
}

console.log('\n【选择器】quickDates 快捷项')
{
  /* 2026-11-01 是周日：本周日 == 今天、下周一 == 明天，两个都必须被去重掉，
     否则面板上会出现两个写着一模一样日期的按钮。 */
  const q = quickDates('2026-11-01')
  eq('周日当天 → 今天/明天/后天（本周日与下周一被去重）', q.map((x) => x.label), ['今天', '明天', '后天'])
  eq('快捷项 iso 依次 +1 天', q.map((x) => x.iso), ['2026-11-01', '2026-11-02', '2026-11-03'])
  eq('快捷项带周几副标题', q[0].hint, '周日')
}
{
  /* 2026-11-04 是周三：本周日 = 11-08、下周一 = 11-09，都不与今天/明天/后天重合。 */
  const q = quickDates('2026-11-04')
  eq('周三 → 五项齐全', q.map((x) => x.label), ['今天', '明天', '后天', '本周日', '下周一'])
  eq('本周日是 11-08', q[3].iso, '2026-11-08')
  eq('下周一是 11-09', q[4].iso, '2026-11-09')
}
eq('跨月：11-30 的后天是 12-02', quickDates('2026-11-30')[2].iso, '2026-12-02')

console.log('\n【选择器】时间解析与候选')
eq('解析 23:59', parseTimeValue('23:59'), { h: 23, m: 59 })
eq('解析 08:00', parseTimeValue('08:00'), { h: 8, m: 0 })
eq('解析 8:05（小时不补零）', parseTimeValue('8:05'), { h: 8, m: 5 })
eq('空串 → null', parseTimeValue(''), null)
eq('null → null', parseTimeValue(null), null)
eq('越界 24:00 → null', parseTimeValue('24:00'), null)
eq('越界 12:60 → null', parseTimeValue('12:60'), null)
eq('垃圾输入 → null', parseTimeValue('abc'), null)
eq('格式化补零', formatTimeValue(8, 5), '08:05')
eq('格式化 23:59 往返一致', formatTimeValue(23, 59), '23:59')

{
  /* 默认截止时间 23:59 的 59 不是 5 的倍数，必须被单独补进候选，
     否则"新建任务打开面板，没有任何一个分钟格是选中态"。 */
  const base = minuteOptions()
  eq('默认分钟候选 = 0,5,…,55 + 59 共 13 个', base.length, 13)
  eq('第一个是 0', base[0], 0)
  eq('倒数第二个是 55', base[11], 55)
  eq('最后一个是 59（补进来的非 5 倍数档）', base[12], 59)
  ok('候选严格递增', base.every((v, i) => i === 0 || v > base[i - 1]))

  /* 历史数据里可能有 17:37 这种任意分钟：必须被补进候选并保持有序，
     否则打开面板看不到当前值，用户随手一点就把它改掉了。 */
  const withOdd = minuteOptions(37)
  ok('任意分钟 37 被补进候选', withOdd.includes(37))
  ok('补进来后仍严格递增', withOdd.every((v, i) => i === 0 || v > withOdd[i - 1]))
  eq('已是 5 倍数时不重复添加', minuteOptions(35).filter((m) => m === 35).length, 1)
  eq('59 本身就是候选，不重复添加', minuteOptions(59).filter((m) => m === 59).length, 1)
}

/* ---------------- DDL 自定义类型（lib/taskType.ts） ----------------
 * 前端这份与 server/src/taskType.ts 是刻意各写一份的等价实现（前端不能 import 服务端）。
 * 两边口径一旦漂移，表现是「前端让填、后端 400」—— 用户只看到保存失败，看不出为什么。
 * 所以这里把规则锁在前端这份上；服务端那份由 test-units 末尾的同名用例共同约束。
 */

console.log('\n【DDL 类型】taskTypeLabel 展示口径')
eq('内置 homework → 作业', taskTypeLabel('homework'), '作业')
eq('内置 exam → 考试', taskTypeLabel('exam'), '考试')
eq('内置 other → 其他', taskTypeLabel('other'), '其他')
eq('自定义类型原样显示', taskTypeLabel('竞赛'), '竞赛')
eq('空值 → fallback 默认待办', taskTypeLabel(''), '待办')
eq('null → fallback 默认待办', taskTypeLabel(null), '待办')
eq('undefined → 自定义 fallback', taskTypeLabel(undefined, 'DDL'), 'DDL')
/* 内置英文键不能被当成自定义名再显示一次（显示成 "homework" 就说明映射漏了） */
ok('内置键不会漏成英文原文', taskTypeLabel('homework') !== 'homework')

console.log('\n【DDL 类型】normalizeCustomTaskType 归一化')
eq('普通中文名', normalizeCustomTaskType('竞赛'), '竞赛')
eq('去首尾空白', normalizeCustomTaskType('  竞赛  '), '竞赛')
eq('连续空白压成一个', normalizeCustomTaskType('实验   报告'), '实验 报告')
eq('允许下划线与连字符', normalizeCustomTaskType('实验_报告-A'), '实验_报告-A')
eq('允许全角括号', normalizeCustomTaskType('比赛（校赛）'), '比赛（校赛）')
eq('允许数字', normalizeCustomTaskType('第2批'), '第2批')
eq('空串 → null', normalizeCustomTaskType(''), null)
eq('纯空白 → null', normalizeCustomTaskType('   '), null)
/* 内置名不能被自定义占用：否则同一个 type 值会有两种展示口径 */
eq('内置名 homework 不可作自定义', normalizeCustomTaskType('homework'), null)
eq('内置名 exam 不可作自定义', normalizeCustomTaskType('exam'), null)
eq('「其他」按中文不算内置键，可作自定义？→ 否（见实现说明）', normalizeCustomTaskType('其他'), '其他')
/* 字符集是刻意收窄的：type 会进通知标题拼接、日历事件标题、URL 查询参数 */
eq('引号 → null', normalizeCustomTaskType('a"b'), null)
eq('反斜杠 → null', normalizeCustomTaskType('a\\b'), null)
/* 换行/制表符属于 \s：粘贴多行文本时压成单个空格而不是整条拒绝（用户没做错什么，
   拒绝只会让他盯着输入框猜哪一步不对）。控制字符不在 \s 里，走字符集校验被拒。 */
eq('换行压成空格', normalizeCustomTaskType('a\nb'), 'a b')
eq('制表符压成空格', normalizeCustomTaskType('a\tb'), 'a b')
eq('全是换行 → null', normalizeCustomTaskType('\n\n'), null)
eq('NUL 控制字符 → null', normalizeCustomTaskType('a\u0000b'), null)
eq('纯符号 → null', normalizeCustomTaskType('***'), null)
eq('超长（21 个汉字）→ null', normalizeCustomTaskType('一'.repeat(MAX_TASK_TYPE_LEN + 1)), null)
eq('刚好 20 个汉字 → 通过', normalizeCustomTaskType('一'.repeat(MAX_TASK_TYPE_LEN)), '一'.repeat(MAX_TASK_TYPE_LEN))

console.log('\n【DDL 类型】isValidTaskType')
eq('内置 homework 合法', isValidTaskType('homework'), true)
eq('自定义 竞赛 合法', isValidTaskType('竞赛'), true)
eq('空串非法', isValidTaskType(''), false)
eq('null 非法', isValidTaskType(null), false)
eq('数字 123 非法（必须是字符串）', isValidTaskType(123), false)
/* 首尾空白一律不收：类型是标识不是自由文本，「 竞赛」与「竞赛」会变成两个 type */
eq('带首尾空白非法', isValidTaskType(' 竞赛'), false)
eq('尾部空白也非法', isValidTaskType('竞赛 '), false)
eq('非法字符非法', isValidTaskType('a"b'), false)

console.log('\n【DDL 类型】normalizeTaskTypeList 池子归一化')
eq('普通列表原样保留顺序', normalizeTaskTypeList(['竞赛', '实验报告']), ['竞赛', '实验报告'])
eq('去重', normalizeTaskTypeList(['竞赛', '竞赛', '实验']), ['竞赛', '实验'])
eq('剔除内置名', normalizeTaskTypeList(['竞赛', 'homework', '实验']), ['竞赛', '实验'])
eq('剔除非法项', normalizeTaskTypeList(['竞赛', '', 'a"b', null, 123, '实验']), ['竞赛', '实验'])
eq('非数组 → 空', normalizeTaskTypeList(null), [])
eq('字符串不是数组 → 空', normalizeTaskTypeList('竞赛'), [])
/* 上限：防止池子无限膨胀、筛选条变成一堵墙 */
{
  const many = Array.from({ length: 30 }, (_, i) => `类型${i}`)
  eq(`超过 ${MAX_TASK_TYPES} 个时截断`, normalizeTaskTypeList(many).length, MAX_TASK_TYPES)
  eq('截断保留最早的那些（顺序稳定，不随刷新变化）', normalizeTaskTypeList(many)[0], '类型0')
}

console.log('\n【DDL 类型】buildTaskTypeOptions 选项拼装')
{
  const opts = buildTaskTypeOptions(['竞赛', '实验'])
  eq('内置三种在前', opts.slice(0, 3).map((o) => o.value), ['homework', 'exam', 'other'])
  eq('内置三种用中文标签', opts.slice(0, 3).map((o) => o.label), ['作业', '考试', '其他'])
  eq('自定义在后且标签即原值', opts.slice(3), [{ value: '竞赛', label: '竞赛' }, { value: '实验', label: '实验' }])
}
{
  /* 编辑一条类型已被删出池子的老任务：当前值必须被补进选项，
     否则打开表单看不到自己这条的类型、一保存就被悄悄改掉。 */
  const opts = buildTaskTypeOptions(['竞赛'], '报销')
  eq('池子里没有的当前值被补进来', opts.some((o) => o.value === '报销'), true)
  eq('补进来的仍是末尾', opts[opts.length - 1].value, '报销')
}
{
  const opts = buildTaskTypeOptions(['竞赛'], 'homework')
  eq('当前值是内置时不重复补', opts.filter((o) => o.value === 'homework').length, 1)
}

/* ---------------- 功能4：Checklist / 教学周换算 / 72h 预演 ---------------- */

console.log('\n【Checklist】parseNotesChecklist / toggle / append / remove')
{
  const sample = '课本第3章\n- [ ] 预习实验原理\n- [X] 准备器材\nhw:up_id=99'
  const parsed = parseNotesChecklist(sample)
  eq('总步数 2', parsed.totalCount, 2)
  eq('已完成 1', parsed.doneCount, 1)
  eq('保留行号定位', parsed.items.map((x) => [x.lineIndex, x.checked, x.text]), [
    [1, false, '预习实验原理'],
    [2, true, '准备器材']
  ])
  const toggled = toggleChecklistLine(sample, 1)
  eq('切换第 1 行后其余文本无损', toggled, '课本第3章\n- [x] 预习实验原理\n- [X] 准备器材\nhw:up_id=99')
  eq('提取非清单纯备注', extractPlainNoteLines(toggled), '课本第3章\nhw:up_id=99')
  const appended = appendChecklistItems('原始备注\n', ['第一步', '  ', '第二步'])
  eq('追加两步', appended, '原始备注\n- [ ] 第一步\n- [ ] 第二步')
  eq('删除第 1 行', removeChecklistLine(appended, 1), '原始备注\n- [ ] 第二步')
  eq('普通备注快速跳过', parseNotesChecklist('没有清单').totalCount, 0)
}

console.log('\n【周期换算】resolveWeekDate / expandWeeklyTaskDates / formatBatchTaskTitle')
{
  const semWithHoliday: Semester = {
    name: '2026秋季',
    startDate: '2026-09-07',
    totalWeeks: 6,
    weeks: [
      { week: 1, beginDate: '2026-09-07', endDate: '2026-09-13', hasClass: true },
      { week: 2, beginDate: '2026-09-14', endDate: '2026-09-20', hasClass: true },
      { week: 3, beginDate: '2026-09-21', endDate: '2026-09-27', hasClass: true },
      // 跳过 09-28 ~ 10-04 国庆周，第 4 周从 10-05 开始
      { week: 4, beginDate: '2026-10-05', endDate: '2026-10-11', hasClass: true },
      { week: 5, beginDate: '2026-10-12', endDate: '2026-10-18', hasClass: false },
      { week: 6, beginDate: '2026-10-19', endDate: '2026-10-25', hasClass: true }
    ]
  }
  eq('查周次表：第 4 周周三自动跳过放假周落到 10-07', resolveWeekDate(semWithHoliday, 4, 3), {
    week: 4,
    dueDate: '2026-10-07',
    isHoliday: false
  })
  eq('无课周标记 isHoliday=true', resolveWeekDate(semWithHoliday, 5, 1).isHoliday, true)
  eq(
    '批量展开默认剔除无课周',
    expandWeeklyTaskDates(semWithHoliday, [3, 4, 5, 6], 5, true).map((x) => [x.week, x.dueDate]),
    [
      [3, '2026-09-25'],
      [4, '2026-10-09'],
      [6, '2026-10-23']
    ]
  )
  const linearSem: Semester = { name: '线性', startDate: '2026-09-07', totalWeeks: 16, weeks: null }
  eq('无周次表回退线性公式', resolveWeekDate(linearSem, 2, 7), {
    week: 2,
    dueDate: '2026-09-20',
    isHoliday: false
  })
  eq('隔周区间', buildWeekRange(1, 6, 2), [1, 3, 5])
  eq('默认标题前缀', formatBatchTaskTitle('实验报告', 4, true), '第 4 周 · 实验报告')
  eq('占位符替换', formatBatchTaskTitle('第{w}周高数作业', 4, true), '第4周高数作业')
  eq('关闭前缀', formatBatchTaskTitle('实验报告', 4, false), '实验报告')
}

console.log('\n【72h 预演】buildDeadlinePreview')
{
  const mkTask = (id: number, dueDate: string, courseName = '高数'): Task => ({
    id,
    title: `任务${id}`,
    type: 'homework',
    dueDate,
    dueTime: '23:59',
    priority: 'medium',
    status: 'pending',
    courseName
  })
  const ovSaturday: Overview = {
    overdue: [],
    today: [mkTask(1, '2026-10-10', '高数')], // 周六
    tomorrow: [],
    thisWeek: [],
    soon72h: [
      mkTask(1, '2026-10-10', '高数'), // 周六
      mkTask(2, '2026-10-12', '大物')  // 下周一（跨周）
    ],
    counts: { overdue: 0, today: 1, pending: 2, done: 0 }
  }
  const preview = buildDeadlinePreview(ovSaturday, '2026-10-10')
  ok('周六可见下周一跨周 72h 预演', preview !== null)
  eq('跨周件数=1，课程数=2，周末默认展开', [preview?.count, preview?.courseCount, preview?.crossWeekendCount, preview?.defaultExpanded], [2, 2, 1, true])

  const ovSingleMonday: Overview = {
    overdue: [],
    today: [mkTask(1, '2026-10-12', '高数')], // 周一只有 1 条
    tomorrow: [],
    thisWeek: [],
    soon72h: [mkTask(1, '2026-10-12', '高数')],
    counts: { overdue: 0, today: 1, pending: 1, done: 0 }
  }
  eq('工作日仅 1 条时不出现预演卡', buildDeadlinePreview(ovSingleMonday, '2026-10-12'), null)
}

console.log('\n【课程评价】courseIdentity 归一化与成绩分段')
{
  const fromBksy = normalizeCourseIdentity({
    courseCode: 'm108002b',
    courseName: '大学物理（A)Ⅱ',
    fromGrades: false
  })
  const fromGrade = normalizeCourseIdentity({
    courseCode: '',
    courseName: 'M108002B大学物理(A)II0101',
    fromGrades: true
  })
  eq('课表与成绩提取一致课程号', [fromBksy.courseCode, fromGrade.courseCode], ['M108002B', 'M108002B'])
  eq('课表与成绩归一化同一 courseKey', fromBksy.courseKey, fromGrade.courseKey)
  eq('cleanGradeCourseName 短课名不动', cleanGradeCourseName('高数'), '高数')
  eq('normalizeCourseCode 拒绝非法短串', normalizeCourseCode('高数'), '')

  eq('多教师拆分去重', splitTeacherKeys('王伶俐 / 孙晚华、王伶俐'), ['王伶俐', '孙晚华'])
  eq('未知教师过滤为空', splitTeacherKeys('未知教师'), [])

  eq(
    '秋季学期键对齐',
    normalizeTermFromSettings({ id: '2026-fall', name: '2026秋', startDate: '2026-09-07' }).termKey,
    normalizeTermFromGrade('2026-2027', '1').termKey
  )
  eq(
    '春季二月与三月开学均对齐同一学年学期键',
    [
      normalizeTermFromSettings({ id: '2026-spring', name: '2027春', startDate: '2027-02-24' }).termKey,
      normalizeTermFromSettings({ id: '2027-spring', name: '2027春', startDate: '2027-03-01' }).termKey
    ],
    [normalizeTermFromGrade('2026-2027', '2').termKey, normalizeTermFromGrade('2026-2027', '2').termKey]
  )

  eq('百分制成绩分段边界', [
    scoreBandOfGrade(90, '90'),
    scoreBandOfGrade(89.9, '89.9'),
    scoreBandOfGrade(80, '80'),
    scoreBandOfGrade(60, '60'),
    scoreBandOfGrade(59.5, '59.5')
  ], ['90+', '80-89', '80-89', '60-69', '<60'])
  eq('等级制与未出分判定', [
    scoreBandOfGrade(null, '优秀'),
    scoreBandOfGrade(null, 'A-'),
    scoreBandOfGrade(null, '未出分'),
    scoreBandOfGrade(null, '')
  ], ['level', 'level', null, null])
}

console.log('\n【课程评价】evalWindow 时间窗与截止期')
{
  const term = {
    startDate: '2026-09-07',
    totalWeeks: 4,
    weeks: [
      { week: 1, beginDate: '2026-09-07', endDate: '2026-09-13', hasClass: true },
      { week: 2, beginDate: '2026-09-14', endDate: '2026-09-20', hasClass: true },
      { week: 3, beginDate: '2026-09-21', endDate: '2026-09-27', hasClass: true },
      // 跳过国庆周 09-28 ~ 10-04
      { week: 4, beginDate: '2026-10-05', endDate: '2026-10-11', hasClass: true }
    ]
  }
  const dates = computeCourseScheduleDates({ weekStart: 1, weekEnd: 4, weeks: [1, 4], dayOfWeek: 3 }, term)
  eq('按周次表与星期算出首末课日', dates, {
    courseStartDate: '2026-09-09',
    courseEndDate: '2026-10-07',
    termEndDate: '2026-10-11'
  })

  eq('无下学期时截止期为结课后 60 天', computeEditDeadline('2026-10-11'), '2026-12-10')
  eq('下学期开课较早时取开课前 1 天', computeEditDeadline('2026-10-11', '2026-11-20'), '2026-11-19')
  eq('下学期开课晚于 60 天时仍截断为 60 天', computeEditDeadline('2026-10-11', '2027-02-20'), '2026-12-10')

  const deadline = computeEditDeadline('2026-10-11', '2026-11-20')
  eq('未认证课程禁止评价', evaluateEvalWindow({
    todayISO: '2026-09-20', verified: false, ...dates, editDeadline: deadline
  }).phase, 'unverified')
  eq('开课第 6 天未满一周禁止评价', evaluateEvalWindow({
    todayISO: '2026-09-15', verified: true, ...dates, editDeadline: deadline
  }).phase, 'before_open')
  const openInTerm = evaluateEvalWindow({
    todayISO: '2026-09-16', verified: true, ...dates, editDeadline: deadline
  })
  eq('开课第 7 天开放且未结课', [openInTerm.phase, openInTerm.canCreate, openInTerm.courseEnded], ['open', true, false])
  const afterEnd = evaluateEvalWindow({
    todayISO: '2026-10-08', verified: true, ...dates, editDeadline: deadline
  })
  eq('结课次日可改且标记 courseEnded=true', [afterEnd.phase, afterEnd.canEdit, afterEnd.courseEnded], ['open', true, true])
  eq('超截止期后锁定只读', evaluateEvalWindow({
    todayISO: '2026-11-20', verified: true, ...dates, editDeadline: deadline
  }).phase, 'expired')

  eq('成绩兜底学期区间', fallbackTermDatesFromGrade('2025-2026', '2'), {
    courseStartDate: '2026-02-25',
    courseEndDate: '2026-07-05',
    termEndDate: '2026-07-05'
  })
}

console.log('\n【课程评价】contentFilter 敏感词与隐私保护')
{
  ok('正常评语放行', checkSensitiveContent('老师讲得很清楚，2026-2027 学年作业适中，预计 80-89 分。').ok)
  ok('空评语放行', checkSensitiveContent('   ').ok)

  const rPhone = checkSensitiveContent('加我手机 138 1234 5678 交流')
  ok('拦截带空格手机号', !rPhone.ok && rPhone.category === 'privacy')

  const rDigits = checkSensitiveContent('我的学号是 24120001')
  ok('拦截连续 >=7 位数字', !rDigits.ok && rDigits.category === 'privacy')

  const rWx = checkSensitiveContent('有问题加微信：abc_12345')
  ok('拦截微信号诱导', !rWx.ok && rWx.category === 'privacy')

  const rAbuse = checkSensitiveContent('这门课真是太傻*逼\u200B了')
  ok('拦截插字符与零宽字符混淆的辱骂词', !rAbuse.ok && rAbuse.category === 'abuse')

  const rSpam = checkSensitiveContent('期末代 写，稳过')
  ok('拦截拆字广告导流词', !rSpam.ok && rSpam.category === 'spam')

  const tmpDir = mkdtempSync(join(tmpdir(), 'bjtu-cf-'))
  const prevDataDir = process.env.DATA_DIR
  try {
    process.env.DATA_DIR = tmpDir
    resetSensitiveWordsCache()
    writeFileSync(join(tmpDir, 'sensitive-words.txt'), '# 注释行\n违禁测试词\n', 'utf8')
    const rCustom = checkSensitiveContent('包含 违禁*测试词 的句子')
    ok('支持 DATA_DIR/sensitive-words.txt 热加载拦截', !rCustom.ok && rCustom.category === 'custom')
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR
    else process.env.DATA_DIR = prevDataDir
    resetSensitiveWordsCache()
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

console.log('\n【课程评价前端】evalHelpers 归一化与展示辅助')
{
  eq('cleanGradeDisplayName 去教务前后缀', cleanGradeDisplayName('M108002B大学物理（A)Ⅱ[01]'), '大学物理（A)Ⅱ')
  eq('cleanGradeDisplayName 短课名不动', cleanGradeDisplayName('高等数学A'), '高等数学A')
  eq('splitTeacherNames 多分隔符去重与占位过滤', splitTeacherNames('张三 / 李四、未知教师；张三'), ['张三', '李四'])
  eq('gradeTermIdentity 学期键与文案', gradeTermIdentity('2025-2026', '第2学期'), {
    termKey: '2025-2026-2',
    termLabel: '2025-2026 春'
  })
  eq('formatEvalDate 截断 YYYY-MM-DD', formatEvalDate('2026-11-30 14:22:00'), '2026-11-30')
}

/* ---------------- 汇总 ---------------- */

console.log(`\n──────── 单元测试：${pass} 通过 / ${fail} 失败 ────────`)
process.exit(fail === 0 ? 0 : 1)
