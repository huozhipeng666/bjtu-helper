/**
 * 课程与教师身份归一化纯函数工具。
 *
 * ⚠️ 本文件刻意不 import './db.js'：
 *   单元测试（scripts/tests/test-units.mts）会直接导入本模块，必须保持纯逻辑零副作用。
 *
 * 解决的问题：
 *   1. 课表整表重导（POST /api/courses/import-replace）会重建 courses.id，且同一门课
 *      一周多次排课也会拆成多行，因此评价不能绑定 courses.id；
 *   2. 教务成绩（grades.course_name）带前 8 位类别前缀与后 4 位班级后缀
 *      （见 grades.ts displayCourseName），而智慧课程平台课名不带前后缀；
 *   3. 不同入口存在全角/半角括号、罗马数字（Ⅱ vs II）、空白差异及多教师拼接。
 */

const ROMAN_MAP: Record<string, string> = {
  '\u2160': 'I',
  '\u2161': 'II',
  '\u2162': 'III',
  '\u2163': 'IV',
  '\u2164': 'V',
  '\u2165': 'VI',
  '\u2166': 'VII',
  '\u2167': 'VIII',
  '\u2168': 'IX',
  '\u2169': 'X',
  '\u2170': 'I',
  '\u2171': 'II',
  '\u2172': 'III',
  '\u2173': 'IV',
  '\u2174': 'V',
  '\u2175': 'VI',
  '\u2176': 'VII',
  '\u2177': 'VIII',
  '\u2178': 'IX',
  '\u2179': 'X'
}

const UNKNOWN_TEACHERS = new Set(['', '未知', '未知教师', '待定', '无', '-', '—', '--'])

/** 把全角 ASCII（字母/数字/圆括号/空格）转为半角，并统一罗马数字 */
function toHalfWidthAndRoman(input: string): string {
  let out = ''
  for (const ch of input) {
    const code = ch.charCodeAt(0)
    if (code === 0x3000) {
      out += ' '
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0)
    } else if (ROMAN_MAP[ch]) {
      out += ROMAN_MAP[ch]
    } else {
      out += ch
    }
  }
  return out
}

/** 清理原始成绩课名的教务前后缀（与 grades.ts displayCourseName 同口径） */
export function cleanGradeCourseName(raw: string): string {
  const s = raw.trim()
  if (s.length <= 12) return s
  return s.slice(8, s.length - 4).trim() || s
}

/** 从字符串提取或规范化课程号（如 M108002B）；非合法课程号返回空串 */
export function normalizeCourseCode(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const s = toHalfWidthAndRoman(raw).trim().toUpperCase()
  if (!s) return ''
  const exact = /^[A-Z0-9]{4,20}$/.exec(s)
  if (exact) return exact[0]
  const pref = /^[A-Z]\d{3}[A-Z0-9]{4,5}/.exec(s)
  return pref ? pref[0] : ''
}

/**
 * 归一化课程名，产出稳定的聚合键（courseKey）。
 *
 * 规则：全半角与罗马数字统一 → 合并多余空格 → 去掉括号内外多余空格 → ASCII 转大写。
 * 保留括注版本（如 `(A)II` vs `(B)I`），避免把不同层级/学分课程混成一门。
 */
export function normalizeCourseKey(rawName: string): string {
  const half = toHalfWidthAndRoman(rawName.trim())
  return half
    .replace(/\s+/g, ' ')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)\s*/g, ')')
    .replace(/[A-Za-z]+/g, (m) => m.toUpperCase())
    .trim()
}

export interface NormalizedCourseIdentity {
  courseCode: string
  courseKey: string
  displayName: string
}

/** 统一课表与成绩两端的课程身份 */
export function normalizeCourseIdentity(input: {
  courseCode?: unknown
  courseName: string
  fromGrades?: boolean
}): NormalizedCourseIdentity {
  const rawName = String(input.courseName ?? '').trim()
  const displayName = input.fromGrades ? cleanGradeCourseName(rawName) : rawName
  const extractedCode = normalizeCourseCode(input.courseCode) || (input.fromGrades ? normalizeCourseCode(rawName) : '')
  const courseKey = normalizeCourseKey(displayName)
  return {
    courseCode: extractedCode,
    courseKey,
    displayName
  }
}

/** 归一化单个教师名，排除「未知教师」等占位文本 */
export function normalizeTeacherKey(raw: string): string {
  const cleaned = toHalfWidthAndRoman(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
  if (UNKNOWN_TEACHERS.has(cleaned)) return ''
  return cleaned
}

/**
 * 拆分多教师字段（支持 `/`、`、`、`,`、`；`、`|` 等常见分隔符）并去重。
 * 示例：「王伶俐 / 孙晚华」→ ['王伶俐', '孙晚华']；「未知教师」→ []。
 */
export function splitTeacherKeys(raw: string): string[] {
  const half = toHalfWidthAndRoman(String(raw ?? ''))
  const parts = half.split(/[/／、,，;；|｜&]+/)
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of parts) {
    const key = normalizeTeacherKey(part)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(key)
  }
  return out
}

export interface NormalizedTermIdentity {
  termKey: string
  termLabel: string
}

export type ScoreBand = '90+' | '80-89' | '70-79' | '60-69' | '<60' | 'level'

/**
 * 把教务成绩折算为脱敏分数段，用于结课后自动附着在评价末尾展示。
 * 百分制按 90/80/70/60 分档；非百分制且有有效成绩文本（如 优秀/通过/A-）归为 level；未出分返回 null。
 */
export function scoreBandOfGrade(courseScore: number | null, scoreText: string): ScoreBand | null {
  if (courseScore !== null && Number.isFinite(courseScore)) {
    if (courseScore >= 90) return '90+'
    if (courseScore >= 80) return '80-89'
    if (courseScore >= 70) return '70-79'
    if (courseScore >= 60) return '60-69'
    return '<60'
  }
  const t = String(scoreText ?? '').trim()
  if (!t || t === '—' || t === '-' || /未|缺|无|暂/.test(t)) return null
  return 'level'
}

/**
 * 由用户学期设置推算规范化学期键（对齐教务成绩的 `学年-学期序号` 口径）。
 *
 * 规则：
 *   - 开学月份 >= 7：学年 `year-(year+1)`，第 1 学期（秋）→ `${year}-${year + 1}-1`
 *   - 开学月份 === 1：学年 `(year-1)-year`，第 1 学期（秋）→ `${year - 1}-${year}-1`
 *   - 开学月份 2–6：学年 `(year-1)-year`，第 2 学期（春）→ `${year - 1}-${year}-2`
 *   无法解析日期时退回 `termId` 原值，确保手建自定义学期也能稳定去重。
 */
export function normalizeTermFromSettings(term: { id?: string | null; name?: string | null; startDate?: string | null }): NormalizedTermIdentity {
  const start = String(term.startDate ?? '').trim()
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(start)
  if (m) {
    const y = Number(m[1])
    const month = Number(m[2])
    if (month >= 7) {
      return { termKey: `${y}-${y + 1}-1`, termLabel: term.name?.trim() || `${y}-${y + 1} 秋` }
    }
    if (month === 1) {
      return { termKey: `${y - 1}-${y}-1`, termLabel: term.name?.trim() || `${y - 1}-${y} 秋` }
    }
    return { termKey: `${y - 1}-${y}-2`, termLabel: term.name?.trim() || `${y - 1}-${y} 春` }
  }
  const fallbackKey = String(term.id ?? '').trim() || 'default'
  return { termKey: fallbackKey, termLabel: term.name?.trim() || fallbackKey }
}

/**
 * 由教务成绩的 `courseYear`（如 `2025-2026`）与 `semester`（如 `1`、`2`、`秋`、`春`）
 * 推算与课表一致的规范化学期键与展示文案。
 */
export function normalizeTermFromGrade(courseYear: string, semester: string): NormalizedTermIdentity {
  const yMatch = /(\d{4})\D+(\d{4})/.exec(courseYear) ?? /(\d{4})/.exec(courseYear)
  const semRaw = semester.trim()
  const semNum =
    semRaw === '1' || /(?:^|\D)1(?:\D|$)|一|秋|上/.test(semRaw)
      ? '1'
      : semRaw === '2' || /(?:^|\D)2(?:\D|$)|二|春|下/.test(semRaw)
        ? '2'
        : semRaw === '3' || /(?:^|\D)3(?:\D|$)|三|暑|夏/.test(semRaw)
          ? '3'
          : semRaw

  if (yMatch) {
    const y1 = Number(yMatch[1])
    const y2 = yMatch[2] ? Number(yMatch[2]) : y1 + 1
    const yearPair = `${y1}-${y2}`
    const seasonLabel = semNum === '1' ? '秋' : semNum === '2' ? '春' : semNum === '3' ? '暑' : semRaw
    const termKey = semNum ? `${yearPair}-${semNum}` : yearPair
    const termLabel = seasonLabel ? `${yearPair} ${seasonLabel}` : yearPair
    return { termKey, termLabel }
  }
  const raw = [courseYear.trim(), semRaw].filter(Boolean).join('-') || 'unknown'
  return { termKey: raw, termLabel: raw }
}
