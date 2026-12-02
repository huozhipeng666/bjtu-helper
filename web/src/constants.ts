import type { FeedbackStatus, FeedbackType, Priority, Urgency } from './types'

export const COURSE_COLORS = [
  '#4f7cff', '#ff6b6b', '#20c997', '#ffa94d', '#845ef7',
  '#f783ac', '#12b886', '#ffd43b', '#4dabf7', '#e8590c'
]

export const URGENCY_LABEL: Record<Urgency, string> = {
  overdue: '已逾期',
  today: '今天截止',
  tomorrow: '明天截止',
  thisWeek: '本周',
  upcoming: ''
}

/**
 * 空闲课表：一个用户最多能加入的群组数（与 server/src/share.ts 的 MAX_GROUPS_PER_USER 一致）。
 * 前端用它做「已达上限」的提示与按钮禁用，服务端才是真正的拦截 —— 改这里不会放宽限制。
 */
export const MAX_GROUPS_PER_USER = 20

/**
 * DDL 类型的展示文案统一走 `lib/taskType.ts` 的 `taskTypeLabel()`。
 *
 * 这里原来有个 `TYPE_LABEL: Record<TaskType, string>` 三值映射表，2026-11-09 删掉：
 * type 放宽成「内置三种 ∪ 自定义标签」后，任何 Record 查表都会对自定义值返回
 * undefined（渲染成空白，或被 `?? '其他'` 悄悄改成错的分类）。
 * 改成函数后自定义值原样显示、内置值走中文映射，且**只有一处**口径。
 */

export const PRIORITY_LABEL: Record<Priority, string> = {
  high: '高',
  medium: '中',
  low: '低'
}

export const PRIORITY_COLOR: Record<Priority, string> = {
  high: '#e5484d',
  medium: '#f5a623',
  low: '#9ca3af'
}

/** #rrggbb -> rgba(r,g,b,a) */
export function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/* ---------------- 反馈工单 ---------------- */

/** 与 server/src/feedback.ts 的 FEEDBACK_TYPE_LABEL 保持一致 */
export const FEEDBACK_TYPE_LABEL: Record<FeedbackType, string> = {
  bug: 'Bug 报错',
  suggestion: '功能建议',
  consult: '使用咨询',
  other: '其他'
}

/** 类型选择器上的引导文案（帮用户选对分类，比只给一个名词更有效） */
export const FEEDBACK_TYPE_HINT: Record<FeedbackType, string> = {
  bug: '功能出错、页面异常、数据不对',
  suggestion: '希望增加或改进某个功能',
  consult: '不知道怎么用、想找人问问',
  other: '以上都不太合适'
}

export const FEEDBACK_STATUS_LABEL: Record<FeedbackStatus, string> = {
  pending: '待处理',
  replied: '已回复',
  closed: '已关闭'
}

/* ---------------- 课程与授课教师评价（与 server/src/evaluations.ts 同源） ---------------- */

export const COURSE_EVAL_TAGS = [
  '硬核干货',
  '实用性强',
  '内容前沿',
  '入门友好',
  '任务适中',
  '作业偏多',
  '实验耗时',
  '水课省心',
  '适合跨专业',
  '期末闭卷',
  '大作业结课',
  '考核透明'
] as const

export const TEACHER_EVAL_TAGS = [
  '讲课清晰',
  '逻辑严谨',
  '板书/PPT好',
  '互动充分',
  '答疑耐心',
  '温和友善',
  '严格考勤',
  '不怎么点名',
  '捞人给力',
  '给分大方',
  '给分严格',
  '考前划重点'
] as const

export const EVAL_MAX_TAGS = 5
export const EVAL_MAX_COMMENT = 500
export const EVAL_MAX_REPORT_DETAIL = 200
export const EVAL_MAX_MODERATION_NOTE = 200

export const REPORT_REASON_LABELS: Record<'abuse' | 'privacy' | 'spam' | 'inaccurate' | 'other', string> = {
  abuse: '辱骂或人身攻击',
  privacy: '包含个人隐私信息',
  spam: '广告或违规导流',
  inaccurate: '严重失实或恶意刷评',
  other: '其他违规内容'
}

export const SCORE_BAND_LABEL: Record<'90+' | '80-89' | '70-79' | '60-69' | '<60' | 'level', string> = {
  '90+': '成绩 90+',
  '80-89': '成绩 80–89',
  '70-79': '成绩 70–79',
  '60-69': '成绩 60–69',
  '<60': '成绩 <60',
  level: '等级制成绩'
}

export const EVAL_STATUS_LABEL: Record<'visible' | 'auto_hidden' | 'admin_hidden', string> = {
  visible: '公开中',
  auto_hidden: '举报自动折叠',
  admin_hidden: '管理员已下架'
}
