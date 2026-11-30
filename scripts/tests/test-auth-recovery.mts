/**
 * 启动鉴权失败的处理策略回归：npx tsx scripts/test-auth-recovery.mts
 *
 * ## 为什么必须钉住这条规则
 *
 * 之前的实现是 `catch { clearToken() }` —— 一把抓。看起来"稳妥"（出什么错都归到登录页），
 * 实际是**破坏性的**：它把 429（校园网 NAT 共享出口 IP，极易触发）、5xx、断网、超时
 * 全都当成"凭据失效"，直接抹掉用户本地的 token。
 *
 * 线上真实后果：一次瞬时抖动 → 用户被静默登出 → 且无法自愈（重开页面还是登录页）。
 * 本校学生多用「学号 + 教务密码」，很多人并不记得密码，等于把人锁在门外；
 * 更糟的是清完 token 后前端会去建游客号，而游客建号有 per-IP 配额，
 * 校园网下往往已用满 → 连"游客可用"的退路也断了。
 *
 * 这条规则很容易在后续重构中被"顺手简化"回去，所以单独常驻回归。
 */
import {
  BOOT_REASSURANCE,
  bootFailureMessage,
  decideBootFailure,
  statusOf,
  withTransientRetry
} from '../../web/src/lib/authRecovery'
import { ApiError } from '../../web/src/api'

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? `  → ${detail}` : ''}`)
  }
}

const section = (t: string) => console.log(`\n▶ ${t}`)

/* ------------------------------------------------------------------ */
section('★ 核心规则：只有 401 才允许清 token')
{
  check('401 → clear-token（凭据确实无效）', decideBootFailure(401) === 'clear-token')

  // 以下任何一种都不该清 token —— 它们都只是"这次没成功"
  const keep = [429, 500, 502, 503, 504, 408, 0, 403, 404, 418]
  for (const s of keep) {
    check(`${s} → keep-token（不得清 token）`, decideBootFailure(s) === 'keep-token', decideBootFailure(s))
  }
}

section('statusOf：从各种异常形态里取出状态码')
{
  check('ApiError(401) → 401', statusOf(new ApiError('x', 401)) === 401)
  check('ApiError(0) → 0', statusOf(new ApiError('断网', 0)) === 0)
  check('普通 Error → 0（视作网络失败，绝不当成 401）', statusOf(new Error('boom')) === 0)
  check('null → 0', statusOf(null) === 0)
  check('undefined → 0', statusOf(undefined) === 0)
  check('字符串 → 0', statusOf('oops') === 0)
  check('NaN 状态码 → 0', statusOf({ status: NaN }) === 0)
  check('Infinity 状态码 → 0', statusOf({ status: Infinity }) === 0)
  check('数字状态码对象 → 原值', statusOf({ status: 503 }) === 503)
}

section('★ 回归：普通 Error（旧实现会走到这里）必须保留 token')
{
  // 旧代码 catch 到的东西就是一个没有 status 的 Error。
  // 新逻辑必须把它判为"暂时性失败"，而不是登出。
  const legacyError = new Error('Failed to fetch')
  check('Failed to fetch → keep-token', decideBootFailure(statusOf(legacyError)) === 'keep-token')
}

section('ApiError 语义')
{
  const net = new ApiError('断网', 0)
  check('status=0 → isNetworkFailure', net.isNetworkFailure === true)
  check('status=0 → 不是 isUnauthorized', net.isUnauthorized === false)

  const unauth = new ApiError('未登录', 401)
  check('401 → isUnauthorized', unauth.isUnauthorized === true)
  check('401 → 不是 isNetworkFailure', unauth.isNetworkFailure === false)

  const limited = new ApiError('太频繁', 429)
  check('429 → 既不是网络失败也不是 401', !limited.isNetworkFailure && !limited.isUnauthorized)

  check('ApiError 是 Error 的实例（兼容旧 catch 语义）', limited instanceof Error)
  check('name 便于日志识别', limited.name === 'ApiError')
}

section('提示文案：主文案只说原因，安抚单独一句（避免复读）')
{
  const m401 = bootFailureMessage(401)
  const m429 = bootFailureMessage(429)
  const m500 = bootFailureMessage(500)
  const m0 = bootFailureMessage(0)

  check('429 文案提到访问人数多', m429.includes('人数较多'), m429)
  check('5xx 文案提到服务器', m500.includes('服务器'), m500)
  check('网络失败文案提到网络', m0.includes('网络'), m0)
  check('四种文案互不相同', new Set([m401, m429, m500, m0]).size === 4)
  check('每种都提示了重试', [m401, m429, m500, m0].every((m) => m.includes('重试')))

  // 主文案不该再重复安抚（那句话由 BOOT_REASSURANCE 承担），否则错误页会连出两句同义话
  check(
    '★ 主文案不重复"登录没丢"（避免机器人式复读）',
    [m401, m429, m500, m0].every((m) => !m.includes('登录状态')),
    [m429, m500, m0].join(' | ')
  )

  check('★ 安抚文案明确说明账号与登录状态还在', BOOT_REASSURANCE.includes('账号') && BOOT_REASSURANCE.includes('登录状态'))
  check('安抚文案解释了原因归属（不是用户的错）', BOOT_REASSURANCE.includes('这一次请求'))
}

section('★ 有限重试：让一次服务重启（1~3 秒）对用户完全无感')
{
  /* 注入假 sleep，避免测试真的等待 */
  const noSleep = async () => {}

  // 前两次网络失败、第三次成功 → 应最终成功
  {
    let calls = 0
    const result = await withTransientRetry(
      async () => {
        calls++
        if (calls < 3) throw new ApiError('Failed to fetch', 0)
        return 'ok'
      },
      { sleep: noSleep }
    )
    check('两次瞬时失败后仍成功返回', result === 'ok')
    check('确实重试了 3 次', calls === 3, String(calls))
  }

  // 一直 503 → 用尽重试后抛出最后一个错误
  {
    let calls = 0
    let thrown: unknown = null
    try {
      await withTransientRetry(
        async () => {
          calls++
          throw new ApiError('服务不可用', 503)
        },
        { attempts: 4, sleep: noSleep }
      )
    } catch (e) {
      thrown = e
    }
    check('持续失败时重试到上限', calls === 4, String(calls))
    check('最终抛出的是最后一次的错误', statusOf(thrown) === 503)
  }

  // 401 必须立刻抛，不做任何重试（重试没有意义，还会拖慢进入登录页）
  {
    let calls = 0
    let thrown: unknown = null
    try {
      await withTransientRetry(
        async () => {
          calls++
          throw new ApiError('未登录', 401)
        },
        { sleep: noSleep }
      )
    } catch (e) {
      thrown = e
    }
    check('★ 401 不重试（只调用 1 次）', calls === 1, String(calls))
    check('401 原样抛出', statusOf(thrown) === 401)
  }

  // 429 必须立刻抛：已经在限流了，立刻重试只会更糟
  {
    let calls = 0
    try {
      await withTransientRetry(
        async () => {
          calls++
          throw new ApiError('太频繁', 429)
        },
        { sleep: noSleep }
      )
    } catch {
      /* 预期 */
    }
    check('★ 429 不重试（只调用 1 次）', calls === 1, String(calls))
  }

  // 成功路径不应有任何多余调用
  {
    let calls = 0
    const r = await withTransientRetry(
      async () => {
        calls++
        return 42
      },
      { sleep: noSleep }
    )
    check('首次即成功时不重试', calls === 1 && r === 42)
  }

  // 退避应递增（600ms、1200ms），不是固定间隔
  {
    const waits: number[] = []
    try {
      await withTransientRetry(async () => { throw new ApiError('x', 0) }, {
        attempts: 3,
        backoffMs: 600,
        sleep: async (ms) => {
          waits.push(ms)
        }
      })
    } catch {
      /* 预期 */
    }
    check('退避递增：600 → 1200', JSON.stringify(waits) === '[600,1200]', JSON.stringify(waits))
  }

  // attempts 边界
  {
    let calls = 0
    try {
      await withTransientRetry(
        async () => {
          calls++
          throw new ApiError('x', 0)
        },
        { attempts: 1, sleep: noSleep }
      )
    } catch {
      /* 预期 */
    }
    check('attempts=1 表示不重试', calls === 1, String(calls))
  }
}

/* ------------------------------------------------------------------ */
console.log('\n──────── 结果 ────────')
if (failures.length === 0) {
  console.log(`通过 ${passed} 项，失败 0 项`)
  console.log('全部通过 ✅')
  process.exit(0)
}
console.log(`通过 ${passed} 项，失败 ${failures.length} 项：`)
for (const f of failures) console.log(`  - ${f}`)
process.exit(1)
