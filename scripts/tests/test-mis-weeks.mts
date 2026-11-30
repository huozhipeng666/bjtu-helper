/**
 * mis.ts parseAaSchedule 离线回归：还原线上截图的两种真实场景。
 * ① 老师名带"双"字（彭双和）+ 第01-16周 → 不得误判为双周
 * ② "第01,03,05,07,09,11,13,15周" 逗号周列表 → 单条记录 + 精确周集合
 */
import { parseAaSchedule } from '../../server/src/mis'

const cell = (id: string, name: string, weeks: string, teacher: string, loc: string) => `
  <div>
    <span>${id}<br>${name}【本】</span>
    <div style="max-width: 100px;">${weeks}<br><i>${teacher}</i></div>
    <span class="text-muted">${loc}</span>
  </div>`

const html = `<html><body><table>
<tr><th>节次</th><th>周一</th><th>周二</th><th>周三</th><th>周四</th><th>周五</th><th>周六</th><th>周日</th><th></th></tr>
<tr><td>第1节</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
<tr><td>第4节</td>
  <td>${cell('M202015B', 'C语言程序设计', '第01-16周', '彭双和', '海淀东校区,东区一教,DQ212')}</td>
  <td>${cell('A121001B', '体育I', '第01-16周', '张华庆', '海淀东校区,东校区体育场')}</td>
  <td></td><td></td><td></td><td></td><td></td><td></td></tr>
<tr><td>第5节</td><td></td>
  <td>${cell('A109019B', '习思想概论', '第01-16周', '王宏伟', '文科楼智慧教室')}</td>
  <td></td>
  <td>${cell('A109019B', '习思想概论', '第01,03,05,07,09,11,13,15周', '王宏伟', '文科楼智慧教室')}</td>
  <td></td><td></td><td></td><td></td></tr>
</table></body></html>`

const courses = parseAaSchedule(html)
console.log(courses.map((x) => `${x.name}|day${x.dayOfWeek}|p${x.startPeriod}|${x.weekStart}-${x.weekEnd}|${x.weekType}|[${(x.weeks ?? []).join(',')}]`).join('\n'))
console.log(JSON.stringify(courses, null, 1))

/**
 * 断言失败即退出。
 * 用**函数声明**而不是 `const fail = (...)`：TypeScript 的「never 返回函数」控制流收窄
 * 只对函数声明（或带显式类型标注的 const）生效。写成箭头函数赋值给裸 const 时，
 * `if (!c) fail('...')` 之后的 `c` 仍被视为 possibly undefined，静态检查就白开了。
 */
function fail(msg: string): never {
  console.error('FAIL:', msg)
  process.exit(1)
}

const c = courses.find((x) => x.name.startsWith('C语言程序设计'))
if (!c) fail('C语言未解析到')
if (c.weekType !== 'all') fail(`老师名"彭双和"导致误判 weekType=${c.weekType}，应为 all`)
if (c.weekStart !== 1 || c.weekEnd !== 16) fail(`C语言区间错误 ${c.weekStart}-${c.weekEnd}`)
if (JSON.stringify(c.weeks) !== JSON.stringify(Array.from({ length: 16 }, (_, i) => i + 1))) fail('C语言 weeks 应为 1..16')

const thu = courses.filter((x) => x.name.startsWith('习思想概论') && x.dayOfWeek === 4)
if (thu.length !== 1) fail(`逗号周列表应合并为 1 条记录，实际 ${thu.length} 条`)
if (JSON.stringify(thu[0].weeks) !== JSON.stringify([1, 3, 5, 7, 9, 11, 13, 15])) fail(`周集合错误: ${thu[0].weeks}`)
if (thu[0].weekStart !== 1 || thu[0].weekEnd !== 15) fail(`习概区间应为 1-15，实际 ${thu[0].weekStart}-${thu[0].weekEnd}`)

const tue = courses.find((x) => x.name.startsWith('习思想概论') && x.dayOfWeek === 2)
if (!tue || tue.weekType !== 'all' || tue.weeks?.length !== 16) fail('周二习概应为 1-16 全周')

// 带显式 (单) 标记的区间
const html2 = `<table><tr><th>节次</th><th>周一</th></tr><tr><td>第2节</td>
  <td>${cell('T0001', '数学分析', '第01-15(单)周', '李明', '逸夫楼')}</td><td></td></tr></table>`
const odd = parseAaSchedule(html2)[0]
if (!odd || odd.weekType !== 'odd') fail('(单) 标记未识别')
if (JSON.stringify(odd.weeks) !== JSON.stringify([1, 3, 5, 7, 9, 11, 13, 15])) fail(`单周集合错误: ${odd.weeks}`)

console.log('ALL PASS')
