/**
 * 课程平台作业 / 物理在线作业 → DDL 的**落库**部分。
 *
 * 与 ddlDraft.ts 的分工和 labToSchedule/labImport 那一对完全一致：
 *   - ddlDraft.ts：纯函数，负责"这条作业应该变成什么标题、什么时候截止"（可单测，不碰库）；
 *   - 本文件：把算好的草稿写进 tasks，并负责**幂等去重**与**取消导入**。
 *
 * ## 与 labImport.ts 的关系
 *
 * 两个文件做的是同一件事（把平台数据变成一行行 tasks），但**刻意不合并**：
 * 实验室那条链路还要写 courses 表、要算周次与节次，去重键是 `courseDedupeKey`；
 * 作业这条链路只写 tasks，`course_id` 恒为 NULL。硬合并会让任一侧的改动都波及另一侧。
 * 唯一必须保持一致的是「去重键的构成」—— 两边都写成 `${title}|${dueDate}|${dueTime}`。
 *
 * ## 为什么去重放在写库这一层
 *
 * 「导入 DDL」是用户会连点、会重复点的按钮（网络慢的时候尤其）。没有去重，
 * 点两次 DDL 列表里就多出一批一模一样、删起来很烦的条目。
 *
 * ## 为什么整批一个事务
 *
 * 一次导入可能写上百条（作业平台一学期的量）。中途失败留下"导了一半"的状态，
 * 用户无法判断该重试还是手动补。
 */
import { db, tx } from './db.js'
import {
  ddlDedupeKey,
  ddlSourceKey,
  ddlTitle,
  ddlTitlePrefix,
  epochToLocalStamp,
  parseLocalStamp,
  type DdlSource,
  type DdlTaskDraft
} from './ddlDraft.js'
import { isSubmitted } from './homework.js'
import { localStamp } from './date.js'
import type { CitelTask } from './platformCitel.js'
import type { PhyVlabActivity } from './platformPhyvlab.js'

export interface DdlWriteResult {
  added: number
  skipped: number
}

interface TaskKeyRow {
  title: string
  due_date: string
  due_time: string
}

/** 该用户已有的 DDL 去重键（构成与 `ddlDedupeKey` 完全一致，不另写一份 SQL 判重） */
export function existingDdlKeys(userId: number): Set<string> {
  const rows = db
    .prepare(`SELECT title, due_date, due_time FROM tasks WHERE user_id = ?`)
    .all(userId) as unknown as TaskKeyRow[]
  return new Set(
    rows.map((r) => ddlDedupeKey({ title: r.title, dueDate: r.due_date, dueTime: r.due_time }))
  )
}

/** 按外部来源键查 DDL（自动完成联动用；source_key 有部分索引，扫描量恒定） */
export function findTaskBySourceKey(userId: number, sourceKey: string): number | null {
  const row = db
    .prepare(`SELECT id FROM tasks WHERE user_id = ? AND source_key = ? LIMIT 1`)
    .get(userId, sourceKey) as { id: number } | undefined
  return row?.id ?? null
}

/**
 * 回填 source_key 到一条已存在的 DDL（存量行按 title+date+time 匹配到后补写）。
 * 只回填空键，不覆盖已有的正确来源——误覆盖会让"自动完成"找错任务。
 */
export function backfillSourceKey(taskId: number, sourceKey: string): void {
  db.prepare(`UPDATE tasks SET source_key = ? WHERE id = ? AND source_key = ''`).run(sourceKey, taskId)
}

/**
 * 写入一条 DDL 草稿，返回是否真的新增。
 *
 * `seen` 是本次批量里"已存在"的键集合（进入时由 `applyDdlDrafts` 预填，
 * 写入成功后再补进去），所以同一次调用里重复的两条草稿也只会写一条。
 *
 * ⚠️ 调用方负责包事务；单独调用本函数时不要嵌套 tx()。
 */
export function insertDdlTask(userId: number, d: DdlTaskDraft, seen: Set<string>): boolean {
  const key = ddlDedupeKey(d)
  if (seen.has(key)) return false

  db.prepare(
    `INSERT INTO tasks (user_id, title, course_id, type, due_date, due_time, priority, status, notes, source_key)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 'pending', ?, ?)`
  ).run(userId, d.title, d.type, d.dueDate, d.dueTime, d.priority, d.notes, d.sourceKey ?? '')
  seen.add(key)
  return true
}

/** 整批写入（单事务），返回新增/跳过计数 */
export function applyDdlDrafts(userId: number, drafts: readonly DdlTaskDraft[]): DdlWriteResult {
  const result: DdlWriteResult = { added: 0, skipped: 0 }
  if (drafts.length === 0) return result

  tx(() => {
    const seen = existingDdlKeys(userId)
    for (const d of drafts) {
      if (insertDdlTask(userId, d, seen)) result.added++
      else result.skipped++
    }
  })
  return result
}

/**
 * 删掉某个来源**导入进来**的 DDL，返回删除行数。
 *
 * ## 怎么认出"哪些是导入的"（2026-12-06 改为 source_key 优先）
 *
 * 旧实现只有标题前缀反查：`ddlTitle()` 保证每条导入的 DDL 都以
 * `课程平台作业 · ` / `物理在线 · ` 开头。现在 tasks 有了 `source_key` 列，
 * 两套机制并存：
 *   1. 优先按 `source_key LIKE 'homework:%'` 删 —— 精准，不会误删用户手动
 *      建的、恰好以同样前缀开头的 DDL；
 *   2. 存量行 `source_key = ''`，回退到标题前缀反查（与旧行为完全一致）。
 *
 * 为什么不用一条 SQL `WHERE source_key LIKE ? OR (source_key='' AND instr(...)=1)`：
 *   两条独立 DELETE 更好读、更好测，而且前缀只作用于 source_key 为空的行，
 *   语义边界一目了然。事务包住两条，用户看到的仍是"一次取消导入"。
 *
 * 用 `instr(x, ?) = 1` 而不是 `LIKE '...%'`：`LIKE` 里 `_` 和 `%` 是通配符，
 * 作业名里出现下划线就会误伤；`instr` 是纯子串查找，位置为 1 即"以此开头"。
 */
export function removeImportedDdl(userId: number, source: DdlSource): number {
  const prefix = ddlTitlePrefix(source)
  let removed = 0
  tx(() => {
    /* 先删有来源键的（自动同步 + 新版手动导入写的） */
    removed += Number(
      db.prepare(`DELETE FROM tasks WHERE user_id = ? AND source_key LIKE ?`).run(userId, `${source}:%`).changes
    )
    /* 再删存量无来源键、但标题带前缀的（旧版导入的 DDL） */
    removed += Number(
      db.prepare(`DELETE FROM tasks WHERE user_id = ? AND source_key = '' AND instr(title, ?) = 1`)
        .run(userId, prefix).changes
    )
  })
  return removed
}

/* ---------------- 启动后台同步：作业 → DDL 自动联动 ----------------

 * 这里解决方案 3.4 的双向状态同步：
 *   - 平台上有作业 → 自动建 DDL（未过期、未提交的才建）；
 *   - 平台上标记为已提交/已完成 → 把对应 DDL 自动标为 done；
 *   - 用户手动把 DDL 标为 done → **不回退**（尊重用户操作）。
 *
 * 为什么必须用 source_key 而不是 title+date+time：
 *   平台改了截止时间后旧键失效，会重复建 DDL；而"自动完成"根本无从定位。
 * 存量兼容：source_key 为空时按 title+date+time 找一次，找到就回填来源键。 */

interface SyncHomeworkItem {
  sourceKey: string
  title: string
  dueDate: string
  dueTime: string
  /** 平台侧是否已完成/已提交 */
  completed: boolean
  notes: string
}

/** 该用户所有 DDL 的 title+date+time → id 映射（存量回填用） */
function legacyDdlIndex(userId: number): Map<string, number> {
  const rows = db
    .prepare(`SELECT id, title, due_date, due_time FROM tasks WHERE user_id = ? AND source_key = ''`)
    .all(userId) as unknown as (TaskKeyRow & { id: number })[]
  const map = new Map<string, number>()
  for (const r of rows) {
    map.set(ddlDedupeKey({ title: r.title, dueDate: r.due_date, dueTime: r.due_time }), r.id)
  }
  return map
}

export interface HomeworkDdlSyncResult {
  created: number
  autoDone: number
  updated: number
  /** 被自动完成的 DDL 标题，供更新报告生成 ddl_auto_done 摘要 */
  doneTitles: string[]
}

/**
 * 单事务把一批平台作业同步到 DDL，并处理"平台已完成 → 自动完成 DDL"。
 * items 的构造由调用方负责（三种平台结构不同），这里只认统一后的 SyncHomeworkItem。
 */
function syncItemsToDdl(userId: number, items: readonly SyncHomeworkItem[]): HomeworkDdlSyncResult {
  const result: HomeworkDdlSyncResult = { created: 0, autoDone: 0, updated: 0, doneTitles: [] }
  if (items.length === 0) return result

  tx(() => {
    const legacy = legacyDdlIndex(userId)
    /* 用东八区本地日期，不用 toISOString()：UTC 凌晨 0-8 点会差一天，
       表现为"明明今天截止的作业"被当成过期而不创建 DDL。 */
    const today = localStamp().slice(0, 10)
    const batchKeys = new Set<string>() // 同批内按来源键去重

    for (const item of items) {
      if (batchKeys.has(item.sourceKey)) continue
      batchKeys.add(item.sourceKey)
      /* 先按来源键找，未命中再按旧键找并回填 */
      let taskId = findTaskBySourceKey(userId, item.sourceKey)
      if (taskId === null) {
        const oldId = legacy.get(ddlDedupeKey(item))
        if (oldId !== undefined) {
          taskId = oldId
          backfillSourceKey(taskId, item.sourceKey)
        }
      }

      if (taskId === null) {
        /* 没有现成 DDL：平台已完成的不凭空建一条"已完成"的陈旧任务；
           已过期的也不建（用户不会需要一个昨天的待办）。 */
        if (item.completed || item.dueDate < today) continue
        const draft: DdlTaskDraft = {
          title: item.title,
          type: 'homework',
          dueDate: item.dueDate,
          dueTime: item.dueTime,
          priority: 'medium',
          notes: item.notes,
          sourceKey: item.sourceKey
        }
        /* seen 传空集：上面已经按来源键/旧键查过了，这里只需去重同批内的重复项 */
        if (insertDdlTask(userId, draft, new Set())) result.created++
        continue
      }

      const row = db.prepare(`SELECT status, due_date, due_time, notes FROM tasks WHERE id = ? AND user_id = ?`)
        .get(taskId, userId) as { status: string; due_date: string; due_time: string; notes: string } | undefined
      if (!row) continue

      if (item.completed) {
        /* 平台已完成：只把 pending 的自动完成；用户手动标 done 的保持不动 */
        if (row.status === 'pending') {
          db.prepare(`UPDATE tasks SET status = 'done', done_at = COALESCE(done_at, datetime('now')) WHERE id = ? AND user_id = ?`)
            .run(taskId, userId)
          result.autoDone++
          result.doneTitles.push(item.title)
        }
      } else if (row.status === 'pending') {
        /* 平台未完成且 DDL 仍待办：同步截止时间/备注变更；不回退 done 状态 */
        if (row.due_date !== item.dueDate || row.due_time !== item.dueTime || row.notes !== item.notes) {
          db.prepare(`UPDATE tasks SET due_date = ?, due_time = ?, notes = ? WHERE id = ? AND user_id = ?`)
            .run(item.dueDate, item.dueTime, item.notes, taskId, userId)
          result.updated++
        }
      }
    }
  })
  return result
}

/** 课程平台作业（HomeworkView 子集）批量同步 */
export function syncHomeworkItems(userId: number, items: readonly {
  /** 平台侧稳定 id（HomeworkView.upId）；不要用本站 homework_items.id，重新导入会变 */
  id: number; courseName: string; title: string; endTime: string; subStatus: string; homeworkType: number
}[]): HomeworkDdlSyncResult {
  const typeLabel: Record<number, string> = { 0: '作业', 1: '课程设计', 2: '实验报告' }
  return syncItemsToDdl(userId, items.flatMap((h) => {
    const stamp = parseLocalStamp(h.endTime)
    if (!stamp) return []
    return [{
      sourceKey: ddlSourceKey('homework', h.id),
      title: ddlTitle('homework', h.courseName, h.title),
      dueDate: stamp.dateISO,
      dueTime: stamp.time,
      completed: isSubmitted(h.subStatus),
      notes: `来源：智慧课程平台（${typeLabel[h.homeworkType] ?? '作业'}）｜课程：${h.courseName}｜截止：${stamp.dateISO}${stamp.time ? ` ${stamp.time}` : ''}`
    }]
  }))
}

/** CITEL 作业批量同步 */
export function syncCitelItems(userId: number, tasks: readonly CitelTask[]): HomeworkDdlSyncResult {
  return syncItemsToDdl(userId, tasks.flatMap((t) => {
    if (t.dueTime === null) return []
    const stamp = epochToLocalStamp(t.dueTime)
    if (!stamp) return []
    return [{
      sourceKey: ddlSourceKey('citel', t.id),
      title: ddlTitle('citel', t.courseName, t.title),
      dueDate: stamp.dateISO,
      dueTime: stamp.time,
      completed: t.submitted === true,
      notes: `来源：CITEL｜课程：${t.courseName}｜截止：${stamp.dateISO} ${stamp.time}`
    }]
  }))
}

/** 物理在线作业批量同步 */
export function syncPhyVlabItems(userId: number, activities: readonly PhyVlabActivity[]): HomeworkDdlSyncResult {
  return syncItemsToDdl(userId, activities.flatMap((a) => {
    if (a.dueTimestamp === null) return []
    const stamp = epochToLocalStamp(a.dueTimestamp)
    if (!stamp) return []
    return [{
      sourceKey: ddlSourceKey('phyvlab', a.id),
      title: ddlTitle('phyvlab', a.courseName, a.title),
      dueDate: stamp.dateISO,
      dueTime: stamp.time,
      completed: a.completed === true,
      notes: `来源：物理在线（Moodle）｜课程：${a.courseName}｜截止：${stamp.dateISO} ${stamp.time}`
    }]
  }))
}
