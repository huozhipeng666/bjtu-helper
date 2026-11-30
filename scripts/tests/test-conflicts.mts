/**
 * 课程时间冲突检测离线回归（scripts 用 tsx 直跑源码，无需起服务）。
 *
 * 为什么值得单独测：冲突判定里唯一容易写错的是「周次怎么比」。
 *   - 用周区间重叠：第 1-8 周与第 9-16 周会误报冲突；
 *   - 不看单双周：单周课与双周课会误报冲突；
 *   - 只看区间不看集合：1-8 单周(1,3,5,7) 与 5-8 周会漏报/多报交集。
 * 这三类错法都不会让页面崩，只会静默给出错误的提醒，所以必须有断言兜底。
 *
 * 用法：npx tsx scripts/test-conflicts.mts
 */
import {
  conflictsWith,
  courseWeeks,
  describeConflict,
  describePair,
  findConflicts,
  formatConflictWeeks,
  formatPeriods,
  type ConflictSubject
} from '../../web/src/lib/conflicts'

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

/** 造一门课；不传 weeks 就走「区间 + 单双周」旧口径 */
function course(
  name: string,
  dayOfWeek: number,
  startPeriod: number,
  endPeriod: number,
  weeks: number[] | null,
  fallback?: { weekStart: number; weekEnd: number; weekType: 'all' | 'odd' | 'even' }
): ConflictSubject {
  return {
    name,
    dayOfWeek,
    startPeriod,
    endPeriod,
    weeks,
    weekStart: fallback?.weekStart ?? weeks?.[0] ?? 1,
    weekEnd: fallback?.weekEnd ?? weeks?.[weeks.length - 1] ?? 1,
    weekType: fallback?.weekType ?? 'all'
  }
}

console.log('\n▶ 周次展开口径（courseWeeks）')
check('weeks 非空 → 直接用集合（去重升序）', String(courseWeeks(course('A', 1, 1, 2, [5, 3, 3, 1]))) === '1,3,5')
check(
  'weeks 为空 → 回退区间+单双周（1-8 单周）',
  String(courseWeeks(course('A', 1, 1, 2, null, { weekStart: 1, weekEnd: 8, weekType: 'odd' }))) ===
    '1,3,5,7'
)
check(
  'weeks 为空 → 回退区间（3-5 全周）',
  String(courseWeeks(course('A', 1, 1, 2, null, { weekStart: 3, weekEnd: 5, weekType: 'all' }))) ===
    '3,4,5'
)

console.log('\n▶ 不该报冲突的场景（误报比漏报更烦人）')
const base = course('数据结构', 3, 3, 4, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])

check('不同天上同一时间 → 不冲突', conflictsWith(course('计算机网络', 4, 3, 4, [1, 2, 3]), [base]).length === 0)
check('同天但节次不重叠（5-6 节）→ 不冲突', conflictsWith(course('计算机网络', 3, 5, 6, [1, 2, 3]), [base]).length === 0)
check(
  '同天节次重叠但周次不相交（1-8 周 vs 9-16 周）→ 不冲突',
  conflictsWith(
    course('计算机网络', 3, 3, 4, [9, 10, 11, 12, 13, 14, 15, 16]),
    [course('数据结构', 3, 3, 4, [1, 2, 3, 4, 5, 6, 7, 8])]
  ).length === 0
)
check(
  '单周课 vs 双周课（同一时段、同为 1-16 周）→ 不冲突',
  conflictsWith(course('体育', 3, 3, 4, [2, 4, 6, 8, 10, 12, 14, 16]), [
    course('习思想', 3, 3, 4, [1, 3, 5, 7, 9, 11, 13, 15])
  ]).length === 0
)

console.log('\n▶ 该报冲突的场景')
{
  const hits = conflictsWith(course('计算机网络', 3, 3, 4, [1, 2, 3, 4]), [base])
  check('节次重叠 + 周次相交 → 报冲突', hits.length === 1)
  check('共同周次只取交集（1,2,3,4）', String(hits[0]?.weeks) === '1,2,3,4', String(hits[0]?.weeks))
}
{
  // 1-8 单周 = 1,3,5,7；5-8 周 = 5,6,7,8 → 交集 5,7
  const hits = conflictsWith(
    course('体育', 3, 3, 4, null, { weekStart: 1, weekEnd: 8, weekType: 'odd' }),
    [course('数据结构', 3, 3, 4, [5, 6, 7, 8])]
  )
  check('单双周口径与精确集合混用 → 交集正确（5,7）', String(hits[0]?.weeks) === '5,7', String(hits[0]?.weeks))
}
{
  const hits = conflictsWith(course('B', 1, 1, 2, [1, 2]), [course('A', 1, 2, 3, [2, 3])])
  check('节次端点相接（1-2 与 2-3）算重叠', hits.length === 1)
}
{
  const hits = conflictsWith(course('A', 1, 1, 4, [1, 2]), [course('B', 1, 2, 3, [1, 2])])
  check('区间包含（1-4 含 2-3）算重叠', hits.length === 1)
}

console.log('\n▶ 冲突类型：overlapping / duplicate')
{
  const hits = findConflicts([
    course('数据结构', 3, 3, 4, [1, 2, 3]),
    course('数据结构', 3, 3, 4, [2, 3, 4])
  ])
  check('同名 + 同节次 + 周次相交 → duplicate', hits[0]?.kind === 'duplicate', String(hits[0]?.kind))
}
{
  const hits = findConflicts([
    course('数据结构', 3, 3, 4, [1, 2]),
    course('数据结构', 3, 4, 5, [1, 2])
  ])
  check('同名但节次不同 → overlapping', hits[0]?.kind === 'overlapping', String(hits[0]?.kind))
}

console.log('\n▶ 整份课表自查（findConflicts）')
{
  const list = [
    course('A', 1, 1, 2, [1, 2, 3]),
    course('B', 1, 2, 3, [3, 4, 5]), // 与 A：重叠且周次交集 {3}
    course('C', 1, 1, 2, [10, 11]), // 与 A/B 都不相交
    course('D', 5, 1, 2, [1]) // 不同天
  ]
  const hits = findConflicts(list)
  check('3 门同天课里只有 A-B 一对冲突', hits.length === 1, `实际 ${hits.length} 对`)
  check(
    'A-B 共同周次为 3',
    hits[0]?.weeks.length === 1 && hits[0]?.weeks[0] === 3,
    String(hits[0]?.weeks)
  )
  check('空列表 → 无冲突', findConflicts([]).length === 0)

  // 教务页面常见：同一课格被拆成两行、周次不重叠 → 不应报重复
  const splitRows = [
    course('大学英语', 2, 1, 2, [1, 2, 3, 4, 5, 6, 7, 8]),
    course('大学英语', 2, 1, 2, [9, 10, 11, 12, 13, 14, 15, 16])
  ]
  check('同一格拆成两段不重叠周次 → 不报冲突/重复', findConflicts(splitRows).length === 0)
}

console.log('\n▶ 展示文案')
check('formatPeriods 单节', formatPeriods(5, 5) === '5 节', formatPeriods(5, 5))
check('formatPeriods 区间', formatPeriods(3, 4) === '3-4 节', formatPeriods(3, 4))
check('formatConflictWeeks 连续段', formatConflictWeeks([1, 2, 3, 4]) === '1-4 周', formatConflictWeeks([1, 2, 3, 4]))
check('formatConflictWeeks 跳段', formatConflictWeeks([1, 3, 5]) === '1,3,5 周', formatConflictWeeks([1, 3, 5]))
{
  const [hit] = findConflicts([
    course('数据结构', 3, 3, 4, [1, 2]),
    course('计算机网络', 3, 4, 5, [2, 3])
  ])
  const pairText = describePair(hit)
  const formText = describeConflict(hit)
  check(
    'describePair 含双方与共同周次',
    pairText === '「数据结构」（周三 3-4 节）与「计算机网络」（周三 4-5 节）冲突 · 共同周次 2 周',
    pairText
  )
  check(
    'describeConflict 以「与…」开头',
    formText === '与「计算机网络」冲突 · 周三 4-5 节 · 共同周次 2 周',
    formText
  )
  check(
    '未命名课程不出现空书名号',
    !describeConflict(hit).includes('「」') && !pairText.includes('「」')
  )
}

console.log('\n──────── 结果 ────────')
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`)
if (failures.length > 0) {
  for (const f of failures) console.error(`  ✗ ${f}`)
  process.exit(1)
}
console.log('全部通过 ✅')
