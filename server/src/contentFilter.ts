/**
 * 课程与教师评价敏感词过滤模块（阶段 2）。
 *
 * 设计要点：
 *   1. 零外部依赖，纯同步校验；
 *   2. 先剥离零宽字符、全角空格与常见干扰分隔符（* · . - _ ~ / \ |），再匹配基线词表；
 *   3. 三类内置规则：
 *        - 隐私泄露（连续 >=7 位数字、带分隔符手机号、QQ/微信/邮箱明文诱导）
 *        - 严重辱骂与人身攻击基线词表
 *        - 广告与违规导流（代写、代考、刷课、兼职导流等）
 *   4. 支持通过 `DATA_DIR/sensitive-words.txt`（按行配置，# 开头为注释）热更新扩展词表，
 *      按文件 mtime 缓存；读取失败自动降级沿用内置基线，绝不阻断服务。
 *   5. 错误信息只返回命中的原因分类，不在日志或错误消息里回显用户输入原文。
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export type SensitiveCategory = 'privacy' | 'abuse' | 'spam' | 'custom'

export type SensitiveCheckResult =
  | { ok: true }
  | { ok: false; category: SensitiveCategory; reason: string }

const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g
const OBFUSCATION_SEP_RE = /[\s*·•‧.\-_~/\\|｜,，、:：;；!?！？'"`“”‘’()（）[\]【】]+/g

/** 内置严重辱骂与人身攻击基线（全小写、不含分隔符） */
const ABUSE_WORDS: readonly string[] = [
  '操你妈',
  '草你妈',
  '肏你妈',
  '日你妈',
  'cnm',
  'nmsl',
  'sb老师',
  '傻逼',
  '煞笔',
  '沙比',
  '傻b',
  '妈的智障',
  '去死吧',
  '死全家',
  '狗东西',
  '畜生',
  '杂种',
  '脑瘫',
  '弱智',
  'fuckyou',
  'motherfucker',
  'sonofabitch'
]

/** 内置广告与违规导流基线 */
const SPAM_WORDS: readonly string[] = [
  '代写',
  '代考',
  '替考',
  '找枪手',
  '代刷',
  '刷课',
  '刷学时',
  '包过',
  '论文润色接单',
  '加群领资料',
  '扫码加群',
  '私聊接单',
  '兼职日结',
  '刷单返利',
  '办假证',
  '裸聊',
  '博彩',
  '赌博',
  '外围女'
]

/** 将全角 ASCII 转为半角并统一小写 */
function toHalfWidthLower(raw: string): string {
  let out = ''
  for (const ch of raw) {
    const code = ch.charCodeAt(0)
    if (code === 0x3000) {
      out += ' '
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0).toLowerCase()
    } else {
      out += ch.toLowerCase()
    }
  }
  return out
}

/** 规范化文本：去零宽字符 + 全半角归一 */
function normalizeBase(raw: string): string {
  return toHalfWidthLower(String(raw ?? '').replace(ZERO_WIDTH_RE, ''))
}

/** 剥离干扰分隔符，用于对抗 `傻*逼` / `代 写` 等绕过 */
function compactForWordMatch(normalized: string): string {
  return normalized.replace(OBFUSCATION_SEP_RE, '')
}

let cachedWordsFilePath = ''
let cachedMtimeMs = -1
let cachedCustomWords: string[] = []

function resolveSensitiveWordsPath(): string {
  const dir = process.env.DATA_DIR ? join(process.env.DATA_DIR) : join(process.cwd(), 'server', 'data')
  return join(dir, 'sensitive-words.txt')
}

/** 热加载 DATA_DIR/sensitive-words.txt（按路径 + mtime 缓存，失败降级为空） */
export function loadCustomSensitiveWords(): readonly string[] {
  const filePath = resolveSensitiveWordsPath()
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return []
    if (filePath === cachedWordsFilePath && st.mtimeMs === cachedMtimeMs) {
      return cachedCustomWords
    }
    const raw = readFileSync(filePath, 'utf8')
    const list: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const compact = compactForWordMatch(normalizeBase(trimmed))
      if (compact.length >= 2) list.push(compact)
    }
    cachedWordsFilePath = filePath
    cachedMtimeMs = st.mtimeMs
    cachedCustomWords = list
    return cachedCustomWords
  } catch {
    if (filePath === cachedWordsFilePath) {
      cachedMtimeMs = -1
      cachedCustomWords = []
    }
    return []
  }
}

/** 测试辅助：重置扩展词表缓存 */
export function resetSensitiveWordsCache(): void {
  cachedWordsFilePath = ''
  cachedMtimeMs = -1
  cachedCustomWords = []
}

const RAW_SEVEN_DIGITS_RE = /(?<!\d)\d{7,}(?!\d)/
const SPACED_CN_MOBILE_RE = /(?<!\d)1[3-9](?:[\s._-]*\d){9}(?!\d)/
const QQ_INDUCE_RE = /(?:qq|扣扣|企鹅)\s*[:：号]?\s*\d{5,}/i
const WECHAT_INDUCE_RE = /(?:微信|wechat|wx|vx|v信)\s*[:：号]?\s*[a-z0-9_-]{5,}/i
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i

/**
 * 校验评语是否命中敏感词、隐私号段或违规导流规则。
 *
 * 注意：空评语直接放行；合法学年/日期如 `2026-2027`、`80-89` 不会触发 7 位数字规则。
 */
export function checkSensitiveContent(comment: string): SensitiveCheckResult {
  const trimmed = String(comment ?? '').trim()
  if (!trimmed) return { ok: true }

  const base = normalizeBase(trimmed)
  if (
    RAW_SEVEN_DIGITS_RE.test(base) ||
    SPACED_CN_MOBILE_RE.test(base) ||
    QQ_INDUCE_RE.test(base) ||
    WECHAT_INDUCE_RE.test(base) ||
    EMAIL_RE.test(base)
  ) {
    return {
      ok: false,
      category: 'privacy',
      reason: '评语疑似包含手机号、QQ、微信、邮箱或长数字串等隐私联系方式，请修改后再提交'
    }
  }

  const compact = compactForWordMatch(base)

  for (const w of ABUSE_WORDS) {
    if (compact.includes(w)) {
      return {
        ok: false,
        category: 'abuse',
        reason: '评语包含不文明或人身攻击用语，请文明客观表达后再提交'
      }
    }
  }

  for (const w of SPAM_WORDS) {
    if (compact.includes(w)) {
      return {
        ok: false,
        category: 'spam',
        reason: '评语包含广告或违规导流内容，请修改后再提交'
      }
    }
  }

  const customWords = loadCustomSensitiveWords()
  for (const w of customWords) {
    if (compact.includes(w)) {
      return {
        ok: false,
        category: 'custom',
        reason: '评语包含敏感词汇，请修改后再提交'
      }
    }
  }

  return { ok: true }
}
