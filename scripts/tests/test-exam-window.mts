/**
 * 考试冲刺模式的时间窗口回归：npx tsx scripts/test-exam-window.mts
 *
 * 为什么值得单独测：这里有一个**只在特定数据形态下才暴露**的静默 bug。
 *   教务系统抓回来的考试，`endTime` 经常是空串。若实现里把"缺结束时间"处理成
 *   `endDt = startDt`，窗口长度就是 0：`isOngoing` 永远 false、`isPassed` 在开考瞬间就变 true。
 *   表现为「考试一开始，冲刺卡片（含考场座位号）就从首页消失了」——
 *   不报错、不崩溃，只是最需要它的那两小时恰好不见了。纯靠手点是很难稳定复现的。
 */
import { buildExamTimeline, countdownOf, dtAt, examWindow, DEFAULT_EXAM_MINUTES } from '../../web/src/lib/examWindow'
import type { Exam } from '../../web/src/types'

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

function section(t: string) {
  console.log(`\n▶ ${t}`)
}

/** 造一条考试；默认给全字段，测试里只覆盖关心的部分 */
function exam(over: Partial<Exam> = {}): Exam {
  return {
    id: 1,
    courseName: '高等数学',
    examDate: '2026-10-10',
    startTime: '09:00',
    endTime: '11:00',
    location: '思源楼 401',
    seat: '36',
    note: '',
    source: 'mis',
    taskId: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    ...over
  }
}

const at = (iso: string) => new Date(iso)

/* ------------------------------------------------------------------ */
section('examWindow：结束时间缺失时不得产生零长度窗口')
{
  const w = examWindow(exam({ endTime: '' }))
  check('缺 endTime → 窗口非空', w !== null)
  check('缺 endTime → 窗口长度等于默认时长', w!.endDt.getTime() - w!.startDt.getTime() === DEFAULT_EXAM_MINUTES * 60_000)
  check('缺 endTime → endEstimated 为 true', w!.endEstimated === true)

  const full = examWindow(exam())
  check('有 endTime → 窗口长度 2 小时', full!.endDt.getTime() - full!.startDt.getTime() === 2 * 60 * 60 * 1000)
  check('有 endTime → endEstimated 为 false', full!.endEstimated === false)
}

section('examWindow：异常数据不得产出负长度窗口')
{
  const w = examWindow(exam({ startTime: '15:00', endTime: '09:00' }))
  check('结束早于开始 → 仍为正长度', w!.endDt.getTime() > w!.startDt.getTime())
  check('结束早于开始 → 标记为估算', w!.endEstimated === true)

  // 只有开始时间没有日期时间的极端情况
  const noTime = examWindow(exam({ startTime: '', endTime: '' }))
  check('完全无时间 → 回落到当天 09:00', noTime!.startDt.getHours() === 9)
  check('完全无时间 → 仍为正长度', noTime!.endDt.getTime() > noTime!.startDt.getTime())
}

section('★ 非法日期必须整条丢弃（否则它会永不过期）')
{
  // Invalid Date 的 getTime() 是 NaN，NaN 参与比较恒为 false
  // → isPassed 永远为 false → 这条考试永久占据首页顶部，倒计时显示「NaN 分钟」
  check('空串日期 → null', examWindow(exam({ examDate: '' })) === null)
  check('乱码日期 → null', examWindow(exam({ examDate: 'not-a-date' })) === null)
  check('斜杠日期 → null', examWindow(exam({ examDate: '2026/10/10' })) === null)
  check('非法日期不进列表', buildExamTimeline([exam({ examDate: 'garbage' })], at('2026-10-10T09:00:00')).length === 0)
  check(
    '非法日期不污染正常考试',
    buildExamTimeline(
      [exam({ id: 1, courseName: '好的' }), exam({ id: 2, courseName: '坏的', examDate: '' })],
      at('2026-10-08T09:00:00')
    ).length === 1
  )
}

section('dtAt：时间解析')
{
  check('09:30 → 9 时 30 分', dtAt('2026-10-10', '09:30').getHours() === 9 && dtAt('2026-10-10', '09:30').getMinutes() === 30)
  check('非法时间串回落 09:00', dtAt('2026-10-10', 'abc').getHours() === 9)
  check('null 回落 09:00', dtAt('2026-10-10', null).getHours() === 9)
}

/* ------------------------------------------------------------------ */
section('★ 考试进行中不得从看板上消失（曾实现的真实缺陷）')
{
  const e = exam({ startTime: '09:00', endTime: '' }) // 教务典型形态：没有结束时间
  // 开考后 30 分钟 —— 正是需要看座位号的时候
  const during = buildExamTimeline([e], at('2026-10-10T09:30:00'))
  check('开考 30 分钟后仍在列表中', during.length === 1)
  check('且被标记为「正在考试中」', during[0]?.isOngoing === true)
  check('开考 30 分钟后未被判为已结束', during[0]?.isPassed === false)

  const cd = countdownOf(during[0]!, at('2026-10-10T09:30:00'))
  check('倒计时文案为「正在考试中」', cd.label.includes('正在考试中'), cd.label)
  check('倒计时档位为 ongoing', cd.level === 'ongoing')

  // 超过默认时长之后才应消失
  const after = buildExamTimeline([e], at('2026-10-10T11:30:00'))
  check('超过估算时长后移出看板', after.length === 0)
}

section('★ 有明确结束时间的考试按真实窗口判定')
{
  const e = exam({ startTime: '09:00', endTime: '11:00' })
  check('开考前 1 分钟 → 未开始', buildExamTimeline([e], at('2026-10-10T08:59:00'))[0]?.isOngoing === false)
  check('开考瞬间 → 进行中', buildExamTimeline([e], at('2026-10-10T09:00:00'))[0]?.isOngoing === true)
  check('结束前 1 分钟 → 仍进行中', buildExamTimeline([e], at('2026-10-10T10:59:00'))[0]?.isOngoing === true)
  check('结束后 1 分钟 → 已移出', buildExamTimeline([e], at('2026-10-10T11:01:00')).length === 0)
  check('进行中时倒计时含剩余分钟', countdownOf(buildExamTimeline([e], at('2026-10-10T10:00:00'))[0]!, at('2026-10-10T10:00:00')).label.includes('还剩 60 分钟'))
}

/* ------------------------------------------------------------------ */
section('排序：进行中优先，其余按开考时间升序')
{
  const ongoing = exam({ id: 1, courseName: '进行中', startTime: '09:00', endTime: '12:00' })
  const later = exam({ id: 2, courseName: '下午场', examDate: '2026-10-10', startTime: '14:00', endTime: '16:00' })
  const tomorrow = exam({ id: 3, courseName: '明天', examDate: '2026-10-11', startTime: '09:00', endTime: '11:00' })
  // 故意打乱输入顺序
  const list = buildExamTimeline([tomorrow, later, ongoing], at('2026-10-10T10:00:00'))
  check('进行中的排第一', list[0]?.exam.courseName === '进行中', list.map((x) => x.exam.courseName).join(','))
  check('其后按开考时间升序', list[1]?.exam.courseName === '下午场' && list[2]?.exam.courseName === '明天')
  check('已结束的考试不进入列表', !list.some((x) => x.exam.courseName === '昨天'))
}

section('isToday：跨天判定')
{
  const e = exam({ examDate: '2026-10-10' })
  check('当天 → isToday', buildExamTimeline([e], at('2026-10-10T00:01:00'))[0]?.isToday === true)
  check('前一天 → 非 isToday', buildExamTimeline([e], at('2026-10-09T23:59:00'))[0]?.isToday === false)
}

section('countdownOf：文案档位')
{
  const e = exam({ examDate: '2026-10-10', startTime: '09:00', endTime: '11:00' })
  const at3d = countdownOf(buildExamTimeline([e], at('2026-10-07T09:00:00'))[0]!, at('2026-10-07T09:00:00'))
  check('3 天前 → level=later 且含「天」', at3d.level === 'later' && at3d.label.includes('天'), at3d.label)

  const at5h = countdownOf(buildExamTimeline([e], at('2026-10-10T04:00:00'))[0]!, at('2026-10-10T04:00:00'))
  check('5 小时前 → level=today 且含「小时」', at5h.level === 'today' && at5h.label.includes('小时'), at5h.label)

  const at30m = countdownOf(buildExamTimeline([e], at('2026-10-10T08:30:00'))[0]!, at('2026-10-10T08:30:00'))
  check('30 分钟前 → level=soon', at30m.level === 'soon', `${at30m.level} ${at30m.label}`)
  check('30 分钟前 → 文案含「即将」', at30m.label.includes('即将'), at30m.label)

  // 边界：正好在开考时刻，diffMs=0，不应出现「0 分钟后开考」这种没意义的文案
  const zero = countdownOf(buildExamTimeline([e], at('2026-10-10T09:00:00'))[0]!, at('2026-10-10T09:00:00'))
  check('开考瞬间走 ongoing 而非 soon', zero.level === 'ongoing', zero.level)
}

section('空列表与边界输入')
{
  check('空数组 → 空结果', buildExamTimeline([], at('2026-10-10T09:00:00')).length === 0)
  check('全部已过期 → 空结果', buildExamTimeline([exam({ examDate: '2020-01-01' })], at('2026-10-10T09:00:00')).length === 0)
}

/* ------------------------------------------------------------------ */
console.log(`\n──────── 结果 ────────`)
if (failures.length === 0) {
  console.log(`通过 ${passed} 项，失败 0 项`)
  console.log('全部通过 ✅')
  process.exit(0)
} else {
  console.log(`通过 ${passed} 项，失败 ${failures.length} 项：`)
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
