import type { TaskType } from '../types'

/**
 * DDL 类型：内置三种 + 用户自定义。
 *
 * 为什么 type 不再是封闭的 `'homework' | 'exam' | 'other'`：
 *   原来只有三档，用户想记「竞赛」「实验报告」「报销」就没地方放，只能全塞进
 *   「其他」——列表上三类任务看起来一模一样，DDL 的类型字段等于失效。
 *   现在 type 放宽成「任意短标签」，但**内置三种的英文键必须原样保留**：
 *   存量数据库里就是 homework/exam/other，服务端 CHECK、导入脚本、通知文案
 *   全都按它们分支。改键名等于全库迁移，收益为零，所以只加不改。
 *
 * 为什么前端的归一化要和 server/src/taskType.ts 一模一样：
 *   前端负责「输入时即时提示」，服务端才是权威校验。两边口径一旦漂移，就会出现
 *   「前端让填、后端 400」这种最难查的问题（用户只看到保存失败，看不出为什么）。
 *   两个文件里各写一份、注释互指，是刻意的：前端不能 import 服务端代码
 *   （打包进浏览器的是 web workspace，server/src 不在它的 tsconfig include 里）。
 */

/** 内置类型：键名不可改，只能追加语义（新增一律走自定义） */
export const BUILTIN_TASK_TYPES = ['homework', 'exam', 'other'] as const
export type BuiltinTaskType = (typeof BUILTIN_TASK_TYPES)[number]

/** 自定义类型长度上限：列表里是一个小 chip，太长会把整行撑开、把日期挤出去 */
export const MAX_TASK_TYPE_LEN = 20

/** 一个账号最多保留多少个自定义类型（防止类型池无限膨胀、筛选条变成一堵墙） */
export const MAX_TASK_TYPES = 20

const BUILTIN_LABEL: Record<string, string> = { homework: '作业', exam: '考试', other: '其他' }

export function isBuiltinTaskType(t: string): t is BuiltinTaskType {
  return (BUILTIN_TASK_TYPES as readonly string[]).includes(t)
}

/**
 * 类型 → 展示文案。
 *
 * 自定义类型直接原样显示（用户自己起的名字就是他想要的措辞），
 * 内置三种走中文映射；空值给 fallback（历史数据 type 可能缺失）。
 * `fallback` 默认「待办」：通知标题里「待办「高数作业」2 小时后截止」读起来通顺，
 * 列表里则统一用「其他」以外的中性词，不再出现 undefined。
 */
export function taskTypeLabel(type: string | null | undefined, fallback = '待办'): string {
  if (!type) return fallback
  return BUILTIN_LABEL[type] ?? type
}

/**
 * 允许的字符：各语言文字、数字、空格与少量分隔符。
 * 为什么不用「除控制字符外全放行」：type 会进 SQL 参数（安全）、进通知标题与
 * 日历事件标题（拼接）、进 URL 查询参数（筛选）。放行引号/反斜杠/换行会让
 * 这些下游各自踩坑，而用户起名根本用不到它们。
 */
const ALLOWED = /^[\p{L}\p{N} _\-·&+/（）()]{1,20}$/u

/**
 * 归一化一个自定义类型名：返回可用值，非法返回 null。
 *
 * 不做「猜用户想要什么」的修补（比如把全角括号换成半角）——静默改写会让用户
 * 下次按自己输入的名字找不到。只做三件确定的事：去首尾空白、把连续空白压成一个、
 * 校验长度与字符集。
 */
export function normalizeCustomTaskType(raw: string): string | null {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ')
  if (!s) return null
  if (s.length > MAX_TASK_TYPE_LEN) return null
  if (isBuiltinTaskType(s)) return null // 内置名不能被自定义占用，否则展示会串
  if (!ALLOWED.test(s)) return null
  return s
}

/** 服务端 / 前端共用的合法性判定：内置名或合法的自定义名 */
export function isValidTaskType(raw: unknown): raw is TaskType {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  if (s !== raw) return false // 首尾空白一律不收：类型是标识，不是自由文本
  return isBuiltinTaskType(s) || normalizeCustomTaskType(s) !== null
}

/**
 * 把任意来源（设置里的类型池、已有任务）的列表洗成「可用的自定义类型列表」。
 * 顺序保持首次出现顺序（最近用的排在后面由调用方决定），去重、过滤内置名。
 */
export function normalizeTaskTypeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const t = normalizeCustomTaskType(item)
    if (!t || out.includes(t)) continue
    out.push(t)
    if (out.length >= MAX_TASK_TYPES) break
  }
  return out
}

/** 类型选项：内置三种在前（固定顺序），自定义在后（按池子顺序） */
export function buildTaskTypeOptions(custom: readonly string[], current?: string): { value: string; label: string }[] {
  const list = normalizeTaskTypeList(custom)
  /* 正在编辑的任务若带一个不在池子里的自定义类型（比如别处导入的），
     把它补进选项，否则打开表单会看不到当前值、一保存就被悄悄改掉 */
  if (current && !isBuiltinTaskType(current) && !list.includes(current)) list.push(current)
  return [
    ...BUILTIN_TASK_TYPES.map((t) => ({ value: t as string, label: taskTypeLabel(t) })),
    ...list.map((t) => ({ value: t, label: t }))
  ]
}
