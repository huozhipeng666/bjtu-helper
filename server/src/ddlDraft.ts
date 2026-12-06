/**
 * 课程平台作业 / 物理在线作业 → DDL（tasks）的**转换规则**。
 *
 * ## 为什么单独一层（与 labToSchedule.ts 并列）
 *
 * 实验 → 课表要换算"第几周、第几大节"（规则复杂，见 labToSchedule.ts）；
 * 作业 → DDL 没有课表那一半，但有两处同样容易出错的地方，都必须集中在这里：
 *   ① **截止时间的解析**：课程平台给的是 `2026-10-07 23:00:00` 这种本地墙上时间字符串，
 *      物理在线给的是 epoch 秒。两者都不能用 `toISOString()` 换算 —— 东八区会整体差 8 小时，
 *      表现为 DDL 提前/推后 8 小时，而页面看起来一切正常。
 *   ② **标题前缀**：「取消导入」靠前缀反查（courses / tasks 表里没有来源列），
 *      前缀必须与写入时逐字一致，否则撤不回来。
 *
 * ## 与实验的语义差别（别照抄 labToSchedule）
 *
 * 实验的 DDL 取实验**开始**时刻（提醒要在进实验室之前响）；作业取**截止**时刻 ——
 * 作业的 DDL 存在的意义就是"别错过提交"，取开始时间毫无用处。
 *
 * ⚠️ 本文件**刻意不 import './db.js'**（与 labToSchedule.ts 同一约束）：
 *    测试脚本要直接 import 它，而 db.js 一被 import 就会打开数据库文件。
 */
import type { Priority, TaskType } from './types.js'

/**
 * 支持「导入 DDL」的来源。与 AccountPlatform 无关，故另起一套。
 * citel 于 2026-12-02 加入（CITEL 作业转 DDL），2026-12-06 起启动后台同步
 * 也会顺带把 CITEL 作业转成 DDL。
 */
export type DdlSource = 'homework' | 'phyvlab' | 'citel'

/** 来源中文名（用于 DDL 标题前缀，让用户在 DDL 列表里一眼看出这是导入的） */
export const DDL_SOURCE_LABEL: Record<DdlSource, string> = {
  homework: '课程平台作业',
  phyvlab: '物理在线',
  /* 叫「CITEL 作业」而不是「课程平台作业」：后者已被智慧课程平台（bksy）占用，
     两个来源在 DDL 列表里必须一眼分得清，否则用户不知道该去哪个站交。
     ⚠️ 前缀之间不能互为前缀（取消导入靠 instr 前缀匹配），这三者开头都不同，安全。 */
  citel: 'CITEL 作业'
}

/** 标题里「来源标签」与作业名之间的分隔符 */
export const DDL_TITLE_SEP = ' · '

/**
 * DDL 标题的**固定前缀**（`课程平台作业 · ` / `物理在线 · `）。
 *
 * 「取消导入」靠它反查 —— tasks 表里没有「来源」列，而前缀是 `ddlTitle()` 保证会加的。
 * 按前缀而不是按"当前快照里的作业逐条算键"：平台那边把作业删掉之后快照里就没有了，
 * 算不出键，那些行会永远留在 DDL 里。
 */
export function ddlTitlePrefix(source: DdlSource): string {
  return `${DDL_SOURCE_LABEL[source] ?? '平台作业'}${DDL_TITLE_SEP}`
}

/** 标题：`课程平台作业 · 高等数学 · 第一次作业`（课程名可能为空，此时退化为两段） */
export function ddlTitle(source: DdlSource, courseName: string, title: string): string {
  const clean = (s: string) => (s ?? '').replace(/\s+/g, ' ').trim()
  /* ⚠️ 这里用**标签**而不是 `ddlTitlePrefix()`：后者自带结尾的 " · "，
     拼进来再 join 会得到 `课程平台作业 · · 高等数学`（中间多一个分隔符）。
     strip 掉它又容易漏，干脆从标签起拼。 */
  const parts: string[] = [DDL_SOURCE_LABEL[source] ?? '平台作业']
  const course = clean(courseName)
  if (course) parts.push(course)
  const name = clean(title)
  if (name) parts.push(name)
  return parts.join(DDL_TITLE_SEP)
}

/**
 * DDL 草稿。字段是 `tasks` 表的子集（与 labToSchedule.LabTaskDraft 结构兼容：
 * 那边的 type='other' / priority='medium' 都能塞进这里的联合类型）。
 */
export interface DdlTaskDraft {
  title: string
  type: TaskType
  /** YYYY-MM-DD */
  dueDate: string
  /** HH:mm；空串 = 只知道日期 */
  dueTime: string
  priority: Priority
  notes: string
  /**
   * 外部来源关联键（2026-12-06）：`homework:<id>` / `phyvlab:<id>` / `citel:<id>`。
   * 自动同步靠它精准定位"平台已提交 → 该自动完成哪条 DDL"；手动导入也写上，
   * 让「取消导入」能优先按来源键删，而不是只靠标题前缀猜。
   * 空串/未传 = 无可靠来源 id（存量草稿、用户手动建的 DDL）。
   */
  sourceKey?: string
}

/** 外部来源键的统一构造，避免各处格式漂移 */
export function ddlSourceKey(source: DdlSource, id: string | number): string {
  return `${source}:${String(id)}`
}

/** DDL 去重键：标题 + 日期 + 时间（与 labToSchedule.taskDedupeKey 同一个定义） */
export function ddlDedupeKey(d: Pick<DdlTaskDraft, 'title' | 'dueDate' | 'dueTime'>): string {
  return `${d.title}|${d.dueDate}|${d.dueTime}`
}

/* ---------------- 截止时间解析 ---------------- */

const STAMP_RE = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2})?)?/

/**
 * 平台给出的「本地墙上时间」字符串 → `{ dateISO, time }`。
 *
 * 接受 `2026-10-07`、`2026-10-07 23:00`、`2026-10-07 23:00:00`、`2026-10-07T23:00:00`。
 * **不做任何时区换算** —— 平台显示 23:00 截止，DDL 就该是 23:00。
 * 解析不出来返回 null，由调用方如实告知用户，而不是猜一个时间。
 */
export function parseLocalStamp(raw: string): { dateISO: string; time: string } | null {
  const m = STAMP_RE.exec((raw ?? '').trim())
  if (!m) return null
  return { dateISO: m[1], time: m[2] ?? '' }
}

/**
 * epoch 秒 → UTC+8 的 `{ dateISO, time }`。
 *
 * 物理在线的 `dueTimestamp` 是绝对时刻（epoch 秒），而学校在东八区 —— 用 UTC+8
 * 取值而不是 `new Date(sec*1000)` 的本地取值：服务器可能跑在 UTC 上（线上就是），
 * 那样会整体偏 8 小时。同一口径见 labToSchedule.labDateISO。
 */
export function epochToLocalStamp(sec: number): { dateISO: string; time: string } | null {
  if (!Number.isFinite(sec) || sec <= 0) return null
  const d = new Date((sec + 8 * 3600) * 1000)
  if (Number.isNaN(d.getTime())) return null
  const p = (n: number) => String(n).padStart(2, '0')
  return {
    dateISO: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
  }
}

/* ---------------- 两个来源各自的草稿构造 ---------------- */

/** 构造结果：成功给 draft，失败给**原因**（前端原样展示，不猜） */
export type DdlDraftResult = { draft: DdlTaskDraft } | { draft: null; reason: string }

/** 课程平台作业里本模块用得上的字段（结构上兼容 homework.HomeworkView） */
export interface HomeworkEntry {
  courseName: string
  title: string
  /** 平台原始格式，如 `2026-10-07 23:00:00`；空串 = 平台没给截止时间 */
  endTime: string
  /** 0=作业 1=课程设计 2=实验报告 */
  homeworkType: number
}

const HOMEWORK_TYPE_LABEL: Record<number, string> = { 0: '作业', 1: '课程设计', 2: '实验报告' }

/**
 * 一条课程平台作业对应的 DDL。
 *
 * 截止时间 = 平台给的 `endTime`（作业的 DDL 就是"别错过提交"，取开始时间毫无意义）。
 * 平台没给截止时间时**不生成**：`tasks.due_date` 是 NOT NULL，编一个日期比不加更糟 ——
 * 用户会以为那条 DDL 是真的。
 */
export function buildHomeworkDdlDraft(h: HomeworkEntry): DdlDraftResult {
  const stamp = parseLocalStamp(h.endTime)
  if (!stamp) {
    return { draft: null, reason: h.endTime.trim() ? '截止时间无法识别' : '平台未给出截止时间' }
  }
  const typeLabel = HOMEWORK_TYPE_LABEL[h.homeworkType] ?? '作业'
  const bits: string[] = [`来源：智慧课程平台（${typeLabel}）`]
  const course = h.courseName.trim()
  if (course) bits.push(`课程：${course}`)
  bits.push(`截止：${stamp.dateISO}${stamp.time ? ` ${stamp.time}` : ''}`)
  return {
    draft: {
      title: ddlTitle('homework', h.courseName, h.title),
      type: 'homework',
      dueDate: stamp.dateISO,
      dueTime: stamp.time,
      priority: 'medium',
      notes: bits.join('｜')
    }
  }
}

/** 物理在线（Moodle）作业里本模块用得上的字段（结构上兼容 platformPhyvlab.PhyVlabActivity） */
export interface PhyVlabEntry {
  courseName: string
  title: string
  /** 截止时刻（epoch 秒）；null = 平台没给截止时间 */
  dueTimestamp: number | null
}

/** 一条物理在线作业对应的 DDL。截止时间取 `dueTimestamp`，解析不出则不生成 */
export function buildPhyVlabDdlDraft(a: PhyVlabEntry): DdlDraftResult {
  if (a.dueTimestamp === null || a.dueTimestamp === undefined) {
    return { draft: null, reason: '平台未给出截止时间' }
  }
  const stamp = epochToLocalStamp(a.dueTimestamp)
  if (!stamp) return { draft: null, reason: '截止时间无法识别' }

  const bits: string[] = ['来源：物理在线（Moodle）']
  const course = a.courseName.trim()
  if (course) bits.push(`课程：${course}`)
  bits.push(`截止：${stamp.dateISO} ${stamp.time}`)
  return {
    draft: {
      title: ddlTitle('phyvlab', a.courseName, a.title),
      type: 'homework',
      dueDate: stamp.dateISO,
      dueTime: stamp.time,
      priority: 'medium',
      notes: bits.join('｜')
    }
  }
}

/* ---------------- CITEL（Moodle）作业 ---------------- */

/** CITEL 作业里本模块用得上的字段（结构上兼容 platformCitel.CitelTask） */
export interface CitelDdlEntry {
  /** 平台模块 id（Moodle 的 cmid），同一作业在多次同步之间稳定 */
  id: number
  courseName: string
  title: string
  /** 正式截止时刻（epoch 秒）；注意这是 platformCitel.parseCitelTime 按 UTC+8 换算好的 */
  dueTime: number | null
  /** 平台侧的提交状态；true 的作业不该再产生 DDL（见 buildCitelDdlDraft 的说明） */
  submitted: boolean
}

/**
 * 一条 CITEL 作业对应的 DDL。
 *
 * ## 时间口径（本功能最容易出错的地方）
 *
 * CITEL 页面上写的是「2026-12-05 23:59」这种**东八区墙上时间**，
 * `platformCitel.parseCitelTime()` 已经把它换算成 epoch 秒。
 * 这里必须用 `epochToLocalStamp()` 按 UTC+8 换回来，**不能**用
 * `new Date(sec*1000).toISOString()` —— 线上服务器跑在 UTC，那样会整体偏 8 小时，
 * 而 DDL 列表看起来完全正常，用户要到那天晚上才发现已经过期。
 *
 * 秒会被截到分钟（tasks.due_time 只有 HH:mm）：23:59:59 → 23:59。
 * 方向是**提前**，宁可早提醒 59 秒，也不能让提醒落在截止之后。
 *
 * ## 已提交的作业
 *
 * `submitted=true` 的作业不再生成 DDL：它的截止时间对学生已经没有约束力，
 * 导进去只会让 DDL 列表多一条永远不会做的过期条目。这里返回 null 而不是让调用方
 * 自己判断，是为了让规则只存在一处（测试也只测这一处）。
 */
export function buildCitelDdlDraft(t: CitelDdlEntry): DdlDraftResult {
  if (t.submitted) return { draft: null, reason: '已提交，无需提醒' }
  if (t.dueTime === null || t.dueTime === undefined) {
    return { draft: null, reason: '平台未给出截止时间' }
  }
  const stamp = epochToLocalStamp(t.dueTime)
  if (!stamp) return { draft: null, reason: '截止时间无法识别' }

  const bits: string[] = ['来源：CITEL（Moodle）']
  const course = t.courseName.trim()
  if (course) bits.push(`课程：${course}`)
  bits.push(`截止：${stamp.dateISO} ${stamp.time}`)
  /* 带上模块 id：用户反馈「时间不对」时，能直接定位到 CITEL 里的哪一条，
     不必靠标题去猜（同名作业在多个课程里都可能存在）。 */
  bits.push(`作业ID：${t.id}`)
  return {
    draft: {
      title: ddlTitle('citel', t.courseName, t.title),
      type: 'homework',
      dueDate: stamp.dateISO,
      dueTime: stamp.time,
      priority: 'medium',
      notes: bits.join('｜')
    }
  }
}
