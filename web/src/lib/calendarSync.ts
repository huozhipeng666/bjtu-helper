/* ============================================================
   DDL → 系统日历的**自动**同步
   ============================================================

   与 calendarBridge.ts 的分工：
     - calendarBridge.ts：讲"怎么把一条 DDL 写成日历事件"（底层能力 + 手动按钮）；
     - 本文件：讲"什么时候写、写哪些、写不写"（策略 + 调度）。

   ## 为什么不弹授权框

   这是**后台自动行为**，不是用户主动点按钮。原生壳的 addEvent 在未授权时会弹
   系统权限框；自动流程里弹出它，用户完全不知道是谁触发的、为什么要授权。
   所以这里只在 permissionState() === 'granted' 时静默写入，其余情况一律跳过。
   用户想开启时，走 DDL 页的「加入日历」按钮（那里有明确的用户手势）。

   ## 去重靠什么

   原生侧按 uid（bjtu-task-<id>）更新事件，重复写不会越写越多；
   但每次启动都把全部 DDL 再推一遍原生侧仍然浪费。所以本地再用
   readTasksInCalendar() 的标记过滤一轮，只推"还没加过"的那批。
   标记只是提示，真相仍在系统日历 —— 用户删掉系统里的事件后本地仍显示已加，
   这与 DDL 页现有行为一致（见 calendarBridge.ts 的注释）。
   ============================================================ */

import { getTasks } from '../api'
import type { Task } from '../types'
import {
  addTaskToCalendar,
  calendarPermissionState,
  hasNativeCalendarBridge,
  markTaskInCalendar,
  readTasksInCalendar
} from './calendarBridge'

/** 本机偏好：是否自动把 DDL 写进系统日历。缺省开启 */
const AUTO_KEY = 'bjtu.calendar.autoSync'

export function readAutoCalendarPref(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== '0'
  } catch {
    return true
  }
}

export function writeAutoCalendarPref(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? '1' : '0')
  } catch {
    /* 隐私模式下写不了：退回"本次会话默认开启"，不影响手动加入日历 */
  }
}

/** 一次最多写多少条：首次安装时可能有上百条历史 DDL，一次全推会卡住原生侧 */
const MAX_PER_RUN = 50

/**
 * 一条 DDL 还值不值得写进日历。
 *
 * 已经过了截止时间的条目不写：日历里塞满红色过期事件，用户会开始忽略所有提醒。
 * 只有日期的按当天 23:59 处理（全天事件在日历里仍是一整条，提醒由 REMIND_ALLDAY 负责）。
 */
export function isTaskCalendarWorthy(t: Task, now = new Date()): boolean {
  if (!t.dueDate) return false
  const stamp = new Date(`${t.dueDate}T${t.dueTime || '23:59'}:00`)
  return Number.isFinite(stamp.getTime()) && stamp.getTime() >= now.getTime()
}

/** 挑出本次要写的条目（未加过、未过期、未完成），按截止时间从近到远 */
export function pickTasksForCalendar(tasks: readonly Task[], added: ReadonlySet<number>, now = new Date()): Task[] {
  return tasks
    .filter((t) => t.status === 'pending' && !added.has(t.id) && isTaskCalendarWorthy(t, now))
    .slice()
    .sort((a, b) => `${a.dueDate}${a.dueTime}`.localeCompare(`${b.dueDate}${b.dueTime}`))
    .slice(0, MAX_PER_RUN)
}

export interface CalendarSyncOutcome {
  /** 本次尝试写入的条数 */
  attempted: number
  /** 真正写入（含原生侧排队等待授权）的条数 */
  written: number
  /** 还有多少条"未加过日历"的 DDL 留待下一轮（超过 MAX_PER_RUN 的部分） */
  remaining: number
}

/**
 * 取数 → 筛选 → 静默写入。**不抛异常**：日历是附加能力，失败不该打断页面。
 *
 * @returns null 表示"这次不该同步"（无桥 / 未授权 / 偏好关闭 / 取数失败）
 */
export async function syncTaskCalendar(): Promise<CalendarSyncOutcome | null> {
  if (!hasNativeCalendarBridge()) return null
  if (calendarPermissionState() !== 'granted') return null
  if (!readAutoCalendarPref()) return null

  try {
    const tasks = await getTasks({ status: 'pending' })
    const added = new Set(readTasksInCalendar())
    const picked = pickTasksForCalendar(tasks, added)
    if (picked.length === 0) return { attempted: 0, written: 0, remaining: 0 }

    let written = 0
    for (const t of picked) {
      const r = addTaskToCalendar(t)
      if (r.ok || r.status === 'pending') {
        markTaskInCalendar(t.id)
        written++
        continue
      }
      /* 权限状态在循环中被用户改掉（或原生侧拒绝）：立刻停，别把剩下的都试一遍 */
      if (r.status === 'blocked') break
    }
    return {
      attempted: picked.length,
      written,
      remaining: Math.max(0, tasks.filter((t) => t.status === 'pending' && !added.has(t.id)).length - written)
    }
  } catch {
    return null
  }
}

/** 与 notifySync 同款的 600ms 防抖调度器：连续导入几十条 DDL 只推一次 */
export function createCalendarSyncScheduler() {
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelled = false

  return {
    schedule() {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (!cancelled) void syncTaskCalendar()
      }, 600)
    },
    now() {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      return cancelled ? Promise.resolve(null) : syncTaskCalendar()
    },
    dispose() {
      cancelled = true
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}
