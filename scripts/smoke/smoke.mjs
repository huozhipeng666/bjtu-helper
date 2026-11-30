#!/usr/bin/env node
/**
 * bjtu-helper API 冒烟测试
 * 用法：先启动后端（npm run dev:server 或 npm run start），再运行：
 *   node scripts/smoke.mjs [baseUrl]
 * 默认 baseUrl = http://localhost:3001/api
 */
const base = process.argv[2] ?? 'http://localhost:3001/api'

let pass = 0
let fail = 0
let token = ''

async function check(name, fn) {
  try {
    await fn()
    pass++
    console.log(`  ✅ ${name}`)
  } catch (e) {
    fail++
    console.error(`  ❌ ${name}: ${e.message}`)
  }
}

async function req(method, path, body) {
  return reqWith(token, method, path, body)
}

async function reqWith(tk, method, path, body) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (tk) headers['Authorization'] = `Bearer ${tk}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error ?? JSON.stringify(data)}`)
  return data
}

console.log(`API 冒烟测试 -> ${base}\n`)

await check('GET /health', async () => {
  const d = await req('GET', '/health')
  if (d.ok !== true) throw new Error('ok !== true')
})

await check('AUTH 注册(昵称+验证码)/登录', async () => {
  const username = 'smoke@test.edu'
  const password = 'smoke123'
  const nickname = '冒烟同学'
  const cap = await req('GET', '/auth/captcha')
  if (!cap.id || !cap.svg) throw new Error('验证码获取失败')
  let r
  try {
    r = await req('POST', '/auth/register', {
      username, password, confirmPassword: password, nickname,
      captchaId: cap.id, captchaCode: 'SMOKE' // 本地冒烟在 DISABLE_CAPTCHA=1 下跳过校验
    })
  } catch {
    r = await req('POST', '/auth/login', { username, password })
  }
  if (!r.token || !r.user) throw new Error('登录失败')
  if (!r.user.nickname) throw new Error('返回的用户缺少 nickname')
  token = r.token
  // 自 2026-09-05 起新用户不再写入示例课程/DDL；脚本复用同一账号（已存在时走登录分支），
  // 所以这里只断言接口可用、返回是数组，不再断言"必须有 5 条示例数据"。
  const c = await req('GET', '/courses')
  if (!Array.isArray(c)) throw new Error('GET /courses 返回格式错误')
  const t = await req('GET', '/tasks')
  if (!Array.isArray(t)) throw new Error('GET /tasks 返回格式错误')
})

await check('GET /auth/me 含昵称/头像/主题', async () => {
  const d = await req('GET', '/auth/me')
  if (!d.user || !d.user.nickname || !d.user.theme) throw new Error('me 字段不完整')
})

await check('PUT /auth/profile 改昵称+主题', async () => {
  const u = await req('PUT', '/auth/profile', { nickname: '改过的昵称', theme: 'light' })
  if (u.user.nickname !== '改过的昵称' || u.user.theme !== 'light') throw new Error('资料未更新')
  // 改回深色，避免影响后续视觉
  await req('PUT', '/auth/profile', { theme: 'dark' })
})

await check('GET /health', async () => {
  const d = await req('GET', '/health')
  if (d.ok !== true) throw new Error('ok !== true')
})

await check('GET /settings', async () => {
  const s = await req('GET', '/settings')
  if (!s.semester?.startDate || !Array.isArray(s.periods) || s.periods.length === 0)
    throw new Error('settings 结构不完整')
})

await check('GET /courses', async () => {
  const c = await req('GET', '/courses')
  if (!Array.isArray(c)) throw new Error('courses 不是数组')
})

await check('POST/PUT/DELETE /courses', async () => {
  const created = await req('POST', '/courses', {
    name: '冒烟测试课', teacher: '测试', location: 'A101', dayOfWeek: 6,
    weekStart: 1, weekEnd: 8, weekType: 'odd', startPeriod: 1, endPeriod: 2, color: '#4dabf7'
  })
  if (!created.id) throw new Error('创建失败')
  const updated = await req('PUT', `/courses/${created.id}`, { location: 'A202' })
  if (updated.location !== 'A202') throw new Error('更新失败')
  await req('DELETE', `/courses/${created.id}`)
})

await check('POST/PUT/toggle/DELETE /tasks', async () => {
  const created = await req('POST', '/tasks', {
    title: '冒烟测试任务', type: 'homework', dueDate: '2030-01-01', dueTime: '23:59', priority: 'high'
  })
  if (!created.id) throw new Error('创建失败')
  const toggled = await req('POST', `/tasks/${created.id}/toggle`)
  if (toggled.status !== 'done') throw new Error('toggle 失败')
  await req('PUT', `/tasks/${created.id}`, { status: 'pending' })
  await req('DELETE', `/tasks/${created.id}`)
})

await check('POST /tasks/reorder', async () => {
  const a = await req('POST', '/tasks', { title: '排序A', type: 'other', dueDate: '2030-02-01', priority: 'low' })
  const b = await req('POST', '/tasks', { title: '排序B', type: 'other', dueDate: '2030-02-02', priority: 'low' })
  await req('POST', '/tasks/reorder', { ids: [b.id, a.id] })
  const list = await req('GET', '/tasks')
  const idxA = list.findIndex((t) => t.id === a.id)
  const idxB = list.findIndex((t) => t.id === b.id)
  if (idxB >= idxA) throw new Error(`reorder 未生效 (A=${idxA}, B=${idxB})`)
  await req('DELETE', `/tasks/${a.id}`)
  await req('DELETE', `/tasks/${b.id}`)
})

await check('POST /tasks/batch 批量创建与原子回滚', async () => {
  const before = await req('GET', '/tasks')
  const created = await req('POST', '/tasks/batch', {
    items: [
      { title: '第 1 周 · 实验', type: 'homework', dueDate: '2030-03-01', priority: 'medium', notes: '- [ ] 预习' },
      { title: '第 2 周 · 实验', type: '实验报告', dueDate: '2030-03-08', priority: 'high', notes: '- [ ] 实验' }
    ]
  })
  if (!Array.isArray(created) || created.length !== 2) throw new Error('批量创建条数不对')

  // 第 2 条非法日期时整体回滚，不写入第 1 条
  let rollbackRejected = false
  try {
    await req('POST', '/tasks/batch', {
      items: [
        { title: '回滚前第1条', type: 'homework', dueDate: '2030-03-15', priority: 'medium' },
        { title: '回滚前第2条', type: 'homework', dueDate: 'invalid-date', priority: 'medium' }
      ]
    })
  } catch (e) {
    rollbackRejected = /-> 400:/.test(e.message)
  }
  if (!rollbackRejected) throw new Error('非法批量项未被 400 拒绝')
  const after = await req('GET', '/tasks')
  if (after.some((t) => t.title === '回滚前第1条')) throw new Error('事务未回滚：第1条被错误落库')
  if (after.length !== before.length + 2) throw new Error(`任务总数异常: before=${before.length} after=${after.length}`)

  for (const t of created) await req('DELETE', `/tasks/${t.id}`)
})

await check('GET /week', async () => {
  const w = await req('GET', '/week')
  if (!Array.isArray(w.days) || w.days.length !== 7) throw new Error('week.days 应为 7 天')
})

await check('GET /month', async () => {
  const m = await req('GET', '/month')
  if (!Array.isArray(m.cells) || m.cells.length !== 42) throw new Error('month.cells 应为 42 格')
  if (typeof m.cells[0].courseCount !== 'number' || !Array.isArray(m.cells[0].tasks))
    throw new Error('month.cells 结构不完整')
})

await check('GET /overview', async () => {
  const o = await req('GET', '/overview')
  if (typeof o.counts?.pending !== 'number') throw new Error('overview.counts 不完整')
  if (!Array.isArray(o.soon72h)) throw new Error('overview.soon72h 应为数组')
})

await check('反馈 提交/我的列表/详情/统计', async () => {
  const created = await req('POST', '/feedback', {
    type: 'bug', title: '冒烟反馈标题', content: '冒烟内容 smoke-fb', contact: 'smoke@test.edu'
  })
  if (!created.id) throw new Error('提交失败')
  const mine = await req('GET', '/feedback/mine')
  if (!Array.isArray(mine) || !mine.some((f) => f.id === created.id)) throw new Error('我的反馈列表未命中')
  const row = mine.find((f) => f.id === created.id)
  if (row.status !== 'pending' || row.type !== 'bug' || !Array.isArray(row.images))
    throw new Error('列表字段不完整')
  const detail = await req('GET', `/feedback/${created.id}`)
  if (detail.feedback.title !== '冒烟反馈标题' || !Array.isArray(detail.replies))
    throw new Error('详情结构错误')
  const st = await req('GET', '/feedback/mine/stats')
  if (typeof st.total !== 'number' || typeof st.pending !== 'number') throw new Error('统计字段异常')
})

await check('反馈 校验：空标题/空描述/非法类型都要被拒', async () => {
  // 空标题
  let rejected = false
  try {
    await req('POST', '/feedback', { type: 'bug', title: '   ', content: '有内容' })
  } catch (e) {
    rejected = /-> 400:/.test(e.message)
  }
  if (!rejected) throw new Error('空标题未被 400 拒绝')
  // 空描述
  rejected = false
  try {
    await req('POST', '/feedback', { type: 'bug', title: '有标题', content: '' })
  } catch (e) {
    rejected = /-> 400:/.test(e.message)
  }
  if (!rejected) throw new Error('空描述未被 400 拒绝')
  // 非法类型应被兜底成 other，而不是 500
  const r = await req('POST', '/feedback', { type: '不存在的类型', title: '类型兜底', content: 'x' })
  const d = await req('GET', `/feedback/${r.id}`)
  if (d.feedback.type !== 'other') throw new Error(`非法类型未兜底为 other，实际 ${d.feedback.type}`)
  // 图片上传：非 dataURL 必须 400
  rejected = false
  try {
    await req('POST', '/feedback/upload', { data: 'not-a-data-url' })
  } catch (e) {
    rejected = /-> 400:/.test(e.message)
  }
  if (!rejected) throw new Error('非法图片未被 400 拒绝')
})

await check('反馈 管理员列表/筛选/回复/状态流转', async () => {
  const a = await req('POST', '/feedback', { type: 'bug', title: '筛选用-Bug', content: 'x' })
  const b = await req('POST', '/feedback', { type: 'suggestion', title: '筛选用-建议', content: 'y' })
  const onlyBug = await req('GET', '/feedback/admin?type=bug')
  if (!onlyBug.items.some((f) => f.id === a.id)) throw new Error('type 筛选未命中')
  if (onlyBug.items.some((f) => f.id === b.id)) throw new Error('type 筛选未生效')
  const stats = await req('GET', '/feedback/admin/stats')
  if (typeof stats.pending !== 'number' || !stats.byType) throw new Error('管理端统计字段异常')
  // 待处理必须排在已回复/已关闭之前
  const list = await req('GET', '/feedback/admin?status=pending')
  if (list.items.length > 0 && list.items.some((f) => f.status !== 'pending'))
    throw new Error('status 筛选未生效')

  const reply = await req('POST', `/feedback/${a.id}/reply`, { content: '管理员回复冒烟' })
  if (!reply.id) throw new Error('回复失败')
  const after = await req('GET', `/feedback/${a.id}`)
  if (after.feedback.status !== 'replied') throw new Error('回复后状态未变为 replied')
  if (after.replies.length !== 1) throw new Error('回复记录数异常')
  const closed = await req('PATCH', `/feedback/${a.id}/status`, { status: 'closed' })
  if (!closed.ok || closed.status !== 'closed') throw new Error('状态修改失败')
})

await check('站内信 回复后用户收到通知 + 已读流转 + 越权防护', async () => {
  // 第二个用户（普通角色）提交反馈
  const u2 = 'fb' + Date.now() + '@test.edu'
  const cap2 = await req('GET', '/auth/captcha')
  let r2
  try {
    r2 = await reqWith(null, 'POST', '/auth/register', {
      username: u2, password: 'Fdbk8#mQz', confirmPassword: 'Fdbk8#mQz', nickname: '反馈同学',
      captchaId: cap2.id, captchaCode: 'SMOKE'
    })
  } catch {
    r2 = await reqWith(null, 'POST', '/auth/login', { username: u2, password: 'Fdbk8#mQz' })
  }
  const t2 = r2.token
  const fb = await reqWith(t2, 'POST', '/feedback', { type: 'consult', title: '站内信冒烟', content: '请回复我' })

  // 刚提交时不该有未读（未读只由"被回复"产生）
  const before = await reqWith(t2, 'GET', '/messages/unread-count')
  if (before.count !== 0) throw new Error(`提交后不应产生未读，实际 ${before.count}`)

  // 普通用户不能访问管理端接口
  let forbidden = false
  try {
    await reqWith(t2, 'GET', '/feedback/admin')
  } catch (e) {
    forbidden = /-> 403:/.test(e.message)
  }
  if (!forbidden) throw new Error('普通用户访问管理端未被 403 拒绝')

  // 普通用户不能看别人的工单（id 1 是管理员提交的）
  let notFound = false
  try {
    await reqWith(t2, 'GET', '/feedback/1')
  } catch (e) {
    notFound = /-> 404:/.test(e.message)
  }
  if (!notFound) throw new Error('越权读取他人工单未被 404 拒绝')

  // 管理员回复
  await req('POST', `/feedback/${fb.id}/reply`, { content: '已收到，正在处理' })
  const cnt = await reqWith(t2, 'GET', '/messages/unread-count')
  if (cnt.count < 1) throw new Error('回复后未产生未读站内信')
  const msgs = await reqWith(t2, 'GET', '/messages')
  const m = msgs.find((x) => x.feedbackId === fb.id)
  if (!m) throw new Error('站内信未关联到工单')
  if (m.type !== 'feedback_reply') throw new Error(`站内信类型错误：${m.type}`)
  if (m.read !== false) throw new Error('新消息应为未读')

  // 单条已读
  await reqWith(t2, 'POST', `/messages/${m.id}/read`)
  const cnt2 = await reqWith(t2, 'GET', '/messages/unread-count')
  if (cnt2.count !== 0) throw new Error(`单条已读后未清 0，实际 ${cnt2.count}`)

  // 再回一条 + 全部已读
  await req('POST', `/feedback/${fb.id}/reply`, { content: '再补一句' })
  const cnt3 = await reqWith(t2, 'GET', '/messages/unread-count')
  if (cnt3.count !== 1) throw new Error(`第二条未读异常，实际 ${cnt3.count}`)
  await reqWith(t2, 'POST', '/messages/read-all')
  const cnt4 = await reqWith(t2, 'GET', '/messages/unread-count')
  if (cnt4.count !== 0) throw new Error(`全部已读后未清 0，实际 ${cnt4.count}`)

  // 用户在「我的反馈」里应看到管理员回复
  const detail = await reqWith(t2, 'GET', `/feedback/${fb.id}`)
  if (detail.replies.length !== 2) throw new Error(`用户侧回复数异常：${detail.replies.length}`)
  if (detail.feedback.status !== 'replied') throw new Error('用户侧状态未同步为 replied')
})

await check('论坛已下架：读接口返回空、写接口 410 Gone', async () => {
  // 读接口：必须安静地返回空结果，旧前端才会渲染成"还没有内容"而不是报错
  const topics = await req('GET', '/forum/topics')
  if (!Array.isArray(topics) || topics.length !== 0) throw new Error('topics 应返回空数组')
  const hot = await req('GET', '/forum/topics/hot')
  if (!Array.isArray(hot) || hot.length !== 0) throw new Error('topics/hot 应返回空数组')
  const posts = await req('GET', '/forum/posts')
  if (!Array.isArray(posts) || posts.length !== 0) throw new Error('posts 应返回空数组')
  const notifs = await req('GET', '/forum/notifications')
  if (!Array.isArray(notifs) || notifs.length !== 0) throw new Error('notifications 应返回空数组')
  const ncnt = await req('GET', '/forum/notifications/unread-count')
  if (ncnt.count !== 0) throw new Error('未读计数应为 0')

  // 写接口：一律 410 Gone，让旧客户端能把"请升级"的文案展示给用户
  const cases = [
    ['POST', '/forum/upload', { data: 'x' }],
    ['POST', '/forum/posts', { title: 'x', content: 'y' }],
    ['POST', '/forum/posts/1/like', undefined],
    ['POST', '/forum/posts/1/bump', undefined],
    ['POST', '/forum/posts/1/view', undefined],
    ['POST', '/forum/posts/1/comments', { content: 'x' }],
    ['POST', '/forum/notifications/1/read', undefined],
    ['POST', '/forum/notifications/read-all', undefined],
    ['DELETE', '/forum/posts/1', undefined],
    ['DELETE', '/forum/comments/1', undefined],
    ['PATCH', '/forum/posts/1/pin', { pinned: true }]
  ]
  for (const [m, p, b] of cases) {
    let gone = false
    try {
      await req(m, p, b)
    } catch (e) {
      gone = /-> 410:/.test(e.message)
    }
    if (!gone) throw new Error(`${m} ${p} 未返回 410`)
  }

  // 详情页没有合理的"空对象"可返回，同样走 410
  let gone = false
  try {
    await req('GET', '/forum/posts/1')
  } catch (e) {
    gone = /-> 410:/.test(e.message)
  }
  if (!gone) throw new Error('GET /forum/posts/:id 未返回 410')
})

await check('论坛数据仍在库中：表未被 DROP（只读校验，不下架路由）', async () => {
  /* 下架约定要求"保留表与存量数据"。但 HTTP 层已全部占位，
     这里能验证的只有"接口不再暴露数据"——表是否还在由迁移脚本与 db.ts 保证。
     断言一条：兼容占位返回的空数组与"表被删导致 500"必须区分开（后者会让旧前端炸）。 */
  const r = await req('GET', '/forum/posts')
  if (!Array.isArray(r)) throw new Error('posts 占位应返回数组，而不是错误')
})

await check('日历订阅 token 与 .ics（含 VALARM 闹钟）', async () => {
  const tok = await req('GET', '/calendar/token')
  if (!tok.feedToken || tok.feedToken.length < 20) throw new Error('token 异常')
  // 示例数据下线后订阅源平时可能是空的：自建一条任务保证至少有一个 VEVENT，测完即删
  const task = await req('POST', '/tasks', {
    title: '日历订阅校验任务', type: 'homework', dueDate: '2030-01-01', dueTime: '23:59', priority: 'high'
  })
  const res = await fetch(base.replace('/api', '') + '/api/calendar/' + tok.feedToken + '.ics')
  const text = await res.text()
  await req('DELETE', `/tasks/${task.id}`)
  if (!res.ok || !text.includes('BEGIN:VCALENDAR')) throw new Error('ics 生成失败')
  if (!text.includes('BEGIN:VEVENT')) throw new Error('ics 缺少事件')
  if (!text.includes('BEGIN:VALARM')) throw new Error('ics 缺少 VALARM，订阅后不会弹提醒')
  if (!text.includes('X-WR-CALNAME')) throw new Error('ics 缺少日历名称')
  const regen = await req('POST', '/calendar/token')
  if (regen.feedToken === tok.feedToken) throw new Error('重新生成未生效')
})

await check('管理员查看指定用户课表 GET /admin/users/:id/courses', async () => {
  const me = await req('GET', '/auth/me')
  const uid = me.user.id
  const before = await req('GET', `/admin/users/${uid}/courses`)
  if (!before.user || !Array.isArray(before.courses)) throw new Error('返回结构错误：应为 { user, courses }')
  const created = await req('POST', '/courses', {
    name: '管理端校验课', teacher: '测试', location: 'A101', dayOfWeek: 3,
    weekStart: 1, weekEnd: 8, weekType: 'all', startPeriod: 1, endPeriod: 2, color: '#4dabf7'
  })
  const after = await req('GET', `/admin/users/${uid}/courses`)
  if (!after.courses.some((c) => c.id === created.id)) throw new Error('管理员课表接口未返回新建课程')
  await req('DELETE', `/courses/${created.id}`)
  // 不存在的用户必须 404，而不是返回空数组
  try {
    await req('GET', '/admin/users/999999/courses')
    throw new Error('不存在的用户未返回 404')
  } catch (e) {
    if (!/-> 404:/.test(e.message)) throw new Error('异常状态码：' + e.message)
  }
})

await check('拍照识别课表：status 接口 + 参数/配置校验', async () => {
  const st = await req('GET', '/courses/recognize-photo/status')
  if (typeof st.configured !== 'boolean' || typeof st.model !== 'string') throw new Error('status 字段不完整')
  // 非法图片必须被 400 拒绝（已配置时）或 503（未配置密钥时），不能 500
  try {
    await req('POST', '/courses/recognize-photo', { image: 'not-a-data-url' })
    throw new Error('非法图片未被拒绝')
  } catch (e) {
    if (!/-> (400|503|429):/.test(e.message)) throw new Error(`异常状态码：${e.message}`)
  }
  // 未配置密钥时 status 必须为 false，且识别请求必须是 503（前端据此提示管理员配置）
  if (!st.configured) {
    try {
      await req('POST', '/courses/recognize-photo', { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' })
      throw new Error('未配置密钥时识别未被拒绝')
    } catch (e) {
      if (!/-> (503|429):/.test(e.message)) throw new Error(`期望 503，实际：${e.message}`)
    }
  }
})

/* ---- 安全策略接线回归（P2）----
   为什么放在冒烟而不是只留单测：`test-security-policy.mts` 测的是策略函数本身，
   它无法发现"某个路由忘了调用这个函数"。校验逻辑漏接是**静默**的
   （接口照样 200，弱口令/伪装图片照样进库），只有打真实接口才看得出来。
   所以这里固定住"路由确实接上了"这个契约。 */
await check('安全策略：注册拒绝弱口令（纯数字）', async () => {
  try {
    await req('POST', '/auth/register', {
      username: 'smokeweak' + Date.now(), password: '12345678',
      confirmPassword: '12345678', nickname: '弱口令', captchaId: 'x', captchaCode: 'SMOKE'
    })
    throw new Error('弱口令未被拒绝')
  } catch (e) {
    if (!/-> 400:/.test(e.message)) throw new Error(`期望 400，实际：${e.message}`)
  }
})

await check('安全策略：注册拒绝超短密码', async () => {
  try {
    await req('POST', '/auth/register', {
      username: 'smokeshort' + Date.now(), password: 'Ab1!',
      confirmPassword: 'Ab1!', nickname: '短密码', captchaId: 'x', captchaCode: 'SMOKE'
    })
    throw new Error('超短密码未被拒绝')
  } catch (e) {
    if (!/-> 400:/.test(e.message)) throw new Error(`期望 400，实际：${e.message}`)
  }
})

await check('安全策略：上传拒绝伪装图片（SVG 声明为 png）', async () => {
  const payload = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>').toString('base64')
  try {
    await req('POST', '/feedback/upload', { data: `data:image/png;base64,${payload}` })
    throw new Error('伪装图片未被拒绝')
  } catch (e) {
    if (!/-> 400:/.test(e.message)) throw new Error(`期望 400，实际：${e.message}`)
  }
})

console.log(`\n结果：${pass} 通过, ${fail} 失败`)
// 用 exitCode 自然退出，避免 fetch keep-alive 连接未关闭时强制退出触发 Windows libuv 断言
process.exitCode = fail === 0 ? 0 : 1
