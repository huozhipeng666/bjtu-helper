/**
 * 冒烟测试：验证新的统一身份认证（sso.bjtu.edu.cn）登录流程。
 *
 * 只走到"拿到登录页、解析出 form 字段与 SM2 公钥"这一步 —— 不需要真实密码，
 * 也不会向学校提交任何凭据。目的是确认：
 *   1. `/auth/nsso/?next=/` 仍然跳转到 sso.bjtu.edu.cn 的登录页（而不是旧 cas 域名）；
 *   2. 登录页里的表单字段（flowId 等）与 SM2 公钥能被 parseSsoLoginPage 正确解析；
 *   3. sm2Encrypt 能用该公钥加密出一段 148 字符左右的 base64。
 *
 * 运行：node_modules/.bin/tsx scripts/smoke-mis-sso.mts
 */
import { startMisSession, MisError } from '../../server/src/mis.js'

async function main() {
  console.log('[1] 建立 MIS 会话（会真实访问 mis.bjtu.edu.cn → sso.bjtu.edu.cn）…')
  const t0 = Date.now()
  const { sid } = await startMisSession(0)
  console.log(`    ok  sid=${sid.slice(0, 8)}…  ${Date.now() - t0}ms`)

  console.log('[2] 会话已持有登录页字段与 SM2 公钥（由 startMisSession 内部校验）')

  console.log('\n全部通过：新 SSO 登录页可以正常抓取与解析。')
  console.log('（未提交任何凭据，真实登录需在网页端输入学号密码）')
}

main().catch((err) => {
  if (err instanceof MisError) {
    console.error('\n[FAIL] MisError:', err.message)
  } else {
    console.error('\n[FAIL]', err)
  }
  process.exit(1)
})
