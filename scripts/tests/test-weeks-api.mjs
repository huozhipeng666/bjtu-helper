#!/usr/bin/env node
/**
 * weeks 精确周集合 API 冒烟：显式周集合的写入/更新/周视图过滤 + 旧口径兼容。
 * 用法：先起后端（DISABLE_CAPTCHA=1，临时 DATA_DIR），再 node scripts/test-weeks-api.mjs [baseUrl]
 */
const base = process.argv[2] ?? 'http://localhost:3111/api'

let pass = 0
let fail = 0
let token = ''

async function req(method, path, body) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const data = await res.json().catch(() => ({}))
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

const u = `wk${Date.now()}`
const cap = await req('GET', '/auth/captcha')
await req('POST', '/auth/register', { username: u, password: 'Wks8#mQz2', confirmPassword: 'Wks8#mQz2', nickname: '周集合测试', captchaId: cap.id, captchaCode: 'SMOKE' })
const login = await req('POST', '/auth/login', { username: u, password: 'Wks8#mQz2' })
token = login.token

// 学期口径对齐 2026-09-07（周一）开学、16 周
await req('PUT', '/settings', { semester: { name: '测试学期', startDate: '2026-09-07', totalWeeks: 16 } })

// ① 显式周集合：周一第1节，只上第 1、3 周
const c1 = await req('POST', '/courses', {
  name: '只上1,3周', dayOfWeek: 1, startPeriod: 1, endPeriod: 1,
  weekStart: 1, weekEnd: 3, weekType: 'all', weeks: [3, 1, 3, 1], color: '#4f7cff'
})
check('weeks 写入：去重升序', JSON.stringify(c1.weeks) === '[1,3]', JSON.stringify(c1.weeks))
check('weeks 摘要派生 weekStart/End', c1.weekStart === 1 && c1.weekEnd === 3, `${c1.weekStart}-${c1.weekEnd}`)
check('weeks 摘要派生 weekType=odd（全奇数周）', c1.weekType === 'odd', c1.weekType)

async function courseCountAt(date) {
  const w = await req('GET', `/week?date=${date}`)
  return w.days[0].courses.length
}
check('第1周(09-07)有课', (await courseCountAt('2026-09-07')) === 1)
check('第2周(09-14)无课', (await courseCountAt('2026-09-14')) === 0)
check('第3周(09-21)有课', (await courseCountAt('2026-09-21')) === 1)
check('第4周(09-28)无课', (await courseCountAt('2026-09-28')) === 0)

// ② 更新为第 2 周
const c1b = await req('PUT', `/courses/${c1.id}`, { weeks: [2] })
check('PUT weeks 更新生效', JSON.stringify(c1b.weeks) === '[2]', JSON.stringify(c1b.weeks))
check('第1周无课了', (await courseCountAt('2026-09-07')) === 0)
check('第2周有课了', (await courseCountAt('2026-09-14')) === 1)

// ③ 旧口径兼容：不带 weeks（区间+单周）
const c2 = await req('POST', '/courses', {
  name: '旧口径单周', dayOfWeek: 2, startPeriod: 1, endPeriod: 1,
  weekStart: 1, weekEnd: 3, weekType: 'odd', color: '#ff6b6b'
})
check('旧口径 weeks=null', c2.weeks == null, JSON.stringify(c2.weeks))
const w2 = await req('GET', '/week?date=2026-09-08') // 第1周周二 → 单周有课
const w2b = await req('GET', '/week?date=2026-09-15') // 第2周周二 → 单周无课
check('旧口径单周第1周命中', w2.days[1].courses.some((x) => x.id === c2.id))
check('旧口径单周第2周排除', !w2b.days[1].courses.some((x) => x.id === c2.id))

// ④ weeks=[] 拒绝
let rejected = false
try {
  await req('POST', '/courses', { name: 'x', dayOfWeek: 1, startPeriod: 1, endPeriod: 1, weekStart: 1, weekEnd: 1, weekType: 'all', weeks: [] })
} catch {
  rejected = true
}
check('weeks 空数组被拒', rejected)

console.log(`\n通过 ${pass} / 失败 ${fail}`)
process.exit(fail > 0 ? 1 : 0)
