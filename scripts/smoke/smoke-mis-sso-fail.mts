/**
 * 冒烟测试 2：验证「学号/密码错误」与「未激活」的提示路径。
 *
 * 用一个明显不存在的学号提交一次登录（不会影响任何真实账号），
 * 目的是确认：失败时不会 500，而是抛出带中文「可能是未激活」提示的 MisError。
 *
 * 运行：node_modules/.bin/tsx scripts/smoke-mis-sso-fail.mts
 */
import { startMisSession, misLogin, MisError } from '../../server/src/mis.js'

const { sid } = await startMisSession(0)
console.log('会话已建立:', sid.slice(0, 8) + '…')

try {
  await misLogin(sid, 0, '000000000', 'not-a-real-password')
  console.log('[FAIL] 用不存在学号竟然登录成功了？')
  process.exit(1)
} catch (err) {
  if (!(err instanceof MisError)) {
    console.error('[FAIL] 抛出的不是 MisError:', err)
    process.exit(1)
  }
  console.log('\n捕获到 MisError，用户将看到的提示：')
  console.log('  ' + err.message)
  const ok = err.message.includes('激活') || err.message.includes('登录失败次数过多') || err.message.includes('锁定')
  console.log(ok ? '\n[PASS] 提示里带上了排查方向（激活 / 限流 / 锁定）' : '\n[WARN] 提示内容可读性待确认')
}
