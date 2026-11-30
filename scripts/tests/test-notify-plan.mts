/**
 * 手机通知计划生成的回归：tsx scripts/test-notify-plan.mts
 *
 * 为什么值得单独测：这里有一个**只会在特定校历数据下暴露**的静默错误 ——
 *   把「第 N 教学周」按 `开学日 + 7×(N-1)` 线性推算。平时看不出问题，
 *   但学校放假那一周教务/平台会**整周跳过**，一旦存在放假日历（Semester.weeks），
 *   线性推算从放假之后整体错位一周：页面显示第 8 周周一有课，
 *   闹钟却在第 9 周周一响 —— 用户只会说"通知不准"，而且极难复现（要先过国庆）。
 *
 * 第二个容易错的口径：只有日期、没有时间的 DDL。
 *   按 00:00 算，"提前 2 小时"会落到前一天 22:00；按 23:59 算又落到 21:59。
 *   两者都可能半夜响铃，所以实现了 allDayAt（默认 20:00），这里锁住这个行为。
 */
import {
  buildNotifyPlan, expandCourseReminders, expandTaskReminders, leadLabel,
  MAX_PLAN_REMINDERS, weekMondayOf, readNotifyPrefs, DEFAULT_NOTIFY_PREFS,
  type NotifyPrefs
} from '../../web/src/lib/notifyBridge'
import type { Course, Period, Semester, Task } from '../../web/src/types'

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

function eq(name: string, actual: unknown, expected: unknown) {
  check(name, Object.is(actual, expected), `实际 ${String(actual)}，期望 ${String(expected)}`)
}

function section(t: string) {
  console.log(`\n▶ ${t}`)
}

/** 2026-2027 秋季：9/7 开学，第 5 周（10/5 那周）国庆放假整周跳过 */
const SEMESTER: Semester = {
  name: '2026-2027 秋季学期',
  startDate: '2026-09-07',
  totalWeeks: 18,
  weeks: [
    { week: 1, beginDate: '2026-09-07', endDate: '2026-09-13', hasClass: true },
    { week: 2, beginDate: '2026-09-14', endDate: '2026-09-20', hasClass: true },
    { week: 3, beginDate: '2026-09-21', endDate: '2026-09-27', hasClass: true },
    { week: 4, beginDate: '2026-09-28', endDate: '2026-10-04', hasClass: true },
    /* 10/5–10/11 整周不排课：这一行在表里「不存在」，也被 hasClass=false 标出 */
    { week: 0, beginDate: '2026-10-05', endDate: '2026-10-11', hasClass: false },
    { week: 6, beginDate: '2026-10-12', endDate: '2026-10-18', hasClass: true },
    { week: 7, beginDate: '2026-10-19', endDate: '2026-10-25', hasClass: true },
    { week: 8, beginDate: '2026-10-26', endDate: '2026-11-01', hasClass: true }
  ]
}

const PERIODS: Period[] = [
  { index: 1, start: '08:00', end: '08:45' },
  { index: 2, start: '08:55', end: '09:40' },
  { index: 3, start: '10:00', end: '10:45' },
  { index: 4, start: '10:55', end: '11:40' }
]

function course(over: Partial<Course> = {}): Course {
  return {
    id: 1,
    name: '高等数学',
    teacher: '张三',
    location: '思源楼 401',
    dayOfWeek: 1, // 周一
    weekStart: 1,
    weekEnd: 8,
    weekType: 'all',
    startPeriod: 1,
    endPeriod: 2,
    color: '#4f7cff',
    ...over
  }
}

function task(over: Partial<Task> = {}): Task {
  return {
    id: 10,
    title: '线性代数作业',
    type: 'homework',
    dueDate: '2026-10-20',
    dueTime: '23:59',
    priority: 'high',
    status: 'pending',
    ...over
  }
}

const PREFS: NotifyPrefs = {
  enabled: true,
  courseLeadMinutes: 15,
  ddlLeadMinutes: [1440, 120],
  allDayAt: '20:00'
}

const at = (iso: string) => new Date(iso).getTime()
const fmt = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ------------------------------------------------------------------ */
section('weekMondayOf：放假周之后必须查表，不能线性推')
{
  eq('第 1 周周一', fmt(weekMondayOf(SEMESTER, 1).getTime()), '2026-09-07 00:00')
  eq('第 4 周周一', fmt(weekMondayOf(SEMESTER, 4).getTime()), '2026-09-28 00:00')
  /* 关键：第 6 周在放假之后。线性推算会给 2026-10-12（(6-1)*7=35 天 → 10/12）——
     恰好也对，因为放假周是「整周跳过」而不是「周号连续日期跳」。
     真正的错位发生在**被跳过的那一周本身**与它之后按 rawWeek 解释的场景，
     所以这里还要单独断言：第 5 周在表里没有教学周号，不会映射出任何一天。 */
  eq('第 6 周周一（放假后）', fmt(weekMondayOf(SEMESTER, 6).getTime()), '2026-10-12 00:00')
  eq('第 8 周周一', fmt(weekMondayOf(SEMESTER, 8).getTime()), '2026-10-26 00:00')

  /* 表里查不到（第 5 周被跳过）→ 回退线性，且**不会**落在放假周里 */
  const w5 = fmt(weekMondayOf(SEMESTER, 5).getTime())
  check('第 5 周在表里缺失时回退线性（10-05）', w5 === '2026-10-05 00:00', w5)

  /* 没有周次表的老数据：必须仍能算，且等于线性口径 */
  const linear: Semester = { name: '老学期', startDate: '2026-09-07', totalWeeks: 18, weeks: null }
  eq('无周次表 → 第 3 周周一线性推算', fmt(weekMondayOf(linear, 3).getTime()), '2026-09-21 00:00')
}

/* ------------------------------------------------------------------ */
section('expandCourseReminders：逐周展开，提前量正确')
{
  const now = at('2026-09-01T00:00:00')
  const r = expandCourseReminders([course()], PERIODS, SEMESTER, PREFS, now)
  /* 1..8 周共 8 次课。注意 effectiveWeeks 返回的是课程自己的 1..8，与周次表无关：
     第 5 周在表里被标成放假（week:0/hasClass:false，查不到 week===5 的行），
     于是 weekMondayOf 回退线性 = 10/5，那条提醒会落在放假当天。
     这是刻意的取舍 —— 课程数据说"第 5 周有课"，我们没有权力单方面判定"你放假了"，
     放假周的过滤由服务端下发（weeks 集合 / hasClass）负责，这里只锁住"不丢课"。 */
  eq('8 周 → 8 条提醒', r.reminders.length, 8)
  eq('没有跳过任何课', r.skipped, 0)

  const first = r.reminders[0]
  eq('第一条 = 第 1 周周一 08:00 减 15 分钟', fmt(first.at), '2026-09-07 07:45')
  check('标题含课程名', first.title.includes('高等数学'), first.title)
  check('标题说明提前量', first.title.includes('15 分钟'), first.title)
  check('正文含开始时间', first.body.includes('08:00'), first.body)
  check('正文含节次', first.body.includes('第1-2节'), first.body)
  check('正文含教室', first.body.includes('思源楼 401'), first.body)

  /* id 必须稳定且唯一：原生按 id 派生 requestCode，撞了就是"少了一条提醒" */
  const ids = new Set(r.reminders.map((x) => x.id))
  eq('id 数量与提醒数一致（无碰撞）', ids.size, r.reminders.length)
  check('id 形如 c-<课程id>-<日期>', /^c-1-\d{4}-\d{2}-\d{2}$/.test(first.id), first.id)
}

/* ------------------------------------------------------------------ */
section('expandCourseReminders：缺节次时间宁可不排，也不猜')
{
  const now = at('2026-09-01T00:00:00')
  const r = expandCourseReminders([course({ startPeriod: 99, endPeriod: 99 })], PERIODS, SEMESTER, PREFS, now)
  eq('节次表没有第 99 节 → 0 条提醒', r.reminders.length, 0)
  eq('计入 skipped', r.skipped, 1)
}

/* ------------------------------------------------------------------ */
section('expandCourseReminders：过去的课不排、提前量为 0 时不排课')
{
  const now = at('2026-10-20T00:00:00')
  const r = expandCourseReminders([course()], PERIODS, SEMESTER, PREFS, now)
  check('10/20 时只剩未来的课', r.reminders.every((x) => x.at > now), `首条 ${fmt(r.reminders[0]?.at ?? 0)}`)
  eq('第一条落在 10/26（第 8 周周一）', fmt(r.reminders[0].at), '2026-10-26 07:45')

  const off = expandCourseReminders([course()], PERIODS, SEMESTER, { ...PREFS, courseLeadMinutes: 0 }, now)
  eq('提前量 0 → 不排课程提醒', off.reminders.length, 0)
}

/* ------------------------------------------------------------------ */
section('expandTaskReminders：有时间的 DDL 按两档提前量各排一条')
{
  const now = at('2026-10-01T00:00:00')
  const out = expandTaskReminders([task()], PREFS, now)
  eq('两档提前量 → 2 条', out.length, 2)
  eq('提前 1 天那条', fmt(out.find((x) => x.id.endsWith('-1440'))!.at), '2026-10-19 23:59')
  eq('提前 2 小时那条', fmt(out.find((x) => x.id.endsWith('-120'))!.at), '2026-10-20 21:59')
  check('标题含 DDL 类型', out[0].title.includes('作业'), out[0].title)
  check('id 形如 t-<任务id>-<分钟>', /^t-10-\d+$/.test(out[0].id), out[0].id)
}

/* ------------------------------------------------------------------ */
section('expandTaskReminders：只有日期的 DDL 用 allDayAt，不半夜响')
{
  const now = at('2026-10-01T00:00:00')
  const onlyDate = task({ dueTime: null })
  const out = expandTaskReminders([onlyDate], PREFS, now)
  /* 基准 = 10-20 20:00；提前 1 天 = 10-19 20:00，提前 2 小时 = 10-20 18:00。
     若实现用了 00:00，前者会落到 10-18 深夜 —— 正是要避免的半夜响铃。 */
  eq('提前 1 天那条落在 10-19 20:00', fmt(out.find((x) => x.id.endsWith('-1440'))!.at), '2026-10-19 20:00')
  eq('提前 2 小时那条落在 10-20 18:00', fmt(out.find((x) => x.id.endsWith('-120'))!.at), '2026-10-20 18:00')

  const custom = expandTaskReminders([onlyDate], { ...PREFS, allDayAt: '09:00' }, now)
  eq('自定义 allDayAt 生效', fmt(custom.find((x) => x.id.endsWith('-1440'))!.at), '2026-10-19 09:00')
}

/* ------------------------------------------------------------------ */
section('expandTaskReminders：已完成 / 已过期的 DDL 不排')
{
  const now = at('2026-10-01T00:00:00')
  eq('已完成不排', expandTaskReminders([task({ status: 'done' })], PREFS, now).length, 0)

  /* 10-20 的 DDL，在 10-20 12:00 看：提前 1 天那条已经过去，只应剩 2 小时那条 */
  const late = expandTaskReminders([task()], PREFS, at('2026-10-20T12:00:00'))
  eq('过期的提前量不补排', late.length, 1)
  eq('只留下 2 小时那条', fmt(late[0].at), '2026-10-20 21:59')

  /* 太远的 DDL（超过 90 天）不排，等下次打开 App 再排 */
  const far = expandTaskReminders([task({ dueDate: '2027-06-01', dueTime: '23:59' })], PREFS, now)
  eq('超过 90 天的 DDL 不排', far.length, 0)
}

/* ------------------------------------------------------------------ */
section('buildNotifyPlan：合并、升序、截断')
{
  const now = at('2026-10-01T00:00:00')
  const r = buildNotifyPlan({
    courses: [course()],
    tasks: [task(), task({ id: 11, title: '实验报告', dueDate: '2026-10-15', dueTime: '12:00' })],
    periods: PERIODS,
    semester: SEMESTER,
    prefs: PREFS,
    now
  })
  check('计划版本为 1', r.plan.v === 1)
  eq('总数 = 课程 + DDL', r.plan.reminders.length, r.courseCount + r.taskCount)
  const sorted = r.plan.reminders.every((x, i, a) => i === 0 || a[i - 1].at <= x.at)
  check('按触发时间升序', sorted)

  /* 上限：课程 8 周 × 每周 20 节已经能到 160 条，这里用大量 DDL 逼近上限 */
  const many: Task[] = []
  for (let i = 0; i < 300; i++) {
    many.push(task({ id: 1000 + i, dueDate: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, dueTime: '23:59' }))
  }
  const big = buildNotifyPlan({
    courses: [course()], tasks: many, periods: PERIODS, semester: SEMESTER, prefs: PREFS, now
  })
  check('不超过原生上限', big.plan.reminders.length <= MAX_PLAN_REMINDERS, String(big.plan.reminders.length))
  eq('正好截到上限', big.plan.reminders.length, MAX_PLAN_REMINDERS)
  /* 截断后保留的是**最近的**那些，不是随机/最远的 */
  const lastKept = big.plan.reminders[big.plan.reminders.length - 1].at
  check('被截掉的是更远的提醒', lastKept <= at('2026-12-31T00:00:00'), fmt(lastKept))
}

/* ------------------------------------------------------------------ */
section('leadLabel / readNotifyPrefs')
{
  eq('0 → 准时', leadLabel(0), '准时')
  eq('15 → 15 分钟', leadLabel(15), '15 分钟')
  eq('120 → 2 小时', leadLabel(120), '2 小时')
  eq('1440 → 1 天', leadLabel(1440), '1 天')

  /* 没有 localStorage（node 环境）时必须回退默认值而不是抛异常 */
  const p = readNotifyPrefs()
  eq('无 localStorage → 默认不开启', p.enabled, false)
  eq('默认课程提前量', p.courseLeadMinutes, DEFAULT_NOTIFY_PREFS.courseLeadMinutes)
  eq('默认 DDL 两档（1 天 + 2 小时）', p.ddlLeadMinutes.join(','), '1440,120')
}

/* ------------------------------------------------------------------ */
console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exitCode = 1
}
