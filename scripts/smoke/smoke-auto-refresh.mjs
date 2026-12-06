/*
 * 账号信息自动更新 · 真实接口冒烟（隔离实例专用）
 * ------------------------------------------------------------------
 * 前置：先启动临时服务（DATA_DIR 指向全新空目录、PORT=3099）：
 *   NODE_ENV=development DISABLE_CAPTCHA=1 SERVE_STATIC=1 PORT=3099 \
 *     DATA_DIR="C:/workbuddy_tmp/ar-smoke-20261129" node server/dist/index.cjs
 * 然后：node scripts/smoke-auto-refresh.mjs
 *
 * 为什么直接写临时库：要在不打学校/第三方系统的前提下验证节流与熔断分支，
 * 只能先把状态写成"刚成功过"或"熔断期内"，再看接口是否正确跳过回源。
 * 本脚本只对临时 DATA_DIR 操作，绝不接触正式库 server/data/bjtu-helper.db。
 */
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

const BASE = 'http://localhost:3099'
const DB_PATH = process.env.SMOKE_DB_PATH || 'C:/workbuddy_tmp/ar-smoke-20261129/bjtu-helper.db'
const db = new DatabaseSync(DB_PATH)
const username = `ar_smoke_${Date.now()}`
const password = 'Smoke@Abc123!'

async function api(path, options = {}, cookie = '') {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  if (cookie) headers.Cookie = cookie
  const r = await fetch(BASE + path, { ...options, headers })
  let body
  try { body = await r.json() } catch { body = {} }
  return { status: r.status, body, cookie: r.headers.get('set-cookie')?.split(';')[0] || '' }
}

function setState(userId, source, patch) {
  const row = {
    state: 'STALE', last_success_at: null, last_attempt_at: null,
    consecutive_failures: 0, circuit_until: null, last_fail_kind: null, ...patch
  }
  db.prepare(`
    INSERT INTO auto_refresh_state (user_id, source, state, last_success_at, last_attempt_at,
      consecutive_failures, circuit_until, last_fail_kind, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, source) DO UPDATE SET
      state=excluded.state, last_success_at=excluded.last_success_at,
      last_attempt_at=excluded.last_attempt_at, consecutive_failures=excluded.consecutive_failures,
      circuit_until=excluded.circuit_until, last_fail_kind=excluded.last_fail_kind
  `).run(userId, source, row.state, row.last_success_at, row.last_attempt_at,
    row.consecutive_failures, row.circuit_until, row.last_fail_kind)
}

async function main() {
  console.log('\n=== 账号信息自动更新 · 真实接口冒烟 ===\n')

  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password, confirmPassword: password, nickname: '自动更新冒烟' })
  })
  assert.ok(reg.status >= 200 && reg.status < 300, '注册失败：' + JSON.stringify(reg.body))
  const cookie = reg.cookie
  assert.ok(cookie, '未拿到会话 Cookie')
  console.log('  PASS  注册并拿到会话')

  const me = db.prepare('SELECT id FROM users WHERE username = ?').get(username)
  const userId = Number(me.id)

  // 绑定 CITEL + 物理在线（占位凭据，仅用于让接口认为"有更新对象"）
  db.prepare('INSERT INTO independent_accounts (user_id, platform, username, password) VALUES (?, ?, ?, ?)')
    .run(userId, 'citel', 'smoke_placeholder', '')
  db.prepare('INSERT INTO independent_accounts (user_id, platform, username, password) VALUES (?, ?, ?, ?)')
    .run(userId, 'phyvlab', 'smoke_placeholder', '')
  console.log('  PASS  注入已绑定来源（占位凭据，不发起真实回源）')

  // 报告初始未读：新账号不该看到任何"更新了什么"提示
  let rep = await api('/api/auto-refresh/report', {}, cookie)
  assert.equal(rep.status, 200)
  assert.equal(rep.body.report, null, '新账号不应有更新报告')
  console.log('  PASS  更新报告初始为空：无更新不提示')

  // ① 刚成功过 → 节流跳过
  setState(userId, 'citel', { state: 'FRESH', last_success_at: Date.now(), last_fail_kind: null })
  let r = await api('/api/auto-refresh/run', { method: 'POST', body: '{}' }, cookie)
  assert.equal(r.status, 200)
  assert.ok(r.body.results.some((x) => x.source === 'citel' && x.skipped === 'throttle'),
    '节流未生效：' + JSON.stringify(r.body))
  assert.equal(r.body.successCount, 0, '跳过的轮次不应产生成功通知')
  console.log('  PASS  5 分钟节流：跳过回源、不发通知')

  // ①-b 物理在线：产品语义仍是"仅手动"，但启动轮次会先探测一次（2026-12-06 方案 3.2-2）
  setState(userId, 'phyvlab', { state: 'STALE', last_fail_kind: 'captcha-required' })
  const manualState = await api('/api/auto-refresh/state', {}, cookie)
  const phyState = manualState.body.states.find((x) => x.source === 'phyvlab')
  assert.equal(phyState.manualOnly, true, '物理在线未标记为仅手动更新')
  assert.equal(phyState.probeOnStartup, true, '物理在线未标记为启动可探测')
  assert.equal(phyState.stale, false, '物理在线不应出现在自动陈旧提示里')
  assert.ok(!manualState.body.staleIds.includes('phyvlab'), 'staleIds 混入了物理在线')
  r = await api('/api/auto-refresh/run', { method: 'POST', body: '{}' }, cookie)
  assert.ok(r.body.results.some((x) => x.source === 'phyvlab'), '启动轮次应探测物理在线')
  assert.ok(
    !r.body.results.some((x) => x.source === 'phyvlab' && x.reason === '该来源只支持手动更新'),
    '自动轮次不应被 manual-only 硬拦截'
  )
  r = await api('/api/auto-refresh/run', {
    method: 'POST', body: JSON.stringify({ target: 'phyvlab' })
  }, cookie)
  assert.ok(r.body.skipped && /手动/.test(r.body.reason || ''), '非 force 显式指定物理在线应被拦下')
  console.log('  PASS  物理在线：启动探测 + 陈旧提示过滤 + 显式需 force')

  // ② 熔断期内 → 跳过
  setState(userId, 'citel', {
    state: 'STALE', last_success_at: 0, circuit_until: Date.now() + 6 * 60 * 60 * 1000,
    consecutive_failures: 3, last_fail_kind: 'parse_error'
  })
  const st = await api('/api/auto-refresh/state', {}, cookie)
  assert.equal(st.body.states.find((x) => x.source === 'citel').stale, true)
  assert.deepEqual(st.body.staleIds, ['citel'])
  console.log('  PASS  陈旧状态可被前端聚合读取')

  r = await api('/api/auto-refresh/run', { method: 'POST', body: '{}' }, cookie)
  assert.ok(r.body.results.some((x) => x.source === 'citel' && x.skipped === 'circuit'),
    '熔断未生效：' + JSON.stringify(r.body))
  console.log('  PASS  熔断期：跳过回源、维持 STALE')

  // ②-b 报告读一次即已读：GET 只读，POST 打标后不再出现
  const reportPayload = {
    version: 1, createdAt: Date.now(), updatedAt: Date.now(), total: 1,
    title: '1 个来源的信息有更新', summary: '成绩：变更 1 项',
    items: [{ source: 'mis', sourceLabel: '教务学业数据', domain: 'grades', domainLabel: '成绩', kind: 'modified', label: '高等数学', detail: {} }]
  }
  db.prepare('INSERT INTO auto_refresh_reports (user_id, created_at, read_at, payload) VALUES (?, ?, NULL, ?)')
    .run(userId, Date.now(), JSON.stringify(reportPayload))
  rep = await api('/api/auto-refresh/report', {}, cookie)
  assert.ok(rep.body.report && rep.body.report.payload.total === 1, '未读到未更新报告')
  const reportId = rep.body.report.id
  const marked = await api('/api/auto-refresh/report/read', {
    method: 'POST', body: JSON.stringify({ reportId })
  }, cookie)
  assert.equal(marked.body.ok, true, '报告打标接口失败')
  rep = await api('/api/auto-refresh/report', {}, cookie)
  assert.equal(rep.body.report, null, '报告打标后仍重复提示')
  console.log('  PASS  更新报告读一次即已读：不重复打扰')

  // ③ 跨用户隔离：另一个账号读不到这个用户的陈旧状态
  const reg2 = await api('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username: username + '_b', password, confirmPassword: password, nickname: '隔离测试' })
  })
  assert.ok(reg2.status >= 200 && reg2.status < 300)
  const st2 = await api('/api/auto-refresh/state', {}, reg2.cookie)
  assert.deepEqual(st2.body.staleIds, [], '跨用户串了陈旧状态')
  console.log('  PASS  跨用户隔离：B 读不到 A 的 STALE')

  // ④ 退出登录清除状态（C07）与尚未查看的更新报告
  db.prepare('INSERT INTO auto_refresh_reports (user_id, created_at, read_at, payload) VALUES (?, ?, NULL, ?)')
    .run(userId, Date.now(), JSON.stringify(reportPayload))
  await api('/api/auth/logout', { method: 'POST', body: '{}' }, cookie)
  const cleared = db.prepare('SELECT COUNT(*) AS n FROM auto_refresh_state WHERE user_id = ?').get(userId)
  assert.equal(Number(cleared.n), 0, '退出登录未清除状态')
  const clearedReports = db.prepare('SELECT COUNT(*) AS n FROM auto_refresh_reports WHERE user_id = ?').get(userId)
  assert.equal(Number(clearedReports.n), 0, '退出登录未清除更新报告')
  console.log('  PASS  退出登录清除陈旧、熔断与未读报告')

  console.log('\n--- 结果：真实接口冒烟全部通过 ---\n')
  db.close()
}

main().catch((err) => {
  console.error('\n冒烟失败：\n' + (err?.stack || err))
  db.close()
  process.exit(1)
})
