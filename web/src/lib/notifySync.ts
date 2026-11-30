/* ============================================================
   通知计划同步：取数 → 算计划 → 推给原生
   ============================================================

   为什么要单独一个文件、而不是在组件里算：
   触发点有两类，且互相独立 ——
     1) 数据变更（课表/DDL 增删改、切学期）→ App 层监听 refreshKey 重推；
     2) 用户改偏好（开关、提前量）→ 设置卡片立刻重推。
   两处都要"取 settings + courses + tasks 再算再推"这一整套，抽出来才不会各写一遍。

   为什么每次都重新取数，而不复用页面上已有的数据：
   和桌面小组件（App.tsx 的 pushWidgetSnapshot）同一个理由 ——
   用户在 DDL 页勾完一条就切走时，课表页根本没挂载，没有可复用的完整数据。
   两个请求 + 一次本地计算，代价远小于"提醒按旧数据响"。
   ============================================================ */

import { getCourses, getSettings, getTasks } from '../api'
import type { Settings } from '../types'
import {
  buildNotifyPlan, cancelAllNotifications, hasNotifyBridge, lastNotifySyncAt,
  notifyPermissionState, plannedReminderCount, pushNotifyPlan, readNotifyPrefs,
  type NotifyPlanResult, type NotifyPrefs, type PushResult
} from './notifyBridge'

/** 连续变更（批量导入、连续勾选）合并成一次推：600ms 与小组件保持一致 */
const DEBOUNCE_MS = 600

export interface SyncOutcome {
  push: PushResult
  plan: NotifyPlanResult
}

/**
 * 取数 → 算 → 推。**不抛异常**：通知是附加能力，任何一步失败都只返回结果、不打断页面。
 *
 * @param prefs 用哪份偏好算（调用方通常传 readNotifyPrefs()，测试可传自定义值）
 */
export async function syncNotifyPlan(prefs: NotifyPrefs = readNotifyPrefs()): Promise<SyncOutcome | null> {
  if (!hasNotifyBridge()) return null

  /* 总开关关着：不排任何东西，顺手把旧计划撤掉。
     为什么在这里撤而不只是在开关回调里撤：用户可能在上一次会话里排好了闹钟、
     这次会话里把开关关了，此时开关回调不一定被触发（比如偏好是别的设备/别的时机写的）。 */
  if (!prefs.enabled) {
    cancelAllNotifications()
    return {
      push: { ok: true, count: 0, granted: false, exact: true, message: '' },
      plan: { plan: { v: 1, reminders: [] }, courseCount: 0, taskCount: 0, skippedCourses: 0 }
    }
  }

  let settings: Settings
  let courses: Awaited<ReturnType<typeof getCourses>>
  let tasks: Awaited<ReturnType<typeof getTasks>>
  try {
    ;[settings, courses, tasks] = await Promise.all([getSettings(), getCourses(), getTasks({ status: 'pending' })])
  } catch {
    /* 断网 / 未登录：保留上一次的计划，绝不因为取数失败把已有提醒清空 */
    return null
  }

  const plan = buildNotifyPlan({
    courses,
    tasks,
    periods: settings.periods,
    semester: settings.semester,
    prefs
  })
  return { push: pushNotifyPlan(plan), plan }
}

/**
 * 带防抖的调度器（App 层长驻使用）。
 *
 * 为什么做成"对象 + 方法"而不是 React hook：App.tsx 里已经有一个几乎同构的
 * 小组件推送 effect，再塞一个 hook 只会让依赖数组更难读。这里只保留
 * "什么时候推"的决策，React 那边只负责在合适的时机调 schedule()。
 */
export function createNotifySyncScheduler() {
  let timer: ReturnType<typeof setTimeout> | null = null
  let cancelled = false

  return {
    /** 600ms 内的多次调用只推一次 */
    schedule(prefs?: NotifyPrefs) {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (cancelled) return
        void syncNotifyPlan(prefs ?? readNotifyPrefs())
      }, DEBOUNCE_MS)
    },
    /** 立刻推（用户刚改完偏好，要马上看到"已排 N 条"） */
    now(prefs?: NotifyPrefs) {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      if (cancelled) return Promise.resolve(null)
      return syncNotifyPlan(prefs ?? readNotifyPrefs())
    },
    dispose() {
      cancelled = true
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}

/** 设置页展示用的状态快照 */
export interface NotifyStatus {
  /** 壳里有没有这个桥 */
  available: boolean
  permission: ReturnType<typeof notifyPermissionState>
  /** 已排上的条数（原生侧统计） */
  planned: number
  /** 上次同步 epoch ms */
  lastSyncAt: number
}

export function readNotifyStatus(): NotifyStatus {
  return {
    available: hasNotifyBridge(),
    permission: notifyPermissionState(),
    planned: plannedReminderCount(),
    lastSyncAt: lastNotifySyncAt()
  }
}
