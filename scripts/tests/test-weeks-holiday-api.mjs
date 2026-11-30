#!/usr/bin/env node
/**
 * 放假周（校历周次表）端到端 API 冒烟。
 *
 * 验证用户提出的核心诉求：**国庆放假那周不排课，导致日期与周数对不上** ——
 *  ① 写入智慧课程平台的权威周次表后，10-05 必须是「第 4 周」而不是线性推算出来的第 5 周；
 *  ② 09-28 ~ 10-04 必须判为 `weekState: 'holiday'`（前端据此显示「放假无课程」），且 0 门课；
 *  ③ 周次下拉里要出现「放假周」这一项；
 *  ④ 月视图对应日期要打上 `holiday: true`；
 *  ⑤ 清除周次表后回到线性口径（10-05 变回第 5 周）—— 证明错位确实是被周次表修正的；
 *  ⑥ 非法周次表要被 400 挡掉。
 *
 * 用法：先起后端（DISABLE_CAPTCHA=1，临时 DATA_DIR），再
 *   node scripts/test-weeks-holiday-api.mjs [baseUrl]
 */
import { readFileSync } from 'node:fs'

const base = process.argv[2] ?? 'http://127.0.0.1:3011/api'
const fixture = JSON.parse(readFileSync(new URL('../fixtures/bksy-weeks-2026-fall.json', import.meta.url), 'utf8'))

let pass = 0
let fail = 0
let token = ''

async function req(method, path, body, expectStatus) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
  if (expectStatus) {
    if (res.status !== expectStatus) {
      throw new Error(`${method} ${path} 期望 ${expectStatus}，实际 ${res.status}: ${JSON.stringify(data)}`)
    }
    return { status: res.status, data }
  }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error ?? JSON.stringify(data)}`)
  return data
}

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name} ${detail}`)
  }
}

/* 平台周次表 → API 入参形状（去掉 WEEK_CODE/BEGIN_DATE 等平台字段名） */
const weeks = fixture.jxzList.map((w) => ({
  week: Number(w.WEEK_CODE),
  beginDate: w.BEGIN_DATE,
  endDate: w.END_DATE,
  hasClass: w.sfyk.trim() !== ''
}))

const u = `hol${Date.now()}`
const cap = await req('GET', '/auth/captcha')
await req('POST', '/auth/register', {
  username: u, password: 'Hld8#mQz3', confirmPassword: 'Hld8#mQz3',
  nickname: '放假周测试', captchaId: cap.id, captchaCode: 'SMOKE'
})
token = (await req('POST', '/auth/login', { username: u, password: 'Hld8#mQz3' })).token

console.log('\n① 写入校历周次表')
await req('PUT', '/settings', {
  semester: { name: '2026-2027-1', startDate: '2026-09-07', totalWeeks: 16, weeks }
})
let s = await req('GET', '/settings')
check('GET /settings 回读 weeks', Array.isArray(s.semester.weeks) && s.semester.weeks.length === 21, `len=${s.semester.weeks?.length}`)
check('第 4 周起始日 = 2026-10-05', s.semester.weeks.find((w) => w.week === 4)?.beginDate === '2026-10-05')

console.log('\n② 建一门周一第 1 节、1-16 周全上的课')
const course = await req('POST', '/courses', {
  name: '放假周测试课', teacher: '测试', location: 'T101',
  dayOfWeek: 1, startPeriod: 1, endPeriod: 1,
  weekStart: 1, weekEnd: 16, weekType: 'all', color: '#4f7cff'
})
check('课程已创建', !!course.id)

async function weekAt(date) {
  return req('GET', `/week?date=${date}`)
}

console.log('\n③ 教学周：周次与日期对齐')
const w3 = await weekAt('2026-09-21')
check('09-21 → 第 3 教学周', w3.weekNumber === 3 && w3.weekState === 'active', `${w3.weekNumber}/${w3.weekState}`)
check('09-21 那周一有课', w3.days[0].courses.length === 1, `courses=${w3.days[0].courses.length}`)

const w4 = await weekAt('2026-10-05')
check('10-05 → 第 4 教学周（不是线性推算的第 5 周）', w4.weekNumber === 4, `weekNumber=${w4.weekNumber}`)
check('10-05 那周一有课', w4.days[0].courses.length === 1, `courses=${w4.days[0].courses.length}`)

const w5 = await weekAt('2026-10-12')
check('10-12 → 第 5 教学周', w5.weekNumber === 5, `weekNumber=${w5.weekNumber}`)

console.log('\n④ 放假周：09-28 ~ 10-04')
for (const d of ['2026-09-28', '2026-10-01', '2026-10-04']) {
  const w = await weekAt(d)
  check(
    `${d} → holiday / weekNumber 0 / 0 门课`,
    w.weekState === 'holiday' && w.weekNumber === 0 && w.days.every((x) => x.courses.length === 0),
    `${w.weekState}/${w.weekNumber}/courses=${w.days.reduce((n, x) => n + x.courses.length, 0)}`
  )
}

console.log('\n⑤ 周次下拉含「放假周」')
const opts = (await weekAt('2026-10-05')).weekOptions
check('weekOptions 共 17 项（16 教学周 + 1 放假周）', opts.length === 17, `len=${opts.length}`)
const gap = opts.find((o) => o.week === null)
check('放假周 = 2026-09-28 ~ 2026-10-04', gap?.beginDate === '2026-09-28' && gap?.endDate === '2026-10-04', JSON.stringify(gap))
check('教学周序号为 1..16', opts.filter((o) => o.week !== null).map((o) => o.week).join(',') === Array.from({ length: 16 }, (_, i) => i + 1).join(','))

console.log('\n⑥ 开学前 / 结课后')
const before = await weekAt('2026-08-31')
check('08-31 → before', before.weekState === 'before' && before.weekNumber === 0, `${before.weekState}/${before.weekNumber}`)
const after = await weekAt('2027-01-04')
check('2027-01-04 → after', after.weekState === 'after' && after.weekNumber === 0, `${after.weekState}/${after.weekNumber}`)

console.log('\n⑦ 月视图标注放假')
// 2026-10 的网格从 09-28（周一）开始，所以 09-27 不在网格里，用 09-28 做边界
const m = await req('GET', '/month?date=2026-10-01')
const cell = (d) => m.cells.find((c) => c.date === d)
check('网格首日就是 09-28', m.gridStart === '2026-09-28', m.gridStart)
check('10-01 标 holiday 且 0 门课', cell('2026-10-01')?.holiday === true && cell('2026-10-01')?.courseCount === 0)
check('09-28 标 holiday 且 0 门课', cell('2026-09-28')?.holiday === true && cell('2026-09-28')?.courseCount === 0)
check('10-05 不标 holiday 且有 1 门课', cell('2026-10-05')?.holiday === false && cell('2026-10-05')?.courseCount === 1)
check('10-11（第 4 周周日）不标 holiday', cell('2026-10-11')?.holiday === false)

console.log('\n⑧ 清除周次表后回到线性口径（证明错位确实被周次表修正）')
s = await req('PUT', '/settings', { semester: { weeks: null } })
check('weeks 已清空', s.semester.weeks === null || s.semester.weeks === undefined, JSON.stringify(s.semester.weeks))
const legacy = await weekAt('2026-10-05')
check('线性口径下 10-05 变回第 5 周（旧行为）', legacy.weekNumber === 5 && legacy.weekState === 'active', `${legacy.weekNumber}/${legacy.weekState}`)
check('线性口径下 weekOptions 为空（前端回退 1..16）', legacy.weekOptions.length === 0)

console.log('\n⑨ 非法周次表被挡')
await req('PUT', '/settings', { semester: { weeks: 'not-an-array' } }, 400)
check('weeks 非数组 → 400', true)
await req('PUT', '/settings', { semester: { weeks: [{ week: 1, beginDate: '2026-13-40', endDate: '2026-09-13', hasClass: true }] } }, 400)
check('非法日期 → 400', true)
await req('PUT', '/settings', { semester: { weeks: [{ week: 5, beginDate: '2026-09-14', endDate: '2026-09-07', hasClass: true }] } }, 400)
check('结束日早于起始日 → 400', true)
const after400 = await req('GET', '/settings')
check('被拒的写入没有污染已有设置', after400.semester.startDate === '2026-09-07' && after400.semester.totalWeeks === 16)

console.log(`\n结果：${pass} 通过, ${fail} 失败\n`)
process.exit(fail === 0 ? 0 : 1)
