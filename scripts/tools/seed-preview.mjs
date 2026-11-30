#!/usr/bin/env node
/**
 * 为「紧凑排版改造」的预览截图造数据。
 * 用法：node scripts/seed-preview.mjs http://127.0.0.1:3011/api
 * 输出：把 token 写到 stdout（供 shot.mjs --set-token 使用）
 */
const base = process.argv[2] ?? 'http://127.0.0.1:3011/api'

async function req(method, path, body, tk) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (tk) headers.Authorization = `Bearer ${tk}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error ?? JSON.stringify(data)}`)
  return data
}

const username = 'preview@test.edu'
const password = 'preview123'

let tk = ''
try {
  const r = await req('POST', '/auth/register', {
    username, password, confirmPassword: password, nickname: '预览同学',
    captchaId: 'x', captchaCode: 'PREVIEW'
  })
  tk = r.token
} catch {
  const r = await req('POST', '/auth/login', { username, password })
  tk = r.token
}
if (!tk) throw new Error('拿不到 token')

/* 一套贴近真实高校的作息：上午 4 节、下午 4 节、晚上 2 节，
   并刻意在上午/下午之间、下午/晚上之间留出足够长的间隔，
   好让「午休 / 晚休」两条通栏分隔带都能出现。 */
const periods = [
  { index: 1, start: '08:00', end: '08:45' },
  { index: 2, start: '08:55', end: '09:40' },
  { index: 3, start: '10:00', end: '10:45' },
  { index: 4, start: '10:55', end: '11:40' },
  { index: 5, start: '13:30', end: '14:15' },
  { index: 6, start: '14:25', end: '15:10' },
  { index: 7, start: '15:30', end: '16:15' },
  { index: 8, start: '16:25', end: '17:10' },
  { index: 9, start: '18:30', end: '19:15' },
  { index: 10, start: '19:25', end: '20:10' }
]
await req('PUT', '/settings', { periods }, tk)

/* 清掉可能存在的旧课，保证每次预览都是同一张表 */
const existing = await req('GET', '/courses', undefined, tk)
for (const c of existing) await req('DELETE', `/courses/${c.id}`, undefined, tk)

const weeks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]
const C = {
  blue: '#4f7cff', red: '#ff6b6b', green: '#20c997', orange: '#ffa94d',
  purple: '#845ef7', pink: '#f783ac', teal: '#12b886', yellow: '#ffd43b',
  sky: '#4dabf7', brown: '#e8590c'
}
/** 周一..周五（1..5），只排到第 8 节，晚课少量 */
const courses = [
  // 周一
  { name: '高等数学 A', teacher: '张伟', location: '思源楼 305', dayOfWeek: 1, startPeriod: 1, endPeriod: 2, color: C.blue, credits: 5 },
  { name: '大学英语 II', teacher: '李娜', location: '逸夫楼 201', dayOfWeek: 1, startPeriod: 3, endPeriod: 4, color: C.orange, credits: 3 },
  { name: '体育（羽毛球）', teacher: '陈斌', location: '体育馆', dayOfWeek: 1, startPeriod: 5, endPeriod: 6, color: C.red, credits: 1 },
  { name: '军事理论', teacher: '王强', location: '思源楼 101', dayOfWeek: 1, startPeriod: 9, endPeriod: 10, color: C.purple, credits: 2 },
  // 周二
  { name: '线性代数 B', teacher: '刘洋', location: '思源楼 412', dayOfWeek: 2, startPeriod: 1, endPeriod: 2, color: C.green, credits: 4 },
  { name: '程序设计基础', teacher: '赵敏', location: '计算中心 302', dayOfWeek: 2, startPeriod: 5, endPeriod: 6, color: C.teal, credits: 4 },
  { name: '大学物理', teacher: '孙浩', location: '理科楼 208', dayOfWeek: 2, startPeriod: 7, endPeriod: 8, color: C.sky, credits: 4 },
  // 周三
  { name: '数据结构', teacher: '周琳', location: '计算中心 205', dayOfWeek: 3, startPeriod: 1, endPeriod: 2, color: C.purple, credits: 4 },
  { name: '马克思主义基本原理', teacher: '吴海燕', location: '人文楼 306', dayOfWeek: 3, startPeriod: 3, endPeriod: 4, color: C.pink, credits: 3 },
  { name: '概率论与数理统计', teacher: '郑晓', location: '思源楼 308', dayOfWeek: 3, startPeriod: 5, endPeriod: 6, color: C.yellow, credits: 3 },
  // 周四
  { name: '大学物理实验', teacher: '冯磊', location: '物理实验楼 105', dayOfWeek: 4, startPeriod: 3, endPeriod: 4, color: C.green, credits: 2 },
  { name: '计算机网络', teacher: '何静', location: '计算中心 401', dayOfWeek: 4, startPeriod: 7, endPeriod: 8, color: C.blue, credits: 3 },
  { name: '思想道德与法治', teacher: '许峰', location: '人文楼 210', dayOfWeek: 4, startPeriod: 9, endPeriod: 10, color: C.brown, credits: 3 },
  // 周五
  { name: '线性代数 B', teacher: '刘洋', location: '思源楼 412', dayOfWeek: 5, startPeriod: 1, endPeriod: 2, color: C.green, credits: 4 },
  { name: '形势与政策', teacher: '林悦', location: '人文楼 108', dayOfWeek: 5, startPeriod: 5, endPeriod: 5, color: C.orange, credits: 1 },
  { name: '大学英语 II', teacher: '李娜', location: '逸夫楼 201', dayOfWeek: 5, startPeriod: 6, endPeriod: 6, color: C.orange, credits: 3 }
]

for (const c of courses) {
  await req('POST', '/courses', {
    ...c,
    weekStart: 1,
    weekEnd: 16,
    weekType: 'all',
    weeks,
    gradingPolicy: null
  }, tk)
}

console.log(`OK 已写入 ${courses.length} 门课程，${periods.length} 节作息`)
process.stdout.write(tk)
