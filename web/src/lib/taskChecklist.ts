/**
 * 任务内轻量 Checklist（基于现有 `tasks.notes` 文本字段，零表迁移）。
 *
 * 约定语法：Markdown 任务列表行 `- [ ] 步骤` / `- [x] 步骤`。
 * 所有非复选框行（普通备注、链接、作业同步溯源标记如 `hw:up_id=...`）原样保留。
 */

export interface ChecklistItem {
  /** 在 notes 按行拆分数组中的下标（0-based） */
  lineIndex: number
  checked: boolean
  text: string
}

export interface ParsedChecklist {
  items: ChecklistItem[]
  doneCount: number
  totalCount: number
}

const CHECKBOX_LINE_RE = /^(\s*)-\s*\[([ xX])\]\s+(.+)$/

/** 常见学习任务的快捷步骤模板 */
export const CHECKLIST_TEMPLATES: { label: string; steps: string[] }[] = [
  { label: '实验报告三步', steps: ['预习实验原理', '完成实验并记录数据', '撰写并提交报告'] },
  { label: '大作业拆分', steps: ['梳理需求与资料', '完成核心实现', '自测检查并提交'] }
]

/**
 * 解析任务备注中的 Checklist 子步骤。
 * 快速跳过不含 `[` 的普通备注，降低长列表渲染时的扫描开销。
 */
export function parseNotesChecklist(notes: string | null | undefined): ParsedChecklist {
  if (!notes || !notes.includes('[')) {
    return { items: [], doneCount: 0, totalCount: 0 }
  }
  const lines = notes.split(/\r?\n/)
  const items: ChecklistItem[] = []
  let doneCount = 0
  for (let i = 0; i < lines.length; i++) {
    const m = CHECKBOX_LINE_RE.exec(lines[i])
    if (!m) continue
    const checked = m[2].toLowerCase() === 'x'
    const text = m[3].trim()
    if (!text) continue
    if (checked) doneCount++
    items.push({ lineIndex: i, checked, text })
  }
  return { items, doneCount, totalCount: items.length }
}

/** 切换指定行复选框的完成状态，保留原有换行符风格与其他文本行 */
export function toggleChecklistLine(notes: string, lineIndex: number): string {
  const eol = notes.includes('\r\n') ? '\r\n' : '\n'
  const lines = notes.split(/\r?\n/)
  const target = lines[lineIndex]
  if (target === undefined) return notes
  const m = CHECKBOX_LINE_RE.exec(target)
  if (!m) return notes
  const nextMark = m[2].toLowerCase() === 'x' ? ' ' : 'x'
  lines[lineIndex] = `${m[1]}- [${nextMark}] ${m[3]}`
  return lines.join(eol)
}

/** 追加单条或若干条未完成的 Checklist 步骤，不覆盖已有备注 */
export function appendChecklistItems(notes: string, steps: readonly string[]): string {
  const cleaned = steps.map((s) => s.trim()).filter(Boolean)
  if (cleaned.length === 0) return notes
  const eol = notes.includes('\r\n') ? '\r\n' : '\n'
  const additions = cleaned.map((s) => `- [ ] ${s}`).join(eol)
  const trimmedEnd = notes.replace(/[\r\n]+$/, '')
  if (!trimmedEnd) return additions
  return `${trimmedEnd}${eol}${additions}`
}

/** 按行号删除一条 Checklist，保留其余内容 */
export function removeChecklistLine(notes: string, lineIndex: number): string {
  const eol = notes.includes('\r\n') ? '\r\n' : '\n'
  const lines = notes.split(/\r?\n/)
  if (lineIndex < 0 || lineIndex >= lines.length) return notes
  lines.splice(lineIndex, 1)
  return lines.join(eol)
}

/** 分离 notes 中的非复选框文本行，供详情弹窗在清单下方独立展示补充备注 */
export function extractPlainNoteLines(notes: string | null | undefined): string {
  if (!notes) return ''
  const lines = notes.split(/\r?\n/)
  const plain = lines.filter((line) => !CHECKBOX_LINE_RE.test(line))
  return plain.join('\n').trim()
}
