/**
 * 学校站点的 TLS 信任链补全。
 *
 * ## 背景（2026-11-23 事故）
 *
 * 2026-11-17 学校换发 `*.bjtu.edu.cn` 证书后，**mis / citel / aa / www 这几台
 * nginx 只下发叶子证书**（`sso`、`bksy` 两台正常下发完整链）。浏览器会自己
 * 按 AIA 或本地缓存补上中间证书，所以学生用浏览器访问毫无异常；
 * 但 Node 的 TLS 栈**不做 AIA 抓取**，于是所有从服务器发起的外联在握手阶段
 * 就失败：
 *
 * ```
 * fetch https://mis.bjtu.edu.cn/auth/nsso/?next=/
 *   → TypeError: fetch failed
 *   → cause.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
 * ```
 *
 * 症状是「课程平台作业 / 课件下载 / 成绩 / 考试 / 邮箱 / 数据同步 / CITEL 全部
 * 用不了」，前端只看到 503「与学校 … 的加密连接失败」，服务端一行 TLS 细节都
 * 没打（`describeNetworkError` 把它翻成了人话，但没留下原始错误码 —— 这也是
 * 本次一并修的点）。
 *
 * ## 这里做什么
 *
 * 启动时把 `schoolIntermediates.ts` 里内置的中间证书**校验后**补进 Node 的默认
 * 信任库（`tls.setDefaultCACertificates`）。校验包括：
 *
 *  1. 有效期（过期/未生效的一律跳过）；
 *  2. 签发关系 —— 必须是 CA 证书，且**由当前信任库里的某张根证书签发**
 *     （issuer DN 与根证书 subject 一致 + 用根证书公钥验签通过）。
 *
 * 第 2 条是关键：没有它，这段代码就等于"把一张证书设成无条件受信"，
 * 而那张证书一旦被替换（供应链/仓库被改），就能冒充任意站点。
 * 有了它，补进来的东西和浏览器自己补的中间证书是同一件事 —— **不新增信任锚**。
 *
 * > 为什么不用 `X509Certificate.checkIssued()`：实测它对本例中间证书返回 false
 * > （同一对证书 `openssl verify` 是通过的、`cert.verify(rootKey)` 也通过），
 * > 说明它的判定比"签发关系"更严（会额外比 AKI/SKI、BasicConstraints 等扩展）。
 * > 用一套我们看不懂为什么拒绝的 API 做安全判定不可取，所以这里显式做两件事：
 * > DN 对齐 + 公钥验签。
 *
 * ## 开关
 *
 *  - `SCHOOL_INTERMEDIATES=off` 完全关掉（学校修好下发链之后想验证原始行为时用）；
 *  - `NODE_EXTRA_CA_CERTS` 仍然有效（Node 自己会读），两者互不影响。
 *
 * ## 幂等
 *
 * 重复 import / 重复调用只会装一次（按 SHA-256 指纹去重），并且本模块自导入即生效，
 * 所以任何入口（服务端进程、scripts 下的冒烟脚本）都不会漏。
 */
import { X509Certificate } from 'node:crypto'
import tls from 'node:tls'
import { BUILTIN_SCHOOL_INTERMEDIATES } from './schoolIntermediates.js'

/** 是否需要安装（进程内只跑一次） */
let installed = false
/** 安装失败的原因（供健康检查/日志复用；空表示没出错） */
let lastError = ''

function parseCert(pem: string | Buffer): X509Certificate | null {
  try {
    return new X509Certificate(pem)
  } catch {
    return null
  }
}

function fingerprintOf(pem: string): string {
  return parseCert(pem)?.fingerprint256 ?? ''
}

/** 库里的证书是否已经包含这张（按指纹比对，避免重复追加） */
function alreadyTrusted(store: readonly string[], fp: string): boolean {
  if (!fp) return false
  for (const item of store) {
    if (fingerprintOf(item) === fp) return true
  }
  return false
}

/** 证书的 DN 规范化（去掉换行/多余空格，大小写不敏感） */
function normalizeDn(dn: string): string {
  return dn.replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * 这张中间证书是否**确实**由库里某张根证书签发。
 *
 * 两道判定缺一不可：
 *  · issuer DN == 根证书 subject DN —— 保证"名义上的签发者"对得上；
 *  · `cert.verify(root.publicKey)` —— 用根的**公钥**验签，保证签名真的是它做的。
 *    只有 DN 对得上但签名验不过（伪造/被替换的证书）会在这里被拒。
 */
function issuedByTrustedRoot(store: readonly string[], cert: X509Certificate): { ok: boolean; root: string } {
  const issuer = normalizeDn(cert.issuer)
  for (const pem of store) {
    const root = parseCert(pem)
    if (!root) continue
    /* 只有 CA 才能签证书；顺手排除自签叶子误入信任库的情况 */
    if (!root.ca) continue
    if (normalizeDn(root.subject) !== issuer) continue
    try {
      if (cert.verify(root.publicKey)) return { ok: true, root: root.subject.replace(/\n/g, ' ') }
    } catch {
      /* 公钥算法不支持 / 验签失败：换下一张 */
    }
  }
  return { ok: false, root: '' }
}

/**
 * 把内置中间证书补进 Node 默认信任库。
 *
 * 返回**实际新增**的证书数量（0 表示已经装过、全部已受信、或被关闭）。
 * 任何异常都不抛 —— 这个函数在进程启动路径上，失败只降级为"跟以前一样"，
 * 但必须留下可查的日志。
 */
export function installSchoolIntermediates(): number {
  if (installed) return 0
  installed = true

  if ((process.env.SCHOOL_INTERMEDIATES ?? '').toLowerCase() === 'off') {
    console.log('[tls] SCHOOL_INTERMEDIATES=off：不补学校证书链（若教务模块全挂请去掉该变量）')
    return 0
  }
  /* Node 22.15 起才有这两个 API；更老的版本只能靠 NODE_EXTRA_CA_CERTS */
  const getter = tls.getCACertificates
  const setter = tls.setDefaultCACertificates
  if (typeof getter !== 'function' || typeof setter !== 'function') {
    lastError = `当前 Node ${process.version} 不支持 setDefaultCACertificates（需 ≥22.15）`
    console.warn(`[tls] ${lastError}；学校证书链缺中间证书时请改用 NODE_EXTRA_CA_CERTS 注入`)
    return 0
  }

  let store: string[]
  try {
    store = getter('default')
  } catch (err) {
    lastError = `读取默认信任库失败：${err instanceof Error ? err.message : String(err)}`
    console.error(`[tls] ${lastError}`)
    return 0
  }

  const now = Date.now()
  const added: string[] = []
  for (const pem of BUILTIN_SCHOOL_INTERMEDIATES) {
    const cert = parseCert(pem)
    if (!cert) {
      console.error('[tls] 内置中间证书无法解析，已跳过')
      continue
    }
    const fp = cert.fingerprint256
    if (alreadyTrusted(store, fp)) continue

    const from = Date.parse(cert.validFrom)
    const to = Date.parse(cert.validTo)
    if (Number.isFinite(from) && now < from) {
      console.warn(`[tls] 内置中间证书尚未生效（${cert.validFrom}），已跳过：${cert.subject}`)
      continue
    }
    if (Number.isFinite(to) && now > to) {
      console.warn(`[tls] 内置中间证书已过期（${cert.validTo}），已跳过：${cert.subject}；请更新 schoolIntermediates.ts`)
      continue
    }
    const trusted = issuedByTrustedRoot(store, cert)
    if (!trusted.ok) {
      console.error(`[tls] 内置中间证书不是由受信根签发，已拒绝：${cert.subject}`)
      continue
    }
    console.log(`[tls] 内置中间证书已校验收讫（根：${trusted.root}）`)
    added.push(pem)
  }

  if (added.length === 0) {
    /* 常见于：学校已修好下发链（浏览器/旧版也正常），或证书已在 NODE_EXTRA_CA_CERTS 里 */
    return 0
  }
  try {
    setter([...store, ...added])
  } catch (err) {
    lastError = `写入默认信任库失败：${err instanceof Error ? err.message : String(err)}`
    console.error(`[tls] ${lastError}`)
    return 0
  }
  const names = added.map((pem) => parseCert(pem)?.subject.replace(/\n/g, ' ') ?? '(unparsed)').join(' / ')
  console.log(`[tls] 已补装学校中间证书 ${added.length} 张：${names}`)
  return added.length
}

/** 供健康检查/排障显示当前状态（不含任何秘密） */
export function schoolIntermediatesStatus(): { installed: boolean; error: string; fingerprints: string[] } {
  return {
    installed,
    error: lastError,
    fingerprints: BUILTIN_SCHOOL_INTERMEDIATES.map(fingerprintOf).filter((v) => v.length > 0)
  }
}

/* 自导入即安装：入口漏写一行 import 也不会导致线上又是"整个教务模块全挂" */
installSchoolIntermediates()
