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

/* ---------------- 带「更新」语义的同步（CITEL 作业） ----------------
 *
 * applyDdlDrafts 的去重键是「标题 + 日期 + 时间」—— 对作业平台够用，因为重复导入
 * 不会变化。但 CITEL 的截止时间**会变**（老师延期），此时键跟着变，结果是多出一行
 * 新的、旧的那行还留着。用户会看到两条同名作业、其中一条已经过期，根本分不清。
 *
 * 所以这里用 ddl_import_links 记录的稳定键（Moodle 的 cmid）做 upsert：
 *   有映射 → 只更新"会变"的四列（标题/日期/时间/备注），保留用户自己改的
 *            status（是否已完成）、priority、course_id；
 *   无映射 → 先按自然键认领（兼容旧版本按前缀导入过的行），认领不到才新增。
 *
 * 不在本次快照里的旧映射**不删**：平台把作业下架了，用户可能还想留着这条记录 ——
 * 自动删数据是更糟的默认行为，清理由「取消导入」显式完成。
 */

/** 一条待同步的条目：平台稳定键 + 已经算好的草稿 */
export interface DdlUpsertItem {
  /** 平台内稳定键，形如 `cmid:12345`；与 source 一起构成 ddl_import_links 的主键 */
  sourceKey: string
  draft: DdlTaskDraft
}

export interface DdlUpsertResult {
  /** 全新写入的行 */
  added: number
  /** 已存在但平台数据变了（典型：老师延期） */
  updated: number
  /** 已存在且完全一致（重复同步的常态） */
  unchanged: number
  /** 本次真正"新增或变化"的 task id —— 前端据此只给新条目写系统日历 */
  changedIds: number[]
}

interface LinkRow {
  source_key: string
  task_id: number
}

interface TaskRow {
  id: number
  title: string
  due_date: string
  due_time: string
  notes: string
}

/**
 * 按平台稳定键同步一批草稿（单事务）。
 *
 * ⚠️ 调用方不要再包 tx()。
 */
export function applyDdlUpserts(
  userId: number,
  source: DdlSource,
  items: readonly DdlUpsertItem[]
): DdlUpsertResult {
  const result: DdlUpsertResult = { added: 0, updated: 0, unchanged: 0, changedIds: [] }
  if (items.length === 0) return result

  /* 同一次同步里同一个 sourceKey 出现两次（课程页重复渲染、两次同步交错）只认最后一条，
     否则第二次会拿旧值把刚写的覆盖回去 */
  const latest = new Map<string, DdlTaskDraft>()
  for (const it of items) if (it.sourceKey) latest.set(it.sourceKey, it.draft)

  tx(() => {
    const links = new Map<string, number>()
    for (const r of db
      .prepare(`SELECT source_key, task_id FROM ddl_import_links WHERE user_id = ? AND source = ?`)
      .all(userId, source) as unknown as LinkRow[]) {
      links.set(r.source_key, r.task_id)
    }

    const taskById = new Map<number, TaskRow>()
    const byNatural = new Map<string, number>()
    for (const r of db
      .prepare(`SELECT id, title, due_date, due_time, notes FROM tasks WHERE user_id = ?`)
      .all(userId) as unknown as TaskRow[]) {
      taskById.set(r.id, r)
      const k = ddlDedupeKey({ title: r.title, dueDate: r.due_date, dueTime: r.due_time })
      if (!byNatural.has(k)) byNatural.set(k, r.id)
    }

    const insertTask = db.prepare(
      `INSERT INTO tasks (user_id, title, course_id, type, due_date, due_time, priority, status, notes)
       VALUES (?, ?, NULL, ?, ?, ?, ?, 'pending', ?)`
    )
    /* 只改"平台说了算"的四列：status 是用户勾的、priority 是用户调过的，都不能被同步覆盖 */
    const updateTask = db.prepare(
      `UPDATE tasks SET title = ?, due_date = ?, due_time = ?, notes = ? WHERE id = ? AND user_id = ?`
    )
    const upsertLink = db.prepare(
      `INSERT INTO ddl_import_links (user_id, source, source_key, task_id) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, source, source_key) DO UPDATE SET task_id = excluded.task_id, updated_at = datetime('now')`
    )

    for (const [sourceKey, d] of latest) {
      const linkedId = links.get(sourceKey)
      const linked = linkedId === undefined ? undefined : taskById.get(linkedId)

      if (linked) {
        const same =
          linked.title === d.title &&
          linked.due_date === d.dueDate &&
          linked.due_time === d.dueTime &&
          linked.notes === d.notes
        if (same) {
          result.unchanged++
        } else {
          updateTask.run(d.title, d.dueDate, d.dueTime, d.notes, linked.id, userId)
          result.updated++
          result.changedIds.push(linked.id)
        }
        continue
      }

      /* 没有映射：可能来自旧版本（那时只按前缀导入，没有 link 表）。
         按自然键认领，避免升级后第一次同步就多出一整批重复 DDL。 */
      const naturalId = byNatural.get(ddlDedupeKey(d))
      if (naturalId !== undefined) {
        links.set(sourceKey, naturalId)
        upsertLink.run(userId, source, sourceKey, naturalId)
        result.unchanged++
        continue
      }

      const info = insertTask.run(userId, d.title, d.type, d.dueDate, d.dueTime, d.priority, d.notes)
      const newId = Number(info.lastInsertRowid)
      links.set(sourceKey, newId)
      upsertLink.run(userId, source, sourceKey, newId)
      taskById.set(newId, {
        id: newId,
        title: d.title,
        due_date: d.dueDate,
        due_time: d.dueTime,
        notes: d.notes
      })
      byNatural.set(ddlDedupeKey(d), newId)
      result.added++
      result.changedIds.push(newId)
    }
  })

  return result
}

/**
 * 删掉某个来源**导入进来**的 DDL，返回删除行数。
 *
 * ## 怎么认出"哪些是导入的"
 *
 * 两条依据，缺一不可：
 *   ① `ddl_import_links` 里登记过的 task_id（CITEL 走这条，能覆盖"标题被用户改过"的行）；
 *   ② **标题前缀**反查 —— `ddlTitle()` 保证每条导入的 DDL 都以 `课程平台作业 · ` /
 *      `物理在线 · ` / `CITEL 作业 · ` 开头，兼容没有 link 记录的旧数据。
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
    /* 先按映射删（能覆盖用户改过标题的行），再按前缀兜底旧数据。
       顺序不能反：反了的话前缀删掉行、link 因 CASCADE 一起消失，结果一样，
       但先按映射删能把"标题不再带前缀"的行也清干净。 */
    const linked = db
      .prepare(`SELECT task_id FROM ddl_import_links WHERE user_id = ? AND source = ?`)
      .all(userId, source) as unknown as { task_id: number }[]
    const delTask = db.prepare(`DELETE FROM tasks WHERE id = ? AND user_id = ?`)
    for (const r of linked) removed += Number(delTask.run(r.task_id, userId).changes)
    db.prepare(`DELETE FROM ddl_import_links WHERE user_id = ? AND source = ?`).run(userId, source)

    removed += Number(
      db.prepare(`DELETE FROM tasks WHERE user_id = ? AND instr(title, ?) = 1`).run(userId, prefix).changes
    )
  })
  return removed
}
