/**
 * 学校主机节流闸门 + 物理在线人机验证的纯函数回归（2026-11-24）。
 *
 * 两件事都是"改错了不报错、只在线下偶发"的类型：
 *
 *  ① `hostGate`：aa 的限流窗口是「约 3 秒 8 个请求」，超了立刻 503。
 *     策略写错（比如串行写成并发、漏了 503 退避）不会让任何接口报错，
 *     只会让用户在教务相关页面偶发地看到"教务系统暂时不可用"——线上实测
 *     连打 12 次，第 7 次开始连续 503（len=592、几毫秒就回），这条必须钉住。
 *
 *  ② `phyvlabCaptcha`：验证页 HTML 里要拼 captchaId，如果没断言就变成注入点；
 *     挑战的"单次使用 / 绑定用户 / 过期作废"任何一条失效都看不到现象，
 *     但会让 token 可重放。
 */
import { HostGate, policyForHost, gateFor, resetHostGatesForTest, AA_HOST } from '../../server/src/hostGate.js'
import {
  captchaPageHtml, captchaPageCsp, createCaptchaChallenge, peekCaptchaId,
  pendingCaptchaCount, resetCaptchaChallengesForTest, takeCaptchaChallenge,
  phyVlabLoginRequiresCaptcha, parsePhyVlabCaptchaId
} from '../../server/src/phyvlabCaptcha.js'
/* 刻意不 import mis.js 的 CookieJar：那条链会一路拉到 db.ts，一 import 就打开
   数据库文件（本机旧库会直接抛 NOT NULL 约束错误）。挑战对象只需要一个能
   clear() 的 jar，这里用最小替身，测试因此完全无副作用。 */
interface FakeJar { cleared: number; clear(): void }
function makeJar(): FakeJar {
  return {
    cleared: 0,
    clear() {
      this.cleared++
    }
  }
}

let pass = 0
let fail = 0
function ok(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}`)
  } else {
    fail++
    console.log(`  ❌ ${name}${detail ? ` —— ${detail}` : ''}`)
  }
}
function eq(name: string, actual: unknown, expected: unknown): void {
  ok(name, JSON.stringify(actual) === JSON.stringify(expected), `实际 ${JSON.stringify(actual)}`)
}

/* ==================== 一、主机节流 ==================== */
console.log('\n【主机节流】策略')

const aa = policyForHost(AA_HOST)
eq('aa 串行（maxConcurrent=1）', aa.maxConcurrent, 1)
eq('aa 起始间隔 400ms', aa.minStartIntervalMs, 400)
eq('aa 的 503 退避 1s/2s/4s', aa.throttleRetryDelaysMs, [1000, 2000, 4000])

eq('大小写不敏感（AA.BJTU.EDU.CN 同策略）', policyForHost('AA.BJTU.EDU.CN').maxConcurrent, 1)
eq('sso 串行', policyForHost('sso.bjtu.edu.cn').maxConcurrent, 1)
eq('cas 串行', policyForHost('cas.bjtu.edu.cn').maxConcurrent, 1)
eq('mis 不限流（maxConcurrent=0）', policyForHost('mis.bjtu.edu.cn').maxConcurrent, 0)
eq('未知 host 不限流', policyForHost('example.com').maxConcurrent, 0)

console.log('\n【主机节流】行为')

/* 串行：两个请求不能同时在途 */
{
  let active = 0
  let peak = 0
  const gate = new HostGate({ maxConcurrent: 1, minStartIntervalMs: 0, throttleRetryDelaysMs: [] })
  const task = () =>
    gate.run(async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 30))
      active--
      return { status: 200, value: 'ok' }
    }, false)
  await Promise.all([task(), task(), task()])
  eq('串行闸门下同时在途最多 1 个', peak, 1)
}

/* 起始间隔：两次请求的起始时间差 ≥ minStartIntervalMs */
{
  const starts: number[] = []
  const gate = new HostGate({ maxConcurrent: 1, minStartIntervalMs: 60, throttleRetryDelaysMs: [] })
  const one = () => gate.run(async () => {
    starts.push(Date.now())
    return { status: 200, value: 1 }
  }, false)
  await one()
  await one()
  await one()
  const gaps = starts.slice(1).map((t, i) => t - starts[i])
  ok('起始间隔被真正等待（每个间隔 ≥ 60ms）', gaps.every((g) => g >= 55), `实测 ${gaps.join(', ')}`)
}

/* 503 退避重试：只对幂等 GET 生效，POST 不重试（避免重复提交） */
{
  let calls = 0
  const gate = new HostGate({ maxConcurrent: 1, minStartIntervalMs: 0, throttleRetryDelaysMs: [1, 1] })
  const result = await gate.run(async () => {
    calls++
    return { status: calls === 1 ? 503 : 200, value: calls }
  }, true)
  eq('GET 遇 503 后重试成功', result, 2)
  ok('确实重试过（调用 2 次）', calls === 2, `实际 ${calls} 次`)
}
{
  let calls = 0
  const gate = new HostGate({ maxConcurrent: 1, minStartIntervalMs: 0, throttleRetryDelaysMs: [1, 1] })
  const result = await gate.run(async () => {
    calls++
    return { status: 503, value: calls }
  }, false)
  eq('POST（非幂等）遇 503 不重试', result, 1)
  eq('调用次数仍为 1', calls, 1)
}

/* 重试用尽仍然 503：把最后一次结果交回去，由上层翻译成用户提示 */
{
  let calls = 0
  const gate = new HostGate({ maxConcurrent: 1, minStartIntervalMs: 0, throttleRetryDelaysMs: [1, 1] })
  const result = await gate.run(async () => {
    calls++
    return { status: 503, value: 'x' }
  }, true)
  eq('一直 503 时重试到上限（1 次 + 2 次重试 = 3）', calls, 3)
  eq('返回值仍交给上层', result, 'x')
}

/* 异常必须释放许可：否则一次失败把该 host 永久堵死 */
{
  const gate = new HostGate({ maxConcurrent: 1, minStartIntervalMs: 0, throttleRetryDelaysMs: [] })
  await gate.run(async () => {
    throw new Error('boom')
  }, false).catch(() => undefined)
  const after = await gate.run(async () => ({ status: 200, value: 'ok' }), false)
  eq('execute 抛异常后许可被释放（下一个请求能过）', after, 'ok')
}

/* gateFor 同一 host 返回同一实例（模块之间共享同一把闸门） */
{
  resetHostGatesForTest()
  ok('gateFor 对同一 host 返回同一实例', gateFor(AA_HOST) === gateFor(AA_HOST))
  ok('不同 host 不同实例', gateFor('mis.bjtu.edu.cn') !== gateFor(AA_HOST))
  resetHostGatesForTest()
}

/* ==================== 二、物理在线人机验证 ==================== */
console.log('\n【物理在线·人机验证】登录页判定')

const WITH_CAPTCHA = `<form id="login"><div id="aliyun-captcha-element"></div>
<script>initAlicom4({ captchaId: 'ddbaa08a84a6680eacc54be2319f0dea', product: 'bind' }, function(c){})</script>
<script>xhr.open('POST', '/login/captcha_verify.php', false)</script></form>`
const NO_CAPTCHA = '<form id="login"><input name="logintoken" value="abc"></form>'

ok('有验证码容器 → 判定为需要验证', phyVlabLoginRequiresCaptcha(WITH_CAPTCHA))
ok('普通登录页 → 不需要验证', !phyVlabLoginRequiresCaptcha(NO_CAPTCHA))
ok(
  '只有 captcha_verify.php 也算（容器改名也能识别）',
  phyVlabLoginRequiresCaptcha("<form id='login'><script>fetch('/login/captcha_verify.php')</script></form>")
)
eq('解析出 32 位 captchaId', parsePhyVlabCaptchaId(WITH_CAPTCHA), 'ddbaa08a84a6680eacc54be2319f0dea')
eq('没有验证码时 captchaId 为 null', parsePhyVlabCaptchaId(NO_CAPTCHA), null)
ok('验证码容器在但 id 格式不对 → 返回 null', parsePhyVlabCaptchaId('<div id="aliyun-captcha-element"></div>') === null)

console.log('\n【物理在线·人机验证】验证页 HTML')

const html = captchaPageHtml('ddbaa08a84a6680eacc54be2319f0dea')
ok('页面带上 captchaId', html.includes("captchaId: 'ddbaa08a84a6680eacc54be2319f0dea'"))
ok('加载学校的 ct4.js', html.includes('https://phyvlab.bjtu.edu.cn/login/ct4.js'))
ok('只回传四个字段', ['lot_number', 'captcha_output', 'pass_token', 'gen_time'].every((k) => html.includes(k)))
ok('用 postMessage 交给父窗口', html.includes('parent.postMessage'))
ok('消息类型固定（父窗口据此过滤）', html.includes("type: 'bjtu-phyvlab-captcha'"))
ok('页面里没有账号密码字段', !/name=["']?password/i.test(html))
ok('页面不引用本站 API（不会带 cookie 过去）', !html.includes('/api/'))

/* 注入面：captchaId 必须被断言成 32 位十六进制 */
let threw = false
try {
  captchaPageHtml("' onload='alert(1)")
} catch {
  threw = true
}
ok('非法 captchaId 直接抛错（注入面为零）', threw)

const csp = captchaPageCsp()
ok('CSP 锁 default-src none', csp.includes("default-src 'none'"))
ok('CSP 允许学校脚本域', csp.includes('https://phyvlab.bjtu.edu.cn'))
ok('CSP 允许阿里云挑战域', csp.includes('https://*.alicaptcha.com'))
/* 2026-11-25 线上事故：首版 CSP 只写了 style-src 'unsafe-inline'，漏了阿里云域，
   于是 SDK 注入的 gcaptcha4.css 被 CSP 拦掉，SDK 把它归成「网络不给力」，
   用户看到的是一个空白框 + 一句网络错误（真实原因是我们的策略写漏了域）。
   这条必须钉住：style-src 里要有 alicaptcha，同时保留 'unsafe-inline'。 */
const styleDirective = csp.split(';').map((x) => x.trim()).find((x) => x.startsWith('style-src')) ?? ''
ok('style-src 放行阿里云（漏了会白屏 + 假"网络不给力"）', styleDirective.includes('alicaptcha.com'), styleDirective)
ok('style-src 仍保留 unsafe-inline（SDK 靠 style 属性布局）', styleDirective.includes("'unsafe-inline'"))
ok('CSP 禁止被外站嵌套', csp.includes("frame-ancestors 'self'"))
ok('CSP 禁止表单提交', csp.includes("form-action 'none'"))

console.log('\n【物理在线·人机验证】挑战生命周期')

function newChallenge(userId = 1): { token: string; jar: FakeJar; cleanup: () => void } {
  const jar = makeJar()
  const token = createCaptchaChallenge({
    userId,
    jar,
    captchaId: 'ddbaa08a84a6680eacc54be2319f0dea',
    loginFields: { logintoken: 'abc' },
    loginUrl: 'https://phyvlab.bjtu.edu.cn/login/index.php'
  })
  return { token, jar, cleanup: () => jar.clear() }
}

resetCaptchaChallengesForTest()
{
  const c = newChallenge(1)
  eq('peek 能读到 captchaId 且不消费', peekCaptchaId(c.token), 'ddbaa08a84a6680eacc54be2319f0dea')
  eq('peek 之后仍可 peek（页面可刷新）', peekCaptchaId(c.token), 'ddbaa08a84a6680eacc54be2319f0dea')
  ok('take 首次成功', takeCaptchaChallenge(c.token, 1) !== null)
  eq('take 之后单次作废', takeCaptchaChallenge(c.token, 1), null)
  eq('作废后 peek 也读不到', peekCaptchaId(c.token), null)
  c.cleanup()
}

resetCaptchaChallengesForTest()
{
  const c = newChallenge(1)
  eq('别人的 token 用不了（绑定用户）', takeCaptchaChallenge(c.token, 2), null)
  ok('原用户仍可用', takeCaptchaChallenge(c.token, 1) !== null)
  c.cleanup()
}

resetCaptchaChallengesForTest()
{
  const c = newChallenge(1)
  ok('未知 token 返回 null', takeCaptchaChallenge('not-a-token', 1) === null)
  c.cleanup()
}

/* 同一用户重复 start：旧挑战被清掉（手机上刷新一次就会重开） */
resetCaptchaChallengesForTest()
{
  const a = newChallenge(1)
  const b = newChallenge(1)
  eq('同一用户只留最新一份', pendingCaptchaCount(), 1)
  eq('旧挑战失效', takeCaptchaChallenge(a.token, 1), null)
  ok('新挑战可用', takeCaptchaChallenge(b.token, 1) !== null)
  a.cleanup()
  b.cleanup()
}

/* 不同用户互不影响 */
resetCaptchaChallengesForTest()
{
  const a = newChallenge(1)
  const b = newChallenge(2)
  eq('两个用户各自一份', pendingCaptchaCount(), 2)
  ok('用户 1 的挑战可用', takeCaptchaChallenge(a.token, 1) !== null)
  ok('用户 2 的挑战不受影响', takeCaptchaChallenge(b.token, 2) !== null)
  a.cleanup()
  b.cleanup()
}

resetCaptchaChallengesForTest()

console.log(`\n──────── 主机节流 + 人机验证：${pass} 通过 / ${fail} 失败 ────────`)
process.exit(fail === 0 ? 0 : 1)
