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
 * ## 怎么认出"哪些是导入的"（2026-12-06 改为 source_key 优先）
 *
 * 三条依据，按可靠性从高到低：
 *   ① `ddl_import_links` 里登记过的 task_id（能覆盖"标题被用户改过"的行）；
 *   ② `source_key` 前缀（`homework:` / `phyvlab:` / `citel:`）—— 自动同步写的行只有它，
 *      精准，且不会误删用户手动建的、恰好以同样前缀开头的 DDL；
 *   ③ **标题前缀**反查 —— 兼容既没有 link 记录、也没有 source_key 的存量数据。
 *      `ddlTitle()` 保证每条导入的 DDL 都以 `课程平台作业 · ` / `物理在线 · ` /
 *      `CITEL 作业 · ` 开头。
 *
 * 为什么不合成一条 SQL：三项依据涉及两张表，拆成独立 DELETE 更好读、更好测；
 * 标题前缀条件只作用于 `source_key = ''` 的行，语义边界一目了然。
 * 事务包住全部，用户看到的仍是"一次取消导入"。
 *
 * 用 `instr(x, ?) = 1` 而不是 `LIKE '...%'`：`LIKE` 里 `_` 和 `%` 是通配符，
 * 作业名里出现下划线就会误伤；`instr` 是纯子串查找，位置为 1 即"以此开头"。
 */
export function removeImportedDdl(userId: number, source: DdlSource): number {
  const prefix = ddlTitlePrefix(source)
  let removed = 0
  tx(() => {
    /* ① 先按映射删（能覆盖用户改过标题的行）。顺序不能放到最后：前缀/来源键都认不出
       改过标题的行，只有映射能。 */
    const linked = db
      .prepare(`SELECT task_id FROM ddl_import_links WHERE user_id = ? AND source = ?`)
      .all(userId, source) as unknown as { task_id: number }[]
    const delTask = db.prepare(`DELETE FROM tasks WHERE id = ? AND user_id = ?`)
    for (const r of linked) removed += Number(delTask.run(r.task_id, userId).changes)
    db.prepare(`DELETE FROM ddl_import_links WHERE user_id = ? AND source = ?`).run(userId, source)

    /* ② 来源键：自动同步 + 新版手动导入写的行 */
    removed += Number(
      db.prepare(`DELETE FROM tasks WHERE user_id = ? AND source_key LIKE ?`).run(userId, `${source}:%`).changes
    )

    /* ③ 存量兜底：无来源键、但标题带前缀的旧版导入行 */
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
