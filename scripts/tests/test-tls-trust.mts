/**
 * 学校证书链补装的自测（2026-11-23）。
 *
 * 用途：
 *  1. 断言内置中间证书确实**由受信根签发**（不是"随便塞一张进来"，见 tlsTrust.ts）；
 *  2. 断言补装后真的能把学校缺链的站点握上手（mis / citel 这类只发叶子证书的）。
 *
 * 用法：
 *   npx tsx scripts/test-tls-trust.mts            # 只跑离线断言
 *   npx tsx scripts/test-tls-trust.mts --online   # 额外真的去握手学校站点（需能出网）
 *
 * ⚠️ 只在 Node ≥22.15 上有效（`tls.setDefaultCACertificates`）。
 */
import tls from 'node:tls'
import { X509Certificate } from 'node:crypto'
import { BUILTIN_SCHOOL_INTERMEDIATES } from '../../server/src/schoolIntermediates.js'
import { installSchoolIntermediates, schoolIntermediatesStatus } from '../../server/src/tlsTrust.js'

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

console.log('\n【学校证书链】内置中间证书自检')

const certs = BUILTIN_SCHOOL_INTERMEDIATES.map((pem) => {
  try {
    return new X509Certificate(pem)
  } catch {
    return null
  }
})
ok('每张都能解析', certs.every((c) => c !== null), `${certs.filter((c) => c === null).length} 张解析失败`)
ok('都是 CA 证书（basicConstraints CA:TRUE）', certs.every((c) => !!c?.ca))
ok(
  '都在有效期内',
  certs.every((c) => {
    if (!c) return false
    const now = Date.now()
    return now >= Date.parse(c.validFrom) && now <= Date.parse(c.validTo)
  }),
  certs.map((c) => `${c?.validFrom}~${c?.validTo}`).join(', ')
)

/* 关键断言：签发链必须回到 Node 自带信任库里的某张根 —— 否则这段代码就是在
   "凭空增加信任锚"，比缺链更危险。这里独立复算一遍，不复用实现里的函数。 */
const store = tls.getCACertificates('default')
function issuedByRoot(cert: X509Certificate): string {
  const issuer = cert.issuer.replace(/\s+/g, ' ').trim().toLowerCase()
  for (const pem of store) {
    let root: X509Certificate
    try {
      root = new X509Certificate(pem)
    } catch {
      continue
    }
    if (!root.ca) continue
    if (root.subject.replace(/\s+/g, ' ').trim().toLowerCase() !== issuer) continue
    try {
      if (cert.verify(root.publicKey)) return root.subject.replace(/\n/g, ' ')
    } catch {
      /* 下一张 */
    }
  }
  return ''
}
for (const c of certs) {
  if (!c) continue
  const root = issuedByRoot(c)
  ok(`「${c.subject.split('\n').pop()}」由受信根签发`, root.length > 0, root || '找不到签发根')
}

console.log('\n【学校证书链】安装行为')
const before = tls.getCACertificates('default').length
installSchoolIntermediates()
const after = tls.getCACertificates('default').length
ok('补装后信任库只增不减', after >= before, `${before} → ${after}`)
ok('重复调用幂等（第二次不重复追加）', (installSchoolIntermediates(), tls.getCACertificates('default').length) === after)
ok('状态可查（供健康检查/排障）', Array.isArray(schoolIntermediatesStatus().fingerprints))

/* 学校站点的握手行为：默认信任库直接 fetch 之前是 UNABLE_TO_VERIFY_LEAF_SIGNATURE */
if (process.argv.includes('--online')) {
  console.log('\n【学校证书链】真实握手（--online）')
  const hosts = ['mis.bjtu.edu.cn', 'citel.bjtu.edu.cn', 'aa.bjtu.edu.cn', 'sso.bjtu.edu.cn', 'bksy.bjtu.edu.cn']
  for (const host of hosts) {
    const okHandshake = await new Promise<boolean>((resolve) => {
      let done = false
      const fin = (v: boolean): void => {
        if (!done) {
          done = true
          resolve(v)
        }
      }
      const socket = tls.connect({ host, port: 443, servername: host, timeout: 8_000 }, () => {
        const good = socket.authorized
        if (!good) console.log(`      ${host} → ${socket.authorizationError}`)
        socket.end()
        fin(good)
      })
      socket.on('error', (err) => {
        console.log(`      ${host} → ${(err as { code?: string }).code ?? err.message}`)
        fin(false)
      })
      socket.on('timeout', () => {
        socket.destroy()
        fin(false)
      })
    })
    ok(`${host} 握手通过证书校验`, okHandshake)
  }
} else {
  console.log('\n（跳过真实握手；加 --online 可验证 mis/citel 等站点）')
}

console.log(`\n──────── TLS 信任链：${pass} 通过 / ${fail} 失败 ────────`)
process.exit(fail === 0 ? 0 : 1)
