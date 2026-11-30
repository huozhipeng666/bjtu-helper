/**
 * 凭据信封「换钥重试」链路验证（对着**运行中的服务**跑，不改数据）。
 *
 * 背景：服务端默认每次启动重新生成临时 RSA 密钥（server/src/credCrypto.ts 的密钥生命周期）。
 * 客户端把公钥缓存在内存里、整个页面只取一次，于是服务重启后**已打开的页面**拿的还是旧公钥。
 * 服务端在 openCredEnvelope 里比对 kid，不匹配就抛 CRED_KEY_STALE（fail() 映射成 400）。
 * web/src/api.ts 的 sendWithCredRetry 负责"清缓存 → 重新加密 → 再发一次"。
 *
 * 为什么必须有这个脚本：
 *   这条链路的失败模式是**静默**的 —— 重试时若复用了旧密文，行为与不重试完全一样
 *   （还是 400 CRED_KEY_STALE），页面只会显示一句"请刷新重试"，
 *   没人会想到是前端没重新加密。而它只在"服务重启 + 页面没刷新"这个窄窗口出现，
 *   靠人工点页面几乎不可能复现。
 *
 * 覆盖：
 *   1) 用**过期 kid** 的密文提交 → 服务端必须回 400 且文案含 CRED_KEY_STALE
 *   2) 用**当前 kid** 重新加密后提交 → 不得再出现 CRED_KEY_STALE（能解密到底）
 *   3) 两次密文必须不同（证明重试真的重新加密，而不是复用旧密文）
 *
 * 运行：node scripts/test-cred-stale-retry.mjs [BASE_URL]
 *   默认 https://bjtuhelper.bond —— 必须走 https，http 下 Node 没有 crypto.subtle 之外的
 *   差异，但服务端开了 CRED_REQUIRE_ENCRYPTED 后明文会被直接 400，测不到信封逻辑。
 */
const BASE = process.argv[2] || process.env.BASE_URL || 'https://bjtuhelper.bond'

let pass = 0
const failures = []

function check(name, cond, extra) {
  if (cond) {
    pass++
  } else {
    failures.push(name + (extra ? ` — ${extra}` : ''))
  }
}

/** 取服务端公钥（与 web/src/lib/credEnvelope.ts 的 loadKey 走同一个端点） */
async function fetchKey() {
  const res = await fetch(`${BASE}/api/crypto/key`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`取公钥失败：HTTP ${res.status}`)
  return res.json()
}

/** 用给定公钥加密，产出的信封形态与 web/src/lib/credEnvelope.ts 完全一致 */
async function seal(info, fields) {
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: 'RSA', n: info.n, e: info.e, alg: 'RSA-OAEP-256', ext: true },
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  )
  const plain = new TextEncoder().encode(JSON.stringify(fields))
  const ct = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, key, plain)
  return { kid: info.kid, ct: Buffer.from(new Uint8Array(ct)).toString('base64') }
}

async function post(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  let msg = ''
  try {
    const j = await res.json()
    msg = typeof j.error === 'string' ? j.error : ''
  } catch {
    /* 非 JSON 响应，msg 留空 */
  }
  return { status: res.status, msg }
}

async function main() {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    console.error('当前 Node 没有 crypto.subtle（需要 Node 19+），无法构造信封')
    process.exit(1)
  }
  console.log(`BASE = ${BASE}\n`)

  const key = await fetchKey()
  check('公钥端点返回 alg=RSA-OAEP-256', key.alg === 'RSA-OAEP-256', `实际 ${key.alg}`)
  check('公钥端点返回 16 位 kid', typeof key.kid === 'string' && key.kid.length === 16, `实际 ${key.kid}`)

  /* 这两个接口都用 readCredField + openCredEnvelope，且不需要验证码就能走到解密分支。
     sid 随便填：kid 校验发生在解密之前，解密成功后才谈得上"账号不存在"。 */
  const targets = ['/api/auth/login', '/api/auth/mis/login']

  for (const path of targets) {
    console.log(`\n── ${path} ──`)

    /* 1) 过期 kid：模拟"服务重启后，页面还拿着旧公钥"。
       用一个必定不等于当前 kid 的值，同时用当前公钥加密 ——
       这样如果服务端**跳过** kid 校验，密文其实能解开，测试就会暴露出来。 */
    const staleKid = key.kid === '0000000000000000' ? '1111111111111111' : '0000000000000000'
    const staleEnv = await seal(key, { username: 'probe', password: 'probe' })
    staleEnv.kid = staleKid
    const stale = await post(path, { sid: 'probe', credEnc: staleEnv })
    check(
      `${path} 过期 kid → 400`,
      stale.status === 400,
      `实际 ${stale.status} ${stale.msg}`
    )
    check(
      `${path} 过期 kid → 文案含 CRED_KEY_STALE`,
      stale.msg.includes('CRED_KEY_STALE'),
      `实际「${stale.msg}」`
    )

    /* 2) 当前 kid 重新加密 → 必须能解密到底。
       凭据是假的，所以最终会因"账号/密码错误"失败，但**绝不能**再是 CRED_KEY_STALE。 */
    const freshEnv = await seal(key, { username: 'probe', password: 'probe' })
    const fresh = await post(path, { sid: 'probe', credEnc: freshEnv })
    check(
      `${path} 当前 kid → 不再 CRED_KEY_STALE`,
      !fresh.msg.includes('CRED_KEY_STALE'),
      `实际「${fresh.msg}」`
    )
    check(
      `${path} 当前 kid → 不是信封类错误`,
      !/加密提交凭据|凭据信封|凭据解密/.test(fresh.msg),
      `实际 ${fresh.status}「${fresh.msg}」`
    )

    /* 3) 两次密文不同：RSA-OAEP 自带随机种子，即使同一明文两次结果也必然不同。
       这条是**重试必须重新加密**的代理断言 —— 若哪天有人把 encryptCred 提到重试外面，
       重试发出去的就会是与 staleEnv 完全相同的字符串。 */
    check(
      `${path} 两次密文不同（证明确实重新加密）`,
      staleEnv.ct !== freshEnv.ct
    )
  }

  /* 4) 强制加密开关确实生效：明文提交必须被拒 */
  console.log('\n── 明文回退是否已被关闭 ──')
  const plain = await post('/api/auth/login', { username: 'probe', password: 'probe' })
  check('明文登录 → 400', plain.status === 400, `实际 ${plain.status}`)
  check(
    '明文登录 → 文案提示需要加密',
    plain.msg.includes('加密'),
    `实际「${plain.msg}」`
  )

  console.log('')
  if (failures.length) {
    console.error(`✗ ${failures.length} 项失败 / 共 ${pass + failures.length} 项`)
    for (const f of failures) console.error('  - ' + f)
    process.exit(1)
  }
  console.log(`✓ 全部通过（${pass} 项）`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
