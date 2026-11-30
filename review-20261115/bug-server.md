# 服务端 Bug 审查报告（2026-11-15）

- 审查对象：`D:\workbuddy_workspace\bjtuuuyyy\server`（Node 22+ / Express 4 / `node:sqlite`，TypeScript 源码 → esbuild 单文件 `server/dist/index.cjs`）
- 审查范围：**功能正确性与健壮性**（安全议题由另一位同事负责，本报告只从"功能误导/体验"角度顺带提及）
- 方式：只读静态审查 + `node:sqlite` `:memory:` 最小实验验证语义。**未修改任何源码**，未启动长驻服务，未连生产，未 dump 任何真实用户数据。
- 基线：`tsc -p server/tsconfig.json --noEmit` = exit 0（类型安全不等于逻辑正确，本次 13 条均不在类型系统覆盖范围内）。
- 结论：**高危 0 条 / 中危 4 条 / 低危 6 条 / 待确认 3 条**。

---

## 1. 服务端模块与调用关系概览

### 1.1 分层

```
HTTP 入口  server/src/index.ts（6561 行，168 条 app.get/post/put/delete/patch）
   │  authenticate(899-931) / requireAdmin(933) / requireRealUser(950) / asyncRoute(652) / fail(600)
   ├── 时间与聚合   date.ts(173)  lib.ts(498)  homeStatus.ts(131)  academicCalendar.ts(344)  semesterDefaults.ts(67)
   ├── 存储与事务   db.ts(2167)  changes.ts(210)  dataPerms.ts(106)
   ├── 学校门户     mis.ts(2047)  bksy.ts(822)  courseware.ts(412)  coursewareTree.ts(111)
   │                homework.ts(334)  homeworkSubmit.ts(279)  grades.ts(452)  classroom.ts(182)  classroomOccupancy.ts(543)
   │                platformHttp.ts(707)  platformCitel.ts(499)  labImport.ts(220)  labToSchedule.ts(300)  ddlImport.ts(112)  ddlDraft.ts(192)
   ├── 校园网出口   campusRelay.ts(735)
   ├── 共享与社交   share.ts(683)  plans.ts(583)  feedback.ts(659)  mailbox.ts(520)  smtp.ts(468)  mailCompose.ts(125)
   ├── 导出         zip.ts(258)  calendar.ts(183, ICS)
   ├── 识别         vision.ts(774)  recognizeJob.ts(119)
   └── 横切         rateLimit.ts(168)  captcha.ts(163)  credAtRest.ts(87)  credCrypto.ts  credMigration.ts(122)
                    independentAccounts.ts(170)  passwordPolicy.ts(112)  imageType.ts(74)  uploads.ts(95)  taskType.ts(88)  terms.ts(178)
```

### 1.2 主要业务链路（路由 → 模块 → 表）

| 业务 | 路由（`server/src/index.ts` 行） | 主要模块 | 读写表 |
| --- | --- | --- | --- |
| 课表周/月/首页 | `/api/week`(4326) `/api/month`(4437) `/api/home`(4346) `/api/overview`(4448) | `lib.getWeekData` / `getMonthData` / `getOverview`、`date.resolveSemesterWeek`、`date.urgencyOf` | `courses` `tasks` `exams` `user_settings` |
| DDL 任务 | `/api/tasks`(4180/4209/4229/4259/4287) | `lib.listTasks`、`taskType` | `tasks` |
| 学期 | `/api/terms`(1985-2036) `/api/settings`(1903) | `terms.ts`、`semesterDefaults.ts` | `user_settings` |
| 成绩 | `/api/grades`(3168) `/api/mis/sync`(2879) | `grades.ts`（含 `computeStats`） | `grades` `data_snapshots` |
| 作业 | `/api/homework`(2940) `/detail`(2964) `/submit`(3059) | `homework.ts`、`homeworkSubmit.ts`、`bksy.ts` | `homework_items` |
| 课件 | `/api/courseware/list`(3356) `/export`(3550) `/dl/cw/:id`(3811) | `courseware.ts`、`coursewareTree.ts`、`zip.ts` | 无（透传 + 下载票据内存表） |
| 教室占用 | `/api/classroom/occupancy`(4405) | `classroomOccupancy.ts`、`mis.ts` | 无（透传） |
| 校园邮箱 | `/api/mailbox/*`(3848-3964) | `mailbox.ts`、`smtp.ts`、`mailCompose.ts` | 无（透传，`coremailSids` 内存缓存） |
| 共享日历 | `/api/share/*`(5111-5351) | `share.ts` | `share_groups` `share_members` |
| 情侣计划 | `/api/share/plans*`(5298-5351) | `plans.ts` | `share_plans` `messages` |
| 站内信 | `/api/messages*`(4996-5031) | `feedback.ts` | `messages` |
| 反馈工单 | `/api/feedback`(4876) `/upload`(4841) `/admin`(4929) | `feedback.ts`、`uploads.ts`、`smtp.ts` | `feedbacks` |
| 游客/认证 | `/api/auth/*`(1165-1789) | `db.ts`、`captcha.ts`、`passwordPolicy.ts` | `users` `sessions` `captchas` |
| 导入 | `/api/ddl/import`(5904) `/courses/import-replace`(2117) `/exams/import`(4085) `/platforms/:p/add-to-schedule`(5634) | `ddlImport.ts`、`labImport.ts`、`labToSchedule.ts`、`platformHttp.ts` | `courses` `tasks` `exams` |
| 日历订阅 | `/api/calendar/:feed`(5365) | `calendar.ts` | `tasks` |
| 识别 | `/api/recognize*`(2228-2312) | `vision.ts`、`recognizeJob.ts` | 无（内存 job） |

### 1.3 后台定时器（均 `.unref()`）

| 位置 | 周期 | 工作 |
| --- | --- | --- |
| `index.ts:6436` | 10 min | `purgeExpired` + `purgeStaleGuests` |
| `index.ts:6459` | 60 min | `sweepOrphanUploads`（见 L6） |
| `index.ts:6487` | 5 min | 情侣计划到点提醒（`findDueReminders` → `markReminded` → `notifyDueReminder`） |
| `index.ts:2486` | 10 min | `misFanout.sweep()` |

---

## 2. 问题清单

### 2.1 汇总表

| # | 严重度 | 位置 | 一句话 |
| --- | --- | --- | --- |
| M1 | 中 | `server/src/courseware.ts:141` | `canDownload` 语义写反，"禁止下载"的课件被标成可下载 |
| M2 | 中 | `server/src/index.ts:4409` | `Number(req.query.week)` 只判整数，空串→0、负数直接送进上游 `zc` |
| M3 | 中 | `server/src/campusRelay.ts:548` | `Number(body.status ?? 0)` 缺 `isFinite`，缺字段时正常出口被误判故障并熔断 60s |
| M4 | 低-中 | `server/src/lib.ts:430` | 月视图 `urgencyOf` 第三参传"网格首周周日"，`thisWeek` 判定错位 |
| L1 | 低 | `server/src/index.ts:4448` | `/api/overview` 无 try/catch 且非 asyncRoute，抛错返回 HTML 错误页 |
| L2 | 低 | `server/src/index.ts:1049-1094` | `title`/`notes` 无长度上限，64kb 文本可入库并每次全量下发 |
| L3 | 低 | `server/src/campusRelay.ts:494 / 514` | `waitMs` 负数未 clamp，长轮询退化忙轮询 |
| L4 | 低 | `server/src/campusRelay.ts:248-262` | `deviceChannels` prune 后仍满仍新建，无硬上限 |
| L5 | 低-中 | `server/src/homework.ts:153` | 注释承诺"撤回作业按 `synced_at` 过期"，`listHomeworks` 无该过滤 |
| L6 | 低 | `server/src/index.ts:6457` ↔ `server/src/uploads.ts:28` | 注释写"24 小时"，实际 2 小时 |
| P1 | 待确认 | `server/src/bksy.ts:799` | `BKSY_TIMETABLE_CONCURRENCY=abc` → `Array.from({length:NaN})` = `[]`，同步成功但课表为空 |
| P2 | 待确认 | `server/src/grades.ts:320` | 未知 `course_type` 使 `creditsByType` 变 `NaN`（序列化为 `null`） |
| P3 | 待确认 | `server/src/index.ts:1833` | 头像 MIME 用非空断言，两套正则并存属加固项 |

---

### 2.2 中危

#### M1 · `canDownload` 语义反转，禁止下载的课件被标成可下载

**位置**：`server/src/courseware.ts:141`

```ts
// 缺失时按允许（沿用参考仓库）；只有明确 '2' 才判不允许      ← 140 行注释
canDownload: it.stu_download === undefined || it.stu_download === null
  ? true
  : str(it.stu_download) === '2',                              ← 141 行实现
```

**依据（三处一致，只此一处相反）**

- `server/src/courseware.ts:18` 文件头注释：`stu_download === '2'` 表示**不允许**下载。
- `web/src/components/apps/CoursewareApp.tsx:154`：`if (!node.canDownload) → 提示"该文件未开放下载"`。
- `web/src/components/apps/CoursewareApp.tsx:448`：`{!n.canDownload && <span className="cw-tag is-bad">未开放</span>}`。
- `web/src/components/apps/CoursewareApp.tsx:475-477`：`disabled={!n.canDownload ...}` / `title={n.canDownload ? '下载' : '该文件未开放下载'}`。

**触发条件**：智慧教学平台中老师把课件设为"不允许下载"（接口返回 `stu_download === '2'`），然后用户在课件页查看或整目录导出。教科书式的最小复现：同步一门有受保护课件的课程 → 前端点开该文件。

**用户可见影响**

1. 前端不显示"未开放"角标、下载按钮可点、复选框可勾选 → 用户以为能下。
2. 点击后必然失败：`server/src/courseware.ts:205` 抛 `平台未返回有效的下载地址（该文件可能未开放下载）`，但错误发生在**点击之后**，用户已经点过一次了。
3. 整目录导出时本应被 `server/src/coursewareTree.ts:80` 的 `if (!n.canDownload) { skipped.push(n.name); continue }` 跳过，现在不跳过 → 进入 `bksyDownloadCourseware`（`server/src/courseware.ts:215-239`）失败 → 计入 `r.failed` → 响应头 `X-Export-Failed`（`server/src/index.ts:3534`）变大。用户看到"部分文件下载失败"，包里的文件也不全，且**无法从 UI 看出这是平台限制而非网络问题**。

**修复**

```ts
canDownload: it.stu_download === undefined || it.stu_download === null
  ? true
  : str(it.stu_download) !== '2',
```

只改一个字符。改完后"禁止下载"的课件会被 `coursewareTree.ts:80` 归入 `skipped` 而不是 `failed`，导出响应头语义恢复正确。

---

#### M2 · 教室占用：`week` 只判整数，空串与负数穿透进上游 `zc`

**位置**：`server/src/index.ts:4409-4414`

```ts
const week = Number(req.query.week)
if (!Number.isInteger(week)) throw new HttpError(400, 'week 需为整数（教学周次）')
const data = await misFetchOccupancy(sid, uid(req), week, buildingId, semesterId)
```

**触发条件**（两条，都是普通 GET，无需特殊构造）

- `GET /api/classroom/occupancy?sid=xxx&buildingId=1&week=` → `Number('') === 0` → `Number.isInteger(0)` 为真 → **放行**，`zc=0`。
- `GET /api/classroom/occupancy?sid=xxx&buildingId=1&week=-3` → `Number('-3') === -3` → **放行**，`zc=-3`。

同仓库已有同款教训的注释：`server/src/vision.ts:439-444` 的 `toInt` 专门先拦空串，注释原文即"注意 `Number('') === 0`"。此处没有沿用。

**用户可见影响**

- `zc` 的语义是"第 N 教学周"（`server/src/classroomOccupancy.ts:461-464` 注释、`server/src/bksy.ts:345` 注释：平台 `WEEK_CODE=0` 是"开学前一周，无课"）。查 0 周 → 表格**恒为空**，用户以为"这楼整周没课"。
- 负数在部分上游接口被当成"全部/默认"，会返回**别的学期**的占用 → 用户按错的教室去自习。

**修复**

```ts
const week = Number(req.query.week)
if (!Number.isInteger(week) || week < 1) {
  throw new HttpError(400, 'week 需为 1 以上的整数（教学周次）')
}
```

若想更严格，还可加上上界：`|| week > 60`（与 `server/src/index.ts:1883` `parseSemesterWeeks` 的 0..80 / `semesterDefaults` 的 1..60 口径对齐）。

---

#### M3 · 中继回传缺 `status` 时，正常出口被误判传输失败并熔断 60 秒

**位置**：`server/src/campusRelay.ts:548`（`settleResult`），配合 `server/src/campusRelay.ts:608`

```ts
// settleResult
entry.resolve({ status: Number(body.status ?? 0), headers: ..., bodyB64: ..., error: body.error })

// isTransportFailure
const isTransportFailure = (res: RelayResult): boolean => !!res.error || !(res.status > 0)
```

**触发条件**：任一中继客户端回传的结果对象**没有 `status` 字段**（或 `status: null` / `status: "abc"`）：

- `Number(null ?? 0)` → `0` → `!(0 > 0)` → `true` → 判为传输失败。
- `Number("abc")` → `NaN` → `!(NaN > 0)` → `true` → 同样判失败。

失败后连锁反应：`server/src/campusRelay.ts:693` / `:710` 调 `markFailure` → `recordTransportFailure()` 把 `suspectUntil` 设成 `now + DEVICE_SUSPECT_MS(60s)`（`server/src/campusRelay.ts:188`），同时 `dropProbeCache`。之后 60 秒内该出口不再被选用，用户看到 `校园网出口刚才连不上学校站点，已暂时停用`（`server/src/campusRelay.ts:664`）—— **但出口其实是好的**。

**当前是否会触发**：已核对仓库内两个现网客户端，**都会显式带 `status`**：

- `scripts/campus-relay.mjs:261-267`（成功 `status: res.status`）、`:271-277`（失败 `status: 0` + `error`）
- `web/src/lib/deviceRelay.ts:173-182`（成功带 `status`、失败 `status: 0` + `error`）

因此这是**协议健壮性缺口**而非现网故障，定级中危（协议一旦演进、或第三方/旧版本客户端接入就立刻变成真实故障，且现象是"间歇性全站导入失败"，极难定位）。

**修复**

```ts
const rawStatus = Number(body.status)
if (!Number.isFinite(rawStatus)) {
  entry.resolve({
    status: 0,
    headers: {},
    bodyB64: '',
    error: body.error ?? '出口回传的结果缺少 status',
  })
} else {
  entry.resolve({
    status: rawStatus,
    headers: body.headers ?? {},
    bodyB64: body.bodyB64 ?? '',
    error: body.error,
  })
}
```

关键点：缺 `status` 时**必须带上 `error`**，让 `isTransportFailure` 走 `!!res.error` 这条明确分支，而不是靠 `status > 0` 反推。

---

#### M4 · 月视图 `urgency` 以"网格首周周日"为界，`thisWeek` 判定错位

**位置**：`server/src/lib.ts:430`（`getMonthData`），对照 `server/src/lib.ts:369`（`getWeekData`，正确）

```ts
// getMonthData（错）
const gridStart = startOfWeek(new Date(year, month, 1))       // 410：月首所在周的周一
...
urgency: urgencyOf(t.dueDate, todayISO, toISODate(addDays(gridStart, 6)), t.status)   // 430
//                                        ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ 恒为"第 1 行的周日"

// getWeekData（对）
urgencyOf(t.dueDate, todayISO, weekEnd, t.status)              // 369：本周边界
```

`server/src/date.ts:165-173` 的判据：

```ts
if (status === 'done') return 'upcoming'
const diff = diffDays(todayISO, dueDate)
if (diff < 0) return 'overdue'
if (diff === 0) return 'today'
if (diff === 1) return 'tomorrow'
if (dueDate <= weekEndISO) return 'thisWeek'   // ← 这里用了那个固定值
return 'upcoming'
```

**触发条件**：打开月视图（`GET /api/month?date=2026-11-01`）。网格首周是 10/26（周一）～11/1（周日），`addDays(gridStart,6)` = `2026-11-01`。9 月同理首周周日 = `09-06`。凡 `dueDate > 2026-11-01` 且不在今天/明天范围内的任务，`thisWeek` 恒为 `false`，一律落 `upcoming`。

**用户可见影响**

- 单元格内：无差异。`web/src/styles.css:3394-3399` 把 `.mc-chip.thisWeek` 与 `.mc-chip.upcoming` 划为同一档色。
- **当日任务弹窗内有差异**：`web/src/pages/MonthView.tsx:205` 把 `t.urgency` 传给 `web/src/components/TaskList.tsx:83` → `TaskItem`（`web/src/components/TaskItem.tsx:108` `className={\`task-urgent ${urgency}\`}`，`web/src/styles.css:1764` 的 `.task-urgent.thisWeek` 是独立颜色）。用户点开某一天，本该是"本周"档的任务显示成"未来"档颜色。
- 文案无差异：`web/src/lib/date.ts:100-103` 对 `thisWeek` / `upcoming` 都返回"还剩 N 天"。

**修复**（在 cell 循环内按天计算，而不是用网格起点）

```ts
const tasks = allTasks
  .filter(t => t.dueDate === dayISO)
  .map(t => {
    const cellWeekEnd = toISODate(addDays(startOfWeek(parseISODate(dayISO)), 6))
    return { ...t, urgency: urgencyOf(t.dueDate, todayISO, cellWeekEnd, t.status) }
  })
```

---

### 2.3 低危

#### L1 · `/api/overview` 无 try/catch 且不是 `asyncRoute`，抛错时前端拿到 HTML

**位置**：`server/src/index.ts:4448-4450`

```ts
app.get('/api/overview', authenticate, (req, res) => {
  res.json(getOverview(uid(req)))
})
```

**触发条件**：`getOverview`（`server/src/lib.ts:455-486`）内部抛错——它要调 `listTasks` + `getSettings`，`getSettings` 会 `JSON.parse` 设置（已包 try），但 SQLite 处于 `SQLITE_BUSY`、库文件损坏、或 `user_settings` 行异常时仍会抛。

**用户可见影响**：Express 默认错误处理器接管，返回 **HTML 错误页**（`NODE_ENV` 未设时还带调用栈）。前端 `res.json()` 抛 `SyntaxError: Unexpected token '<'`，用户只看到笼统的"加载失败"，真实原因被吞。对照相邻的 `server/src/index.ts:4437-4446` `/api/month` 有 `try/catch`，说明这是遗漏而非设计。

同类的还有 `server/src/index.ts:2039-2043` `GET /api/courses`（也只做一次同步 SELECT，危害更小）。

**修复**

```ts
app.get('/api/overview', authenticate, (req, res) => {
  try {
    res.json(getOverview(uid(req)))
  } catch (err) {
    fail(res, err)
  }
})
```

`GET /api/courses` 同样处理。

---

#### L2 · 任务 `title` / `notes` 无长度上限，64kb 文本可入库并每次全量下发

**位置**：`server/src/index.ts:1049-1094`（`validateTaskBody`）

```ts
if (req('title')) {
  const title = String(body.title ?? '').trim()
  if (!title) throw new HttpError(400, '任务标题不能为空')
  out.title = title            // 无上限
}
...
if ('notes' in body) out.notes = String(body.notes ?? '')   // 无上限
```

**触发条件**：`PUT /api/tasks/:id`（`server/src/index.ts:4229-4257`）复用同一校验。全局 JSON 上限 64kb（`LARGE_BODY_PATHS`，`server/src/index.ts:254-266`，**不含 `/api/tasks`**），因此单次可写入约 6 万字符的 `notes`。多次请求不会累加，但一次就足以让前端卡顿。

**用户可见影响**：`tasks.notes` 是 `TEXT` 无约束（`server/src/db.ts:352` 起的建表）；`server/src/lib.ts:102-104` 的 SELECT 含 `t.notes`，`/api/home`、`/api/week`、`/api/month` 每次都**整条下发**。月视图一次返回 42 天的任务，其中一条 6 万字 → 响应体膨胀、前端列表渲染卡顿。

**修复**

```ts
if (req('title')) {
  const title = String(body.title ?? '').trim()
  if (!title) throw new HttpError(400, '任务标题不能为空')
  if (title.length > 200) throw new HttpError(400, '任务标题最多 200 字')
  out.title = title
}
...
if ('notes' in body) {
  const notes = String(body.notes ?? '')
  if (notes.length > 5000) throw new HttpError(400, '任务备注最多 5000 字')
  out.notes = notes
}
```

（口径参考同仓库既有常量：`ddlDraft` 的 `TITLE_MAX`、`plans.ts` 的 `NOTE_MAX=200`、`homeworkSubmit.ts` 的 `MAX_SUBMIT_NOTE_LENGTH=5000`。）

---

#### L3 · 长轮询 `waitMs` 为负数时退化为忙轮询

**位置**：`server/src/campusRelay.ts:494`（`campusRelayPoll`）与 `:514`（`deviceRelayPoll`）

```ts
const waitMs = Math.min(
  Number((req.body as { waitMs?: number } | undefined)?.waitMs ?? 25_000) || 25_000,
  MAX_POLL_WAIT_MS
)
```

**触发条件**：请求体 `{"waitMs": -5}`。`-5 || 25000` → `-5`（负数在 JS 里是 truthy，`||` 不生效），`Math.min(-5, 30000)` = `-5`。`AgentChannel.take(-5)` 里 `setTimeout(fn, -5)` 被 Node 归一到 1ms → 立即返回 `null` → 客户端立刻再发一次。

**用户可见影响**：单客户端即可把中继和 Node 打成约 1000 QPS 的空转（每个请求只查一次空队列）。正常客户端拿到 `{task: null}` 后是等一段时间再来，故现网不触发；但这是"客户端参数写错就把服务端 CPU 打满"的放大面。

**修复**

```ts
const waitMs = Math.max(
  0,
  Math.min(Number((req.body as { waitMs?: number } | undefined)?.waitMs ?? 25_000) || 25_000, MAX_POLL_WAIT_MS)
)
```

两处都要改（`:494` 默认 25000、`:514` 默认 20000）。

---

#### L4 · `deviceChannels` 无硬上限

**位置**：`server/src/campusRelay.ts:248-262`

```ts
function deviceChannel(userId: number): AgentChannel {
  let ch = deviceChannels.get(userId)
  if (!ch) {
    if (deviceChannels.size >= MAX_DEVICE_CHANNELS) pruneDeviceChannels()   // 只删"离线且空队列"
    ch = new AgentChannel(DEVICE_STALE_MS)
    deviceChannels.set(userId, ch)                                          // 仍然直接新建
  }
  return ch
}
```

**触发条件**：同时在线的设备用户数 > `MAX_DEVICE_CHANNELS(500)`，或大量 userId 处于"离线但有排队任务"状态（`pruneDeviceChannels` 不删这类）。代码注释已自认"无硬上限"。

**用户可见影响**：无功能错误，仅内存缓慢增长。游客 14 天回收使 userId 基数变大，但通道只在轮询时创建、离线 30s 后即可被下次 prune 回收，实际增长有限。定为低危，属**运维健壮性**问题。

**修复**（prune 后仍满则淘汰最旧）

```ts
if (deviceChannels.size >= MAX_DEVICE_CHANNELS) {
  pruneDeviceChannels()
  while (deviceChannels.size >= MAX_DEVICE_CHANNELS) {
    let oldestId = -1
    let oldestAt = Infinity
    for (const [id, c] of deviceChannels) {
      if (c.lastSeenAt < oldestAt) { oldestAt = c.lastSeenAt; oldestId = id }
    }
    if (oldestId < 0) break
    deviceChannels.delete(oldestId)
  }
}
```

---

#### L5 · 注释承诺"撤回的作业按 `synced_at` 过期"，`listHomeworks` 并未实现

**位置**：`server/src/homework.ts:101-108`（注释）vs `server/src/homework.ts:153-161`（实现）

```ts
// homework.ts:101-108 注释
// ⚠️ 刻意不做「删掉本次没抓到的作业」...
// 教师撤回的作业由 synced_at 自然过期（list 里只展示最近一次同步批次可见的）。

// homework.ts:153-161 实现
SELECT ... FROM homework_items WHERE user_id = ?     // ← 没有任何 synced_at 条件
```

`synced_at` 在 `server/src/db.ts:527` 定义为 `TEXT NOT NULL DEFAULT (datetime('now'))`，并在 `server/src/homework.ts:134` 的 UPSERT 里每次刷新，但**从未参与筛选**。

**触发条件**：老师在平台上撤回/删除一份作业，用户重新同步。`upsertHomeworks`（`server/src/homework.ts:112-150`）刻意不删，该行 `synced_at` 也不更新 → 紧接着的下次同步会重新刷成"最新"，永远追不上。

**用户可见影响**：已撤回的作业永久留在 `/api/homework`（`server/src/index.ts:2942`）、`/api/homework/detail`（`:2972`）和 **DDL 导入源**（`server/src/index.ts:5872` 基于 `listHomeworks`）里。用户会反复看到"已被老师撤掉的作业"，还能把它导入成 DDL 待办，到点还提醒。这是最贴近日常使用的体验缺陷之一。

**修复（两选一）**

A. 不动表结构的近似方案（按批次时间筛选）：

```ts
// homework.ts listHomeworks
FROM homework_items
WHERE user_id = ?
  AND synced_at >= (
    SELECT MAX(synced_at) FROM homework_items WHERE user_id = ?
  )
```

需配合 `upsertHomeworks` 用**同一个批次时间戳**写入（否则同批内各行时间不同，边界行会漏）：

```ts
// upsertHomeworks
const batch = localStamp()
const stmt = db.prepare(`INSERT INTO homework_items (..., synced_at) VALUES (..., ?)
  ON CONFLICT(user_id, up_id) DO UPDATE SET ..., synced_at = excluded.synced_at`)
tx(() => { for (const it of items) stmt.run(..., batch) })
```

B. 干脆承认取舍，改注释为"撤回的作业不会自动消失，需要用户在作业页手动忽略"。**若产品无此需求，B 成本最低且不留错误承诺。**

---

#### L6 · 孤儿图片清理的注释写"24 小时"，实际是 2 小时

**位置**：`server/src/index.ts:6457-6458`（注释）↔ `server/src/uploads.ts:28`（实现）

```ts
// index.ts:6457-6458
/* 孤儿图片清理：... 每小时扫一次，只删「无人引用且已存在超过 24 小时」的文件（见 uploads.ts 的说明）。*/

// uploads.ts:28
const MIN_AGE_MS = 2 * 3600 * 1000
```

`server/src/uploads.ts:18-21` 专门写了一整段解释**为什么是 2 小时而不是 24 小时**（"24 小时意味着任何上传洪泛都能占满磁盘一整天，见 index.ts 的 uploadLimit"）。即实现是对的、注释是错的。

**用户可见影响**：无功能影响，纯运维误导——值班的人按"24 小时"估算磁盘水位会差 12 倍。

**修复**：把 `server/src/index.ts:6458` 的"超过 24 小时"改成"超过 2 小时"。

---

### 2.4 待确认

#### P1 · `BKSY_TIMETABLE_CONCURRENCY` 配成非数字时，同步"成功"但课表为空

**位置**：`server/src/bksy.ts:324` 与 `server/src/bksy.ts:799`

```ts
// :324
const TIMETABLE_CONCURRENCY = Number(process.env.BKSY_TIMETABLE_CONCURRENCY ?? 5)
// :799
const concurrency = Math.max(1, Math.min(opts.concurrency ?? TIMETABLE_CONCURRENCY, targets.length))
```

**推理链**：env=`abc` → `Number('abc')` = `NaN` → `Math.min(NaN, n)` = `NaN` → `Math.max(1, NaN)` = `NaN` → `Array.from({ length: NaN })` = `[]` → `Promise.all([])` 立即 resolve → `weekly` 为空数组 → `buildBksyTimetableCourses([], periods)` 返回空课表。用户看到"同步成功"，但课表是空的，且 `failedWeeks` 也是空的（根本没用上），没有任何错误提示。

**待确认点**：这是否算 bug 取决于运维是否会写错 env。默认值 5 正常，故不列入正式缺陷。**验证方法**：`BKSY_TIMETABLE_CONCURRENCY=abc node server/dist/index.cjs` 后调 `/api/mis/sync`，看 `courses` 是否为空且无报错。

**修复**

```ts
const rawConcurrency = Number(opts.concurrency ?? TIMETABLE_CONCURRENCY)
const concurrency = Math.max(1, Math.min(Number.isFinite(rawConcurrency) ? rawConcurrency : 5, targets.length))
```

---

#### P2 · 未知 `course_type` 使 `creditsByType` 出现 `NaN`（序列化为 `null`）

**位置**：`server/src/grades.ts:320`（`computeStats`）

```ts
totalCredits += cr
creditsByType[g.courseType] += cr      // :320
```

`creditsByType` 是 5 键字面量（`required / limited / elective / pe / unknown`）。`listGrades` 里 `courseType: r.course_type as CourseType` **只做类型断言、不校验取值**。DB 里出现其它字符串时 `undefined + cr` = `NaN`。

**用户可见影响**：`NaN` 经 `JSON.stringify` 变成 `null`，前端按类别显示学分的格子出现 `null`。`totalCredits` 是独立累加（`server/src/grades.ts:319`）不受影响，所以总分显示正常、只有分类崩。

**待确认点**：只有手工改库或历史版本写入脏数据才触发；正常导入路径 `parseAaGrades` 会收敛类别。**验证方法**：`UPDATE grades SET course_type='xxx' WHERE id=1` 后调 `/api/grades`，看 `stats.creditsByType`。

**修复**

```ts
const CREDIT_TYPE_KEYS = ['required', 'limited', 'elective', 'pe', 'unknown'] as const
...
const key = (CREDIT_TYPE_KEYS as readonly string[]).includes(g.courseType) ? g.courseType : 'unknown'
creditsByType[key] += cr
```

---

#### P3 · 头像 MIME 用非空断言，属加固项

**位置**：`server/src/index.ts:1824` 与 `:1833`

```ts
// :1824 严格校验（已存在）
if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(a)) throw new HttpError(400, ...)
...
// :1833 又一次正则 + 非空断言
const declaredMime = /^data:(image\/[a-z]+);base64,/.exec(a)![1]
```

**待确认点**：当前 `:1824` 已保证 `:1833` 的正则必然命中，**实际不可达**。风险在于两套正则并存：将来若有人放宽 `:1824` 的字符集（例如允许 `svg+xml` 或 `image/jpg`）而忘记同步 `:1833`，会立刻抛 `TypeError: Cannot read properties of null (reading '1')` → 500（且因为 `svg` 被放宽，可能连带 XSS 面）。属**防御性加固**，不是现网 bug。

**修复**（去掉正则与断言，直接从 data URL 前缀切）

```ts
const declaredMime = a.slice(5, a.indexOf(';base64,'))
if (!declaredMime) throw new HttpError(400, '头像格式不正确')
```

---

## 3. 已核实无问题的关键面

以下均为**逐行读过并核对**的结论，列出是为了让下一位审查者不必重复劳动。

### 3.1 时间与时区（本次重点，未发现问题）

- `server/src/date.ts`（全文）：`toISODate` / `parseISODate` / `addDays` / `startOfWeek`（周一为首）/ `diffDays` 全用**服务器本地时区**，与"库里存本地墙上时间"的口径自洽。`localStamp(d = new Date())` 返回 `YYYY-MM-DD HH:mm:ss` 本地串，注释详载历史事故（用 `toISOString()` 让到点提醒整体差 8 小时、全部失效）——`server/src/homework.ts:73`、`server/src/plans.ts:506`、`server/src/index.ts:6492` 三处调用点都正确使用。
- `server/src/date.ts:38-45` `isValidISODate` 用正则 + **回写比对**，能挡 `2026-02-30`。`isValidTime` 严格 `^([01]\d|2[0-3]):[0-5]\d$`。
- `server/src/date.ts:101-127` `resolveSemesterWeek`：查 `weeks` 表命中优先；`week < 1` → `before`、`> totalWeeks` → `after`、表内无课 → `holiday`；未命中（整条跳过的放假周）按首末教学周判 before/after。放假后周次不错位——这正是它取代 `rawWeekNumber` 的原因。
- `server/src/date.ts:137-163` `listSemesterWeekOptions`：**先 `sort(beginDate)` 再算相邻 gap**，放假周补 `{week: null, hasClass: false}`。
- `server/src/date.ts:165-173` `urgencyOf` 本身正确；错的是 M4 的调用方。
- `server/src/calendar.ts`（全文）：`esc()` 的转义顺序（换行归一 → 剔 C0 → `\\` → `;` → `,` → `\n`）正确，不会二次转义；`stamp()` 用 `getUTC*` 出 `...Z`；`localWallClockToUtc` 用 `Date.UTC` 构造后按 `getTimezoneOffset()` 回补，东八区下得到正确的 UTC 绝对时刻；`foldIcsLine` 首行 75 / 续行 74 字节并按 UTF-8 字符边界回退；有 `dueTime` 走浮动本地时间 + 相对 `TRIGGER`，无 `dueTime` 走 `DTSTART;VALUE=DATE` + `localWallClockToUtc` 绝对闹钟（默认前一天 20:00 / 当天 08:00）。**`DTSTART;VALUE=DATE` 的 UTC 换算与 `X-WR-TIMEZONE:Asia/Shanghai` 组合正确。**
- `server/src/academicCalendar.ts:230-238` `addDaysIso`、`server/src/classroomOccupancy.ts:427-432` `addDaysIso` 都用 `Date.UTC` + `getUTC*`，**不受本地时区影响**。
- `server/src/semesterDefaults.ts`（全文）：`SEMESTER_START_DATE` 优先且校验格式；兜底 `startOfWeek(new Date(y, 8, 7))` 保证落在周一，1 月归上一学年。
- `server/src/db.ts:1985-2001` `purgeStaleGuests` 的 cutoff 用 `.toISOString().slice(0,19).replace('T',' ')`，与 SQLite `datetime('now')` 的 UTC 文本**同格式**；`server/src/index.ts:4480` `serverTimeMs` 用 `Date.parse(s.replace(' ','T')+'Z')` 显式按 UTC 解析——对 `created_at` 这类 UTC 列正确（与 `tasks.due_date` 的本地墙上时间不同源，两套口径各自自洽）。
- 跨零点：`server/src/homework.ts:69-78` `deadlineStateOf` 用 `localStamp()` 比较平台给的本地 `end_time`，`soon` 是 `now + 48h` 的**本地**串，字符串比较在 `YYYY-MM-DD HH:mm:ss` 定长格式下等价于时间比较——正确。

### 3.2 并发与一致性

- `server/src/db.ts:915` `tx()`：`BEGIN IMMEDIATE` / `COMMIT`，catch 里 try ROLLBACK 再 rethrow。**明确不可嵌套**。已逐一核对所有调用点，无嵌套：`server/src/lib.ts:271-299` `replaceExams` 内包 `examToTask` 是唯一内层，`server/src/index.ts:4066-4078` `POST /api/exams/:id/to-task` 才是在外层包 tx 的入口（注释标"评审 A8"）。**因此"`examToTask` 无事务"这条早期怀疑作废。**
- `server/src/index.ts:2117-2219` `import-replace`：手写 `BEGIN IMMEDIATE`…`COMMIT`，catch 里 try ROLLBACK，且 `res.json` 明确留在事务外（注释详述历史事故）。正确。
- `server/src/db.ts:722-832` `ensureTableRebuild`：外层 `PRAGMA foreign_keys = OFF` + try/finally 恢复（因为 PRAGMA 在事务内是空操作）；`messages` 两次重建用不同 marker（`couple_plan` / `data_change`）避免第二次被第一次短路；`tasks` 重建 marker `task_type_custom`。正确。
- `server/src/db.ts:1011` `registerUser`：`await hashPassword` 在事务**外**，`BEGIN IMMEDIATE` 内复查重名 + `COUNT(*) WHERE is_guest = 0` 判首个用户。并发首个用户竞态已消除。
- `server/src/db.ts:1756-1965` `claimGuestData`：单事务；`mergeTerms` **只调一次**（注释记录过调两次会生成两份随机 term id、课程指向不存在的学期）；`courseKey` / `taskKey` 去重；exams 用 `INSERT OR IGNORE` 靠 UNIQUE；最后 `DELETE FROM users WHERE id=? AND is_guest=1` 由 CASCADE 回收。
- `server/src/mis.ts:60-305` 会话池：`ANON_SESSION_TTL_MS=15min` / `AUTHED_IDLE_TTL_MS=2h` / `MAX_SESSIONS_PER_USER=3` / `MAX_ANON_SESSIONS=200`；`cleanupSessions` 按 `misLoggedIn` 分档并 `emitSessionDestroyed`；取用即刷新 `lastUsedAt`（滑动续期）；`findUserMisSession` 只认已登录且取 `createdAt` 最新；`destroyMisSession` 校验归属；`rebindMisSession` 过继匿名会话。`startMisSession` 的 LRU 淘汰与匿名池上限成对。
- `server/src/mis.ts:760-828` `misLogin`：**先判成功再判失败**；失败时 `jar.clear()` + `sessions.delete` + `emitSessionDestroyed`，不留半死会话。
- `server/src/platformHttp.ts:639-707` `PlatformSessionPool`：`get` 指纹不符即 drop；滑动 TTL 连 timer 一起重建（`clearTimeout` 后新建）；`put` 先 drop 同 key；`map.size >= MAX_SESSIONS` 时清过期再清最旧；`drop`/`clear` 都 `clearTimeout`。**三处 clearTimeout 齐全，无泄漏。**
- `server/src/campusRelay.ts:565-577` `enqueue`：**先建 `setTimeout`，再 `pending.set`，最后 `channel.push`**。顺序正确——若 push 提前，抢先取走任务的 poll 立刻回传结果时 `pending.get(id)` 会拿到 undefined，请求方只能等超时。
- `server/src/campusRelay.ts:579-599` `makeTask`：无 body 时**不写** `bodyB64` 字段（注释详述安卓桥 `optString` 把 JSON null 读成 `"null"` → `setDoOutput(true)` → GET 变 POST，曾致演示实验 405）。正确。
- `server/src/campusRelay.ts:220-239` `AgentChannel.take`：`finish` 有 `done` 幂等闸；超时时先从 `waiters` splice 自身再 finish。
- `server/src/rateLimit.ts`（全文）：`hit` 用 `arr.length <= max`、`isBlocked` 用 `>= max`（边界自洽）；`sweepCounterMap` 只在 `size > 5000` 时扫；`makeFanoutTracker` 用 `Map<subject, lastAt>` 且每次 hit 前 prune——注释记录了"用 Set 只增不减把 NAT 出口永久拉黑"的真实历史 bug。
- `server/src/plans.ts:548-572`：`markReminded` 靠 `WHERE reminder_sent_at IS NULL` 抢占，`server/src/index.ts:6496` 抢不到就 `continue`，**不会重复发送**；`findDueReminders` 只按 `IS NULL` 判断、不参与时间比较，因此 UTC/本地混用在此处无害。

### 3.3 错误处理

- `server/src/index.ts:652` `asyncRoute`：同步 throw 与 Promise rejection 都接；`res.headersSent` 时 `res.destroy()` 而不是二次写响应。已核对全部 `asyncRoute(async …)` handler 中"同步校验写在 try 之外"的情形——async 函数体内的同步 throw 会变成 rejection，仍被 `.then(undefined, …)` 接住（例如 `server/src/index.ts:4371-4385` `/api/home/status` 的 `sid` 校验）。
- `server/src/index.ts:179-191` 进程级兜底：`unhandledRejection` **只记日志不退出**；`uncaughtException` 标 `degraded` 后 3s `exit(1)`（注释解释：`BEGIN IMMEDIATE` 后未 try 住会让连接卡在事务里，之后所有写操作报 "cannot start a transaction within a transaction"）。因此"未捕获 rejection 打挂进程"的担忧不成立。
- `server/src/feedback.ts:530-574` `notifyAdminsByMail`：用 `void sendMail(...).then().catch()` 显式兜住，**不会 unhandled rejection**（早期怀疑作废）。
- `server/src/smtp.ts:366-468` `sendMail`：全程 try/catch，任何失败只返回 `{sent: false, reason}` **永不抛**；`RCPT TO` 单个被拒不中断整封；`read()` 整体超时后 `fail + sock.destroy()`；STARTTLS 换 socket 后清 `buf`。应答结束判定用"空格分隔行"（`-` 是续行）——注释点明这是常见错误。
- `server/src/index.ts:2228-2312` 拍照识别：`runRecognition` 用 `setImmediate(async …)` 且全 try/catch，异常写回 job，**绝不 unhandled**。
- `server/src/index.ts:3190-3212` `/api/report-card` 有注释详载真实事故：async handler 里 try 之外抛错 → unhandledRejection → 进程退出（`?lang=xx` 曾打挂全站），现所有同步校验都在 try 内。
- `server/src/index.ts:3230-3259` `/api/classroom/capacity`、`:3296-3319` `/api/calendar/academic` 同样把限流 `hit` 放在 try 内，catch 里先透传 `HttpError`（否则 429 会被改写成 502）。
- 各处 `JSON.parse` 均有保护：`server/src/mailbox.ts:153`、`server/src/classroomOccupancy.ts:480-491`（`decodeURIComponent` + `JSON.parse` 双 try，失败返回空结果）、`server/src/courseware.ts:186/230`、`server/src/platformCitel.ts:192`、`server/src/bksy.ts:94/234/253/276/387/719`、`server/src/index.ts:6007`、`server/src/db.ts:2131-2154`（`getSettings` 坏行降级为默认值，注释说明否则该用户所有页面 500）。

### 3.4 边界与参数校验（已正确 clamp 的位置）

- `/api/admin/users`（`server/src/index.ts:4507-4522`）：`Number.isFinite(raw) && raw > 0 ? Math.min(Math.trunc(raw), 500) : 200`；`offset` 同法拉 0。
- `/api/admin/client-errors`（`:4812-4820`）：`Math.min(Math.max(Math.trunc(raw), 1), 500)`。
- `/api/feedback/admin`（`:4929-4952`）：`toInt` = `Number.isFinite(n) ? Math.trunc(n) : undefined`（注释记录 NaN 进 `LIMIT ?` 会抛 `datatype mismatch`）；`/api/mailbox/list`（`:3853-3857`）+ `server/src/mailbox.ts` 双重 clamp；`server/src/feedback.ts:355-377` `listFeedbacks` 再 clamp 一次。
- `intParam` 校验 `Number.isInteger && > 0`；`/api/tasks/reorder` 先全量校验（≤500、逐项整数）再单事务写；`server/src/index.ts:969-1048` `validateCourseBody` 的 `endPeriod ≥ startPeriod`、`weekEnd ≥ weekStart`、`weeks` 1..60 去重派生；`:1096-1106` `validatePeriods` 去重且 index ≥ 1。
- `server/src/zip.ts`（全文）：`normalizeZipPath` 挡 `..`、绝对路径、Windows 非法字符、结尾点空格、保留设备名、路径 > 4096 字节抛错，**并保留结尾 `/`**（否则空目录变空文件）；`buildZip` 校验 `MAX_ENTRIES`、同名去重、单文件/累计 4GB、`dosDateTime` 年份 < 1980 回落。
- `node:sqlite` 实测两条语义（`:memory:` 实验）：`LIMIT ?` / `OFFSET ?` 传 `1.5` / `NaN` / `null` → `Error: datatype mismatch`；传 `-1` → 不限制返回全部。`createExam` 的 `ON CONFLICT (user_id, course_name, exam_date, start_time)` 依赖 `server/src/db.ts:379-396` 的四列 UNIQUE——**缺索引会抛 `ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint`，此处有四列 UNIQUE，安全**。

### 3.5 导入链路（指纹与去重）

- `server/src/ddlImport.ts`（全文）：`existingDdlKeys` 一次全量读 + `applyDdlDrafts` 单事务 + 批内 `seen` 集合，**不会重复插入**；`removeImportedDdl` 用 `instr(title, ?) = 1` 而非 `LIKE`（避免 `_` / `%` 通配符误伤）。
- `server/src/labImport.ts`（全文）：`courseDedupeKey` / `taskDedupeKey` 是纯函数，`seen` 同时防"库里已有"与"本批重复"；`existingCourseKeys` 的 SELECT 列与 key 定义**完全一致**（注释记录过"两份实现漂移"的历史 bug，现已收敛）；`applyLabDrafts` 整批一个 `tx()`。
- `server/src/index.ts:5634-5739` `add-to-schedule`：`handled` 与 `courseKeys` / `taskKeys` **刻意分开**（注释记录过历史 bug：落不了周的实验也进了 `handled`，前端据此标"已加入"并 disable，用户既加不进也点不了重试）。
- `server/src/homework.ts:112-150` `upsertHomeworks` 与 `server/src/grades.ts:362-380` `replaceGrades`：前者刻意不删（取舍见 L5），后者先 DELETE 再 INSERT 且**只在 `failedCtypes` 为空时调用**（`server/src/index.ts:2907`，避免单类成功清空另一类）——保护正确。
- `server/src/changes.ts`（全文）：`hashOf` 用 sha1(JSON.stringify(items))；`prev.length === 0` 直接返回 `[]`（首次同步不刷屏）；`recordDomainChanges` 无论有无变动都回写快照，仅在有 diff 时 `notifyChanges`（`MAX_DIGEST_ITEMS=6`，try/catch warn）。

### 3.6 资源与构建

- `server/src/index.ts:6436/6459/6487/2486` 四个定时器全部 `.unref()` 且各自 try/catch；`shutdown`（`:6509-6558`）二次信号立即 `exit(1)`、`wal_checkpoint(TRUNCATE)` + `db.close()` + 8s force 定时器（unref）+ `closeIdleConnections()`。
- `server/src/platformHttp.ts:223-287` `requestRaw`：socket `timeout` + **墙钟超时**双保险（防慢滴流）、`MAX_BODY_BYTES` 超限 `req.destroy`、`res.on('end')` / `on('error')` 都 `clearTimeout`。
- `server/src/mis.ts:505-563` `jarFetch`：`redirect:'manual'` 手动跟随，**每跳发请求前判白名单**；`response.body?.cancel().catch(()=>{})` 防连接泄漏；`readBounded` 限制响应体。
- `server/src/fetchAcademicCalendar`（`server/src/academicCalendar.ts:301-344`）与 `fetchClassroomCapacity`（`server/src/classroom.ts`）：`AbortController` + timer 在 `finally` 里成对清理；`redirect:'manual'` 且 `status === 0 || 300-399` 一律拒绝。
- `server/src/index.ts:3463-3499` 课件导出闸门：`Semaphore(2)` + `zipExportBusyUsers`，`await acquire()` 前后各查一次 per-user 忙（防等槽位期间同用户插队），finally 里 `delete` + `release`。
- `server/src/index.ts:3502-3548` `streamCoursewareZip`：三种空结果分别报错（全未开放 / 全失败 / 没有可导出文件），`X-Export-Skipped/Failed/Truncated/Files` 显式 `Access-Control-Expose-Headers`。
- `server/src/index.ts:3680-3751` `safeAttachmentContentType`：CR/LF → octet、正则不符 → octet、`ATTACHMENT_SAFE_MIME` 白名单**排除 svg 与 text/html**；`nosniff` + RFC 5987 双写文件名。
- `server/src/index.ts:3596-3645` `consumeDownloadTicket`：**先删再判过期**（一次性），且 kind 不符不消耗（评审 H2 已修）；`server/src/index.ts:3811-3840` `res.headersSent` 时 destroy，`sendTicketError` 走 `escapeHtmlBasic`。
- `server/build.mjs`（全文）：`esbuild.buildSync` 出 `dist/index.cjs.tmp` → `rmSync` + `renameSync` 原子替换；产物自检 4 项（`task_type_custom`、`BETWEEN 1 AND 20`、`taskTypes`、`\u767B\u8BB0`）+ 旧三值 CHECK 反向检查，任一缺失 `exit(1)`。`server/dist/index.cjs` 2,732,005 字节、mtime 2026-11-09 18:22:37，**晚于所有源码 mtime**（`index.ts` 11:40、`db.ts` 11:54），未发现产物落后于源码。项目不是 git 仓库，无法比对提交历史。
- `server/src/ssoSm2.ts`（全文）：SM2 源码以**内联常量** `SSO_SM2_SOURCE` 打进 bundle（`ssoSm2.source.ts` 由 `scripts/gen-sm2-source.mjs` 生成），`node:vm` 沙箱内执行并缓存 `encrypt`。**dist 无磁盘资源依赖，`ssoSm2.min.js` 的引入方式不会导致运行时缺文件。**
- `server/src/credAtRest.ts` / `credMigration.ts` / `credCrypto.ts` / `independentAccounts.ts`：AES-256-GCM、`decryptSecret` 解不开**抛错而不是回空串**（避免伪装成"密码错误"）、`encryptSecret('')` 原样返回（空串是"沿用原密码"哨兵）、`upsertAccount` 用 `ON CONFLICT ... CASE WHEN excluded.password = '' THEN 旧值`、启动期迁移跳过空串与已加密行、加密结果为空绝不覆盖。
- `server/src/uploads.ts`（全文）：引用来源只有 `posts` 与 `feedbacks` 两表的 `images`；`grep uploadsDir` 只命中 `server/src/index.ts:529/530/545/4866/6462`，**未发现其它表/字段引用 uploads 目录**（头像存 data URL），因此 `sweepOrphanUploads` **不会误删**。`statSync` 失败 / 非普通文件 / 未过 `MIN_AGE_MS` 都跳过，`unlinkSync` 包 try。
- `server/src/index.ts:532-550` `/uploads/:name`：需会话 + `UPLOADS_FILE_RE = /^[a-z0-9]{1,16}-[0-9a-f]{16}\.(?:png|jpg|webp)$/` + `dotfiles:'deny'`，且 `app.use('/uploads', …)` 兜底 404。
- `server/src/mailCompose.ts`：`composeHtml` **先转义再插 `<br>`**；`findBadAddress` 长度 + 正则双判；`parseRecipients` 支持 `, ; ， ； \n` 并大小写去重。
- `server/src/vision.ts`：`extractJsonArray` 三级容错（对象包裹 → 首尾括号 → 截断补 `]`）；`toInt` 先拦空串；`callVision` 用 `AbortSignal.timeout`，401/429 分别抛；`withTransientRetry` 只重试 retryable；`normalizeCourses` 每行要么成课要么进 `errors`，**不静默丢行**。
- `server/src/recognizeJob.ts`：`JOB_TTL_MS=10min`；`getRecognizeJob` 校验 userId 归属并惰性删过期；`activeJobCount` 只数 pending/running（注释记录过"数全部导致 10 分钟内成功 3 次后第 4 次被 429"的真实 bug）。
- `server/src/index.ts:1165-1320` 认证限流全套：`loginIpLimit(60s,30)` / `loginFailLimit(5min,5)`（注释：key 必须带 IP，否则可锁死别人账号）/ `registerIpLimit(1h,60)` / `registerGlobalLimit(1h,200)` / `captchaFailLimit(10min,20)` / `registerTakenProbeLimit(1h,10)`，全部"先判后记"；`takenUsernameError` 额度用尽回通用文案；`TIMING_EQUALIZER_HASH` 消时序。
- `server/src/index.ts:193-219` `trust proxy` 默认 `'loopback'`，注释详述为何不能写数字 `1`（XFF 伪造可绕过所有 IP 限流，附实测"60 次 0 拦"）；`:242-266` `LARGE_BODY_PATHS` + `needsLargeBody` 精确匹配（评审 M6 修过 `startsWith` 前缀放宽）。
- `server/src/index.ts:4855-4874` `/api/feedback/upload`：**落盘成功后才 `hit`** 两个限流桶（失败不占额度）。

---

## 4. 无法判断意图的代码

以下不是 bug，但需要产品/作者的判断才能定论。列出而不擅自"修"。

### 4.1 `wantsTokenInBody` 依赖部署拓扑

`server/src/index.ts:895-897`

```ts
const wantsTokenInBody = (req) => !req.headers['x-forwarded-for'] && !req.headers['x-real-ip']
```

即"没有反代头时才把 token 放进 body"。生产必过 nginx（写 XFF），逻辑成立；但**把 node 直接暴露到公网时该判断失效**（token 会被塞进 body，落进各种访问日志）。代码注释已声明该风险，故不算缺陷，但是一个**部署契约**：必须在文档里写明"不可绕过反代"。

**判断依据**：`server/src/index.ts:193-219` 的 `trust proxy = 'loopback'` 与这段是同一套假设的两半。

### 4.2 游客迁移的任务去重键不含时间

`server/src/db.ts:1843-1845`

```ts
const taskKey = (t) => `${t.title}|${t.due_date}`
```

不含 `due_time` / `type`。后果：游客导入了"高数作业 · 第 3 章"（周一 23:59）与"高数作业 · 第 3 章"（周二 10:00），注册合并时**只迁一条**。

**判断依据**：`server/src/db.ts:1771-1779` 的注释把这归类为"宁可少迁"的取舍（迁移静默丢数据 vs 迁移产生重复条目）。这确实是个取舍，但**用户看到的是"合并后少了一条待办"且没有任何提示**。建议至少在合并结果里回一个"跳过 N 条重复"的计数供前端提示。

### 4.3 `mondayFromMicrosoftDate` 对 `/Date(millis+0800)/` 是"加偏移"

`server/src/academicCalendar.ts:92-115`

```ts
const millis = Number(m[1])
const offsetMinutes = m[2] ? Number(m[2]) / 100 : 480
return new Date(millis + offsetMinutes * 60_000)
```

标准 `/Date(...)/` 语义里毫秒值**已经是 UTC**，此时再 `+ 8h` 会整体偏移 8 小时。但代码注释表明这里是照着线上实际抓包的口径写的（教务系统给的 millis 实际是本地墙上时间）——**在两种可能的语义里选了后者**。

**判断依据**：需要抓一次真实的 `hidJson` 响应核对。**验证方法**：`curl` 一次教务日历页，取 `hidJson` 里任一周的 `/Date(...)/` 值，与页面表格里显示的日期对比；若相差 8 小时即为重复加偏移。东八区部署下 `weekAtDate`/`firstTeachingMonday` 全部依赖这个函数，一旦错就是整学期周次错位。

### 4.4 `getOverview.thisWeek` 只统计 pending

`server/src/lib.ts:463-472`

```ts
const thisWeek = pending.filter(t => t.dueDate > tomorrowISO && t.dueDate <= weekEndISO)
```

只算 `pending`，而 `getMonthData` / `getWeekData` 的 cell 里 `done` 任务也会出现（urgency 为 `upcoming`）。两处口径不同。

**判断依据**：首页概览的"本周"计数不把已完成任务算进去，是个合理的产品选择（"我本周还要做什么"），但月/周视图把 done 也列出来会让用户对不上数。**需产品确认**，不改代码。

### 4.5 `allDayAlarmTimes` 超过 2 项时第 3 项起落错日期

`server/src/calendar.ts:166-176`

```ts
const targets = allDayTimes.map((hm, i) => ({ hm, date: i === 0 ? dueDate - 1 : dueDate }))
```

只有第 1 项落"前一天"，第 2 项起全部落"当天"。`IcsOptions.allDayAlarmTimes` 是公开选项，但当前唯一调用点 `server/src/index.ts:5374` 不传该选项（默认 2 项），**非现网问题**。

**判断依据**：若要支持 3 项及以上，"前一天/当天"的划分规则本身就没有定义（3 项该怎么分？），需要产品先定语义。当前默认值下行为正确。

---

## 附：复核痕迹

- 所有行号基于 2026-11-15 的工作副本（`server/src/index.ts` 6561 行、`db.ts` 2167 行、`mis.ts` 2047 行）。
- 两条早期怀疑已**主动作废**，避免误导后续修复：
  1. "`examToTask` 无事务导致孤儿任务"——`server/src/lib.ts:271-299` `replaceExams` 已包 `tx()`，`server/src/index.ts:4066-4078` 入口也包 tx，无嵌套。
  2. "`notifyAdminsByMail` 未捕获 rejection 打挂进程"——`server/src/feedback.ts:530-574` 用 `void … .then().catch()` 显式兜住，且 `server/src/index.ts:179-181` 的 `unhandledRejection` 只记日志不退出。
- `node:sqlite` 的 `:memory:` 实验只用于确认 `LIMIT/OFFSET` 的类型约束与 `ON CONFLICT` 需要 UNIQUE 支撑这两条语义，未触碰 `server/data/bjtu-helper.db`。
