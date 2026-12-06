/**
 * 作业 → DDL 的**转换规则**回归：npx tsx scripts/test-ddl-draft.mts
 *
 * 这些规则错了**不会报错**，只会让用户按错的时间以为自己还有一天：
 *   ① epoch 秒必须按 UTC+8 取时间 —— 用 `new Date(sec*1000)` 的本地取值，
 *      服务器跑在 UTC 上（线上就是）时整体偏 8 小时；
 *   ② 平台给的 `2026-10-07 23:00:00` 是本地墙上时间，**不能**再做时区换算；
 *   ③ 标题前缀是「取消导入」的唯一依据，必须与写入时逐字一致；
 *   ④ 没有截止时间的作业不能硬编一个日期 —— 用户会以为那条 DDL 是真的。
 */
import {
  DDL_SOURCE_LABEL,
  DDL_TITLE_SEP,
  buildCitelDdlDraft,
  buildHomeworkDdlDraft,
  buildPhyVlabDdlDraft,
  ddlDedupeKey,
  ddlTitle,
  ddlTitlePrefix,
  epochToLocalStamp,
  parseLocalStamp
} from '../../server/src/ddlDraft'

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

/** epoch 秒 → 指定 UTC+8 墙上时间对应的那一秒 */
function secOfLocal(y: number, m: number, d: number, hh = 0, mm = 0, ss = 0): number {
  return Math.floor(Date.UTC(y, m - 1, d, hh, mm, ss) / 1000) - 8 * 3600
}

console.log('\n▶ 标题与前缀')
check(
  '来源中文名',
  DDL_SOURCE_LABEL.homework === '课程平台作业' &&
    DDL_SOURCE_LABEL.phyvlab === '物理在线' &&
    DDL_SOURCE_LABEL.citel === 'CITEL 作业'
)
check('分隔符是「 · 」', DDL_TITLE_SEP === ' · ')
check('作业前缀', ddlTitlePrefix('homework') === '课程平台作业 · ', JSON.stringify(ddlTitlePrefix('homework')))
check('物理在线前缀', ddlTitlePrefix('phyvlab') === '物理在线 · ', JSON.stringify(ddlTitlePrefix('phyvlab')))
check('CITEL 前缀', ddlTitlePrefix('citel') === 'CITEL 作业 · ', JSON.stringify(ddlTitlePrefix('citel')))
check(
  '三个来源的前缀互不为前缀（取消导入按前缀反查，不能误伤）',
  !ddlTitlePrefix('citel').startsWith(ddlTitlePrefix('homework')) &&
    !ddlTitlePrefix('homework').startsWith(ddlTitlePrefix('citel')) &&
    !ddlTitlePrefix('phyvlab').startsWith(ddlTitlePrefix('homework'))
)
check(
  '三段标题：来源 · 课程 · 作业',
  ddlTitle('homework', '高等数学', '第一次作业') === '课程平台作业 · 高等数学 · 第一次作业',
  ddlTitle('homework', '高等数学', '第一次作业')
)
check(
  '课程名为空时退化为两段',
  ddlTitle('homework', '', '第一次作业') === '课程平台作业 · 第一次作业',
  ddlTitle('homework', '', '第一次作业')
)
check(
  '标题里的多余空白被压平',
  ddlTitle('phyvlab', '  大学物理  ', ' 实验  一 ') === '物理在线 · 大学物理 · 实验 一',
  ddlTitle('phyvlab', '  大学物理  ', ' 实验  一 ')
)
check('每条标题都以自己的前缀开头（取消导入的前提）', ['homework', 'phyvlab'].every((s) =>
  ddlTitle(s as 'homework' | 'phyvlab', '课程', '作业').startsWith(ddlTitlePrefix(s as 'homework' | 'phyvlab'))
))

console.log('\n▶ 本地墙上时间解析（不做时区换算）')
check('带秒', JSON.stringify(parseLocalStamp('2026-10-07 23:00:00')) === JSON.stringify({ dateISO: '2026-10-07', time: '23:00' }))
check('不带秒', JSON.stringify(parseLocalStamp('2026-10-07 23:00')) === JSON.stringify({ dateISO: '2026-10-07', time: '23:00' }))
check('ISO 的 T 分隔', JSON.stringify(parseLocalStamp('2026-10-07T08:05')) === JSON.stringify({ dateISO: '2026-10-07', time: '08:05' }))
check('只有日期 → 时间留空', JSON.stringify(parseLocalStamp('2026-10-07')) === JSON.stringify({ dateISO: '2026-10-07', time: '' }))
check('空串 / 垃圾输入返回 null', parseLocalStamp('') === null && parseLocalStamp('待定') === null)
check('前后空白被忽略', parseLocalStamp('  2026-10-07 23:00  ')?.dateISO === '2026-10-07')

console.log('\n▶ epoch 秒 → UTC+8 墙上时间')
check('23:00 截止', JSON.stringify(epochToLocalStamp(secOfLocal(2026, 10, 7, 23, 0))) === JSON.stringify({ dateISO: '2026-10-07', time: '23:00' }), JSON.stringify(epochToLocalStamp(secOfLocal(2026, 10, 7, 23, 0))))
check('跨日边界（UTC+8 的 00:30 在东八区仍是当天）', epochToLocalStamp(secOfLocal(2026, 10, 8, 0, 30))?.dateISO === '2026-10-08', JSON.stringify(epochToLocalStamp(secOfLocal(2026, 10, 8, 0, 30))))
check('UTC 的 16:00 = 东八区次日 00:00', JSON.stringify(epochToLocalStamp(Math.floor(Date.UTC(2026, 9, 7, 16, 0) / 1000))) === JSON.stringify({ dateISO: '2026-10-08', time: '00:00' }), JSON.stringify(epochToLocalStamp(Math.floor(Date.UTC(2026, 9, 7, 16, 0) / 1000))))
check('0 / 负数 / NaN 返回 null', epochToLocalStamp(0) === null && epochToLocalStamp(-1) === null && epochToLocalStamp(NaN) === null)

console.log('\n▶ 课程平台作业的草稿')
const hw = buildHomeworkDdlDraft({ courseName: '高等数学', title: '第一次作业', endTime: '2026-10-07 23:00:00', homeworkType: 0 })
check('生成成功', !!hw.draft, JSON.stringify(hw))
if (hw.draft) {
  check('标题三段', hw.draft.title === '课程平台作业 · 高等数学 · 第一次作业', hw.draft.title)
  check('类型 = homework', hw.draft.type === 'homework', hw.draft.type)
  check('截止日期 = 平台日期', hw.draft.dueDate === '2026-10-07', hw.draft.dueDate)
  check('截止时间 = 平台时间（23:00，不是开始时间）', hw.draft.dueTime === '23:00', hw.draft.dueTime)
  check('优先级 medium（不替用户决定紧急度）', hw.draft.priority === 'medium', hw.draft.priority)
  check('备注里带来源与截止', hw.draft.notes.includes('智慧课程平台') && hw.draft.notes.includes('2026-10-07 23:00'), hw.draft.notes)
  check('备注里的课程名', hw.draft.notes.includes('高等数学'), hw.draft.notes)
}
const hwNoDue = buildHomeworkDdlDraft({ courseName: '高等数学', title: '随堂作业', endTime: '', homeworkType: 0 })
check('没有截止时间 → 不生成草稿', hwNoDue.draft === null, JSON.stringify(hwNoDue))
check('并给出原因', hwNoDue.draft === null && hwNoDue.reason.includes('截止'), hwNoDue.draft === null ? hwNoDue.reason : '')
const hwBadDue = buildHomeworkDdlDraft({ courseName: '高等数学', title: 'x', endTime: '另行通知', homeworkType: 0 })
check('无法识别的时间 → 不生成草稿', hwBadDue.draft === null, JSON.stringify(hwBadDue))
const hwDesign = buildHomeworkDdlDraft({ courseName: '数据结构', title: '课程设计', endTime: '2026-12-01', homeworkType: 1 })
check('类型标签进备注（课程设计）', hwDesign.draft?.notes.includes('课程设计') === true, hwDesign.draft?.notes ?? '')
check('只有日期时 dueTime 为空串（tasks.due_time 是 NOT NULL DEFAULT）', hwDesign.draft?.dueTime === '', String(hwDesign.draft?.dueTime))

console.log('\n▶ 物理在线作业的草稿')
const pv = buildPhyVlabDdlDraft({ courseName: '大学物理实验', title: '实验一', dueTimestamp: secOfLocal(2026, 10, 9, 18, 0) })
check('生成成功', !!pv.draft, JSON.stringify(pv))
if (pv.draft) {
  check('标题三段', pv.draft.title === '物理在线 · 大学物理实验 · 实验一', pv.draft.title)
  check('类型 = homework', pv.draft.type === 'homework', pv.draft.type)
  check('截止日期', pv.draft.dueDate === '2026-10-09', pv.draft.dueDate)
  check('截止时间 18:00', pv.draft.dueTime === '18:00', pv.draft.dueTime)
  check('备注里带来源', pv.draft.notes.includes('物理在线'), pv.draft.notes)
}
const pvNoDue = buildPhyVlabDdlDraft({ courseName: '大学物理实验', title: '实验一', dueTimestamp: null })
check('dueTimestamp = null → 不生成草稿', pvNoDue.draft === null, JSON.stringify(pvNoDue))
check('并给出原因', pvNoDue.draft === null && pvNoDue.reason.includes('截止'), pvNoDue.draft === null ? pvNoDue.reason : '')

console.log('\n▶ CITEL（Moodle）作业的草稿')
const ctBase = {
  id: 12345,
  courseName: '数据结构',
  title: '第三次编程作业',
  submitted: false
}
const ct = buildCitelDdlDraft({ ...ctBase, dueTime: secOfLocal(2026, 12, 5, 23, 59) })
check('生成成功', !!ct.draft, JSON.stringify(ct))
if (ct.draft) {
  check('标题三段', ct.draft.title === 'CITEL 作业 · 数据结构 · 第三次编程作业', ct.draft.title)
  check('类型 homework', ct.draft.type === 'homework', ct.draft.type)
  check(
    '严格取平台截止时间（UTC+8 墙上时间，不偏 8 小时）',
    ct.draft.dueDate === '2026-12-05' && ct.draft.dueTime === '23:59',
    `${ct.draft.dueDate} ${ct.draft.dueTime}`
  )
  check('备注带来源与平台 id（便于定位改时间的作业）', ct.draft.notes.includes('CITEL') && ct.draft.notes.includes('12345'), ct.draft.notes)
}
const ctSeconds = buildCitelDdlDraft({ ...ctBase, dueTime: secOfLocal(2026, 12, 5, 23, 59, 59) })
check('带秒的截止时间截到分钟（只提前、不推后）', ctSeconds.draft?.dueTime === '23:59', ctSeconds.draft?.dueTime ?? 'null')
const ctSubmitted = buildCitelDdlDraft({ ...ctBase, dueTime: secOfLocal(2026, 12, 5, 23, 59), submitted: true })
check('已提交 → 不生成 DDL', ctSubmitted.draft === null, JSON.stringify(ctSubmitted))
const ctNoDue = buildCitelDdlDraft({ ...ctBase, dueTime: null })
check('平台没给截止时间 → 不生成 DDL', ctNoDue.draft === null, JSON.stringify(ctNoDue))
check('并给出原因', ctNoDue.draft === null && ctNoDue.reason.includes('截止'), ctNoDue.draft === null ? ctNoDue.reason : '')

console.log('\n▶ 去重键')
const a = buildHomeworkDdlDraft({ courseName: '高等数学', title: '第一次作业', endTime: '2026-10-07 23:00:00', homeworkType: 0 })
const b = buildHomeworkDdlDraft({ courseName: '高等数学', title: '第一次作业', endTime: '2026-10-07 23:00:00', homeworkType: 0 })
const c = buildHomeworkDdlDraft({ courseName: '高等数学', title: '第一次作业', endTime: '2026-10-08 23:00:00', homeworkType: 0 })
check('同样的输入 → 同一个键', !!a.draft && !!b.draft && ddlDedupeKey(a.draft) === ddlDedupeKey(b.draft))
check('截止日期不同 → 不同的键', !!a.draft && !!c.draft && ddlDedupeKey(a.draft) !== ddlDedupeKey(c.draft))
check(
  '键的构成 = 标题|日期|时间',
  !!a.draft && ddlDedupeKey(a.draft) === '课程平台作业 · 高等数学 · 第一次作业|2026-10-07|23:00',
  a.draft ? ddlDedupeKey(a.draft) : ''
)

console.log(`\n${failures.length === 0 ? '✅' : '❌'} ${passed} 项通过，${failures.length} 项失败`)
if (failures.length > 0) {
  console.log('失败项：')
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
