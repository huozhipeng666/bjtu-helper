/**
 * 智慧课程平台「课表」离线回归：周次表解析 + 逐周网格解析 + 周次聚合 + 放假周判定。
 *
 * 为什么要有这个脚本：课表导入的正确性**全压在**两个纯函数上 ——
 * `parseBksyTimetableWeek`（GBK 页面 → 网格格子）与 `buildBksyTimetableCourses`
 * （逐周网格 → 课程 + 精确周集合）。它们出错的表现是「课表少了几门课」或
 * 「周次整体偏移」，很难在 UI 上肉眼发现。这里用**结构完全一致的合成页面**把它们钉死。
 *
 * 合成页面而不是提交真实抓取页面做 fixture：真实页面单份 85KB × 16 周 ≈ 1.4MB，
 * 且随学校每学期改版就过期；而这里只需要 DOM 形状对，断言反而更聚焦。
 * （周次表本身用 `fixtures/bksy-weeks-2026-fall.json`，与 API 冒烟脚本共用一份。）
 *
 * 用法：
 *   npx tsx scripts/test-bksy-timetable.mts
 *   # 可选：额外跑一遍真实抓取的页面
 *   BKSY_FIXTURE_DIR=/path/to/v2 npx tsx scripts/test-bksy-timetable.mts
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildBksyTimetableCourses,
  mapRowToPeriod,
  parseBksyTimetableWeek,
  parseBksyWeekTable,
  type BksyCell
} from '../../server/src/bksy'
import { listSemesterWeekOptions, resolveSemesterWeek } from '../../server/src/date'
import type { Period, SemesterSettings } from '../../server/src/types'

function fail(msg: string): never {
  console.error('FAIL:', msg)
  process.exit(1)
}
let pass = 0
function ok(name: string): void {
  pass++
  console.log(`  ✅ ${name}`)
}

/* ---------------- 真实周次表（2026-2027-1 学期，实测原样；与 API 冒烟脚本共用） ---------------- */

const JXZ = JSON.parse(
  readFileSync(new URL('../fixtures/bksy-weeks-2026-fall.json', import.meta.url), 'utf8')
) as unknown

console.log('\n① 周次表解析')
const weeks = parseBksyWeekTable(JXZ)
if (weeks.length !== 21) fail(`应解析出 21 条周次，实际 ${weeks.length}`)
ok('21 条周次（0..20）')
if (weeks.find((w) => w.week === 4)?.beginDate !== '2026-10-05') fail('第 4 周起始日应为 2026-10-05')
ok('第 4 周起始日 = 2026-10-05（国庆周被跳过）')
if (weeks.filter((w) => w.hasClass).length !== 16) fail('应有 16 个教学周')
ok('16 个教学周（第 1..16 周）')
if (weeks.find((w) => w.week === 0)?.hasClass !== false) fail('第 0 周不应有课')
ok('第 0 周（开学前）标记为无课')

/* ---------------- 周次解析：放假周必须落在 holiday ---------------- */

const semester: SemesterSettings = {
  name: '2026-2027-1',
  startDate: '2026-09-07',
  totalWeeks: 16,
  weeks
}

console.log('\n② 日期 → 教学周（含放假周）')
const cases: [string, number, string][] = [
  ['2026-08-31', 0, 'before'], // 第 0 周
  ['2026-09-07', 1, 'active'],
  ['2026-09-13', 1, 'active'], // 周日仍属第 1 周
  ['2026-09-21', 3, 'active'],
  ['2026-09-27', 3, 'active'],
  ['2026-09-28', 0, 'holiday'], // ← 国庆周第一天
  ['2026-10-01', 0, 'holiday'], // ← 国庆当天
  ['2026-10-04', 0, 'holiday'], // ← 国庆周最后一天
  ['2026-10-05', 4, 'active'], // ← 放假回来是第 4 周，不是第 5 周
  ['2026-12-28', 16, 'active'],
  ['2027-01-04', 0, 'after'], // 第 17 周（无课）
  ['2027-02-01', 0, 'after']
]
for (const [date, week, phase] of cases) {
  const r = resolveSemesterWeek(date, semester)
  if (r.week !== week || r.phase !== phase) fail(`${date} 应为 第${week}周/${phase}，实际 第${r.week}周/${r.phase}`)
  if (!r.fromTable) fail(`${date} 应来自周次表`)
}
ok(`${cases.length} 个日期全部命中（含 09-28~10-04 判为放假周、10-05 为第 4 周）`)

console.log('\n③ 无周次表时退回线性推算（存量数据不受影响）')
const legacy: SemesterSettings = { name: '旧学期', startDate: '2026-09-07', totalWeeks: 16 }
const legacyOct5 = resolveSemesterWeek('2026-10-05', legacy)
if (legacyOct5.fromTable) fail('无周次表时不应标记 fromTable')
// 线性口径下 10-05 会被算成第 5 周 —— 正是本次要修的错位现象
if (legacyOct5.week !== 5 || legacyOct5.phase !== 'active') fail(`线性口径 10-05 应为第 5 周，实际 ${legacyOct5.week}`)
ok('无周次表：10-05 仍按旧口径算第 5 周（保留兼容，不回退存量行为）')
if (resolveSemesterWeek('2026-08-31', legacy).phase !== 'before') fail('线性口径开学前应为 before')
ok('无周次表：开学前仍为 before')

console.log('\n④ 周次下拉项（教学周 + 放假周）')
const options = listSemesterWeekOptions(semester)
if (options.length !== 17) fail(`应为 16 个教学周 + 1 个放假周 = 17 项，实际 ${options.length}`)
ok('17 项 = 16 教学周 + 1 放假周')
const gap = options.find((o) => o.week === null)
if (!gap || gap.beginDate !== '2026-09-28' || gap.endDate !== '2026-10-04') {
  fail(`放假周应为 2026-09-28 ~ 2026-10-04，实际 ${JSON.stringify(gap)}`)
}
ok('放假周 = 2026-09-28 ~ 2026-10-04（插在第 3 周与第 4 周之间）')
if (options.filter((o) => o.week !== null).map((o) => o.week).join(',') !== Array.from({ length: 16 }, (_, i) => i + 1).join(',')) {
  fail('教学周序号应为 1..16')
}
ok('教学周序号连续为 1..16')

/* ---------------- 节次映射 ---------------- */

console.log('\n⑤ 平台行时间 → 本站节次')
const periods: Period[] = [
  { index: 1, start: '08:00', end: '09:50' },
  { index: 2, start: '10:10', end: '12:00' },
  { index: 3, start: '12:10', end: '14:00' },
  { index: 4, start: '14:10', end: '16:00' },
  { index: 5, start: '16:20', end: '18:10' },
  { index: 6, start: '19:00', end: '20:50' },
  { index: 7, start: '21:00', end: '21:50' }
]
const ROW_TIMES = [' 08:00- 09:50', ' 10:10- 12:00', ' 10:30- 12:20', ' 14:10- 16:00', ' 16:20- 18:10']
const mapped = ROW_TIMES.map((t) => mapRowToPeriod(t, periods))
if (mapped.join(',') !== '1,2,2,4,5') fail(`节次映射应为 1,2,2,4,5，实际 ${mapped.join(',')}`)
ok('5 行 → 节次 1,2,2,4,5（第 2、3 行重叠，都归到第 2 节）')
if (mapRowToPeriod(' 19:00- 20:50', periods) !== 6) fail('晚课应映射到第 6 节')
ok('晚课 19:00-20:50 → 第 6 节')

/* ---------------- 网格解析 + 周次聚合 ---------------- */

/** 按真实课表页的 DOM 形状生成一周的 HTML（含空格子，保证「第几格=星期几」成立） */
function weekHtml(cells: { row: number; day: number; num: string; name: string; teacher: string; room: string }[]): string {
  const rows = ROW_TIMES.map((t, ri) => {
    const lis = Array.from({ length: 7 }, (_, di) => {
      const c = cells.find((x) => x.row === ri && x.day === di)
      if (!c) return '<li class="table-list2 nchooseClass"  >\n</li>'
      return `<li class="table-list2 nchooseClass"  >
        <span class="table-t" onclick="insertOpenCourse('${c.num}','2026-2027-1-2${c.num}10','5994','A1B2C3')" style="cursor: pointer;">课程：${c.name}</span>
        <span class="table-b" >教师：${c.teacher}</span>
        <span class="table-b" >班级：2026-2027-1-2${c.num}10</span>
        <span class="table-m">学生：118人</span>
        <span class="table-j" >教室：${c.room}</span>
      </li>`
    }).join('\n')
    return `<ul class="timetable-tabletlist clearfloat">
      <li class="table-list">
        <span class="table-listsp1">${t}</span>
      </li>
      ${lis}
    </ul>`
  }).join('\n')
  return `<html><body>${rows}</body></html>`
}

console.log('\n⑥ 网格解析')
const oneWeek = parseBksyTimetableWeek(
  weekHtml([
    { row: 0, day: 3, num: 'M108002B', name: '大学物理（A)Ⅱ', teacher: '范玲', room: 'SX203' },
    { row: 4, day: 4, num: 'A109003B', name: '马克思主义基本原理', teacher: '王吉平', room: 'SY210' }
  ])
)
if (oneWeek.length !== 2) fail(`应解析出 2 格，实际 ${oneWeek.length}`)
const phys = oneWeek.find((c) => c.courseNum === 'M108002B')
if (!phys) fail('未解析到大学物理')
if (phys.dayOfWeek !== 4) fail(`周四应 dayOfWeek=4，实际 ${phys.dayOfWeek}`)
if (phys.rowIndex !== 0) fail(`应在第 1 行，实际 rowIndex=${phys.rowIndex}`)
if (phys.name !== '大学物理（A)Ⅱ') fail(`课程名应剥掉「课程：」前缀，实际「${phys.name}」`)
if (phys.teacher !== '范玲') fail(`教师应剥掉「教师：」前缀，实际「${phys.teacher}」`)
if (phys.room !== 'SX203') fail(`教室应剥掉「教室：」前缀，实际「${phys.room}」`)
ok('格子定位（星期=格子序、行序=ul 序）正确')
ok('「课程：/教师：/教室：」前缀全部剥离')
if (oneWeek.find((c) => c.courseNum === 'A109003B')?.teacher !== '王吉平') fail('教师取到了「班级」span')
ok('教师未被同 class 的「班级」span 污染')

console.log('\n⑦ 逐周聚合 → 课程 + 精确周集合')
// 大学物理：每周三第 1 节，1-16 周全上
// 电路基础：每周一第 5 节，1-8 周
// 管理运筹学：周二第 2 行 1-16 周，但教师逐周交替（实测真实数据就是这样）
const weekly = weeks
  .filter((w) => w.hasClass)
  .map((w) => {
    const cells: { row: number; day: number; num: string; name: string; teacher: string; room: string }[] = [
      { row: 0, day: 2, num: 'M108002B', name: '大学物理（A)Ⅱ', teacher: '范玲', room: 'SX203' }
    ]
    if (w.week <= 8) cells.push({ row: 4, day: 0, num: 'M307019B', name: '电路基础', teacher: '叶晶晶', room: 'SY105' })
    cells.push({
      row: 1,
      day: 1,
      num: 'C104325B',
      name: '管理运筹学（A）',
      teacher: w.week % 2 === 1 ? '王伶俐' : '孙晚华',
      room: 'SY306'
    })
    return { week: w.week, cells: parseBksyTimetableWeek(weekHtml(cells)) }
  })

const built = buildBksyTimetableCourses(weekly, periods)
const physCourse = built.find((c) => c.courseNum === 'M108002B')
if (!physCourse) fail('未聚合出大学物理')
if (physCourse.weeks.join(',') !== Array.from({ length: 16 }, (_, i) => i + 1).join(',')) {
  fail(`大学物理周次应为 1..16，实际 [${physCourse.weeks.join(',')}]`)
}
ok('大学物理：16 周网格合并为 weeks = 1..16')
if (physCourse.dayOfWeek !== 3 || physCourse.startPeriod !== 1 || physCourse.endPeriod !== 1) {
  fail(`大学物理应为 周三/第1节，实际 周${physCourse.dayOfWeek}/第${physCourse.startPeriod}节`)
}
ok('大学物理：周三 第 1 节')

const circuit = built.find((c) => c.courseNum === 'M307019B')
if (!circuit || circuit.weeks.join(',') !== '1,2,3,4,5,6,7,8') fail(`电路基础应为 1-8 周，实际 [${circuit?.weeks.join(',')}]`)
ok('电路基础：1-8 周（第 9 周起不再出现）')

const or = built.find((c) => c.courseNum === 'C104325B')
if (!or) fail('未聚合出管理运筹学')
if (or.weeks.length !== 16) fail(`管理运筹学应 16 周，实际 ${or.weeks.length}`)
if (or.teacher !== '王伶俐') fail(`教师逐周交替时应取众数，实际「${or.teacher}」`)
ok('管理运筹学：教师逐周交替（王伶俐/孙晚华）取众数 → 王伶俐')
if (built.length !== 3) fail(`应聚合出 3 门课，实际 ${built.length}`)
ok('聚合出 3 条记录（课程 × 星期 × 行序 唯一）')

/* ---------------- 可选：真实抓取页面 ---------------- */

const dir = process.env.BKSY_FIXTURE_DIR
if (dir) {
  console.log(`\n⑧ 真实抓取页面回归（${dir}）`)
  if (!existsSync(join(dir, 'jxz.json'))) fail(`未找到 ${join(dir, 'jxz.json')}`)
  const realWeeks = parseBksyWeekTable(JSON.parse(readFileSync(join(dir, 'jxz.json'), 'utf8')))
  const realWeekly: { week: number; cells: BksyCell[] }[] = []
  for (const w of realWeeks.filter((x) => x.hasClass)) {
    const f = join(dir, `week-${w.week}.html`)
    if (!existsSync(f)) continue
    realWeekly.push({ week: w.week, cells: parseBksyTimetableWeek(readFileSync(f, 'utf8')) })
  }
  if (realWeekly.length === 0) fail('没有可用的真实周页面')
  const real = buildBksyTimetableCourses(realWeekly, periods)
  const fmt = (c: (typeof real)[number]) => `${c.courseNum} 周${c.dayOfWeek} 节${c.startPeriod} [${c.weeks.join(',')}] ${c.teacher} ${c.room}`
  console.log(real.map((c) => `    ${fmt(c)}`).join('\n'))
  // 大学物理：周一第 1 节 + 周三第 2 节，各 1-16 周
  const pMon = real.find((c) => c.courseNum === 'M108002B' && c.dayOfWeek === 1)
  if (!pMon || pMon.startPeriod !== 1 || pMon.weeks.length !== 16) fail(`真实数据 大学物理(周一) 不符：${pMon && fmt(pMon)}`)
  ok('真实数据 大学物理 周一第 1 节 1-16 周')
  const pWed = real.find((c) => c.courseNum === 'M108002B' && c.dayOfWeek === 3)
  if (!pWed || pWed.startPeriod !== 2 || pWed.weeks.length !== 16) fail(`真实数据 大学物理(周三) 不符：${pWed && fmt(pWed)}`)
  ok('真实数据 大学物理 周三第 2 节 1-16 周')
  const ci = real.find((c) => c.courseNum === 'M307019B' && c.dayOfWeek === 1)
  if (!ci || ci.startPeriod !== 5 || ci.weeks.join(',') !== '1,2,3,4,5,6,7,8') fail(`真实数据 电路基础 不符：${ci && fmt(ci)}`)
  ok('真实数据 电路基础 周一第 5 节 1-8 周')
  // 马原：周二第 5 节全周 + 周五第 5 节仅双周 —— 单双周必须由 weeks 精确表达
  const marxFri = real.find((c) => c.courseNum === 'A109003B' && c.dayOfWeek === 5)
  if (!marxFri || marxFri.weeks.join(',') !== '2,4,6,8,10,12,14,16') {
    fail(`真实数据 马原(周五) 应为双周 2,4,...,16，实际 [${marxFri?.weeks.join(',')}]`)
  }
  ok('真实数据 马原 周五仅双周 2,4,...,16')
  if (real.length !== 19) fail(`真实数据应聚合出 19 条记录，实际 ${real.length}`)
  ok('真实数据聚合出 19 条记录（与教务课表逐条吻合）')
} else {
  console.log('\n⑧ 跳过真实抓取页面回归（未设置 BKSY_FIXTURE_DIR）')
}

console.log(`\n全部通过：${pass} 项\n`)
