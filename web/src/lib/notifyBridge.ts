/* ============================================================
   手机通知（课程 + DDL）：网页算时间、原生只负责响
   ============================================================

   为什么是"网页算、原生响"（和小组件 lib/widgetBridge.ts 同一个理由）：
   - 登录 token 只在 WebView 的 localStorage 里，原生侧拿不到，自己拉接口不现实；
   - 「这周上不上课（单双周 / 放假周 / 离散周）、第几节几点开始、DDL 提前多久提醒」
     这些口径网页已经算得很清楚（lib/weeks.ts、lib/icsExport.ts 的 effectiveWeeks、
     server 的周次表映射）。把**算好的绝对时刻**推过去，原生零业务逻辑，
     两边永远不会因为口径不一致而提醒错。

   原生侧暴露的桥（Android 实现见 android-shell/.../MainActivity.java 的 BjtuNotifyBridge）：
     window.BjtuNotify = {
       sync(planJson): string          // {"ok":true,"count":N,"granted":true,"exact":true,"reason":""}
       permissionState(): string       // 'granted' | 'denied' | 'blocked' | 'unsupported'
       requestPermission(): string     // 'granted' | 'pending' | 'blocked' | 'unsupported'
       exactAlarmState(): string       // 'granted' | 'denied'
       openExactAlarmSettings(): bool  // Android 12+「闹钟和提醒」授权页
       openNotificationSettings(): bool
       test(): bool                    // 立刻发一条（让用户确认"真的能响"）
       plannedCount(): number
       lastSyncAt(): number            // epoch ms，0 = 从未同步
       cancelAll(): void
     }

   计划契约（v1，原生侧未知字段一律忽略 —— 网页先升级不会炸老壳）：
   {
     v: 1,
     reminders: [
       { id, title, body, at }            // at = 绝对 epoch 毫秒（本地时区算好）
     ]
   }
   本项目**不使用** repeatDays / until（原生支持，但我们的周次口径里有放假周与离散周，
   用 FREQ=WEEKLY 式的"每周重复"会放错，见下方 expandCourseReminders 的注释）。

   时效性模型（重要）：
   - 推送是**整包替换**：网页每次重算未来 N 周，原生全量重排；
   - 只在「启动 / 登录态变化 / 数据变更」时推一次，不做后台轮询；
   - 用户长期不开 App：最后一次推送覆盖的窗口（COURSE_LOOKAHEAD_WEEKS）用完后，
     提醒会静默停止 —— 这是"本地闹钟"的固有代价，所以设置页必须写明
     「多久没打开过 App 需要再打开一次」。
   ============================================================ */

import type { Course, Period, Semester, Task } from '../types'
import { effectiveWeeks } from './icsExport'
import { taskTypeLabel } from './taskType'

/** 一次计划里最多排多少条 —— 与原生 NotifyScheduler.MAX_REMINDERS 保持一致 */
export const MAX_PLAN_REMINDERS = 400

/** 课程提醒往后排几周。8 周 ≈ 160 条课程提醒，加上 DDL 仍在 400 的上限内 */
export const COURSE_LOOKAHEAD_WEEKS = 8

/** DDL 只看未来这么多天（再远的 DDL 反正会随下次打开 App 重排） */
export const TASK_LOOKAHEAD_DAYS = 90

/** 一条提醒（推给原生的最小单元） */
export interface NotifyReminder {
  /** 稳定 id：同一条提醒重推时原生按 id 派生 requestCode，不会越推越多 */
  id: string
  title: string
  body: string
  /** 绝对 epoch 毫秒（本地时区算好的触发时刻） */
  at: number
}

export interface NotifyPlan {
  v: 1
  reminders: NotifyReminder[]
}

/* ============================================================
   用户偏好（存本地，不上传服务器）
   ============================================================
   为什么不上服务端：它只影响这一台手机上闹钟怎么排，换设备本来就该重新选一次；
   而且这些开关要能离线改（在飞机上关掉提醒也该立刻生效）。 */
export interface NotifyPrefs {
  /** 总开关：关掉即 cancelAll（不是"排了但不响"，是真的把闹钟撤掉） */
  enabled: boolean
  /** 课程提前多少分钟提醒；0 = 不提醒课程 */
  courseLeadMinutes: number
  /** DDL 提前多少分钟的若干档（升序、去重；空数组 = 不提醒 DDL） */
  ddlLeadMinutes: number[]
  /** 只有截止日期、没有时间的 DDL：在当天几点提醒（默认 20:00，避免半夜响） */
  allDayAt: string
}

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  enabled: false,
  courseLeadMinutes: 15,
  /* 两档：前一天同一时刻（给要提前一天准备的作业），以及前 2 小时（临门一脚）。
     参照 lib/calendarBridge.ts 的 REMIND_TIMED=120 / REMIND_ALLDAY=720，口径一致。 */
  ddlLeadMinutes: [1440, 120],
  allDayAt: '20:00'
}

const PREFS_KEY = 'bjtu.notify.prefs'

export function readNotifyPrefs(): NotifyPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_NOTIFY_PREFS }
    const o: unknown = JSON.parse(raw)
    if (!o || typeof o !== 'object') return { ...DEFAULT_NOTIFY_PREFS }
    const v = o as Partial<NotifyPrefs>
    const leads = Array.isArray(v.ddlLeadMinutes)
      ? [...new Set(v.ddlLeadMinutes.filter((n): n is number => typeof n === 'number' && n > 0 && n <= 7 * 1440))].sort((a, b) => a - b)
      : DEFAULT_NOTIFY_PREFS.ddlLeadMinutes
    return {
      enabled: v.enabled === true,
      courseLeadMinutes:
        typeof v.courseLeadMinutes === 'number' && v.courseLeadMinutes >= 0 && v.courseLeadMinutes <= 240
          ? v.courseLeadMinutes
          : DEFAULT_NOTIFY_PREFS.courseLeadMinutes,
      ddlLeadMinutes: leads,
      allDayAt: typeof v.allDayAt === 'string' && /^\d{1,2}:\d{2}$/.test(v.allDayAt) ? v.allDayAt : DEFAULT_NOTIFY_PREFS.allDayAt
    }
  } catch {
    /* 隐私模式 / 坏数据：退回默认值，不影响功能 */
    return { ...DEFAULT_NOTIFY_PREFS }
  }
}

export function writeNotifyPrefs(p: NotifyPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p))
  } catch {
    /* 写不了就不记；本次会话内的开关仍生效（由调用方持有 state） */
  }
}

/* ============================================================
   桥探测
   ============================================================ */

interface BjtuNotifyBridge {
  sync: (planJson: string) => string
  permissionState?: () => string
  requestPermission?: () => string
  exactAlarmState?: () => string
  openExactAlarmSettings?: () => boolean
  openNotificationSettings?: () => boolean
  test?: () => boolean
  plannedCount?: () => number
  lastSyncAt?: () => number
  cancelAll?: () => void
}

declare global {
  interface Window {
    BjtuNotify?: BjtuNotifyBridge
  }
}

function bridge(): BjtuNotifyBridge | undefined {
  if (typeof window === 'undefined') return undefined
  const b = window.BjtuNotify
  return b && typeof b.sync === 'function' ? b : undefined
}

/** 是否运行在支持系统通知的壳里（浏览器 / 老壳里为 false，整套逻辑 no-op） */
export function hasNotifyBridge(): boolean {
  return !!bridge()
}

export type NotifyPermission = 'granted' | 'denied' | 'blocked' | 'unsupported' | 'unknown'

/**
 * 申请权限的返回：比静态度量多一个 `pending`（系统框已弹出、用户还没点）。
 *
 * 为什么不把 pending 并进 NotifyPermission：权限状态本身没有"正在问"这一态，
 * 合成一个类型会让 permissionState() 的调用方被迫处理一个永不可能的分支。
 */
export type NotifyRequestResult = NotifyPermission | 'pending'

export function notifyPermissionState(): NotifyPermission {
  const b = bridge()
  if (!b || typeof b.permissionState !== 'function') return 'unknown'
  try {
    const s = b.permissionState()
    return s === 'granted' || s === 'denied' || s === 'blocked' || s === 'unsupported' ? s : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * 申请通知权限（Android 13+ 的运行时权限）。**必须由用户手势触发**，
 * 否则系统会直接拒绝且不弹框 —— 所以只能挂在"打开开关"这个动作上。
 *
 * 返回值：
 *   granted  已授权（可能本来就有）
 *   pending  系统框已弹出，等用户点
 *   blocked  问过且系统不再弹（只能去设置里开）
 *   unsupported  系统版本没有这个权限（≤ Android 12，天生可发）
 */
export function requestNotifyPermission(): NotifyRequestResult {
  const b = bridge()
  if (!b || typeof b.requestPermission !== 'function') return 'unknown'
  try {
    const s = b.requestPermission()
    return s === 'granted' || s === 'pending' || s === 'blocked' || s === 'unsupported' ? s : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** 精确闹钟权限（Android 12+）。没有它提醒会在 ±10 分钟的窗口内到达 */
export function exactAlarmState(): 'granted' | 'denied' | 'unknown' {
  const b = bridge()
  if (!b || typeof b.exactAlarmState !== 'function') return 'unknown'
  try {
    const s = b.exactAlarmState()
    return s === 'granted' || s === 'denied' ? s : 'unknown'
  } catch {
    return 'unknown'
  }
}

export function openExactAlarmSettings(): boolean {
  const b = bridge()
  if (!b || typeof b.openExactAlarmSettings !== 'function') return false
  try {
    return b.openExactAlarmSettings() === true
  } catch {
    return false
  }
}

/** 跳到本应用的通知设置页（权限被永久拒绝后的唯一出路） */
export function openNotifySettings(): boolean {
  const b = bridge()
  if (!b || typeof b.openNotificationSettings !== 'function') return false
  try {
    return b.openNotificationSettings() === true
  } catch {
    return false
  }
}

/** 立刻发一条测试通知。返回 false 表示没权限（或不在壳里） */
export function sendTestNotification(): boolean {
  const b = bridge()
  if (!b || typeof b.test !== 'function') return false
  try {
    return b.test() === true
  } catch {
    return false
  }
}

/** 当前已排上的提醒条数（设置页显示"已排 N 条"） */
export function plannedReminderCount(): number {
  const b = bridge()
  if (!b || typeof b.plannedCount !== 'function') return 0
  try {
    const n = b.plannedCount()
    return typeof n === 'number' && n > 0 ? n : 0
  } catch {
    return 0
  }
}

export function lastNotifySyncAt(): number {
  const b = bridge()
  if (!b || typeof b.lastSyncAt !== 'function') return 0
  try {
    const n = b.lastSyncAt()
    return typeof n === 'number' && n > 0 ? n : 0
  } catch {
    return 0
  }
}

/** 撤掉全部闹钟（关开关时调用）。计划本身也由原生清掉 */
export function cancelAllNotifications(): void {
  const b = bridge()
  if (!b || typeof b.cancelAll !== 'function') return
  try {
    b.cancelAll()
  } catch {
    /* 静默：关开关失败最多是"少响几条"，不该弹错误 */
  }
}

/* ============================================================
   时间换算
   ============================================================ */

const DAY_MS = 86400000

function addDays(d: Date, days: number): Date {
  const x = new Date(d)
  x.setDate(x.getDate() + days)
  return x
}

function withTime(day: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map((x) => parseInt(x, 10))
  const d = new Date(day)
  d.setHours(Number.isFinite(h) ? h : 0, Number.isFinite(m) ? m : 0, 0, 0)
  return d
}

export function fmtISODate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 第 N 教学周的周一。
 *
 * ⚠️ 为什么不能只按「开学日 + 7×(N-1)」线性推算：学校放假那一周教务/平台会
 *    **整周跳过**（不排课、也不算教学周），线性推算在放假之后会整体错位一周 ——
 *    表现就是"国庆之后的课全部提前/延后一周上课"。所以优先查显式周次表
 *    （Semester.weeks 里 week === N 的那一行的 beginDate），表里没有才回退线性。
 *    这与 server/src/date.ts 的 resolveSemesterWeek 是同一口径。
 */
export function weekMondayOf(semester: Semester, week: number): Date {
  const table = semester.weeks
  if (Array.isArray(table) && table.length > 0) {
    const row = table.find((w) => w.week === week && typeof w.beginDate === 'string')
    if (row) return new Date(`${row.beginDate}T00:00:00`)
  }
  const d = new Date(`${semester.startDate}T00:00:00`)
  d.setDate(d.getDate() + (week - 1) * 7)
  return d
}

/** 节次 → 起止 HH:mm。找不到返回 null（宁可不排，也不按 00:00 猜） */
function periodTime(p: Period | undefined): string | null {
  if (!p || !/^\d{1,2}:\d{2}$/.test(p.start)) return null
  return p.start
}

/** 人类可读的提前量：1440 → "1 天"，120 → "2 小时"，15 → "15 分钟" */
export function leadLabel(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  if (m === 0) return '准时'
  if (m % 1440 === 0) return `${m / 1440} 天`
  if (m % 60 === 0) return `${m / 60} 小时`
  return `${m} 分钟`
}

/* DDL 类型前缀：统一走 taskTypeLabel（见 lib/taskType.ts）。
   原先这里是一份独立的 `{homework:'作业',exam:'考试',other:'待办'}` —— 与列表页的
   「其他」口径其实并不一致，且对自定义类型只能退化成 'DDL'。
   现在两处统一：内置走中文映射，自定义原样显示，通知标题里也能看到「竞赛「校赛报名」…」。 */

/* ============================================================
   计划生成
   ============================================================ */

export interface NotifyPlanInput {
  courses: Course[]
  tasks: Task[]
  periods: Period[]
  semester: Semester
  prefs: NotifyPrefs
  /** 当前时刻（测试用；默认 Date.now()） */
  now?: number
}

export interface NotifyPlanResult {
  plan: NotifyPlan
  /** 课程提醒条数 */
  courseCount: number
  /** DDL 提醒条数 */
  taskCount: number
  /** 因为节次表缺项 / 周次为空而没排上的课程数 */
  skippedCourses: number
}

/**
 * 课程 → 逐次提醒。
 *
 * 为什么**不用**原生的「每周重复」（repeatDays=7）：
 *   本项目的周次口径里存在放假周整周跳过、单双周、以及教务给的离散周集合
 *   （Course.weeks）。凡是"每周同一时刻"能对上，只是恰好连续；一旦中间缺了
 *   国庆那周，重复闹钟就会在放假周的早上照样响 —— 用户的第一反应是"提醒坏了"。
 *   所以这里按 effectiveWeeks 逐周展开成绝对时刻，宁可多几十条也要响得准。
 *
 * 展开窗口 = [现在, 现在 + COURSE_LOOKAHEAD_WEEKS 周]：
 *   太短则用户一周不开 App 就没提醒了，太长则逼近原生的 400 条上限。
 */
export function expandCourseReminders(
  courses: Course[],
  periods: Period[],
  semester: Semester,
  prefs: NotifyPrefs,
  now = Date.now()
): { reminders: NotifyReminder[]; skipped: number } {
  const reminders: NotifyReminder[] = []
  let skipped = 0
  const lead = prefs.courseLeadMinutes
  if (lead <= 0) return { reminders, skipped }

  const horizon = now + COURSE_LOOKAHEAD_WEEKS * 7 * DAY_MS

  for (const c of courses) {
    const weeks = effectiveWeeks(c)
    if (weeks.length === 0) {
      skipped += 1
      continue
    }
    const startHHmm = periodTime(periods.find((p) => p.index === c.startPeriod))
    const endHHmm = periodTime(periods.find((p) => p.index === c.endPeriod))
    if (!startHHmm) {
      /* 节次表里找不到这节课的起始时间 —— 说明节次表被改过。
         不猜时间（猜错就是在凌晨叫醒用户），跳过并计入 skipped。 */
      skipped += 1
      continue
    }
    const dayIdx = Math.max(0, Math.min(6, c.dayOfWeek - 1))
    for (const w of weeks) {
      const day = addDays(weekMondayOf(semester, w), dayIdx)
      const start = withTime(day, startHHmm)
      const at = start.getTime() - lead * 60000
      if (at <= now + 5000) continue // 已经过去 / 就在眼前：不排
      if (start.getTime() > horizon) continue
      const dateISO = fmtISODate(day)
      const periodText =
        c.startPeriod === c.endPeriod ? `第${c.startPeriod}节` : `第${c.startPeriod}-${c.endPeriod}节`
      const endText = endHHmm ? `–${endHHmm}` : ''
      reminders.push({
        id: `c-${c.id}-${dateISO}`,
        title: `${leadLabel(lead)}后上课：${c.name}`,
        body: [
          `${startHHmm}${endText} 开始`,
          periodText,
          c.location || '',
          c.teacher ? `${c.teacher} 老师` : ''
        ]
          .filter(Boolean)
          .join(' · '),
        at
      })
    }
  }
  return { reminders, skipped }
}

/**
 * DDL → 提醒。
 *
 * 截止时间口径（与 lib/calendarBridge.ts 的 taskToEvent 一致）：
 *   - 有 dueTime：基准时刻 = dueDate + dueTime；
 *   - 只有 dueDate：基准时刻 = dueDate + prefs.allDayAt（默认 20:00）——
 *     按 23:59 算的话，"提前 2 小时"会落在 21:59，还算合理；
 *     按 00:00 算则会落到前一天深夜，正是要避免的半夜响铃。
 * 每档提前量各排一条，id 里带提前分钟数，所以"前一天"和"前两小时"是两条独立提醒。
 */
export function expandTaskReminders(
  tasks: Task[],
  prefs: NotifyPrefs,
  now = Date.now()
): NotifyReminder[] {
  const out: NotifyReminder[] = []
  const leads = prefs.ddlLeadMinutes
  if (leads.length === 0) return out
  const horizon = now + TASK_LOOKAHEAD_DAYS * DAY_MS

  for (const t of tasks) {
    if (t.status === 'done') continue
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.dueDate)) continue
    const hasTime = !!t.dueTime && /^\d{1,2}:\d{2}$/.test(t.dueTime)
    const base = hasTime
      ? new Date(`${t.dueDate}T${t.dueTime}:00`)
      : withTime(new Date(`${t.dueDate}T00:00:00`), prefs.allDayAt)
    const baseMs = base.getTime()
    if (!Number.isFinite(baseMs)) continue
    if (baseMs > horizon) continue

    const dueText = hasTime ? `${t.dueDate.slice(5)} ${t.dueTime}` : `${t.dueDate.slice(5)} ${prefs.allDayAt}`
    const label = taskTypeLabel(t.type, 'DDL')

    for (const lead of leads) {
      const at = baseMs - lead * 60000
      if (at <= now + 5000) continue // 已经过了这个提前量：没必要再叫
      out.push({
        id: `t-${t.id}-${lead}`,
        title: `${label}「${t.title}」${leadLabel(lead)}后截止`,
        body: [`截止 ${dueText}`, t.courseName ? `课程：${t.courseName}` : '']
          .filter(Boolean)
          .join(' · '),
        at
      })
    }
  }
  return out
}

/**
 * 组装完整计划：课程 + DDL 合并、按时间升序、截到 MAX_PLAN_REMINDERS。
 *
 * 截断策略：按时间升序后取前 N 条 —— 越近的提醒越重要，
 * 被截掉的都是"很久以后"的，下次打开 App 会重新排上。
 */
export function buildNotifyPlan(input: NotifyPlanInput): NotifyPlanResult {
  const now = input.now ?? Date.now()
  const course = expandCourseReminders(input.courses, input.periods, input.semester, input.prefs, now)
  const tasks = expandTaskReminders(input.tasks, input.prefs, now)
  const all = [...course.reminders, ...tasks].sort((a, b) => a.at - b.at)
  const reminders = all.slice(0, MAX_PLAN_REMINDERS)
  return {
    plan: { v: 1, reminders },
    courseCount: course.reminders.length,
    taskCount: tasks.length,
    skippedCourses: course.skipped
  }
}

/* ============================================================
   推送
   ============================================================ */

export interface PushResult {
  ok: boolean
  /** 实际排上的条数（原生可能因"已过期"再砍掉一些） */
  count: number
  /** 通知权限是否已授权 */
  granted: boolean
  /** 精确闹钟权限是否已授权 */
  exact: boolean
  message: string
}

/**
 * 把计划整包推给原生。没有桥（浏览器 / 老壳）时返回 ok:false 且**不发任何请求**。
 *
 * 失败不抛异常：通知是壳的附加能力，任何失败都不该让网页本身的操作失败。
 */
export function pushNotifyPlan(result: NotifyPlanResult): PushResult {
  const b = bridge()
  if (!b) {
    return { ok: false, count: 0, granted: false, exact: false, message: '当前环境不支持系统通知' }
  }
  try {
    const raw = b.sync(JSON.stringify(result.plan))
    let parsed: { ok?: boolean; count?: number; granted?: boolean; exact?: boolean; reason?: string } = {}
    try {
      parsed = JSON.parse(raw || '{}')
    } catch {
      /* 老壳可能回空串：当作成功、条数以本地计算为准 */
      return {
        ok: true,
        count: result.plan.reminders.length,
        granted: notifyPermissionState() === 'granted',
        exact: exactAlarmState() !== 'denied',
        message: ''
      }
    }
    const count = typeof parsed.count === 'number' ? parsed.count : result.plan.reminders.length
    return {
      ok: parsed.ok !== false,
      count,
      granted: parsed.granted === true,
      exact: parsed.exact !== false,
      message: parsed.ok === false ? parsed.reason || '排程失败' : ''
    }
  } catch (e) {
    return {
      ok: false,
      count: 0,
      granted: false,
      exact: false,
      message: e instanceof Error ? e.message : '调用原生通知桥失败'
    }
  }
}
