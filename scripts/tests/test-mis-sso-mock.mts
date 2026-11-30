/**
 * 用本地模拟的 MIS + SSO 跑通完整登录链路（离线、可重复）。
 *
 * 覆盖：
 *   1. startMisSession 能顺着 302 抓到统一身份认证登录页，并解析出表单字段 + SM2 公钥
 *   2. 登录成功后落在 MIS 主机、解析出姓名/身份/部门
 *   3. 密码确实以 SM2 密文提交（不是明文），且带上登录页里的隐藏字段
 *   4. 密码错误时抛出的提示里包含"未激活"的指引
 *   5. 失败后会话被作废（不能拿旧 sid 重试）
 *
 * 运行：npm run test:mis-sso-mock
 */
import { startMockSsoPair } from '../lib/mock-sso-server.mjs'

/* ⚠️ 必须在 import mis.ts **之前**把 origin 指到 mock 上：
   mis.ts 里 MIS_ORIGIN / CAS_ORIGIN 是模块加载期求值的常量。 */
const pair = await startMockSsoPair()
process.env.MIS_MIS_ORIGIN = pair.mis.origin
process.env.MIS_SSO_ORIGIN = pair.sso.origin

const { startMisSession, misLogin, getMisSession, destroyMisSession } = await import('../../server/src/mis.ts')

let bad = 0
function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok) bad++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + String(detail) : ''}`)
}

try {
  /* ── 1. 建立会话 ─────────────────────────────────────────────── */
  const { sid } = await startMisSession(0)
  check('startMisSession 返回 sid', typeof sid === 'string' && sid.length > 0, sid)

  const s = getMisSession(sid)
  check('会话解析出表单字段', !!s && !!s.ssoFields.flowId, s?.ssoFields?.flowId)
  check('会话取到 SM2 公钥', !!s && /^[A-Za-z0-9+/=]{80,}$/.test(s.sm2PublicKey), s?.sm2PublicKey?.slice(0, 16) + '…')

  /* ── 2. 密码正确 → 登录成功 ──────────────────────────────────── */
  const profile = await misLogin(sid, 0, '20231234', 'student-pass-123')
  check('登录成功并解析出姓名', profile.name === '张三', profile.name)
  check('解析出身份', profile.identity === '本科生', profile.identity)
  check('解析出部门', profile.department === '计算机科学与技术学院', profile.department)
  check('MIS 首页被真实访问过', pair.mis.stats.homeHits >= 1, `homeHits=${pair.mis.stats.homeHits}`)

  /* ── 3. 提交内容的形状 ───────────────────────────────────────── */
  const attempt = pair.sso.stats.loginAttempts.at(-1)
  check('提交了 username', attempt?.username === '20231234', attempt?.username)
  check(
    '密码是 SM2 密文（不是明文）',
    typeof attempt?.password === 'string' &&
      attempt.password !== 'student-pass-123' &&
      /^[A-Za-z0-9+/]{100,200}={0,2}$/.test(attempt.password),
    `len=${attempt?.password?.length}`
  )
  check('带上了登录页的 flowId', !!attempt?.flowId, attempt?.flowId)
  check('带上了 client_id', !!attempt?.client_id, attempt?.client_id)
  check('submit 字段为「登录」', attempt?.submit === '登录', attempt?.submit)

  /* ── 4. 密码错误 → 提示里必须有"未激活"的出路 ───────────────── */
  const { sid: sid2 } = await startMisSession(0)
  let errMsg = ''
  try {
    await misLogin(sid2, 0, '20231234', 'wrong-password')
  } catch (e) {
    errMsg = e instanceof Error ? e.message : String(e)
  }
  console.log(`      错误提示：${errMsg}`)
  check('密码错误时抛错', errMsg.length > 0)
  check('提示里说学号或密码不正确', /学号或密码不正确/.test(errMsg))
  /* 措辞是"还没有激活"，不是"未激活" —— 断言按意思写，别绑死某个词 */
  check('提示里给出「未激活」的出路', /(未激活|没有激活)/.test(errMsg))
  check('提示里给出激活地址', /sso\.bjtu\.edu\.cn/.test(errMsg))
  check('提示里转述了学校的原始返回', /账号或密码错误/.test(errMsg))
  check('失败后旧 sid 已作废', getMisSession(sid2) === undefined)

  /* 失效的 sid 再登录要明确报"重新登录"，而不是莫名失败 */
  let staleMsg = ''
  try {
    await misLogin(sid2, 0, '20231234', 'student-pass-123')
  } catch (e) {
    staleMsg = e instanceof Error ? e.message : String(e)
  }
  check('作废的会话再登录报「重新登录」', /重新登录/.test(staleMsg), staleMsg)

  /* ── 5. 未激活的学生（账号不在 SSO 里）也拿得到同样的出路 ────── */
  const { sid: sid3 } = await startMisSession(0)
  let unactivated = ''
  try {
    await misLogin(sid3, 0, '20999999', 'whatever-pass')
  } catch (e) {
    unactivated = e instanceof Error ? e.message : String(e)
  }
  check('未激活账号的提示含「未激活」', /(未激活|没有激活)/.test(unactivated), unactivated)

  /* ── 6. 同一会话不能重复登录 ────────────────────────────────── */
  const { sid: sid4 } = await startMisSession(0)
  await misLogin(sid4, 0, '20239999', 'second-pass-456')
  let dupMsg = ''
  try {
    await misLogin(sid4, 0, '20239999', 'second-pass-456')
  } catch (e) {
    dupMsg = e instanceof Error ? e.message : String(e)
  }
  check('已登录的会话拒绝重复登录', /已登录/.test(dupMsg), dupMsg)
  destroyMisSession(sid4, 0)
} finally {
  await pair.close()
}

if (bad > 0) {
  console.log(`\n[FAIL] ${bad} 项未通过`)
  process.exitCode = 1
} else {
  console.log('\n[PASS] 登录链路在离线环境下完全跑通')
}
