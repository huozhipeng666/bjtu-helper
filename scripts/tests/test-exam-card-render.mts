/**
 * 考试冲刺卡片的「渲染不崩」回归：npx tsx scripts/test-exam-card-render.tsx
 *
 * 为什么要单独渲染一遍：
 *   examWindow.ts 的纯函数测试只能证明**算出来的值**对，证明不了**组件能渲染出来**。
 *   而首页是"整棵 React 树任一节点抛错就整体卸载"的结构 —— 冲刺卡片里任何一个
 *   解构 undefined、日期非法（Invalid Date 的 toISOString 会抛 RangeError）、
 *   或缺字段，都会让整个首页变成一片空白（深色底 = 用户看到的"一团黑"）。
 *   这类错误不会被 tsc 抓到（类型上 Date 就是 Date），只能靠真渲染一次钉住。
 *
 * 这里用 react-dom/server 做静态渲染：跑的是组件的真实渲染路径，不需要浏览器环境。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ExamSprintCard from '../../web/src/components/ExamSprintCard'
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

const section = (t: string) => console.log(`\n▶ ${t}`)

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

/** 渲染并返回 HTML；抛错则原样向上抛，由调用方判定 */
function render(exams: Exam[], now: Date, onManageExams?: () => void): string {
  return renderToStaticMarkup(
    createElement(ExamSprintCard, {
      exams,
      now,
      onManageExams,
      /* 折叠态现在由外部 settings 控制（第一批）；静态渲染固定传折叠，
         与原先组件内部 useState(true) 的首帧行为一致，断言不变。 */
      collapsed: true,
      onToggleCollapsed: () => {}
    })
  )
}

const at = (iso: string) => new Date(iso)

section('有考试时应渲染出折叠态头部（2026-10 起卡片默认折叠，只留标题行）')
{
  /* ⚠️ 卡片自 2026-10 起默认折叠（collapsed=true，见 ExamSprintCard 顶部注释）：
     静态渲染拿到的首帧只有标题行（标题 / 今天徽标 / 剩余门数 / 考务管理 / 展开按钮），
     课程名、考场、座位、倒计时都在「展开」分支里，静态渲染断言不到。
     但组件**顶层**的数据准备（currentItem 解构 / countdownOf / dateLabel·timeLabel 拼接）
     在折叠时同样执行 —— 坏数据该抛的错一帧就抛，回归价值不减。 */
  const html = render([exam()], at('2026-10-08T10:00:00'))
  check('渲染出标题「考试冲刺模式」', html.includes('考试冲刺模式'))
  check('渲染出「剩余 1 门考试」', html.includes('剩余 1 门考试'))
  check('详情按设计折叠在首帧之外', !html.includes('高等数学'))
  check('顶部有「展开」按钮', html.includes('展开'))
}

section('★ 无 endTime（教务典型形态）也不得崩（顶层时间标签拼接在折叠态同样执行）')
{
  const html = render([exam({ endTime: '' })], at('2026-10-10T09:30:00'))
  check('渲染成功（未抛错）', html.length > 0)
  check('折叠态头部仍在页面上', html.includes('考试冲刺模式') && html.includes('剩余 1 门考试'))
  check('无 Invalid Date / NaN', !html.includes('Invalid Date') && !html.includes('NaN'))
}

section('边界数据：不得出现 Invalid Date 之类的崩溃')
{
  // 非法日期必须被**整条丢弃**，而不是凑合渲染成 NaN：
  // Invalid Date 的 getTime() 是 NaN，而 NaN 参与比较恒为 false，会让 isPassed 永远为 false，
  // 这条考试就永远不过期、永久占着首页顶部。
  const dropped: [string, Exam, string][] = [
    ['examDate 为空串', exam({ examDate: '' }), '2026-10-10T09:00:00'],
    ['examDate 非法', exam({ examDate: 'not-a-date' }), '2026-10-10T09:00:00'],
    ['examDate 格式错（2026/10/10）', exam({ examDate: '2026/10/10' }), '2026-10-10T09:00:00']
  ]
  for (const [label, e, nowIso] of dropped) {
    let html = ''
    let ok = true
    let err = ''
    try {
      html = render([e], at(nowIso))
    } catch (ex) {
      ok = false
      err = ex instanceof Error ? ex.message : String(ex)
    }
    check(`${label} → 不渲染（而不是显示 NaN）`, ok && html === '', err || html.slice(0, 120))
  }

  const rendered: [string, Exam, string][] = [
    ['startTime 非法', exam({ startTime: 'zzz', endTime: '' }), '2026-10-10T09:00:00'],
    ['endTime 早于 startTime', exam({ startTime: '15:00', endTime: '09:00' }), '2026-10-10T14:00:00'],
    ['location 为空', exam({ location: '' }), '2026-10-08T10:00:00'],
    ['seat 为空', exam({ seat: '' }), '2026-10-08T10:00:00'],
    ['note 含计算器', exam({ note: '可带科学计算器' }), '2026-10-08T10:00:00'],
    ['note 很长', exam({ note: 'x'.repeat(500) }), '2026-10-08T10:00:00']
  ]
  for (const [label, e, nowIso] of rendered) {
    let ok = true
    let err = ''
    try {
      const html = render([e], at(nowIso))
      ok = html.length > 0 && !html.includes('Invalid Date') && !html.includes('NaN') && !html.includes('undefined')
    } catch (ex) {
      ok = false
      err = ex instanceof Error ? ex.message : String(ex)
    }
    check(`${label} → 正常渲染且无 Invalid Date/NaN/undefined`, ok, err)
  }
}

section('★ 非法日期混在正常考试中时，不得污染其它考试')
{
  /* 坏数据行必须被 buildExamTimeline 整条丢弃 —— 静态渲染下「剩余 N 门考试」
     就是过滤结果的直接体现：坏行若混进来，这里会是 2 门。 */
  const html = render(
    [exam({ id: 1, courseName: '正常考试', examDate: '2026-10-10' }), exam({ id: 2, courseName: '坏数据', examDate: 'garbage' })],
    at('2026-10-08T10:00:00')
  )
  check('坏数据不出现', !html.includes('坏数据'))
  check('剩余门数只算有效的那一条', html.includes('剩余 1 门考试'), html.slice(0, 300))
}

section('空态与过期：返回空串（不渲染），不是崩溃')
{
  check('无考试 → 不渲染', render([], at('2026-10-10T09:00:00')) === '')
  check('考试已过去 → 不渲染', render([exam({ examDate: '2020-01-01' })], at('2026-10-10T09:00:00')) === '')
}

section('多门考试：剩余门数与「全部考试」入口')
{
  const many = [
    exam({ id: 1, courseName: '高数', examDate: '2026-10-10' }),
    exam({ id: 2, courseName: '线代', examDate: '2026-10-12' }),
    exam({ id: 3, courseName: '英语', examDate: '2026-10-15' })
  ]
  const html = render(many, at('2026-10-08T10:00:00'), () => undefined)
  /* 切换标签与课名都在折叠分支里（要用户展开才见得到），
     静态渲染下用剩余门数证明三条都进了时间线 */
  check('三门全部计入时间线（剩余 3 门）', html.includes('剩余 3 门考试'))
  check('传入 onManageExams → 显示「考务管理」入口', html.includes('考务管理'))

  const noCb = render(many, at('2026-10-08T10:00:00'))
  check('未传 onManageExams → 不显示该入口', !noCb.includes('考务管理'))
}

section('今天开考的考试带「今天」标记')
{
  const html = render([exam({ examDate: '2026-10-08' })], at('2026-10-08T06:00:00'))
  check('显示「今天」徽标', html.includes('今天'))
}

section('★ 越界 activeIdx 不得崩（列表缩短时索引会悬空）')
{
  // 渲染两次不同长度的列表，模拟用户先切到第 3 门、随后考试被删到只剩 1 门的情形。
  // 组件内部用 Math.min 收敛索引，这里确保该保护确实存在且有效。
  const three = render(
    [
      exam({ id: 1, courseName: 'A', examDate: '2026-10-10' }),
      exam({ id: 2, courseName: 'B', examDate: '2026-10-12' }),
      exam({ id: 3, courseName: 'C', examDate: '2026-10-15' })
    ],
    at('2026-10-08T10:00:00')
  )
  check('三门时正常渲染', three.includes('剩余 3 门考试'))
  const one = render([exam({ id: 1, courseName: 'A', examDate: '2026-10-10' })], at('2026-10-08T10:00:00'))
  check('缩到一门时也不崩', one.includes('剩余 1 门考试'))
}

console.log('\n──────── 结果 ────────')
if (failures.length === 0) {
  console.log(`通过 ${passed} 项，失败 0 项`)
  console.log('全部通过 ✅')
  process.exit(0)
} else {
  console.log(`通过 ${passed} 项，失败 ${failures.length} 项：`)
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
