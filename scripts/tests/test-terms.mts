/**
 * 多学期（Term）纯函数离线回归：npx tsx scripts/test-terms.mts
 *
 * 为什么单独测：terms.ts 是全项目唯一维护「学期列表 ↔ semester 镜像一致性」的地方，
 * 它一旦出错，表现是「切了学期但课表没变」「改开学日把课丢了」这类**静默数据错位**，
 * 而不是报错。核心不变量有两条，本文件逐条断言：
 *   ① terms 是唯一事实来源，semester 永远等于 terms[currentTermId]；
 *   ② Term.id 由开学日一次性生成，之后编辑开学日**不得**改变 id（否则课程归属断裂）。
 */
import {
  addTerm,
  currentTerm,
  makeTermId,
  normalizeSettings,
  setCurrentOfficialCredits,
  switchTerm,
  updateTerm
} from '../../server/src/terms'
import type { Settings } from '../../server/src/types'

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

/** 改造前的存量设置：只有 semester，没有 terms / currentTermId */
function legacy(over: Partial<Settings> = {}): Settings {
  return {
    semester: { name: '2026-2027 学年 秋季学期', startDate: '2026-09-07', totalWeeks: 16 },
    periods: [
      { index: 1, start: '08:00', end: '08:45' },
      { index: 2, start: '08:55', end: '09:40' }
    ],
    ...over
  }
}

console.log('\n▶ makeTermId：由开学日生成稳定可读 id')
check('9 月（秋季）→ 当年 2026-fall', makeTermId('2026-09-07') === '2026-fall', makeTermId('2026-09-07'))
check('3 月（春季）→ 当年 2027-spring', makeTermId('2027-03-01') === '2027-spring', makeTermId('2027-03-01'))
check(
  '2 月（学年跨年）→ 上一年的 spring',
  makeTermId('2027-02-22') === '2026-spring',
  makeTermId('2027-02-22')
)
check(
  '1 月（学年跨年）→ 上一年的 fall',
  makeTermId('2026-01-15') === '2025-fall',
  makeTermId('2026-01-15')
)
check('7/8 月（暑期）→ 归入当年 fall', makeTermId('2026-07-06') === '2026-fall', makeTermId('2026-07-06'))
check('id 已占用 → 追加 -2', makeTermId('2026-09-07', new Set(['2026-fall'])) === '2026-fall-2')
check(
  'id 与 -2 都被占用 → 追加 -3',
  makeTermId('2026-09-07', new Set(['2026-fall', '2026-fall-2'])) === '2026-fall-3'
)
check('非法日期不抛错（回落到当前年份）', typeof makeTermId('') === 'string' && makeTermId('').length > 0)

console.log('\n▶ normalizeSettings：存量单学期数据零迁移升格')
{
  const before = legacy({ officialCredits: 88 })
  const snapshot = JSON.stringify(before)
  const s = normalizeSettings(before)

  check('缺 terms → 合成 1 个学期', s.terms?.length === 1, String(s.terms?.length))
  check('合成学期 id 取自开学日', s.terms?.[0].id === '2026-fall', String(s.terms?.[0].id))
  check('currentTermId 指向该学期', s.currentTermId === '2026-fall', String(s.currentTermId))
  check(
    'semester 镜像与学期一致（名称/开学日/周数）',
    s.semester.name === s.terms![0].name &&
      s.semester.startDate === s.terms![0].startDate &&
      s.semester.totalWeeks === s.terms![0].totalWeeks
  )
  check('顶层 officialCredits 升格到学期上', s.terms?.[0].officialCredits === 88, String(s.terms?.[0].officialCredits))
  check('顶层 officialCredits 仍可读（镜像保留）', s.officialCredits === 88)
  check('不改动传入对象（纯函数）', JSON.stringify(before) === snapshot)
  check('幂等：再次归一化结果完全相同', JSON.stringify(normalizeSettings(s)) === JSON.stringify(s))
  check('currentTerm(settings) 能直接取出当前学期', currentTerm(before).id === '2026-fall')
}
{
  const s = normalizeSettings(
    legacy({
      terms: [
        { id: '2026-fall', name: 'A', startDate: '2026-09-07', totalWeeks: 16 },
        { id: '2027-spring', name: 'B', startDate: '2027-02-22', totalWeeks: 16 }
      ],
      currentTermId: 'does-not-exist'
    })
  )
  check('currentTermId 指向不存在的学期 → 回退到列表首项', s.currentTermId === '2026-fall', String(s.currentTermId))
  check('回退后 semester 镜像同步为首项', s.semester.name === 'A', s.semester.name)
}
{
  const s = normalizeSettings(
    legacy({
      terms: [{ id: '2027-spring', name: '春季', startDate: '2027-02-22', totalWeeks: 18 }],
      currentTermId: '2027-spring'
    })
  )
  check('已有 terms → semester 立即换成当前学期口径（开学日）', s.semester.startDate === '2027-02-22', s.semester.startDate)
  check('已有 terms → 总周数随之切换', s.semester.totalWeeks === 18, String(s.semester.totalWeeks))
}

console.log('\n▶ addTerm：新建学期')
{
  const base = normalizeSettings(legacy())
  const { settings: s, term } = addTerm(base, { name: '春季学期', startDate: '2027-02-22', totalWeeks: 16 })
  check('列表增加一项', s.terms?.length === 2, String(s.terms?.length))
  check('新学期 id 为 2026-spring', term.id === '2026-spring', term.id)
  check('默认切换过去（makeCurrent 未传）', s.currentTermId === term.id, String(s.currentTermId))
  check('semester 镜像跟着变成新学期', s.semester.startDate === '2027-02-22', s.semester.startDate)
  check('原有学期原样保留', s.terms?.[0].id === '2026-fall' && s.terms[0].startDate === '2026-09-07')

  const keep = addTerm(base, { name: '暑期小学期', startDate: '2026-07-06', totalWeeks: 4, makeCurrent: false })
  check('makeCurrent=false → 不切换当前学期', keep.settings.currentTermId === '2026-fall', String(keep.settings.currentTermId))
  check('makeCurrent=false → semester 镜像不动', keep.settings.semester.startDate === '2026-09-07')

  const same = addTerm(base, { name: '重复开学日', startDate: '2026-09-07', totalWeeks: 16 })
  check('开学日相同 → 第二个学期 id 追加 -2', same.term.id === '2026-fall-2', same.term.id)
}

console.log('\n▶ updateTerm：编辑学期不改变课程归属')
{
  // 显式把当前学期设为 2026-spring，这样「改 2026-fall」才是真正的「改非当前学期」
  const s0 = addTerm(normalizeSettings(legacy()), {
    name: '春季学期',
    startDate: '2027-02-22',
    totalWeeks: 16,
    makeCurrent: true
  }).settings
  check('前置：当前学期 = 2026-spring', s0.currentTermId === '2026-spring', String(s0.currentTermId))

  const s1 = updateTerm(s0, '2026-fall', { startDate: '2026-09-14', totalWeeks: 17 })
  const edited = s1.terms!.find((t) => t.id === '2026-fall')!
  check('★ 改开学日但 id 不变（课程归属不丢）', edited.id === '2026-fall', edited.id)
  check('开学日已更新', edited.startDate === '2026-09-14', edited.startDate)
  check('总周数已更新', edited.totalWeeks === 17, String(edited.totalWeeks))
  check('学期名未被清空（patch 只带部分字段）', edited.name === '2026-2027 学年 秋季学期', edited.name)

  check('改非当前学期 → 当前学期不变', s1.currentTermId === '2026-spring', String(s1.currentTermId))
  check('改非当前学期 → semester 镜像不受影响', s1.semester.startDate === '2027-02-22', s1.semester.startDate)

  const s2 = updateTerm(s1, '2026-spring', { name: '改名后的当前学期' })
  check('改当前学期 → semester 镜像同步新名称', s2.semester.name === '改名后的当前学期', s2.semester.name)
  check('改当前学期 → id 依然不变', s2.currentTermId === '2026-spring', String(s2.currentTermId))
  check(
    '改当前学期 → 同期其它学期不受影响',
    s2.terms!.find((t) => t.id === '2026-fall')!.startDate === '2026-09-14'
  )
}

console.log('\n▶ switchTerm / setCurrentOfficialCredits')
{
  const s0 = addTerm(normalizeSettings(legacy({ officialCredits: 88 })), {
    name: '春季学期',
    startDate: '2027-02-22',
    totalWeeks: 16,
    makeCurrent: true
  }).settings
  check('前置：新建后当前学期 = 2026-spring', s0.currentTermId === '2026-spring', String(s0.currentTermId))

  const back = switchTerm(s0, '2026-fall')
  check('切换回旧学期：currentTermId 正确', back.currentTermId === '2026-fall', String(back.currentTermId))
  check('切换回旧学期：semester 镜像回到 2026-09-07', back.semester.startDate === '2026-09-07', back.semester.startDate)
  check('切换回旧学期：officialCredits 镜像恢复该校区的值 88', back.officialCredits === 88, String(back.officialCredits))
  check('切换学期不影响学期列表长度', back.terms?.length === 2)

  let threw = false
  try {
    switchTerm(s0, 'nope')
  } catch {
    threw = true
  }
  check('切换到不存在的学期 → 抛错（不静默写入坏状态）', threw)

  const withCredits = setCurrentOfficialCredits(s0, 95)
  check(
    'officialCredits 只写当前学期（spring=95，fall 保持 88）',
    withCredits.terms!.find((t) => t.id === '2026-spring')!.officialCredits === 95 &&
      withCredits.terms!.find((t) => t.id === '2026-fall')!.officialCredits === 88,
    JSON.stringify(withCredits.terms!.map((t) => [t.id, t.officialCredits]))
  )
  check('顶层镜像同步为 95', withCredits.officialCredits === 95)
}

console.log('\n▶ ★ 官方学分不得跨学期串味（曾真实发生的 bug）')
{
  /* 老学期没导入过教务（officialCredits=null），新学期导入过（=20）。
     切回老学期时，曾经因为「顶层有值就回填到当前学期」的逻辑，把 20 带到了老学期上，
     表现为「切了学期但总学分没变」。这里锁死正确行为。 */
  const fresh = addTerm(normalizeSettings(legacy()), {
    name: '春季学期',
    startDate: '2027-02-22',
    totalWeeks: 16
  }).settings
  const withSpring = setCurrentOfficialCredits(fresh, 20)
  check('前置：新学期 officialCredits=20', withSpring.terms!.find((t) => t.id === '2026-spring')!.officialCredits === 20)

  const toFall = switchTerm(withSpring, '2026-fall')
  check(
    '★ 切到没有学分的学期，顶层镜像必须是 null（不得变成 20）',
    (toFall.officialCredits ?? null) === null,
    String(toFall.officialCredits)
  )
  check(
    '★ 被切走的学期学分原样保留 20',
    toFall.terms!.find((t) => t.id === '2026-spring')!.officialCredits === 20,
    String(toFall.terms!.find((t) => t.id === '2026-spring')!.officialCredits)
  )
  check(
    '★ 切回新学期，镜像恢复 20',
    switchTerm(toFall, '2026-spring').officialCredits === 20
  )
  check(
    '新建学期后顶层镜像归 null（新学期必然没有学分）',
    (addTerm(toFall, { name: 'X', startDate: '2028-02-21', totalWeeks: 16 }).settings.officialCredits ?? null) === null
  )
}

console.log('\n▶ 一致性不变量（遍历多种操作序列）')
{
  let s = normalizeSettings(legacy())
  s = addTerm(s, { name: 'B', startDate: '2027-02-22', totalWeeks: 16 }).settings
  s = addTerm(s, { name: 'C', startDate: '2026-07-06', totalWeeks: 4, makeCurrent: false }).settings
  s = switchTerm(s, '2026-fall')
  s = updateTerm(s, '2026-fall', { totalWeeks: 18 })
  const cur = s.terms!.find((t) => t.id === s.currentTermId)!
  /* 逐个字段比对而不是 JSON.stringify 整对象：
     Semester 在 2026-10-01 的「周次模型」改造中多了 weeks 字段（值可能是 null，
     而 JSON.stringify 会保留 null、丢掉 undefined），整对象比较会因多出
     `"weeks":null` 而假报失败 —— 那个失败与被测行为无关，纯粹是断言写法过时。
     逐字段比对还顺带把 weeks 也纳入了不变量，这正是放假周错位那类 bug 的源头。 */
  check(
    'semester.name 恒等于 terms[currentTermId].name',
    s.semester.name === cur.name,
    `${s.semester.name} vs ${cur.name}`
  )
  check(
    'semester.startDate 恒等于 terms[currentTermId].startDate',
    s.semester.startDate === cur.startDate,
    `${s.semester.startDate} vs ${cur.startDate}`
  )
  check(
    'semester.totalWeeks 恒等于 terms[currentTermId].totalWeeks',
    s.semester.totalWeeks === cur.totalWeeks,
    `${s.semester.totalWeeks} vs ${cur.totalWeeks}`
  )
  check(
    'semester.weeks 恒等于 terms[currentTermId].weeks（放假周表的镜像不能错位）',
    JSON.stringify(s.semester.weeks ?? null) === JSON.stringify(cur.weeks ?? null)
  )
  check('currentTermId 必定存在于 terms 中', s.terms!.some((t) => t.id === s.currentTermId))
  check('学期 id 无重复', new Set(s.terms!.map((t) => t.id)).size === s.terms!.length)
  check('每个学期都有合法开学日与周数', s.terms!.every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.startDate) && t.totalWeeks >= 1))
}

console.log('\n──────── 结果 ────────')
console.log(`通过 ${passed} 项，失败 ${failures.length} 项`)
if (failures.length > 0) {
  for (const f of failures) console.error(`  ✗ ${f}`)
  process.exit(1)
}
console.log('全部通过 ✅')
