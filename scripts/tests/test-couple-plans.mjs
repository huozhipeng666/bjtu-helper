#!/usr/bin/env node
/**
 * 情侣课表「共同计划」端到端回归。
 *
 * 为什么单独写一个脚本而不塞进 smoke.mjs：
 *   smoke 的账号是复用的（同一套 DATA_DIR 重跑时走"登录"分支），而本用例需要
 *   **两个干净的真实用户 + 一条全新情侣绑定**，并且要断言"同一块数据两个视角看到的状态一致"。
 *   混进去会污染 smoke 的既有断言（首个注册用户=管理员）。
 *
 * 用法（必须是全新空 DATA_DIR，理由同上）：
 *   DATA_DIR=<windows 路径> node scripts/test-couple-plans.mjs [baseUrl]
 * 建议把服务端的扫描间隔调快，否则「到点提醒」用例要等满 5 分钟：
 *   PLAN_REMIND_INTERVAL_MS=2000
 *
 * 覆盖：
 *   1. 未绑定时 GET plans 返回空数组（不是错误）
 *   2. A 发起 → B 能在自己的列表里看到同一条（isMine=false）
 *   3. 发起通知：B 收到 couple_plan 站内信；A 自己**不该**收到
 *   4. 接受 → 双方状态都变 accepted；A 收到"接受了"通知
 *   5. 权限：A（发起人）不能自己 accept（403）；第三方 → 404；非法动作 → 400
 *   6. 非法状态迁移：已 accepted 再 accept → 409
 *   7. 改期 → 退回 pending + B 收到"改了你们的计划"
 *   8. 取消 → 双方 cancelled；终态再取消幂等 200；终态改期 → 409
 *   9. 到点提醒：造一条"已确认 + 1 分钟后开始"的计划，等待定时扫描，断言
 *      **双方各收到 1 条且不重复**（走真实 HTTP，验证定时器确实接上了）
 *  10. 提醒判据 SQL 复核：扫描后不应再有"已确认却未标记提醒"的遗留行
 *
 * ⚠️ 第 9 条的措辞断言打在 `title` 上（`notifyPlan` 把动作短语放 title、明细放 body），
 *    曾经因为断言打错字段而误判"通知没发"，写用例时留意。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const base = process.argv[2] ?? 'http://127.0.0.1:3011/api'
const DATA_DIR = process.env.DATA_DIR

let pass = 0
let fail = 0

function check(name, ok, detail = '') {
  if (ok) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? '：' + detail : ''}`)
  }
}

async function req(tk, method, path, body) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  if (tk) headers['Authorization'] = `Bearer ${tk}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

/** 注册（失败则登录）一个新用户，返回 { token, id, nickname } */
async function newUser(prefix) {
  const username = `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}@test.edu`
  const password = 'Cp1an#Smoke9'
  const nickname = prefix + '同学'
  const cap = await req(null, 'GET', '/auth/captcha')
  let r = await req(null, 'POST', '/auth/register', {
    username, password, confirmPassword: password, nickname,
    captchaId: cap.data.id, captchaCode: 'SMOKE'
  })
  if (!r.ok) r = await req(null, 'POST', '/auth/login', { username, password })
  if (!r.ok) throw new Error(`注册/登录失败：${JSON.stringify(r.data)}`)
  return { token: r.data.token, id: r.data.user.id, nickname }
}

console.log(`共同计划端到端 -> ${base}\n`)

/* ---------- 准备：两个真实用户 ---------- */
let A, B, C
try {
  A = await newUser('cpA')
  B = await newUser('cpB')
  C = await newUser('cpC')
} catch (e) {
  console.error('准备用户失败：', e.message)
  process.exit(1)
}

/* ---------- 1. 未绑定：空数组而非错误 ---------- */
{
  const r = await req(A.token, 'GET', '/share/couple/plans')
  check('未绑定时 GET plans → 200 空数组', r.status === 200 && Array.isArray(r.data.plans) && r.data.plans.length === 0,
    `status=${r.status} body=${JSON.stringify(r.data)}`)
}

/* ---------- 2. 发起前的通知基线 ---------- */
const beforeCountB = (await req(B.token, 'GET', '/messages/unread-count')).data.count
const beforeCountA = (await req(A.token, 'GET', '/messages/unread-count')).data.count

/* ---------- 3. A 创建情侣 → B 加入 ---------- */
{
  const created = await req(A.token, 'POST', '/share/couple', { name: '恋爱小组' })
  check('A 创建情侣绑定', created.status === 201 && created.data.group?.id > 0,
    `status=${created.status} ${JSON.stringify(created.data)}`)
  const secret = created.data.group?.secret
  const joined = await req(B.token, 'POST', '/share/couple/join', { secret })
  check('B 用密钥加入', joined.ok === true, `status=${joined.status} ${JSON.stringify(joined.data)}`)
}

/* ---------- 4. A 发起计划 → 双方可见 + B 收到通知 ---------- */
let planId = 0
{
  const created = await req(A.token, 'POST', '/share/couple/plans', {
    title: '看电影', planDate: '2030-05-20', startTime: '14:00', endTime: '16:30',
    location: '万达影城', note: '看首映'
  })
  check('A 发起计划 → 201 且状态 pending', created.status === 201 && created.data.plan?.status === 'pending',
    `status=${created.status} ${JSON.stringify(created.data)}`)
  const plan = created.data.plan ?? {}
  planId = plan.id
  check('发起人视角 isMine=true，可执行动作为 cancel/edit',
    plan.isMine === true && Array.isArray(plan.myActions) && plan.myActions.includes('cancel') && plan.myActions.includes('edit'),
    JSON.stringify(plan.myActions))
  /* otherName 必须是**对方**（B）而不是自己（A）——“等 TA 确认”文案靠它，用错会显示“等 我 确认” */
  check('发起人视角 otherName = 对方昵称（不是自己）',
    plan.otherName === B.nickname && plan.otherName !== A.nickname && plan.otherName !== 'TA',
    `otherName=${plan.otherName} A=${A.nickname} B=${B.nickname}`)

  // B 侧同一板块应看到同一条
  const bList = await req(B.token, 'GET', '/share/couple/plans')
  const bPlan = (bList.data.plans ?? []).find((p) => p.id === planId)
  check('B 在同一板块看到这条计划', !!bPlan, `B 侧列表=${JSON.stringify(bList.data.plans)}`)
  check('B 视角 isMine=false，动作为 accept/decline',
    bPlan && bPlan.isMine === false && bPlan.myActions.includes('accept') && bPlan.myActions.includes('decline'),
    bPlan ? JSON.stringify(bPlan.myActions) : '未找到')
  check('B 视角 otherName = 对方昵称（发起人 A）',
    bPlan?.otherName === A.nickname, `otherName=${bPlan?.otherName} A=${A.nickname}`)
  check('双方看到同一份数据（状态/时间一致）',
    bPlan && bPlan.status === 'pending' && bPlan.planDate === '2030-05-20' && bPlan.startTime === '14:00' && bPlan.location === '万达影城',
    JSON.stringify(bPlan))

  // 通知：B +1、A 不变
  const afterCountB = (await req(B.token, 'GET', '/messages/unread-count')).data.count
  const afterCountA = (await req(A.token, 'GET', '/messages/unread-count')).data.count
  check('发起后 B 收到 1 条未读通知', afterCountB === beforeCountB + 1, `before=${beforeCountB} after=${afterCountB}`)
  check('发起人 A 自己不收到通知', afterCountA === beforeCountA, `before=${beforeCountA} after=${afterCountA}`)

  const bMsgs = (await req(B.token, 'GET', '/messages')).data
  const msg = bMsgs.find((m) => typeof m.body === 'string' && m.body.includes(`#[plan:${planId}]`))
  check('B 的通知类型为 couple_plan 且带 plan 锚点',
    !!msg && msg.type === 'couple_plan' && msg.body.includes(`#[plan:${planId}]`),
    msg ? `type=${msg.type}` : '未找到对应通知')
}

/* ---------- 5. 权限与状态机 ---------- */
{
  const self = await req(A.token, 'POST', `/share/couple/plans/${planId}/respond`, { action: 'accept' })
  check('发起人自己回应 → 403', self.status === 403, `status=${self.status} ${JSON.stringify(self.data)}`)

  const bad = await req(B.token, 'POST', `/share/couple/plans/${planId}/respond`, { action: 'whatever' })
  check('非法动作 → 400', bad.status === 400, `status=${bad.status}`)

  const outsider = await req(C.token, 'POST', `/share/couple/plans/${planId}/respond`, { action: 'accept' })
  check('第三方回应别人的计划 → 404', outsider.status === 404, `status=${outsider.status}`)
  const outsiderGet = await req(C.token, 'GET', '/share/couple/plans')
  check('第三方看不到别人的计划（列表为空）', Array.isArray(outsiderGet.data.plans) && outsiderGet.data.plans.length === 0,
    JSON.stringify(outsiderGet.data))
}

/* ---------- 6. B 接受 → 双方一致 + A 收到通知 ---------- */
{
  const beforeA = (await req(A.token, 'GET', '/messages/unread-count')).data.count
  const acc = await req(B.token, 'POST', `/share/couple/plans/${planId}/respond`, { action: 'accept' })
  check('B 接受 → status=accepted', acc.ok && acc.data.plan?.status === 'accepted', JSON.stringify(acc.data))
  check('接受后 B 侧仍有动作为 cancel', (acc.data.plan?.myActions ?? []).includes('cancel'),
    JSON.stringify(acc.data.plan?.myActions))

  const aList = await req(A.token, 'GET', '/share/couple/plans')
  const aPlan = (aList.data.plans ?? []).find((p) => p.id === planId)
  check('A 侧状态已同步为 accepted', aPlan?.status === 'accepted', JSON.stringify(aPlan))

  const afterA = (await req(A.token, 'GET', '/messages/unread-count')).data.count
  check('接受后 A 收到 1 条通知', afterA === beforeA + 1, `before=${beforeA} after=${afterA}`)
  const aMsgs = (await req(A.token, 'GET', '/messages')).data
  // 措辞在 title 上，details 在 body 上（见 plans.ts notifyPlan）
  check('A 的通知文案是"接受"',
    aMsgs.some((m) => m.type === 'couple_plan' && /接受/.test(m.title) && m.body.includes(`#[plan:${planId}]`)),
    JSON.stringify(aMsgs.filter((m) => m.type === 'couple_plan').map((m) => `${m.title} | ${m.body}`)))

  const again = await req(B.token, 'POST', `/share/couple/plans/${planId}/respond`, { action: 'accept' })
  check('已 accepted 再 accept → 409', again.status === 409, `status=${again.status} ${JSON.stringify(again.data)}`)
}

/* ---------- 7. 改期 → 退回 pending + 通知对方重新确认 ---------- */
{
  const beforeB = (await req(B.token, 'GET', '/messages/unread-count')).data.count
  const upd = await req(A.token, 'PUT', `/share/couple/plans/${planId}`, { planDate: '2030-05-21', startTime: '15:00' })
  check('A 改期 → 退回 pending', upd.ok && upd.data.plan?.status === 'pending', JSON.stringify(upd.data))
  check('改后时间已更新', upd.data.plan?.planDate === '2030-05-21' && upd.data.plan?.startTime === '15:00',
    JSON.stringify(upd.data.plan))
  const afterB = (await req(B.token, 'GET', '/messages/unread-count')).data.count
  check('改期后 B 收到通知', afterB === beforeB + 1, `before=${beforeB} after=${afterB}`)
  const bMsgs = (await req(B.token, 'GET', '/messages')).data
  check('改期通知存在且含新时间',
    bMsgs.some((m) => m.type === 'couple_plan' && /改了/.test(m.title) && m.body.includes('15:00')),
    JSON.stringify(bMsgs.filter((m) => m.type === 'couple_plan').map((m) => `${m.title} | ${m.body}`)))

  const notMine = await req(B.token, 'PUT', `/share/couple/plans/${planId}`, { title: '我改的' })
  check('非发起人改计划 → 403', notMine.status === 403, `status=${notMine.status}`)
}

/* ---------- 8. 取消 + 终态幂等 ---------- */
{
  const c1 = await req(B.token, 'DELETE', `/share/couple/plans/${planId}`)
  check('B 取消 → cancelled', c1.ok && c1.data.plan?.status === 'cancelled', JSON.stringify(c1.data))
  const aList = await req(A.token, 'GET', '/share/couple/plans')
  check('A 侧同步为 cancelled', (aList.data.plans ?? []).find((p) => p.id === planId)?.status === 'cancelled')
  check('终态无可用动作', (c1.data.plan?.myActions ?? []).length === 0, JSON.stringify(c1.data.plan?.myActions))

  const c2 = await req(A.token, 'DELETE', `/share/couple/plans/${planId}`)
  check('终态再取消 → 幂等 200', c2.status === 200 && c2.data.plan?.status === 'cancelled', `status=${c2.status}`)

  const editClosed = await req(A.token, 'PUT', `/share/couple/plans/${planId}`, { title: 'x' })
  check('终态改期 → 409', editClosed.status === 409, `status=${editClosed.status}`)
}

/* ---------- 9. 到点提醒（走真实 HTTP + 等定时扫描） ---------- */
{
  // 用"当前 + 1 分钟"当计划时间，必然落在默认 2 小时提醒窗口内
  const t = new Date(Date.now() + 60 * 1000)
  const p = (n) => String(n).padStart(2, '0')
  const d = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`
  const hm = `${p(t.getHours())}:${p(t.getMinutes())}`
  const cp = await req(A.token, 'POST', '/share/couple/plans', {
    title: '到点提醒用例', planDate: d, startTime: hm, location: '东门'
  })
  const soonId = cp.data.plan?.id
  check('到点提醒：创建计划成功', !!soonId, JSON.stringify(cp.data))
  await req(B.token, 'POST', `/share/couple/plans/${soonId}/respond`, { action: 'accept' })

  // 清掉"发起/接受"通知，后续只看"马上开始"这一类
  await req(A.token, 'POST', '/messages/read-all')
  await req(B.token, 'POST', '/messages/read-all')

  /* 等待服务端定时扫描（用 PLAN_REMIND_INTERVAL_MS 调快过）。
     注意：这依赖服务端进程活着并跑着扫描；脚本不自己复刻 SQL —— 复刻只能证明
     SQL 对，证明不了"定时器真的接上了"，而后者才是本用例的价值。 */
  const isRemind = (m) => m.type === 'couple_plan' && /马上开始/.test(m.title)
  let aHit = false
  let bHit = false
  for (let i = 0; i < 20 && !(aHit && bHit); i++) {
    await new Promise((r) => setTimeout(r, 1500))
    const am = (await req(A.token, 'GET', '/messages')).data
    const bm = (await req(B.token, 'GET', '/messages')).data
    if (Array.isArray(am) && am.some(isRemind)) aHit = true
    if (Array.isArray(bm) && bm.some(isRemind)) bHit = true
  }
  check('到点提醒：发起人收到', aHit)
  check('到点提醒：另一方收到', bHit)

  // 幂等：再等两轮，条数不得增长（reminder_sent_at 是硬闸）
  await new Promise((r) => setTimeout(r, 3500))
  const cntA = (await req(A.token, 'GET', '/messages')).data.filter(isRemind).length
  const cntB = (await req(B.token, 'GET', '/messages')).data.filter(isRemind).length
  check('到点提醒不重复（A 恰好 1 条）', cntA === 1, `实际 ${cntA}`)
  check('到点提醒不重复（B 恰好 1 条）', cntB === 1, `实际 ${cntB}`)
}

/* ---------- 10. 提醒判据的纯 SQL 复核（不依赖定时器，可选） ---------- */
if (!DATA_DIR || !existsSync(`${DATA_DIR}/bjtu-helper.db`)) {
  console.warn('\n⚠️  未提供可用的 DATA_DIR，跳过「提醒判据 SQL 复核」')
} else {
  const db = new DatabaseSync(`${DATA_DIR}/bjtu-helper.db`)
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM share_plans
       WHERE status = 'accepted' AND reminder_sent_at IS NULL`
    )
    .get()
  check('提醒判据复核：已确认计划都已标记提醒（无遗留）', row.n === 0, JSON.stringify(row))
  db.close()
}

console.log(`\n结果：${pass} 通过, ${fail} 失败`)
process.exitCode = fail === 0 ? 0 : 1
