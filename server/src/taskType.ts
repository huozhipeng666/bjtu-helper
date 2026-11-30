/**
 * DDL 类型的服务端权威口径。
 *
 * 为什么需要单独一个模块、而不是把校验散在 index.ts 里：
 *   同一个判定要在三处用到 —— 创建/更新任务（validateTaskBody）、
 *   GET /api/tasks 的 type 筛选参数、以及把新类型登记进用户类型池。
 *   三处各写一遍正则，早晚会有一处漏改，表现是「表单能存、筛选报 400」
 *   这种只在特定操作序列下复现的问题。集中一份，改一处全部生效。
 *
 * ⚠️ 前端有一份等价实现：web/src/lib/taskType.ts。
 *   两边**故意**各写一份而不是共享：web workspace 的 tsconfig 只 include `src`，
 *   不允许从 server/src 拿代码；反过来 server 也不该依赖前端构建产物。
 *   改这里的规则（长度、字符集、内置键名）必须同步改那边，否则会出现
 *   「前端让填、后端拒绝」——用户只看到保存失败，看不出为什么。
 */

/** 内置类型：键名是存量数据的既有取值，只能加语义、不能改键 */
export const BUILTIN_TASK_TYPES = ['homework', 'exam', 'other'] as const
export type BuiltinTaskType = (typeof BUILTIN_TASK_TYPES)[number]

/** 自定义类型长度上限。与 tasks 表 CHECK（length(type) BETWEEN 1 AND 20）一致 */
export const MAX_TASK_TYPE_LEN = 20

/** 每个账号最多保留多少个自定义类型（防止筛选条变成一堵墙、库无界膨胀） */
export const MAX_TASK_TYPES = 20

export function isBuiltinTaskType(t: string): t is BuiltinTaskType {
  return (BUILTIN_TASK_TYPES as readonly string[]).includes(t)
}

/**
 * 允许的字符：各语言文字、数字、空格与少量分隔符。
 *
 * 为什么这么窄：type 会进 SQL 参数（安全上已参数化，但语义上仍应是标识）、
 * 进通知标题与日历事件标题（字符串拼接）、进 URL 查询参数（筛选）。
 * 放行引号 / 反斜杠 / 换行 / 控制字符会让这三个下游各自踩坑，
 * 而用户给 DDL 分类根本用不到它们。
 */
const ALLOWED = /^[\p{L}\p{N} _\-·&+/（）()]{1,20}$/u

/**
 * 归一化一个自定义类型名：可用则返回该值，非法返回 null。
 *
 * 只做三件确定的事：去首尾空白、把连续空白压成一个、校验长度与字符集。
 * **不做**「猜用户意图」的改写（比如全角转半角）——静默改写会让用户下次
 * 按自己输入的名字找不到刚才那条任务。
 */
export function normalizeCustomTaskType(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().replace(/\s+/g, ' ')
  if (!s) return null
  /* 按字符数（码点感知）而不是 UTF-16 长度：中文一个字算一个，
     不能因为 emoji / 增补平面字符被算成两个而误判超长。 */
  if ([...s].length > MAX_TASK_TYPE_LEN) return null
  /* 内置名不能被自定义占用：否则同一个 type 值会有两种展示口径，
     「作业」到底算内置还是用户自定义就说不清了。 */
  if (isBuiltinTaskType(s)) return null
  if (!ALLOWED.test(s)) return null
  return s
}

/**
 * 合法性判定：内置键名，或合法的自定义名。
 *
 * 注意 `s !== raw` 直接判非法：类型是**标识**不是自由文本，首尾空白一律不收。
 * 否则「 竞赛」和「竞赛」会变成两个不同的 type，筛选时互相看不见。
 */
export function isValidTaskType(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  if (raw !== raw.trim()) return false
  return isBuiltinTaskType(raw) || normalizeCustomTaskType(raw) !== null
}

/**
 * 把任意来源的列表洗成「可用的自定义类型列表」：去重、过滤内置名与非法项、
 * 保持首次出现的顺序（调用方据此表达「最近添加的排在后面」）。
 */
export function normalizeTaskTypeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    const t = normalizeCustomTaskType(item)
    if (!t || out.includes(t)) continue
    out.push(t)
    if (out.length >= MAX_TASK_TYPES) break
  }
  return out
}
