#!/usr/bin/env node
/**
 * 课程与授课教师评价（阶段 2）端到端 API 回归。
 *
 * 用法：
 *   node scripts/tests/test-evaluations.mjs <baseUrl> <sqliteDbPath>
 *
 * 覆盖：
 *   1. 游客（isGuest=true）访问读写/投票/举报一律 403；
 *   2. 手动建课无教务凭证 → GET 返回 unverified，PUT 返回 403；
 *   3. 评价时间窗：开课未满 7 天（403 before_open）、开放且未结课（scoreBand=null）、
 *      结课且在宽限期内自动带出 scoreBand、超过 editDeadline 锁定（403 expired）；
 *   4. 输入校验与风控：非法标签（400）、超 5 标签（400）、越界星级（400）、敏感词/手机号（400）；
 *   5. 公开匿名脱敏：不泄露作者 username / nickname，固定返回「匿名同学」；
 *   6. 同学期同课同师幂等 Upsert 不重复建行；
 *   7. 有用投票切换与禁止自赞（400）；
 *   8. 举报去重（409）与 3 名不同真实用户举报自动折叠（auto_hidden）；
 *   9. 后台审核恢复（restore）与下架（hide → admin_hidden + system 站内信 + 作者禁改/禁删 403）；
 *  10. 截止期内作者删除评价级联清理 evaluation_votes / evaluation_reports。
 */
import { DatabaseSync } from 'node:sqlite'

const base = process.argv[2] ?? 'http://127.0.0.1:3990/api'
const dbPath = process.argv[3]
if (!dbPath) {
  console.error('用法：node scripts/tests/test-evaluations.mjs <baseUrl> <sqliteDbPath>')
  process.exit(1)
}

let pass = 0
let fail = 0

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? '：' + detail : ''}`)
  }
}

function addDaysISO(baseISO, delta) {
  const [y, m, d] = baseISO.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + delta))
  return dt.toISOString().slice(0, 10)
}

function todayLocalISO() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

async function req(token, method, path, body) {
  const headers = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

async function createRealUser(prefix) {
  const username = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}@test.edu`
  const password = 'EvalPass#2026'
  const nickname = `${prefix}保密`.slice(0, 16)
  const cap = await req(null, 'GET', '/auth/captcha')
  const r = await req(null, 'POST', '/auth/register', {
    username,
    password,
    confirmPassword: password,
    nickname,
    captchaId: cap.data.id,
    captchaCode: 'SMOKE'
  })
  if (!r.ok) throw new Error(`注册失败：${JSON.stringify(r.data)}`)
  return { token: r.data.token, id: r.data.user.id, username, nickname }
}

console.log(`课程评价阶段 2 端到端 -> ${base}\n`)

const db = new DatabaseSync(dbPath)
const today = todayLocalISO()

// 如果当前库里还没有用户，先创建的用户会成为管理员；否则从库里查找或提权第一个测试用户为 admin
const adminUser = await createRealUser('evalAdmin')
db.prepare(`UPDATE users SET role = 'admin' WHERE id = ?`).run(adminUser.id)
const stuA = await createRealUser('evalStuA')
const stuB = await createRealUser('evalStuB')
const stuC = await createRealUser('evalStuC')
const stuD = await createRealUser('evalStuD')

// 1. 游客门禁
console.log('▶ 1. 游客门禁与手动建课拦截')
{
  const g = await req(null, 'POST', '/auth/guest', {})
  check('创建游客成功', g.ok && !!g.data.token)
  const guestToken = g.data.token

  const rGet = await req(guestToken, 'GET', '/evaluations/course?courseName=高等数学')
  check('游客查询评价被 403 拦截', rGet.status === 403, String(rGet.status))

  const rPut = await req(guestToken, 'PUT', '/evaluations', {
    courseName: '高等数学',
    courseReview: { overallScore: 5, gainScore: 5, workloadScore: 3 }
  })
  check('游客提交评价被 403 拦截', rPut.status === 403, String(rPut.status))

  // 手动建课（无 verified_enrollments / grades）
  const rAddManual = await req(stuA.token, 'POST', '/courses', {
    name: '纯手动测试课',
    teacher: '自填老师',
    dayOfWeek: 1,
    startPeriod: 1,
    endPeriod: 2,
    weekStart: 1,
    weekEnd: 16,
    weekType: 'all'
  })
  check('手动建课成功', rAddManual.ok, JSON.stringify(rAddManual.data))

  const rManualGet = await req(stuA.token, 'GET', '/evaluations/course?courseName=纯手动测试课')
  check(
    '手动课评价资格返回 unverified',
    rManualGet.ok && rManualGet.data.eligibility?.verified === false && rManualGet.data.eligibility?.window?.phase === 'unverified',
    JSON.stringify(rManualGet.data.eligibility)
  )

  const rManualPut = await req(stuA.token, 'PUT', '/evaluations', {
    courseName: '纯手动测试课',
    courseReview: { overallScore: 5, gainScore: 5, workloadScore: 3 }
  })
  check('手动课提交评价返回 403', rManualPut.status === 403, String(rManualPut.status))
}

// 2. 时间窗测试（未满 7 天 / 开放中未结课 / 已过期 / 已结课带成绩分段）
console.log('\n▶ 2. 评价时间窗与自动成绩分段')
{
  const insertEnroll = db.prepare(
    `INSERT INTO verified_enrollments
       (user_id, source, course_code, course_key, course_name, teacher_key, term_hint,
        course_start_date, course_end_date, term_end_date)
     VALUES (?, 'bksy', ?, ?, ?, ?, ?, ?, ?, ?)`
  )

  // 未满 7 天：3 天前开课
  insertEnroll.run(
    stuA.id,
    'E001001B',
    '开课未满一周课',
    '开课未满一周课',
    '王老师',
    '2026-2027-1',
    addDaysISO(today, -3),
    addDaysISO(today, 90),
    addDaysISO(today, 90)
  )
  const rTooEarly = await req(stuA.token, 'GET', '/evaluations/course?courseCode=E001001B&courseName=开课未满一周课&termKey=2026-2027-1')
  check(
    '开课第 3 天返回 before_open',
    rTooEarly.ok && rTooEarly.data.eligibility?.window?.phase === 'before_open' && rTooEarly.data.eligibility?.window?.canCreate === false,
    JSON.stringify(rTooEarly.data.eligibility?.window)
  )
  const rPutTooEarly = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'E001001B',
    courseName: '开课未满一周课',
    teacherName: '王老师',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 5, gainScore: 5, workloadScore: 3 }
  })
  check('开课未满 7 天提交返回 403', rPutTooEarly.status === 403, String(rPutTooEarly.status))

  // 已超修改期限：120 天前开课，70 天前结课
  insertEnroll.run(
    stuA.id,
    'E001002B',
    '已过期老课',
    '已过期老课',
    '李老师',
    '2025-2026-2',
    addDaysISO(today, -120),
    addDaysISO(today, -70),
    addDaysISO(today, -70)
  )
  const rPutExpired = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'E001002B',
    courseName: '已过期老课',
    teacherName: '李老师',
    termKey: '2025-2026-2',
    courseReview: { overallScore: 4, gainScore: 4, workloadScore: 3 }
  })
  check('超过结课 60 天截止期提交返回 403', rPutExpired.status === 403, String(rPutExpired.status))

  // 开放中（未结课）：10 天前开课，30 天后结课（即使预先插了一条成绩也不附带 scoreBand）
  insertEnroll.run(
    stuA.id,
    'E001003B',
    '进行中课程',
    '进行中课程',
    '陈老师',
    '2026-2027-1',
    addDaysISO(today, -10),
    addDaysISO(today, 30),
    addDaysISO(today, 30)
  )
  const rPutOngoing = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'E001003B',
    courseName: '进行中课程',
    teacherName: '陈老师',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 4, gainScore: 4, workloadScore: 3, tags: ['硬核干货'], comment: '平时实验有意思' }
  })
  check('开课满 7 天提交成功且未结课 scoreBand=null', rPutOngoing.ok && rPutOngoing.data.scoreBand === null, JSON.stringify(rPutOngoing.data))

  // 已结课且在宽限期内（5 天前结课）+ 有 93 分成绩
  insertEnroll.run(
    stuA.id,
    'M108002B',
    '大学物理(A)II',
    '大学物理（A)Ⅱ',
    '张教授',
    '2026-2027-1',
    addDaysISO(today, -50),
    addDaysISO(today, -5),
    addDaysISO(today, -5)
  )
  db.prepare(
    `INSERT INTO grades
       (user_id, grade_key, course_name, course_teacher, course_score, score_text,
        course_credits, course_year, semester, detail, course_type, course_code)
     VALUES (?, 'M108002B|2026-2027|1', 'M108002B大学物理(A)II0101', '张教授', 93, '93', 4, '2026-2027', '1', '', 'required', 'M108002B')`
  ).run(stuA.id)
}

// 3. 输入校验与敏感词拦截
console.log('\n▶ 3. 白名单校验与敏感词拦截')
{
  const rBadTag = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 5, gainScore: 5, workloadScore: 3, tags: ['自定义非法标签'], comment: '正常' }
  })
  check('非白名单标签返回 400', rBadTag.status === 400, String(rBadTag.status))

  const rTooManyTags = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    courseReview: {
      overallScore: 5,
      gainScore: 5,
      workloadScore: 3,
      tags: ['硬核干货', '实用性强', '内容前沿', '入门友好', '任务适中', '考核透明']
    }
  })
  check('超过 5 个标签返回 400', rTooManyTags.status === 400, String(rTooManyTags.status))

  const rBadScore = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 6, gainScore: 5, workloadScore: 3 }
  })
  check('越界星级返回 400', rBadScore.status === 400, String(rBadScore.status))

  const rSensitive = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 1, gainScore: 1, workloadScore: 5, comment: '联系我 13812345678 或者傻*逼' }
  })
  check('敏感词与隐私号码拦截返回 400', rSensitive.status === 400, String(rSensitive.status))
}

// 4. 双卡提交、幂等更新、匿名脱敏与跨课教师聚合
console.log('\n▶ 4. 双卡原子提交、幂等更新与匿名脱敏读取')
let courseEvalId = 0
let teacherEvalId = 0
{
  const rPut = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    termLabel: '2026 秋',
    courseReview: {
      overallScore: 5,
      gainScore: 5,
      workloadScore: 3,
      tags: ['硬核干货', '考核透明'],
      comment: '结课后认真复习稳拿高分。'
    },
    teacherReview: {
      overallScore: 5,
      clarityScore: 5,
      gradingScore: 4,
      tags: ['讲课清晰', '给分大方'],
      comment: '张教授板书清楚，答疑很有耐心。'
    }
  })
  check(
    '双卡提交成功且自动带出 90+ 分段',
    rPut.ok && rPut.data.courseEvaluationId > 0 && rPut.data.teacherEvaluationId > 0 && rPut.data.scoreBand === '90+',
    JSON.stringify(rPut.data)
  )
  courseEvalId = rPut.data.courseEvaluationId
  teacherEvalId = rPut.data.teacherEvaluationId

  // 同学期同课同师再次 PUT 幂等更新
  const rUpdate = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    courseReview: {
      overallScore: 4,
      gainScore: 5,
      workloadScore: 4,
      tags: ['硬核干货'],
      comment: '更新：实验报告稍微花时间。'
    }
  })
  check(
    '幂等更新保留同一评价 ID',
    rUpdate.ok && rUpdate.data.courseEvaluationId === courseEvalId,
    JSON.stringify(rUpdate.data)
  )

  // stuB 视角读取（全角/罗马数字差异也应命中同一课程）
  const rGetB = await req(stuB.token, 'GET', '/evaluations/course?courseCode=M108002B&courseName=大学物理(A)II')
  const rawJsonB = JSON.stringify(rGetB.data)
  check(
    'stuB 读到 1 条脱敏课程评价且不含作者隐私信息',
    rGetB.ok &&
      rGetB.data.total === 1 &&
      rGetB.data.items[0]?.authorLabel === '匿名同学' &&
      rGetB.data.items[0]?.scoreBand === '90+' &&
      rGetB.data.items[0]?.isMine === false &&
      !rawJsonB.includes(stuA.username) &&
      !rawJsonB.includes(stuA.nickname),
    rawJsonB
  )

  const rTeacherB = await req(stuB.token, 'GET', '/evaluations/teacher?teacherKey=张教授')
  check(
    '教师跨课程聚合接口正常返回',
    rTeacherB.ok && rTeacherB.data.summary?.count === 1 && rTeacherB.data.items[0]?.courseCode === 'M108002B',
    JSON.stringify(rTeacherB.data)
  )
}

// 5. 有用点赞与举报自动折叠 + 后台审核站内信
console.log('\n▶ 5. 点赞去重、3 人举报自动折叠与后台审核')
{
  const rSelfVote = await req(stuA.token, 'POST', `/evaluations/course/${courseEvalId}/vote`, {})
  check('禁止给自己点赞（400）', rSelfVote.status === 400, String(rSelfVote.status))

  const rVote1 = await req(stuB.token, 'POST', `/evaluations/course/${courseEvalId}/vote`, {})
  check('stuB 点赞成功 helpfulCount=1', rVote1.ok && rVote1.data.voted === true && rVote1.data.helpfulCount === 1, JSON.stringify(rVote1.data))

  const rVote2 = await req(stuB.token, 'POST', `/evaluations/course/${courseEvalId}/vote`, {})
  check('stuB 再次点击取消点赞 helpfulCount=0', rVote2.ok && rVote2.data.voted === false && rVote2.data.helpfulCount === 0, JSON.stringify(rVote2.data))

  const rSelfReport = await req(stuA.token, 'POST', `/evaluations/course/${courseEvalId}/report`, { reason: 'other' })
  check('禁止举报自己（400）', rSelfReport.status === 400, String(rSelfReport.status))

  const rRep1 = await req(stuB.token, 'POST', `/evaluations/course/${courseEvalId}/report`, { reason: 'inaccurate', detail: '第1次举报' })
  check('第 1 人举报后仍保持 visible', rRep1.ok && rRep1.data.reportCount === 1 && rRep1.data.status === 'visible', JSON.stringify(rRep1.data))

  const rRepDup = await req(stuB.token, 'POST', `/evaluations/course/${courseEvalId}/report`, { reason: 'spam' })
  check('同一用户重复举报被 409 拦截', rRepDup.status === 409, String(rRepDup.status))

  const rRep2 = await req(stuC.token, 'POST', `/evaluations/course/${courseEvalId}/report`, { reason: 'abuse' })
  check('第 2 人举报后仍为 visible', rRep2.ok && rRep2.data.reportCount === 2 && rRep2.data.status === 'visible', JSON.stringify(rRep2.data))

  const rRep3 = await req(stuD.token, 'POST', `/evaluations/course/${courseEvalId}/report`, { reason: 'spam' })
  check('第 3 人举报后自动折叠为 auto_hidden', rRep3.ok && rRep3.data.reportCount === 3 && rRep3.data.status === 'auto_hidden', JSON.stringify(rRep3.data))

  const rAfterHide = await req(stuB.token, 'GET', '/evaluations/course?courseCode=M108002B&courseName=大学物理(A)II')
  check('自动折叠条目不再出现在公开列表', rAfterHide.ok && rAfterHide.data.total === 0, JSON.stringify(rAfterHide.data))

  const rNonAdminQueue = await req(stuB.token, 'GET', '/admin/evaluations/reports')
  check('非管理员访问审核队列返回 403', rNonAdminQueue.status === 403, String(rNonAdminQueue.status))

  const rAdminQueue = await req(adminUser.token, 'GET', '/admin/evaluations/reports?status=open')
  check(
    '管理员可查看待审核举报工单',
    rAdminQueue.ok && rAdminQueue.data.items.some((x) => x.targetType === 'course' && x.targetId === courseEvalId),
    JSON.stringify(rAdminQueue.data)
  )

  const rRestore = await req(adminUser.token, 'POST', `/admin/evaluations/course/${courseEvalId}/moderate`, {
    action: 'restore',
    note: '核实为正常评价'
  })
  check('管理员恢复后重新变为 visible', rRestore.ok && rRestore.data.status === 'visible', JSON.stringify(rRestore.data))

  const rHide = await req(adminUser.token, 'POST', `/admin/evaluations/course/${courseEvalId}/moderate`, {
    action: 'hide',
    note: '核实包含引战内容'
  })
  check('管理员下架后变为 admin_hidden', rHide.ok && rHide.data.status === 'admin_hidden', JSON.stringify(rHide.data))

  const rMsgs = await req(stuA.token, 'GET', '/messages')
  const hasHideMsg = Array.isArray(rMsgs.data) && rMsgs.data.some((m) => m.type === 'system' && String(m.title).includes('下架'))
  check('作者收到管理员下架系统站内信', rMsgs.ok && hasHideMsg, JSON.stringify(rMsgs.data))

  const rEditHidden = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'M108002B',
    courseName: '大学物理（A)Ⅱ',
    teacherName: '张教授',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 5, gainScore: 5, workloadScore: 3 }
  })
  check('已被管理员下架的评价禁止作者修改（403）', rEditHidden.status === 403, String(rEditHidden.status))

  const rDelHidden = await req(stuA.token, 'DELETE', `/evaluations/course/${courseEvalId}`)
  check('已被管理员下架的评价禁止作者删除（403）', rDelHidden.status === 403, String(rDelHidden.status))
}

// 6. 删除评价与级联清理
console.log('\n▶ 6. 截止期内删除与多态子表级联清理')
{
  const rVoteT = await req(stuB.token, 'POST', `/evaluations/teacher/${teacherEvalId}/vote`, {})
  const rRepT = await req(stuB.token, 'POST', `/evaluations/teacher/${teacherEvalId}/report`, { reason: 'other' })
  check('删除前教师评价存在 1 票点赞和 1 条举报', rVoteT.ok && rRepT.ok)

  const rDelT = await req(stuA.token, 'DELETE', `/evaluations/teacher/${teacherEvalId}`)
  check('作者在截止期内删除教师评价成功', rDelT.ok, JSON.stringify(rDelT.data))

  const voteRem = db.prepare(`SELECT COUNT(*) AS c FROM evaluation_votes WHERE target_type = 'teacher' AND target_id = ?`).get(teacherEvalId)
  const repRem = db.prepare(`SELECT COUNT(*) AS c FROM evaluation_reports WHERE target_type = 'teacher' AND target_id = ?`).get(teacherEvalId)
  check('关联投票与举报已同事务级联删除', voteRem.c === 0 && repRem.c === 0, `votes=${voteRem.c}, reports=${repRem.c}`)
}

// 7. 审核驳回后的计数复位与不可见评价举报拦截
console.log('\n▶ 7. 审核驳回计数复位与不可见评价举报拦截')
let fixedEvalId = 0
{
  const insertEnroll = db.prepare(
    `INSERT INTO verified_enrollments
       (user_id, source, course_code, course_key, course_name, teacher_key, term_hint,
        course_start_date, course_end_date, term_end_date)
     VALUES (?, 'bksy', ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  insertEnroll.run(
    stuA.id, 'E002001B', '审核复位测试课', '审核复位测试课', '赵老师', '2026-2027-1',
    addDaysISO(today, -10), addDaysISO(today, 30), addDaysISO(today, 30)
  )

  const rPut = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'E002001B',
    courseName: '审核复位测试课',
    teacherName: '赵老师',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 4, gainScore: 4, workloadScore: 3, comment: '审核状态机回归用' },
    teacherReview: { overallScore: 4, clarityScore: 4, gradingScore: 4, comment: '教师分页回归用' }
  })
  check('审核回归评价（含教师卡）提交成功', rPut.ok && rPut.data.courseEvaluationId > 0, JSON.stringify(rPut.data))
  fixedEvalId = rPut.data.courseEvaluationId

  const stuE = await createRealUser('evalStuE')
  const reporters = [['stuB', stuB.token], ['stuC', stuC.token], ['stuD', stuD.token]]
  for (let i = 0; i < reporters.length; i++) {
    const [who, token] = reporters[i]
    const expected = i === reporters.length - 1 ? 'auto_hidden' : 'visible'
    const r = await req(token, 'POST', `/evaluations/course/${fixedEvalId}/report`, { reason: 'spam' })
    check(`${who} 举报后状态为 ${expected}`, r.ok && r.data.status === expected, JSON.stringify(r.data))
  }

  const rHiddenReport = await req(stuE.token, 'POST', `/evaluations/course/${fixedEvalId}/report`, { reason: 'abuse' })
  check('已折叠评价拒绝继续举报（400）', rHiddenReport.status === 400, String(rHiddenReport.status))

  const rDismiss = await req(adminUser.token, 'POST', `/admin/evaluations/course/${fixedEvalId}/moderate`, {
    action: 'dismiss', note: '举报不成立'
  })
  check('管理员驳回后评价恢复 visible', rDismiss.ok && rDismiss.data.status === 'visible', JSON.stringify(rDismiss.data))

  const row = db.prepare('SELECT report_count, status FROM course_evaluations WHERE id = ?').get(fixedEvalId)
  check('驳回后 report_count 复位为 0', row.report_count === 0 && row.status === 'visible', JSON.stringify(row))

  const rAgain = await req(stuE.token, 'POST', `/evaluations/course/${fixedEvalId}/report`, { reason: 'other' })
  check('驳回后新举报只计 1 次，不再立即折叠', rAgain.ok && rAgain.data.reportCount === 1 && rAgain.data.status === 'visible', JSON.stringify(rAgain.data))
}

// 8. 教师资格空集合绕过拦截
console.log('\n▶ 8. 凭证无教师时禁止给任意教师打分')
{
  const insertEnroll = db.prepare(
    `INSERT INTO verified_enrollments
       (user_id, source, course_code, course_key, course_name, teacher_key, term_hint,
        course_start_date, course_end_date, term_end_date)
     VALUES (?, 'bksy', ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  insertEnroll.run(
    stuA.id, 'E002002B', '无教师凭证课', '无教师凭证课', '', '2026-2027-1',
    addDaysISO(today, -10), addDaysISO(today, 30), addDaysISO(today, 30)
  )

  const rGet = await req(stuA.token, 'GET', '/evaluations/course?courseCode=E002002B&courseName=无教师凭证课&termKey=2026-2027-1')
  check(
    '无教师凭证课程解析出的可评价教师集合为空',
    rGet.ok && rGet.data.eligibility?.verified === true &&
      Array.isArray(rGet.data.eligibility.canReviewTeachers) && rGet.data.eligibility.canReviewTeachers.length === 0,
    JSON.stringify(rGet.data.eligibility)
  )

  const rPut = await req(stuA.token, 'PUT', '/evaluations', {
    courseCode: 'E002002B',
    courseName: '无教师凭证课',
    teacherName: '野生老师',
    termKey: '2026-2027-1',
    teacherReview: { overallScore: 5, clarityScore: 5, gradingScore: 5 }
  })
  check('凭证无教师时给任意老师打分被 403 拦截', rPut.status === 403, String(rPut.status))
}

// 9. 教师评价独立分页（teacherTotal + offset）
console.log('\n▶ 9. 教师评价分页字段与 offset')
{
  const q = 'courseCode=E002001B&courseName=审核复位测试课&termKey=2026-2027-1&limit=1&offset='
  const r0 = await req(stuB.token, 'GET', `/evaluations/course?${q}0`)
  const r1 = await req(stuB.token, 'GET', `/evaluations/course?${q}1`)
  check('返回 teacherTotal 且与该课教师评价条数一致', r0.ok && r0.data.teacherTotal === 1, JSON.stringify(r0.data?.teacherTotal))
  check('offset=0 返回 1 条教师评价', r0.ok && r0.data.teacherItems.length === 1, JSON.stringify(r0.data?.teacherItems?.length))
  check('offset=1 返回 0 条（旧实现会错误重复第一页）', r1.ok && r1.data.teacherItems.length === 0, JSON.stringify(r1.data?.teacherItems?.length))
}

// 10. 删除用户时清理多态关联行（vote/report 无外键级联）
console.log('\n▶ 10. 删除用户时清理孤儿投票/举报')
{
  const stuF = await createRealUser('evalStuF')
  const insertEnroll = db.prepare(
    `INSERT INTO verified_enrollments
       (user_id, source, course_code, course_key, course_name, teacher_key, term_hint,
        course_start_date, course_end_date, term_end_date)
     VALUES (?, 'bksy', ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  insertEnroll.run(
    stuF.id, 'E001003B', '进行中课程', '进行中课程', '陈老师', '2026-2027-1',
    addDaysISO(today, -10), addDaysISO(today, 30), addDaysISO(today, 30)
  )

  const rPut = await req(stuF.token, 'PUT', '/evaluations', {
    courseCode: 'E001003B',
    courseName: '进行中课程',
    teacherName: '陈老师',
    termKey: '2026-2027-1',
    courseReview: { overallScore: 3, gainScore: 3, workloadScore: 3, comment: '待删用户评价' }
  })
  check('待删用户提交评价成功', rPut.ok, JSON.stringify(rPut.data))
  const orphanEvalId = rPut.data.courseEvaluationId

  const rVote = await req(stuB.token, 'POST', `/evaluations/course/${orphanEvalId}/vote`, {})
  const rRep = await req(stuC.token, 'POST', `/evaluations/course/${orphanEvalId}/report`, { reason: 'other' })
  check('其他用户对该评价点赞/举报成功', rVote.ok && rRep.ok, JSON.stringify({ vote: rVote.status, report: rRep.status }))

  const rDel = await req(adminUser.token, 'DELETE', `/admin/users/${stuF.id}`)
  check('管理员删除用户成功', rDel.ok, JSON.stringify(rDel.data))

  const afterV = db.prepare('SELECT COUNT(*) AS c FROM evaluation_votes WHERE target_type = ? AND target_id = ?').get('course', orphanEvalId)
  const afterR = db.prepare('SELECT COUNT(*) AS c FROM evaluation_reports WHERE target_type = ? AND target_id = ?').get('course', orphanEvalId)
  check('用户删除后关联投票/举报一并清理，无孤儿行', afterV.c === 0 && afterR.c === 0, `votes=${afterV.c}, reports=${afterR.c}`)
}

db.close()
console.log(`\n──────── 课程评价回归（审核状态机/资格/分页/孤儿清理）：${pass} 通过 / ${fail} 失败 ────────`)
process.exit(fail === 0 ? 0 : 1)
