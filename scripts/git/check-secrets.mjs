/**
 * Git 提交前防泄漏与编码门禁：
 *   1. 检查文件路径是否命中禁止入库的敏感/数据/二进制资产；
 *   2. 扫描文本内容是否包含私钥、密钥令牌或未加白名单的公网裸 IP；
 *   3. 校验文本文件 UTF-8 编码（禁止 BOM 与 U+FFFD 乱码占位符）。
 *
 * 用法：
 *   node scripts/git/check-secrets.mjs --staged          # 检查当前 git 暂存区（pre-commit 用）
 *   node scripts/git/check-secrets.mjs --dir <path>      # 扫描指定目录里已被 git 跟踪或待提交文件
 *   node scripts/git/check-secrets.mjs                   # 扫描当前工作区已被 git 跟踪的文件
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
const isStaged = args.includes('--staged')
const dirIdx = args.indexOf('--dir')
const targetRoot = resolve(dirIdx >= 0 && args[dirIdx + 1] ? args[dirIdx + 1] : process.cwd())

const FORBIDDEN_PATH_PATTERNS = [
  /(^|\/)server\/data(\/|$)/i,
  /(^|\/)data\/.*\.db$/i,
  /(^|\/)\.env($|\.(?!example$))/i,
  /(^|\/)deploy\/deploy\.local\.json$/i,
  /(^|\/)\.workbuddy(-ai)?(\/|$)/i,
  /(^|\/)小程序审核材料(\/|$)/,
  /(^|\/)小程序备案情况说明\.docx$/,
  /(^|\/)snapshots(\/|$)/i,
  /\.(pem|key|p12|pfx|jks|keystore|apk|aab|idsig|db|db-wal|db-shm|sqlite|sqlite3)$/i
]

/** 已确认的校内/文档占位/本地回环 IPv4（允许出现在源码中） */
const ALLOWED_IPV4 = new Set([
  '127.0.0.1',
  '0.0.0.0',
  '169.254.169.254',
  '255.255.255.0',
  '59.64.5.228',
  '59.64.3.37',
  '123.121.147.7',
  '211.71.70.215',
  '211.71.70.193',
  '39.97.225.141'
])

const SECRET_PATTERNS = [
  { name: 'PEM 私钥头', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'GitHub PAT 令牌', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub Fine-grained PAT', re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16}\b/ }
]

const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json',
  '.css', '.html', '.md', '.yml', '.yaml', '.java', '.kt', '.kts',
  '.xml', '.sh', '.ps1', '.py', '.txt', '.properties'
])

const ENCODING_CHECK_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.css', '.html'])

function gitLines(cwd, gitArgs) {
  const out = execFileSync('git', gitArgs, { cwd, encoding: 'utf8' })
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function listTargetFiles() {
  if (isStaged) {
    return gitLines(targetRoot, ['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
  }
  if (dirIdx >= 0) {
    const tracked = gitLines(targetRoot, ['ls-files'])
    const untracked = gitLines(targetRoot, ['ls-files', '--others', '--exclude-standard'])
    return Array.from(new Set([...tracked, ...untracked]))
  }
  return gitLines(targetRoot, ['ls-files'])
}

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b] = parts
  if (a === 10 || a === 127 || a === 0) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  if (a >= 224) return true
  return false
}

const files = listTargetFiles()
const errors = []

for (const rel of files) {
  const norm = rel.replace(/\\/g, '/')
  for (const re of FORBIDDEN_PATH_PATTERNS) {
    if (re.test(norm)) {
      errors.push(`[禁止入库路径] ${norm}（命中规则 ${re}）`)
      break
    }
  }

  const abs = join(targetRoot, rel)
  let st
  try {
    st = statSync(abs)
  } catch {
    continue
  }
  if (!st.isFile() || st.size > 2 * 1024 * 1024) continue

  const ext = extname(norm).toLowerCase()
  if (!TEXT_EXTS.has(ext)) continue

  const buf = readFileSync(abs)
  const text = buf.toString('utf8')

  if (ENCODING_CHECK_EXTS.has(ext)) {
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      errors.push(`[编码错误] ${norm} 包含 UTF-8 BOM`)
    }
    if (text.includes('\uFFFD')) {
      errors.push(`[编码错误] ${norm} 包含 U+FFFD 乱码替换字符`)
    }
  }

  for (const rule of SECRET_PATTERNS) {
    if (rule.re.test(text)) {
      errors.push(`[敏感凭据] ${norm} 命中 ${rule.name}`)
    }
  }

  if (norm.startsWith('server/src/') || norm.startsWith('web/src/') || norm.startsWith('android-shell/app/src/')) {
    const ipRe = /(?<![/\w§v.])(\d{1,3}(?:\.\d{1,3}){3})(?![.\w])/g
    let m
    while ((m = ipRe.exec(text)) !== null) {
      const ip = m[1]
      if (ALLOWED_IPV4.has(ip) || isPrivateOrReservedIpv4(ip)) continue
      if (ip.endsWith('.0.0.0') || ip === '1.2.3.4' || ip === '8.8.8.8') continue
      errors.push(`[疑似裸 IP] ${norm} 包含未在白名单内的 IPv4：${ip}`)
    }
  }
}

if (errors.length > 0) {
  console.error('✗ Git 安全与规范检查未通过：\n' + errors.map((e) => `  - ${e}`).join('\n'))
  process.exit(1)
}

console.log(`✓ Git 安全与规范检查通过（已扫描 ${files.length} 个文件）`)
