/**
 * 专注计时（第一批·功能 D）—— 纯函数 + localStorage，无后端、无表、无接口。
 *
 * 为什么先写纯函数：计时逻辑的 bug（负数、跨天、暂停后续算）最难靠手动点发现，
 * 把计算抽成不依赖 React/DOM 的函数就能直接单测。
 *
 * ⚠️ 计时口径：一律用 Date.now() 差值，不用 setInterval 累加。
 *   切后台后定时器被节流，累加值会明显小于真实时长；差值法回到前台自然补齐。
 *   setInterval 只负责刷新显示。
 *
 * ⚠️ 日期：连续天数按本地日期算，只用 date.ts 的函数，禁止 toISOString()
 *   （UTC 偏移会把晚上 23 点的会话算到第二天）。
 */
import { addDays, parseISODate, toISODate } from './date'

export type FocusMode = 'pomodoro' | 'countup'
export type FocusSourceType = 'task' | 'course' | 'classroom' | 'manual'

export interface FocusSession {
  /** 本地 uuid，不用服务端 id */
  id: string
  /** epoch ms */
  startedAt: number
  endedAt: number
  durationSec: number
  sourceType: FocusSourceType
  sourceId?: number | string
  label: string
  /** 补记的时长为 0，列表里要显式标出来 */
  makeup?: boolean
}

export const FOCUS_STORAGE_KEY = 'bjtu-focus-sessions'
/** 上限之外丢弃最旧的，避免 localStorage 配额爆掉 */
export const FOCUS_MAX_SESSIONS = 500
/** 番茄钟默认时长 */
export const POMODORO_SEC = 25 * 60

/**
 * 跨页跳转意图：从任务详情 / 空教室 / 下一节课点"专注"时写入，
 * FocusApp 挂载时取走并自动开始。用模块变量而不是改 AppEntryHostProps：
 * 这条链路只是"打开应用时顺带带个起点"，没必要污染所有应用页的公共契约。
 * 页面刷新即丢失，符合预期。
 */
export interface FocusIntent {
  sourceType: FocusSourceType
  sourceId?: number | string
  label: string
}
let pendingIntent: FocusIntent | null = null

/** 取走意图（只读一次，避免返回应用页再次自动开始） */
export function consumeFocusIntent(): FocusIntent | null {
  const intent = pendingIntent
  pendingIntent = null
  return intent
}

/**
 * 从任意页面跳到专注应用并自动开始。
 *
 * ⚠️ 这里**不能直接改 location.hash**（2026-12-09 修）。
 *   典型调用点是 TaskDetailModal 的「专注 25 分钟」：Modal 内部用 useBackStep
 *   压了历史条目，onClose 会 history.back() 撤销它，并给 App 的 hashchange
 *   监听打上"这次回退是 UI 自造的"标记。如果这里同时改 hash，那次真正的跳转
 *   会被该标记连坐跳过（App.tsx 的 consumeInternalPop 分支），表现为
 *   **点了按钮什么都没发生**，而意图还留在 pendingIntent 里，用户下次手动进
 *   专注页会莫名其妙自动开始计时。
 *
 *   正确做法：导航交给 App 层监听 focus-intent 事件后用 setTab/setAppPage 完成，
 *   状态是权威，hash 只是它的镜像（App 的 desiredHashRef effect 会自动补上
 *   #/apps/focus，刷新与分享仍然正常）。事件派发是同步的，无论 FocusApp 是否
 *   已挂载都能覆盖：未挂载 → 挂载时 consume；已挂载 → 直接 consume 并开始。
 */
export function startFocusFrom(intent: FocusIntent): void {
  pendingIntent = intent
  window.dispatchEvent(new Event('focus-intent'))
}

/**
 * 运行中的计时快照（模块级）。
 *
 * 为什么不能只放在 FocusApp 的 useState 里：应用子页在切 tab 时会被卸载
 * （App.tsx 的 `tab === 'apps' ? <AppEntryHost/>` ），计时状态随组件一起消失，
 * 用户切到课表看一眼再回来，番茄钟就归零了，已经专注的时间也没被记录。
 * 计时事实必须活过组件卸载 —— 起点时间戳放在模块里，回来按 Date.now() 差值继续显示。
 *
 * 注意：这里不持久化到 localStorage。应用整个刷新（关页面/强刷）后计时丢失是可接受的，
 * 和"补记"的操作成本相当；真正要紧的是 app 内切 tab 这种高频操作不能丢。
 */
export interface FocusRunning {
  mode: FocusMode
  startedAt: number
  targetSec: number
  label: string
  sourceType: FocusSourceType
}

let runningFocus: FocusRunning | null = null

export function getRunningFocus(): FocusRunning | null {
  return runningFocus
}

export function beginFocus(r: FocusRunning): void {
  runningFocus = r
}

/** 结束并返回快照；没有运行中计时返回 null */
export function endFocus(): FocusRunning | null {
  const r = runningFocus
  runningFocus = null
  return r
}

/** 已过秒数；暂停/跨天/系统时钟回拨都收敛成一个非负整数 */
export function elapsedSec(startedAt: number, now: number): number {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return 0
  return Math.max(0, Math.floor((now - startedAt) / 1000))
}

/** 秒 → mm:ss（超过一小时显示 hh:mm:ss） */
export function formatClock(sec: number): string {
  const n = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const h = Math.floor(n / 3600)
  const m = Math.floor((n % 3600) / 60)
  const s = n % 60
  const pad = (v: number) => String(v).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/**
 * 序列化前裁剪：label 可能带很长的任务名，会话里不需要整段。
 * 同时把类型收窄成允许的几种，防止脏数据从 localStorage 流进 UI。
 */
export function shortSession(s: FocusSession): FocusSession {
  const sourceType: FocusSourceType =
    s.sourceType === 'task' || s.sourceType === 'course' || s.sourceType === 'classroom' ? s.sourceType : 'manual'
  return {
    id: String(s.id ?? '').slice(0, 80),
    startedAt: Number(s.startedAt) || 0,
    endedAt: Number(s.endedAt) || 0,
    durationSec: Math.max(0, Math.floor(Number(s.durationSec) || 0)),
    sourceType,
    ...(s.sourceId !== undefined ? { sourceId: s.sourceId } : {}),
    label: String(s.label ?? '').slice(0, 120),
    ...(s.makeup === true ? { makeup: true } : {})
  }
}

/** 读取本地会话；脏数据一律按空处理，不让一条坏 JSON 毁掉整个页面 */
export function loadFocusSessions(): FocusSession[] {
  try {
    const raw = localStorage.getItem(FOCUS_STORAGE_KEY)
    if (!raw) return []
    const arr: unknown = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((x): x is FocusSession => Boolean(x) && typeof x === 'object')
      .map((x) => shortSession(x))
      .filter((s) => s.id && s.startedAt > 0)
      .sort((a, b) => b.startedAt - a.startedAt)
  } catch {
    return []
  }
}

/** 写入本地会话（自动裁剪 + 上限），返回是否成功；配额满时静默失败，不打断计时 */
export function saveFocusSessions(sessions: FocusSession[]): boolean {
  try {
    const kept = sessions
      .slice(0, FOCUS_MAX_SESSIONS)
      .map(shortSession)
      .sort((a, b) => b.startedAt - a.startedAt)
    localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify(kept))
    return true
  } catch {
    return false
  }
}

/** 追加一条会话并落盘 */
export function appendFocusSession(session: FocusSession): FocusSession[] {
  const next = [shortSession(session), ...loadFocusSessions()]
  saveFocusSessions(next)
  return next
}

/** 某一天是否有会话（含补记） */
export function hasSessionOn(dayISO: string, sessions: FocusSession[]): boolean {
  return sessions.some((s) => toISODate(new Date(s.startedAt)) === dayISO)
}

/** 连续打卡天数（从今天或昨天往前数；今天还没打卡但昨天打了不中断显示） */
export function streakDays(sessions: FocusSession[], now = new Date()): number {
  const days = new Set(sessions.map((s) => toISODate(new Date(s.startedAt))))
  const today = toISODate(now)
  let cursor = days.has(today) ? now : addDays(now, -1)
  let n = 0
  while (days.has(toISODate(cursor))) {
    n++
    cursor = addDays(cursor, -1)
  }
  return n
}

/** 最近 7 天（含今天）的打卡格，按日期升序 */
export function weekHeat(sessions: FocusSession[], now = new Date()): { date: string; active: boolean }[] {
  const days = new Set(sessions.map((s) => toISODate(new Date(s.startedAt))))
  return Array.from({ length: 7 }, (_, i) => {
    const d = addDays(now, i - 6)
    const date = toISODate(d)
    return { date, active: days.has(date) }
  })
}

/** 本周（周一到周日）会话汇总 */
export function weeklySummary(sessions: FocusSession[], now = new Date()): { count: number; seconds: number } {
  const today = parseISODate(toISODate(now))
  const weekday = today.getDay() === 0 ? 7 : today.getDay()
  const monday = addDays(today, -(weekday - 1))
  const from = monday.getTime()
  const to = addDays(monday, 7).getTime()
  let count = 0
  let seconds = 0
  for (const s of sessions) {
    if (s.startedAt >= from && s.startedAt < to) {
      count++
      seconds += s.durationSec
    }
  }
  return { count, seconds }
}

/** 周报 Markdown（复用 saveText 保存，不新写导出器） */
export function focusWeeklyMarkdown(sessions: FocusSession[], now = new Date()): string {
  const days = weekHeat(sessions, now)
  const sum = weeklySummary(sessions, now)
  const lines = [
    '# 专注周报',
    '',
    `- 连续打卡：${streakDays(sessions, now)} 天`,
    `- 本周会话：${sum.count} 次`,
    `- 本周时长：${formatClock(sum.seconds)}`,
    '',
    '## 每日记录',
    ...days.map((d) => `- ${d.date}：${d.active ? '已打卡' : '未打卡'}`),
    '',
    '> 数据仅保存在本机浏览器，清除浏览器数据会一并丢失。'
  ]
  return lines.join('\n')
}
