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
  ddlTitlePrefix,
  type DdlSource,
  type DdlTaskDraft
} from './ddlDraft.js'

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
    `INSERT INTO tasks (user_id, title, course_id, type, due_date, due_time, priority, status, notes)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 'pending', ?)`
  ).run(userId, d.title, d.type, d.dueDate, d.dueTime, d.priority, d.notes)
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
 * ## 怎么认出"哪些是导入的"
 *
 * tasks 表里没有「来源」列（加列要迁移，且对存量行没有回溯依据），所以用**标题前缀**反查 ——
 * `ddlTitle()` 保证每条导入的 DDL 都以 `课程平台作业 · ` / `物理在线 · ` 开头。
 *
 * 为什么不按"当前快照里的作业"逐个算精确键再删：平台那边把作业删掉之后快照里就没有了，
 * 算不出键，那些行会永远留在 DDL 里 —— 而这恰恰是用户最想清掉的一类。
 *
 * 用 `instr(x, ?) = 1` 而不是 `LIKE '...%'`：`LIKE` 里 `_` 和 `%` 是通配符，
 * 作业名里出现下划线就会误伤；`instr` 是纯子串查找，位置为 1 即"以此开头"。
 */
export function removeImportedDdl(userId: number, source: DdlSource): number {
  const prefix = ddlTitlePrefix(source)
  let removed = 0
  tx(() => {
    removed = Number(
      db.prepare(`DELETE FROM tasks WHERE user_id = ? AND instr(title, ?) = 1`).run(userId, prefix).changes
    )
  })
  return removed
}
