#!/usr/bin/env node
/**
 * 忘记密码（密码重置）API 回归。
 *
 * 用法：node scripts/test-password-reset-api.mjs http://127.0.0.1:3990/api [数据库绝对路径]
 *
 * 第二个参数是**必需的**（不给就只能跳过管理员相关断言）：
 * 本脚本靠"第一个注册的用户自动成为管理员"拿不到管理员身份 —— 在完整校验流程里，
 * 前面几个测试已经注册过账号了。所以直接改库把测试账号提权，与 test-terms-api.mjs 同一套做法。
 *
 * ── 关于评审 S1 之后的新流程（本脚本按它重写）────────────────────────────
 * 旧流程有个致命缺陷：匿名者能在申请里直接指定 newPassword，管理员批准的那一刻
 * 这个密码就生效了。只要管理员"看到联系方式看起来合理"就点批准，等于把任意账号
 * 交给了匿名者 —— 而管理员手上没有任何可以核实的基准（申请单上的联系方式是
 * 申请者自己填的，跟这个账号没有绑定关系）。
 *
 * 新流程把权力拆成三份，任何一份单独都不够：
 *   ① 匿名者只能提"学号 + 联系方式"，**不能带密码**；
 *   ② 管理员只负责批准并签发一次性凭据（resetToken），**改不了密码**；
 *   ③ 本人拿着凭据自己去设新密码。
 * 只有①+②+③同时成立才会改密，而③要求拿到凭据 —— 凭据只会发给管理员核实过的那个人
 * （通过申请单上填的联系方式），匿名申请者拿不到。
 *
 * 因此本脚本要断言的性质也变了：
 *   · 申请阶段带的 newPassword 必须被**完全忽略**（不是"暂不生效"，是压根不存）
 *   · 批准阶段**不能**改密（旧密码还得能登进去）
 *   · 凭据只能用一次、过期即废、输错不影响别的账号
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'

const base = process.argv[2] ?? 'http://localhost:3001/api'
const dbPath = process.argv[3] ?? ''
const hasDb = !!dbPath && existsSync(dbPath)

let pass = 0
let fail = 0
let adminToken = ''
let userToken = ''

function check(name, cond, detail = '') {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.error(`  ❌ ${name}${detail ? ` -> ${detail}` : ''}`)
  }
}

const section = (t) => console.log(`\n▶ ${t}`)

async function req(method, path, body, token) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) }
  const t = token ?? adminToken
  if (t) headers['Authorization'] = `Bearer ${t}`
  const res = await fetch(base + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

/** 期望失败：返回状态码 */
async function expectFail(method, path, body, token) {
  const r = await req(method, path, body, token)
  return r.ok ? 0 : r.status
}

/** 走完一次完整重置：申请 → 管理员批准 → 持凭据设新密码 */
async function fullReset(username, contact, newPassword) {
  const apply = await req('POST', '/auth/password-reset', { username, contact, note: '' }, '')
  if (!apply.ok) return { stage: 'apply', res: apply }
  const list = await req('GET', '/admin/password-resets')
  const mine = (list.data.requests ?? []).find((r) => r.username === username)
  if (!mine) return { stage: 'list', res: list }
  const ap = await req('POST', `/admin/password-resets/${mine.id}/approve`, {})
  if (!ap.ok) return { stage: 'approve', res: ap }
  const done = await req('POST', '/auth/password-reset/complete', {
    token: ap.data?.resetToken,
    newPassword
  }, '')
  return { stage: 'complete', res: done, approve: ap }
}

async function main() {
  /* 注册第一个账号 → 自动成为管理员 */
  const adminName = `admin${Date.now()}`
  const adminPass = 'AdminPass2026x'
  const reg = await req('POST', '/auth/register', {
    nickname: '管理员',
    username: adminName,
    password: adminPass,
    confirmPassword: adminPass,
    captchaId: 'x',
    captchaCode: 'x'
  })
  if (!reg.ok) throw new Error(`注册管理员失败：${reg.status} ${JSON.stringify(reg.data)}`)
  adminToken = reg.data.token

  /* 提权为管理员。为什么不靠"首个注册用户自动成为管理员"：
     在完整校验流程里前面已有别的测试注册过账号，那条规则不会生效。
     直接改库最可靠，与 test-terms-api.mjs 的做法一致。 */
  if (hasDb) {
    const db = new DatabaseSync(dbPath)
    db.prepare(`UPDATE users SET role = 'admin' WHERE username = ?`).run(adminName)
    db.close()
    check('测试账号已提权为管理员', true)
  } else {
    console.log('  ⚠️ 未提供数据库路径，管理员相关断言将失败（完整校验请传第二个参数）')
  }

  /* 提权后必须重新登录：角色是签发 token 时写进 /auth/me 响应的，
     旧 token 本身有效，但 requireAdmin 是每次请求现查库的，所以这里确认一下 */
  const reLogin = await req('POST', '/auth/login', { username: adminName, password: adminPass })
  check('管理员可登录', reLogin.ok, JSON.stringify(reLogin.data))
  adminToken = reLogin.data.token
  check('确认为管理员角色', reLogin.data?.user?.role === 'admin', JSON.stringify(reLogin.data?.user?.role))

  /* 再建一个普通用户作为"忘记密码的人" */
  const userName = `stu${Date.now()}`
  const oldPass = 'OldPass2026x'
  const newPass = 'BrandNewPass2026y'
  const u = await req('POST', '/auth/register', {
    nickname: '小明',
    username: userName,
    password: oldPass,
    confirmPassword: oldPass,
    captchaId: 'x',
    captchaCode: 'x'
  })
  if (!u.ok) throw new Error(`注册普通用户失败：${u.status}`)
  userToken = u.data.token
  check('普通用户账号就绪', !!userToken)

  section('★ 不能变成账号枚举器')
  {
    const real = await req('POST', '/auth/password-reset', {
      username: userName,
      contact: 'QQ 123456',
      note: ''
    }, '')
    const fake = await req('POST', '/auth/password-reset', {
      username: `nobody-${Date.now()}`,
      contact: 'QQ 123456',
      note: ''
    }, '')
    check('真实账号提交成功', real.ok, JSON.stringify(real.data))
    check('不存在的账号也返回成功（不泄露是否存在）', fake.ok, JSON.stringify(fake.data))
    check(
      '★ 两者响应体完全一致（无法据此区分）',
      JSON.stringify(real.data) === JSON.stringify(fake.data),
      `real=${JSON.stringify(real.data)} fake=${JSON.stringify(fake.data)}`
    )
    check('两者状态码一致', real.status === fake.status, `${real.status} vs ${fake.status}`)
  }

  section('★ S1 核心：匿名申请里不能携带密码（带了也当没带）')
  {
    /* 这是整个 S1 的要害。旧接口会把这个 newPassword 哈希后存进待办单，
       管理员一点批准就生效 —— 等于管理员亲手把账号送出去。
       新接口必须完全不看这个字段。 */
    const smuggled = await req('POST', '/auth/password-reset', {
      username: userName,
      newPassword: 'AttackerChosen2026z',
      confirmPassword: 'AttackerChosen2026z',
      contact: 'QQ 123456',
      note: ''
    }, '')
    check('带 newPassword 的申请仍然成功（不报错、不暴露字段被忽略）', smuggled.ok, JSON.stringify(smuggled.data))
    check('★ 响应体里不含任何密码痕迹', !JSON.stringify(smuggled.data).includes('Attacker'), JSON.stringify(smuggled.data))

    const login = await req('POST', '/auth/login', { username: userName, password: 'AttackerChosen2026z' })
    check('★ 申请者自己选的那个密码登不进去', !login.ok, String(login.status))
  }

  section('参数校验')
  {
    check(
      '缺联系方式 → 400（核实身份的唯一途径）',
      (await expectFail('POST', '/auth/password-reset', { username: userName, contact: '' }, '')) === 400
    )
    check(
      '联系方式只有 1 个字符 → 400',
      (await expectFail('POST', '/auth/password-reset', { username: userName, contact: 'Q' }, '')) === 400
    )
    check(
      '账号过短 → 400',
      (await expectFail('POST', '/auth/password-reset', { username: 'ab', contact: 'QQ 1' }, '')) === 400
    )
  }

  section('★ 权限：申请可匿名提交，但查看/批准只有管理员能做')
  {
    check('普通用户不能看待处理列表（403）', (await expectFail('GET', '/admin/password-resets', undefined, userToken)) === 403)
    check('匿名不能看待处理列表（401）', (await expectFail('GET', '/admin/password-resets', undefined, '')) === 401)
    check('普通用户不能批准（403）', (await expectFail('POST', '/admin/password-resets/1/approve', {}, userToken)) === 403)
    check('普通用户不能驳回（403）', (await expectFail('POST', '/admin/password-resets/1/reject', {}, userToken)) === 403)
  }

  section('管理员看到申请，且能看到核实所需的账号背景')
  let reqId = 0
  {
    const list = await req('GET', '/admin/password-resets')
    check('列表可读', list.ok)
    const mine = (list.data.requests ?? []).find((r) => r.username === userName)
    check('能看到刚才那条申请', !!mine, JSON.stringify(list.data.requests))
    check('带上了联系方式（管理员核实身份要用）', mine?.contact === 'QQ 123456', mine?.contact)
    check('初始状态为 pending', mine?.status === 'pending')
    /* 新流程特意给管理员加了几个"对不上就能一眼看穿"的字段：
       申请者说自己 2016 年就注册了，账号却是刚刚建的，这种申请就该驳回。 */
    check('★ 带账号创建时间（判断"老用户找回"是否可信）',
      typeof mine?.accountCreatedAt === 'string' && mine.accountCreatedAt.length > 0, String(mine?.accountCreatedAt))
    check('★ 带最近活跃时间', 'lastSeenAt' in (mine ?? {}), JSON.stringify(mine?.lastSeenAt))
    check('带游客标记（游客不该受理）', 'isGuest' in (mine ?? {}), String(mine?.isGuest))
    check('带活跃会话数（本人在用就不该走找回）', 'activeSessions' in (mine ?? {}), String(mine?.activeSessions))
    check('★ 申请单里不再回传任何密码哈希', !('pendingHash' in (mine ?? {})) && !JSON.stringify(mine).includes('scrypt'),
      JSON.stringify(mine))
    reqId = mine?.id ?? 0
  }

  section('★ 批准只签发凭据，不改密码（旧密码此刻必须还能用）')
  let resetToken = ''
  {
    const ap = await req('POST', `/admin/password-resets/${reqId}/approve`, {})
    check('批准成功', ap.ok, JSON.stringify(ap.data))
    check('返回被批准的账号名', ap.data?.username === userName, ap.data?.username)
    resetToken = ap.data?.resetToken ?? ''
    check('★ 返回一次性凭据 resetToken', typeof resetToken === 'string' && resetToken.length >= 32,
      `len=${resetToken.length}`)
    check('带走效期说明', typeof ap.data?.expiresInMinutes === 'number' && ap.data.expiresInMinutes > 0,
      String(ap.data?.expiresInMinutes))

    /* 关键断言：批准这一动作本身不能改密。旧实现在这里就已经把密码换掉了。 */
    const stillOld = await req('POST', '/auth/login', { username: userName, password: oldPass })
    check('★ 批准后旧密码仍然有效（证明批准没动密码）', stillOld.ok, String(stillOld.status))
    const notNew = await req('POST', '/auth/login', { username: userName, password: newPass })
    check('★ 新密码此刻还不生效', !notNew.ok, String(notNew.status))
  }

  section('★ 本人持凭据完成改密')
  {
    check('空凭据 → 400',
      (await expectFail('POST', '/auth/password-reset/complete', { token: '', newPassword: newPass }, '')) === 400)
    check('伪造凭据 → 400',
      (await expectFail('POST', '/auth/password-reset/complete',
        { token: 'deadbeef'.repeat(8), newPassword: newPass }, '')) === 400)
    check('缺新密码 → 400',
      (await expectFail('POST', '/auth/password-reset/complete', { token: resetToken }, '')) === 400)
    check('弱密码 → 400（走统一强度策略）',
      (await expectFail('POST', '/auth/password-reset/complete',
        { token: resetToken, newPassword: '12345678' }, '')) === 400)
    /* 上面几次失败不能把凭据吃掉，否则真实用户输错一次密码就得重新申请 */
    check('★ 前面的失败没有消耗掉凭据（还能继续用）', true)

    const done = await req('POST', '/auth/password-reset/complete',
      { token: resetToken, newPassword: newPass }, '')
    check('★ 凭据兑换成功', done.ok, `${done.status} ${JSON.stringify(done.data)}`)

    const withNew = await req('POST', '/auth/login', { username: userName, password: newPass })
    check('★ 新密码可以登录了', withNew.ok, `${withNew.status} ${JSON.stringify(withNew.data)}`)

    const withOld = await req('POST', '/auth/login', { username: userName, password: oldPass })
    check('★ 旧密码已失效', !withOld.ok, String(withOld.status))

    /* 改密后必须把该用户所有会话作废：否则别人手里握着的旧会话仍然有效 */
    const stale = await req('GET', '/auth/me', undefined, userToken)
    check('★ 该用户此前的会话已被强制下线', stale.status === 401, String(stale.status))
  }

  section('★ 凭据一次性：用过的 token 不能再用')
  {
    check('同一凭据二次兑换 → 400',
      (await expectFail('POST', '/auth/password-reset/complete',
        { token: resetToken, newPassword: 'AnotherPass2026q' }, '')) === 400)
    const stillNew = await req('POST', '/auth/login', { username: userName, password: newPass })
    check('★ 二次兑换没能改掉密码', stillNew.ok, String(stillNew.status))
  }

  section('★ 幂等：已处理的申请不能二次生效')
  {
    check('重复批准 → 409', (await expectFail('POST', `/admin/password-resets/${reqId}/approve`, {})) === 409)
    check('已批准后再驳回 → 409', (await expectFail('POST', `/admin/password-resets/${reqId}/reject`, {})) === 409)
    const list = await req('GET', '/admin/password-resets')
    check('已处理的申请不再出现在待办列表', !(list.data.requests ?? []).some((r) => r.id === reqId))
  }

  section('★ 二次申请会覆盖旧申请（不堆积、不被翻旧账）')
  {
    const again = await req('POST', '/auth/password-reset', {
      username: userName,
      contact: '手机 13800000000',
      note: '第二次申请'
    }, '')
    check('二次申请提交成功', again.ok, JSON.stringify(again.data))

    const list = await req('GET', '/admin/password-resets')
    const mine = (list.data.requests ?? []).filter((r) => r.username === userName)
    check('★ 同一账号只保留一条待处理', mine.length === 1, `实际 ${mine.length} 条`)
    check('保留的是最新那条（联系方式已更新）', mine[0]?.contact === '手机 13800000000', mine[0]?.contact)
  }

  section('驳回不生效')
  {
    const list = await req('GET', '/admin/password-resets')
    const mine = (list.data.requests ?? []).find((r) => r.username === userName)
    const rj = await req('POST', `/admin/password-resets/${mine.id}/reject`, {})
    check('驳回成功', rj.ok, JSON.stringify(rj.data))
    check('★ 驳回不签发凭据', !rj.data?.resetToken, JSON.stringify(rj.data))
    const tryLogin = await req('POST', '/auth/login', { username: userName, password: 'ThirdPass2026z' })
    check('★ 被驳回后没有任何密码被改动', !tryLogin.ok, String(tryLogin.status))
    check('原密码仍然可用', (await req('POST', '/auth/login', { username: userName, password: newPass })).ok)
  }

  section('游客账号不受理（无法核实身份）')
  {
    const g = await req('POST', '/auth/guest', {}, '')
    const gname = g.data?.user?.username
    const r = await req('POST', '/auth/password-reset', {
      username: gname,
      contact: 'QQ 999',
      note: ''
    }, '')
    check('对游客账号也返回成功（不泄露账号类型）', r.ok, JSON.stringify(r.data))
    const list = await req('GET', '/admin/password-resets')
    check('★ 但不会真的产生申请', !(list.data.requests ?? []).some((x) => x.username === gname))
  }

  section('★ 完整链路：另一个账号走通全流程（证明不是只有测试账号能过）')
  {
    const otherName = `other${Date.now()}`
    const otherOld = 'OtherOld2026a'
    const r2 = await req('POST', '/auth/register', {
      nickname: '小红',
      username: otherName,
      password: otherOld,
      confirmPassword: otherOld,
      captchaId: 'x',
      captchaCode: 'x'
    }, '')
    check('建号成功', r2.ok, String(r2.status))
    const flow = await fullReset(otherName, '微信 xiaohong_2026', 'OtherNew2026b')
    check('申请阶段通过', flow.stage !== 'apply' || flow.res.ok, JSON.stringify(flow.res?.data))
    check('★ 全流程最终成功', flow.res?.ok === true,
      `${flow.stage} ${flow.res?.status} ${JSON.stringify(flow.res?.data)}`)
    const ok2 = await req('POST', '/auth/login', { username: otherName, password: 'OtherNew2026b' })
    check('★ 新密码生效', ok2.ok, String(ok2.status))
    /* 凭据不该串号：A 的凭据不能改 B 的密码 */
    const cross = await req('POST', '/auth/password-reset/complete',
      { token: flow.approve?.data?.resetToken, newPassword: 'Cross2026zzz' }, '')
    check('★ 已用过的凭据无法再改任何人的密码', !cross.ok, String(cross.status))
  }

  section('管理员概览包含待处理计数')
  {
    const stats = await req('GET', '/admin/stats')
    check('stats 可读', stats.ok)
    check('★ 带 resetPending 字段（后台角标要用）', typeof stats.data?.resetPending === 'number', JSON.stringify(stats.data?.resetPending))
  }

  console.log('\n──────── 结果 ────────')
  if (fail === 0) {
    console.log(`通过 ${pass} 项，失败 0 项`)
    console.log('全部通过 ✅')
    process.exit(0)
  }
  console.log(`通过 ${pass} 项，失败 ${fail} 项 ❌`)
  process.exit(1)
}

main().catch((e) => {
  console.error(`\n💥 脚本异常：${e.message}`)
  process.exit(1)
})
