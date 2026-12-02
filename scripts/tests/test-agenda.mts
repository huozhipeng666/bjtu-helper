/**
 * 首页议程纯函数回归（模块 B）：npx tsx scripts/tests/test-agenda.mts
 *
 * 这些规则错了**不会报错**，只会让首页静默少一条或多一条：
 *   ① 考试被「一键转 DDL」复制成 Task 后，不去重就会在议程里出现两次；
 *   ② 逾期任务必须置顶 —— 否则它会被"未来三天"的课程挤到下面，用户以为已经交过；
 *   ③ 只有日期没有时间的任务，截止时刻是当天 23:59，不是 00:00（差一天）；
 *   ④ 已经下课的课程不该出现在「接下来」；
 *   ⑤ 放假周没有课，但 DDL 照常显示 —— 放假不等于没有作业。
 *
 * 固定时间锚点：2026-12-02（周三）10:00，本周一 11-30、周日 12-06。
 */
import type { Course, Exam, Overview, Task, WeekData, WeekCourse } from '../../web/src/types'
import { agendaWhenLabel, buildAgenda } from '../../web/src/lib/agenda'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? ` -> ${detail}` : ''}`)
  }
}
const section = (t: string) => console.log(`\n▶ ${t}`)

const NOW = new Date(2026, 11, 2, 10, 0, 0, 0)

function course(id: number, name: string, day: number, start: string, end: string): WeekCourse {
  const base: Course = {
    id,
    name,
    teacher: '张老师',
    location: `教三 ${300 + id}`,
    dayOfWeek: day,
    weekStart: 1,
    weekEnd: 16,
    weekType: 'all',
    startPeriod: id * 2,
    endPeriod: id * 2 + 1,
    color: '#4f7cff'
  }
  return { ...base, startTime: start, endTime: end }
}

function task(id: number, title: string, dueDate: string, dueTime?: string | null): Task {
  return {
    id,
    title,
    type: 'homework',
    dueDate,
    dueTime: dueTime ?? null,
    priority: 'medium',
    status: 'pending'
  }
}

/** 周一…周日 的 DayData 骨架（2026-11-30 ~ 12-06） */
function weekWith(coursesByDay: Record<number, WeekCourse[]>, weekState: WeekData['weekState'] = 'active'): WeekData {
  const dates = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']
  return {
    date: '2026-12-02',
    weekNumber: 14,
    rawWeek: 14,
    weekState,
    weekStart: '2026-11-30',
    weekEnd: '2026-12-06',
    semester: { name: '2026-2027 秋季学期', startDate: '2026-08-24', totalWeeks: 18 },
    weekOptions: [],
    days: dates.map((date, i) => ({
      date,
      isToday: date === '2026-12-02',
      weekday: i + 1,
      courses: coursesByDay[i + 1] ?? [],
      tasks: []
    }))
  }
}

function overviewWith(parts: Partial<Overview>): Overview {
  return {
    overdue: [],
    today: [],
    tomorrow: [],
    thisWeek: [],
    soon72h: [],
    counts: { overdue: 0, today: 0, pending: 0, done: 0 },
    ...parts
  }
}

const EXAM: Exam = {
  id: 7,
  courseName: '英语四级',
  examDate: '2026-12-03',
  startTime: '09:00',
  endTime: '11:00',
  location: '教一 105',
  seat: 'A-12',
  note: '',
  source: 'mis',
  taskId: 99,
  createdAt: '2026-11-20T00:00:00Z'
}

const week = weekWith({
  1: [course(3, '体育', 1, '08:00', '09:40')], // 周一，早已下课
  3: [course(1, '高等数学', 3, '08:00', '11:40'), course(2, '大学物理', 3, '14:00', '15:40')]
})

const overview = overviewWith({
  overdue: [task(1, '线代作业 3', '2026-11-30')],
  today: [task(2, '实验报告', '2026-12-02')],
  /* 同一条任务在 thisWeek 里再出现一次：验证按 id 去重 */
  thisWeek: [task(2, '实验报告', '2026-12-02'), task(4, '下周的任务', '2026-12-07')],
  counts: { overdue: 1, today: 1, pending: 3, done: 2 }
})

section('合并与去重')
const agenda = buildAgenda({ week, overview, exams: [EXAM], now: NOW })
const keys = agenda.map((i) => i.key)

check('考试与其生成的 Task 只出现一次（任务被剔除）', !keys.includes('task:99') && keys.filter((k) => k === 'exam:7').length === 1, keys.join(','))
check('同一任务在多个分组里只出现一次', keys.filter((k) => k === 'task:2').length === 1, keys.join(','))
check('已下课的课程不出现', !keys.includes('course:3:2026-11-30'), keys.join(','))
check('正在上的课进入议程', keys.includes('course:1:2026-12-02'), keys.join(','))
check('超出本周的任务被裁掉', !keys.includes('task:4'), keys.join(','))
check('议程共 5 条（考试 1 + 课程 2 + 任务 2）', agenda.length === 5, `实际 ${agenda.length}：${keys.join(',')}`)

section('排序与时间')
check('逾期任务置顶', agenda[0].kind === 'task' && agenda[0].overdueDays === 2, `首条 ${agenda[0].key} overdueDays=${agenda[0].overdueDays}`)
const t2 = agenda.find((i) => i.key === 'task:2')!
check('没有 dueTime 的任务落在 23:59', t2.at.getHours() === 23 && t2.at.getMinutes() === 59, t2.at.toString())
check('课程按上课时刻升序（数学在物理前）', keys.indexOf('course:1:2026-12-02') < keys.indexOf('course:2:2026-12-02'))
check('考试带的考场与座位拼进副标题', agenda.find((i) => i.key === 'exam:7')!.subtitle === '教一 105 · 座位 A-12')

section('文案')
check('逾期文案「已逾期 2 天」', agendaWhenLabel(agenda[0], NOW) === '已逾期 2 天', agendaWhenLabel(agenda[0], NOW))
check('当天文案「今天 23:59」', agendaWhenLabel(t2, NOW) === '今天 23:59', agendaWhenLabel(t2, NOW))
const examItem = agenda.find((i) => i.key === 'exam:7')!
check('次日文案「明天 09:00」', agendaWhenLabel(examItem, NOW) === '明天 09:00', agendaWhenLabel(examItem, NOW))

section('放假周：课程为空，任务照常')
const holidayWeek = weekWith({}, 'holiday')
const holidayAgenda = buildAgenda({
  week: holidayWeek,
  overview: overviewWith({ today: [task(5, '假期作业', '2026-12-02')] }),
  exams: [],
  now: NOW
})
check('放假周没有课程条目', holidayAgenda.every((i) => i.kind !== 'course'), holidayAgenda.map((i) => i.key).join(','))
check('放假周的任务仍然显示', holidayAgenda.some((i) => i.key === 'task:5'), holidayAgenda.map((i) => i.key).join(','))

console.log(`\n──────── 结果 ────────\n通过 ${pass} 项，失败 ${fail} 项`)
if (fail > 0) {
  console.error('存在失败项 ❌')
  process.exit(1)
}
console.log('全部通过 ✅')
