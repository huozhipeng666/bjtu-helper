### 2.2 展开（高 / 中，含可直接采用的修复代码）

---

#### B-H1 · 设置页「返回」按钮会连带提交整页表单 — **高**

**位置**：`web/src/pages/SettingsView.tsx:229-234`

```tsx
  return (
    <form onSubmit={handleSave}>                                       {/* :229 整页是表单 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 2px 16px' }}>
        <button className="topbar-btn" onClick={onBack} aria-label="返回">   {/* :231 ← 缺 type="button" */}
          <IconChevronLeft size={22} />
        </button>
```

**成因**：HTML 规定 `<button>` 的默认 `type` 是 `submit`。整个设置页包在 `<form onSubmit={handleSave}>` 里，所以这个按钮点下去先派发 `submit`、再执行 `onClick`。同一个文件里其余 7 个按钮（`:308` `:312` `:322` `:356` `:359` `:398` `:407`）**都写了 `type="button"`，只有这一个漏了**。

**触发条件**：进入「课表 → 学期设置」→ 改任意一个节次时间（或者什么都不改）→ 点左上角「‹ 返回」。100% 复现，无需造数据。

**影响范围**：
1. 点「返回」→ 浏览器先派发 `submit` → `handleSave` 校验并 `await updateSettings({ semester, periods })` → **服务端被写入当前表单内容**，用户完全没打算保存；
2. 若表单当前恰好非法（开学日期被清空、节次被删到 0 条），会看到一闪而过的红色 `form-error`，然后页面还是退出了 —— 用户不知道发生了什么；
3. 成功后 `setMsg('已保存 ✓')` 与 `onSaved(updated)` 都会执行，`onSaved` 会触发 App 重取 settings 并 bump `refreshKey`，所有页面无谓重拉一次。

**修复**：

```tsx
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 2px 16px' }}>
        {/* type="button" 必需：外层整页是 <form onSubmit={handleSave}>，
            不写 type 时默认 type=submit，点「返回」会连带把整张设置表单提交一次 */}
        <button type="button" className="topbar-btn" onClick={onBack} aria-label="返回">
          <IconChevronLeft size={22} />
        </button>
```

> 顺带建议：把这一页的「返回」换成不依赖表单语义的结构（例如把 `<form>` 下移到设置项区域，标题栏留在外面），从根上消除这类隐患。但那属于结构调整，本报告不强制。

---

#### B-H2 · DDL 勾选的完成动画定时器是单槽 ref，覆盖后并发提交 — **高**

**位置**：`web/src/pages/DDLView.tsx:194-223`（清理在 `:99-105`）

```tsx
    buzz(10)
    setCompletingId(t.id)
    completingTimer.current = setTimeout(async () => {      // :209 直接覆盖上一个未清的 timer
      try {
        await toggleTask(t.id)
        setCompletingId(null)                                // :212 无条件清空，会砍掉别人的动画
        onMutated()
        setJustDoneId(t.id)
        justDoneTimer.current = setTimeout(() => setJustDoneId(null), 600)  // :216 同样覆盖
```

**成因与触发链**：
1. 第 1 次点击 → `completingTimer.current = T1`；
2. 460ms 内第 2 次点击 → 守卫 `if (completingId === t.id) return`（`:196`）只挡「同一条」，第 2 条通过 → `completingTimer.current = T2`，**T1 仍在定时器队列里且没有任何引用**；
3. T1 到点 → 对任务 A 调 `toggleTask`，然后 `setCompletingId(null)` 把正在播的 B 的「完成中」样式一起清掉；
4. T2 到点 → 对 B 再调一次。结果是两次请求并发、B 的动画被提前终止；
5. 卸载清理（`:99-105`）只能 `clearTimeout(completingTimer.current)`，即只清到 T2 —— **T1 会在组件卸载后继续执行并 setState**，还会多打一次 `toggleTask`。

**触发条件**：DDL 页在「今天」分组里连续快速勾选两条不同任务，两次点击间隔 < 460ms（桌面与移动均必现）。

**影响范围**：连勾两条时第二条的划掉动画被瞬间撤销、条目先跳一下再消失；弱网下两条请求可能乱序返回，`onMutated()` 触发的重拉把其中一条显示回未完成（用户以为「勾了没生效」）；离开页面再回来，可能多一条被「鬼勾」完成。

**修复**（可直接替换 `handleToggle` 的 pending→done 分支）：

```tsx
    // pages/DDLView.tsx:206-222  （handleToggle 的 pending→done 分支）
    // 先播完成动画（时长与 CSS .task-item.completing 对齐 ~0.46s），随后真正切换
    buzz(10)
    setCompletingId(t.id)
    /* completingTimer 是单槽 ref：直接赋值会让上一条的 460ms 回调照常执行，
       用户连点两条就发出两次 toggleTask，卸载清理也只能清到最后一条。
       所以覆盖前必须先清旧的，并且回调用函数式 setState 只清自己。 */
    if (completingTimer.current) clearTimeout(completingTimer.current)
    const myId = t.id
    completingTimer.current = setTimeout(async () => {
      completingTimer.current = null
      try {
        await toggleTask(myId)
        setCompletingId((cur) => (cur === myId ? null : cur))
        onMutated()
        setJustDoneId(myId)
        if (justDoneTimer.current) clearTimeout(justDoneTimer.current)
        justDoneTimer.current = setTimeout(() => {
          justDoneTimer.current = null
          setJustDoneId((cur) => (cur === myId ? null : cur))
        }, 600)
      } catch (err) {
        setCompletingId((cur) => (cur === myId ? null : cur))
        onToast?.(err instanceof Error ? err.message : '完成任务失败，请检查网络')
      }
    }, 460)
```

> 若还想覆盖「动画播到一半切走页面」的场景，再补一个 `mountedRef`：卸载 effect 里置 `false`，回调开头 `if (!mountedRef.current) return`。当前 `:99-105` 的清理只能防「尚未触发」的定时器。

---

#### B-H3 · 「复制订阅地址」在 http 下静默假成功 — **高**

**位置**：`web/src/pages/ProfileView.tsx:277-284`

```tsx
  async function copyFeed() {
    try {
      await navigator.clipboard?.writeText(feedUrl)   // ← `?.`：clipboard 为 undefined 时整句变 no-op
      setCalMsg('已复制订阅地址')
```

**成因**：`navigator.clipboard` 只在 secure context（https / localhost）存在。校园内网 `http://` 部署下它是 `undefined`，`navigator.clipboard?.writeText(...)` 求值为 `undefined`，`await undefined` **立即成功** → 走「已复制」分支。**剪贴板里什么都没有。** 这不是猜想：`web/src/lib/markdownExport.ts:26-30` 的注释自陈「本项目常被部署在校园内网的 http:// 地址上」。

**触发条件**：以 `http://` 访问 → 我的 → 日历订阅 → 点「复制订阅地址」。

**影响范围**：提示「已复制订阅地址」→ 用户切到日历 App 粘贴 → 粘出来的是上一次复制的内容（或空）。这是「提示成功但功能完全没生效」，比报错更糟，用户会认为日历订阅功能坏了。同一文件 `importIcs`（`:213`）用的正是这个 feedUrl，用户会反复试。同款问题另见 B-M9（复制群组密钥），后果更严重——密钥复制失败会让对方加不进群。

**修复**（复用仓里已有的三级降级实现）：

```tsx
// pages/ProfileView.tsx 顶部
import { copyText } from '../lib/clipboard'

// pages/ProfileView.tsx:277-284 替换
  async function copyFeed() {
    /* 不能用 navigator.clipboard?.writeText —— http 下 clipboard 是 undefined，
       可选链会让整句变成 no-op 却照样提示"已复制"。copyText 内部有
       textarea + execCommand 的降级链，并返回真实结果。 */
    const ok = await copyText(feedUrl)
    setCalMsg(ok ? '已复制订阅地址' : '复制失败，请长按地址手动复制')
  }
```

`web/src/lib/clipboard.ts:22` 已导出 `copyText(text: string): Promise<boolean>`，无需新增依赖。

---

#### B-M1 · `canDownload` 语义反转，「禁止下载」的课件被标成可下载 — **中**

**位置**：`server/src/courseware.ts:141`

```ts
// 140 行注释：缺失时按允许（沿用参考仓库）；只有明确 '2' 才判不允许
canDownload: it.stu_download === undefined || it.stu_download === null
  ? true
  : str(it.stu_download) === '2',       // ← 141 行：注释说 '2' = 不允许，这里却返回 true(允许)
```

**四处证据一致，只此一处相反**：
- `server/src/courseware.ts:18` 文件头注释：`stu_download === '2'` 表示**不允许**下载；
- `web/src/components/apps/CoursewareApp.tsx:154`：`if (!node.canDownload) → 提示"该文件未开放下载"`；
- `CoursewareApp.tsx:448`：`{!n.canDownload && <span className="cw-tag is-bad">未开放</span>}`；
- `CoursewareApp.tsx:475-477`：`disabled={!n.canDownload}` / `title={n.canDownload ? '下载' : '该文件未开放下载'}`。

**触发条件**：智慧教学平台中老师把课件设为「不允许下载」（接口返回 `stu_download === '2'`），然后用户在课件页查看或整目录导出。

**影响范围**：
1. 前端不显示「未开放」角标、下载按钮可点、复选框可勾选 → 用户以为能下；
2. 点击后必然失败：`server/src/courseware.ts:205` 抛 `平台未返回有效的下载地址（该文件可能未开放下载）`，但错误发生在**点击之后**；
3. 整目录导出时本应被 `server/src/coursewareTree.ts:80` 的 `if (!n.canDownload) { skipped.push(n.name); continue }` 跳过，现在不跳过 → 进入 `bksyDownloadCourseware`（`server/src/courseware.ts:215-239`）失败 → 计入 `r.failed` → 响应头 `X-Export-Failed`（`server/src/index.ts:3534`）变大。用户看到「部分文件下载失败」，包里也不全，且**无法从 UI 看出这是平台限制而非网络问题**。

**修复**：改一个字符。

```ts
canDownload: it.stu_download === undefined || it.stu_download === null
  ? true
  : str(it.stu_download) !== '2',
```

改完后「禁止下载」的课件会被 `coursewareTree.ts:80` 归入 `skipped` 而不是 `failed`，导出响应头语义恢复正确。

---

#### B-M2 · 教室占用：`week` 只判整数，空串与负数穿透进上游 — **中**

**位置**：`server/src/index.ts:4409-4414`

```ts
const week = Number(req.query.week)
if (!Number.isInteger(week)) throw new HttpError(400, 'week 需为整数（教学周次）')
const data = await misFetchOccupancy(sid, uid(req), week, buildingId, semesterId)
```

**触发条件**（两条，都是普通 GET，无需特殊构造）：
- `GET /api/classroom/occupancy?sid=xxx&building=1&week=` → `Number('') === 0` → `Number.isInteger(0)` 为真 → **放行**，`zc=0`；
- `GET /api/classroom/occupancy?sid=xxx&building=1&week=-3` → 放行，`zc=-3`。

**同仓已有同款教训**：`server/src/vision.ts:439-444` 的 `toInt` 专门先拦空串，注释原文即「注意 `Number('') === 0`」。此处没有沿用。

**影响范围**：`zc` 的语义是「第 N 教学周」（`server/src/classroomOccupancy.ts:461-464`、`server/src/bksy.ts:345` 注释：平台 `WEEK_CODE=0` 是「开学前一周，无课」）。查 0 周 → 表格**恒为空**，用户以为「这楼整周没课」；负数在部分上游接口被当成「全部/默认」，会返回**别的学期**的占用 → 用户按错的教室去自习。

**修复**：

```ts
const week = Number(req.query.week)
if (!Number.isInteger(week) || week < 1 || week > 60) {
  throw new HttpError(400, 'week 需为 1~60 的整数（教学周次）')
}
```

上界 60 与 `server/src/index.ts:1883` 的 `parseSemesterWeeks`（0..80）／`semesterDefaults`（1..60）口径对齐。

---

#### B-M3 · 中继回传缺 `status` 时，正常出口被误判传输失败并熔断 60 秒 — **中**

**位置**：`server/src/campusRelay.ts:548`（`settleResult`），配合 `server/src/campusRelay.ts:608`

```ts
// settleResult
entry.resolve({ status: Number(body.status ?? 0), headers: ..., bodyB64: ..., error: body.error })

// isTransportFailure
const isTransportFailure = (res: RelayResult): boolean => !!res.error || !(res.status > 0)
```

**触发条件**：任一中继客户端回传的结果对象**没有 `status` 字段**（或 `status: null` / `status: "abc"`）：
- `Number(null ?? 0)` → `0` → `!(0 > 0)` → `true` → 判为传输失败；
- `Number("abc")` → `NaN` → `!(NaN > 0)` → `true` → 同样判失败。

失败后连锁：`server/src/campusRelay.ts:693/710` 调 `markFailure` → `recordTransportFailure()` 把 `suspectUntil` 设成 `now + DEVICE_SUSPECT_MS(60s)`（`:188`）并 `dropProbeCache`。之后 60 秒内该出口不再被选用，用户看到 `校园网出口刚才连不上学校站点，已暂时停用`（`:664`）—— **但出口其实是好的**。

**当前是否会触发**：已核对仓库内两个现网客户端，**都会显式带 `status`**（`scripts/campus-relay.mjs:261-277`、`web/src/lib/deviceRelay.ts:173-182`）。因此这是**协议健壮性缺口**而非现网故障；定级「中」是因为协议一旦演进、或第三方/旧版本客户端接入就立刻变成真实故障，且现象是「间歇性全站导入失败」，极难定位。

**修复**：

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

#### B-M4 · 月视图 `urgency` 以「网格首周周日」为界，`thisWeek` 判定错位 — **中**

**位置**：`server/src/lib.ts:430`（`getMonthData`），对照 `server/src/lib.ts:369`（`getWeekData`，正确）

```ts
// getMonthData（错）
const gridStart = startOfWeek(new Date(year, month, 1))       // :410 月首所在周的周一
...
urgency: urgencyOf(t.dueDate, todayISO, toISODate(addDays(gridStart, 6)), t.status)   // :430
//                                        ^^^^^^^^^^^^^^^^^^^^^^ 恒为"第 1 行的周日"

// getWeekData（对）
urgencyOf(t.dueDate, todayISO, weekEnd, t.status)              // :369 本周边界
```

`server/src/date.ts:165-173` 的判据：

```ts
if (status === 'done') return 'upcoming'
const diff = diffDays(todayISO, dueDate)
if (diff < 0) return 'overdue'
if (diff === 0) return 'today'
if (diff === 1) return 'tomorrow'
if (dueDate <= weekEndISO) return 'thisWeek'   // ← 这里用的是那个固定值
return 'upcoming'
```

**触发条件**：打开月视图（`GET /api/month?date=2026-11-01`）。网格首周是 10/26（周一）～11/1（周日），`addDays(gridStart,6)` = `2026-11-01`。凡 `dueDate > 2026-11-01` 且不在今天/明天范围内的任务，`thisWeek` 恒为 `false`，一律落 `upcoming`。

**影响范围**：
- 单元格内：无差异（`web/src/styles.css:3394-3399` 把 `.mc-chip.thisWeek` 与 `.mc-chip.upcoming` 划为同一档色）；
- **当日任务弹窗内有差异**：`web/src/pages/MonthView.tsx:205` 把 `t.urgency` 传给 `web/src/components/TaskList.tsx:83` → `TaskItem.tsx:108` 的 `className={\`task-urgent ${urgency}\`}`，而 `web/src/styles.css:1764` 的 `.task-urgent.thisWeek` 是独立颜色。用户点开某一天，本该是「本周」档的任务显示成「未来」档颜色；
- 文案无差异（`web/src/lib/date.ts:100-103` 对两者都返回「还剩 N 天」）。

**修复**（在 cell 循环内按天计算，而不是用网格起点）：

```ts
// server/src/lib.ts:428-430 —— cell 循环内
    const tasks: WeekTask[] = allTasks
      .filter((t) => t.dueDate === dayISO)
      .map((t) => {
        /* 周界必须是「这一天所在周的周日」，不是「网格第 1 行的周日」。
           用网格起点会让本月的第 2 周起全部落到 upcoming。 */
        const cellWeekEnd = toISODate(addDays(startOfWeek(d), 6))
        return { ...t, urgency: urgencyOf(t.dueDate, todayISO, cellWeekEnd, t.status) }
      })
```

> 代价：`startOfWeek(d)` 在 42 格循环里多算 42 次，纯日期运算可忽略。

---

#### B-M5 · 识别任务轮询：旧任务的响应会覆盖新任务状态 — **中**

**位置**：`web/src/lib/recognizer.ts:76-97`

```ts
        const cur = jobRef.current
        if (!cur || cur.jobId !== jobId) return      // :78-79 只校验"进入回调时"
        ...
            const s = await getRecognizeJobStatus(cur.jobId)   // :88
            errorCountRef.current = 0
            const upd: RecogJob = { jobId: s.jobId, ... }
            setJobAndPersist(upd)                     // :97 返回后没有再次校验 jobId
```

**成因**：`claim()` 第一步是 `stopPoll()`（`:68-70`），它把 `inFlightRef.current` 复位并 `clearTimeout`。于是**旧 job 那次已经发出去的 `getRecognizeJobStatus` 的 Promise 仍然在飞**，只是失去了「下一个周期」；它 resolve 后走到 `:88-97`，代码没有再判 `jobRef.current?.jobId === jobId`，就把旧任务的 `status/phase/result` 写进 `job` 并落 localStorage。

**触发条件**：拍照识别课表 → 结果还没出来时用户又发起一次识别（或从其它入口 `claim()` 了新 job），两次任务的后台轮询在途请求重叠。

**影响范围**：新任务正在「识别中 62%」时，进度条突然倒回旧任务的状态；若旧任务已 `done`，`:98-102` 会 `setPending(true)` + `stopPoll()` —— **新任务的轮询被彻底掐死**，用户看到旧任务的结果（甚至几张图串错），且再也没有进度更新，只能刷新页面。因为 `claim` 会把 jobId 写进 localStorage，刷新后仍可能回到错误的任务。

**修复**：

```ts
            // lib/recognizer.ts:88-97 —— 在 await 之后补一次 jobId 校验
            const s = await getRecognizeJobStatus(cur.jobId)
            /* 二次校验：请求在途期间用户可能已 claim 了新任务（stopPoll 会把
               inFlightRef 复位，旧响应照样会回来）。旧任务的响应绝不能写进新任务。 */
            if (jobRef.current?.jobId !== jobId) return
            errorCountRef.current = 0
```

> 建议同时把 `finally { inFlightRef.current = false }`（`:129-131`）也加上同样的短路，避免旧任务在 finally 里把新任务刚置上的 inFlight 清掉。

---

#### B-M6 · 游客点「拍照导入」并被拦下登录后，导入弹窗不会自动打开 — **中**

**位置**：`web/src/App.tsx:698-723`（`finishAuthFlow`）+ `:1239`（`DDLView` 的消费点）

```tsx
    if (a === 'mis') {
      setMisImportOpen(true)
      return
    }
    setAutoImport(a)                     // :722 —— 'photo' 也走这里
```

```tsx
              autoOpenImport={autoImport === 'exam' ? 'exam' : null}   // :1239 只认 exam
              onAutoOpenHandled={() => setAutoImport(null)}            // :1240 唯一的清除点
```

**成因**：`finishAuthFlow` 只对 `'share' / 'couple' / 'mis'` 做了显式分支，`'photo'` 落到兜底 `setAutoImport('photo')`。而全仓唯一读取 `autoImport` 的地方是 `DDLView`（`:1239`），且只匹配 `'exam'`；`photoImportOpen` 只在 `ScheduleView.onImportPhoto` 的回调里被置 true。于是登录后**没有任何代码**把 `photoImportOpen` 置 true → 弹窗不打开，用户点击的意图丢失（与 `:704-721` 注释里承诺的「用户不必再点一次」相反）；且 `autoImport` 永久停在 `'photo'`，没有任何路径会清它，作为一次性信号悬挂后会污染所有未来读该状态的分支。

**触发条件**：以游客身份打开「课表」页 → 点拍照导入（`onImportPhoto` → `requireLogin('photo')`，`App.tsx:1215-1219`）→ 弹出登录层 → 登录成功。

**影响范围**：游客 → 拍照导入 → 登录 → 回到课表页，**什么也没发生**；用户会以为登录把功能弄丢了。对比「课表导入」（`'mis'`）走的是 `setMisImportOpen(true)`，会正确补开 —— 体验不一致。

**修复**：

```tsx
    // App.tsx:714-723  （finishAuthFlow 尾部）
    if (a === 'mis') {
      setMisImportOpen(true)
      return
    }
    /* 拍照导入与课表导入同理：弹窗由 App 渲染，这里直接把状态置上。
       不能塞进 autoImport —— autoImport 是"给已经挂载的页面看的一次性信号"，
       当前只有 DDLView 的 'exam' 分支在消费它，'photo' 会永久悬挂且没人打开弹窗。 */
    if (a === 'photo') {
      setPhotoImportOpen(true)
      return
    }
    /* 只剩 'exam'：DDL 页已经挂载（拦截发生在 DDL 页内），一次性信号能被消费 */
    setAutoImport(a)
```

---

#### B-M7 · 首页「下一节课」把正在上的课排除，「现在上课」成了死分支 — **中**

**位置**：`web/src/pages/HomeView.tsx:124-137` 与 `:141-150`

```tsx
    for (const d of week.days) {
      const isToday = d.date === week.date            // :125 ← 应该用 d.isToday
      if (!isToday && next) break
      for (const c of d.courses) {
        const dt = startDT(d.date, c.startTime)
        if (dt.getTime() >= now.getTime()) {          // :129 ← 已开始的课被排除
```

```tsx
    const ms = next.dt.getTime() - now.getTime()
    if (ms <= 0) return '现在上课 · 正在进行'          // :144 ← 永远走不到
```

**成因与触发链**：
1. `:129` 用 `startTime >= now` 过滤，**正在上的课（start < now < end）从不进入候选**。所以首页在 8:00–8:45 显示的是 10:00 那节课，而不是「正在上高数」；
2. `:144` 的 `ms <= 0 → '现在上课 · 正在进行'` 因此只有一种触发方式：某节课被选为 `next` 后，30s 定时器（`:95-97`）把 `now` 推过它的开始时刻，但此时 effect 依赖 `now` 会重算 `useMemo` → `next` 被换成更晚的课 → 文案又变回倒数。**实际观测不到该分支**；
3. `:125` 的 `d.date === week.date`：`week.date` 是**请求时传入的 date**（`server/src/lib.ts:378` 返回 `date: dateISO`），`/api/home` 前端不传 date 时它恰好等于今天，所以现在「碰巧对」；但同文件 `:119` 已有正确口径 `week.days.find(d => d.isToday)`。这是错的写法配上了能工作的调用点，一旦以后给 `getHome` 传了日期立刻错位。

**触发条件**：周一到周五任意一节课的上课时间内打开首页（或停在首页不动）。

**影响范围**：上课期间首页顶部提示「下一节课 · 还有 1 小时 40 分」，而用户此刻正坐在那门课的教室里。这是首页最显眼的一块信息。

**修复**：

```tsx
    // pages/HomeView.tsx:120-137
    /* 判断"今天"必须用服务端给的 isToday：week.date 只是本次请求的锚点日期，
       不保证是今天（getHome 传了 date 参数时就不是） */
    const endMs = (dateISO: string, hm: string) => startDT(dateISO, hm).getTime()

    let next: { course: Course; dt: Date; label: string; running: boolean } | null = null
    for (const d of week.days) {
      const isToday = d.isToday
      if (!isToday && next) break
      for (const c of d.courses) {
        const begin = startDT(d.date, c.startTime)
        /* 判"还没下课"而不是"还没上课"：用 >= now 会把正在上的课排除掉，
           于是"现在上课 · 正在进行"永远走不到，用户上课时看到的是下一节课 */
        if (endMs(d.date, c.endTime) > now.getTime()) {
          if (!next || begin.getTime() < next.dt.getTime()) {
            const label = isToday ? `今天 ${c.startTime}-${c.endTime}` : `${weekdayCN(d.weekday)} ${c.startTime}-${c.endTime}`
            next = { course: c, dt: begin, label, running: begin.getTime() <= now.getTime() }
          }
        }
      }
      if (isToday && next) break
    }
```

```tsx
    // pages/HomeView.tsx:141-150 —— 倒计时文案按 running 分支
    const countdown = useMemo(() => {
      if (!next) return null
      if (next.running) return '现在上课 · 正在进行'
      const ms = next.dt.getTime() - now.getTime()
      ...
    }, [next, now])
```

---

#### B-M11 · 大 body 分流的 `homework/submit` 分支漏改，仍是裸前缀匹配 — **中**（本次新发现）

**位置**：`server/src/index.ts:298-302`（对照 `server/src/index.ts:278-285`）

```ts
// index.ts:284-285  ← M6 已修，正确
const needsLargeBody = (path: string): boolean =>
  LARGE_BODY_PATHS.some((p) => path === p || path.startsWith(p + '/'))

// index.ts:295-302  ← 同一份文件，同一个意图，这行没改
const largeJson = express.json({ limit: '8mb' })
const submitJson = express.json({ limit: '10mb' })

app.use((req, res, next) => {
  if (req.path.startsWith('/api/homework/submit')) return submitJson(req, res, next)   // ← 第 299 行
  return needsLargeBody(req.path) ? largeJson(req, res, next) : next()
})
app.use(express.json({ limit: '64kb' }))
```

**成因**：评审 M6 的修复只动了 `needsLargeBody` 这个**判定函数**，漏掉了第 299 行那条**独立的、手写的**判定分支。两者本应同源，现在一份精确、一份前缀。`needsLargeBody` 的注释明确写着「`/api/homework/submit-any` → 不命中 ← 这才是要修的」，但 299 行依然是裸 `startsWith`。

**触发条件**：任何客户端 `POST /api/homework/submit-anything`（或 `submitting`、`submit.old` 等任意同前缀路径）。

**影响范围**：`body-parser` 在 Express 路由表匹配**之前**执行，因此这个 10MB 解析器会先把整个 body 读进内存并完成 JSON 解析，然后才由路由层返回 404。攻击者无需任何身份（`authenticate` 读的是 header 不是 body），只要持续往这个不存在的前缀发 10MB body 就能让服务端**读满带宽 + 撑高内存**。这与 M6 修复前 `LARGE_BODY_PATHS.some(p => path.startsWith(p))` 的暴露面**完全一致**——M6 只关掉了一半的门。

**验证方式**（本地起服务后）：

```bash
# 期望：413（被 64kb 闸门拒）；实际：走到 404 且服务端已经把 10MB 读完
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  -H 'Content-Type: application/json' \
  --data-binary @<(head -c 10000000 /dev/zero | tr '\0' 'a' | sed 's/^/{"x":"/;s/$/"} /') \
  http://127.0.0.1:3001/api/homework/submit-nothing
```

**修复**（推荐方案 B：单一事实源，杜绝再次分叉）：

```ts
// 方案 A：就地写精确匹配（最小改动）
app.use((req, res, next) => {
  const p = req.path
  if (p === '/api/homework/submit' || p.startsWith('/api/homework/submit/')) {
    return submitJson(req, res, next)
  }
  return needsLargeBody(p) ? largeJson(req, res, next) : next()
})
```

```ts
// 方案 B：把"该路径用哪个上限"抽成函数，两条分支同源（推荐）
/* index.ts:284 附近，紧跟 needsLargeBody 之后 */
const SUBMIT_BODY_PATHS = ['/api/homework/submit']
/** 与 needsLargeBody 同语义：精确路径，或该路径下的子路径 */
const needsSubmitBody = (path: string): boolean =>
  SUBMIT_BODY_PATHS.some((p) => path === p || path.startsWith(p + '/'))

/* index.ts:298 */
app.use((req, res, next) => {
  if (needsSubmitBody(req.path)) return submitJson(req, res, next)
  return needsLargeBody(req.path) ? largeJson(req, res, next) : next()
})
```

注意 `/api/homework/submit` 同时在 `LARGE_BODY_PATHS`（`index.ts:261`）里，所以两种方案都必须**先判 submit 再判 large**（顺序不能反，否则 8mb 解析器先消费掉 `req.body`，后面 10mb 那个会因 `req.body` 已存在而直接跳过 —— 这正是 `index.ts:250` 那段注释描述的问题）。

**回归验证**：改完后跑 `test:units`（含提交链路），并确认 `POST /api/homework/submit` 仍能提交 8MB body（10mb 生效）；`POST /api/homework/submit/nothing` 返回 404 但**服务端不再读完 10MB**。

> 配套建议（不属本条范围但同源）：`LARGE_BODY_PATHS` 的 7 条里，`/api/courses/recognize-lab-photo` 已被注释标注「已下线，保留以免旧客户端拿到 413」。这类「保留但已下线」的入口应该有到期清理项，否则它会长期是一块无人使用的放宽面。

---

### 2.3 其余中危条目的定位速查

| 编号 | 根因一句话 | 修法要点 |
|---|---|---|
| **B-M8** | 服务端 `server/src/index.ts:4286-4312` 只给传入的 ids 写 `sort_order = 1..n`，其余不动；前端 `TaskList.tsx:39-59` 只提交当前分组 → 两个分组各自从 1 开始编号 | **待确认产品语义**：要么前端提交全量 id、要么服务端按「同 user 全表重排」。不确认别动 |
| **B-M9** | 三个页面 4 处直接 `navigator.clipboard.writeText`，无 `lib/clipboard.ts` 的降级链 | 统一改 `import { copyText } from '../lib/clipboard'`，并在失败时给「长按手动复制」兜底提示。**群组密钥复制失败会让对方加不进群，比订阅地址更严重** |
| **B-M10** | `MailboxApp.tsx:136-149` 用 `offset: messages.length` 取下一页，而服务端返回的是全量分页 + 追加时不去重 | 改为服务端返回 `nextOffset`/`hasMore`，前端用去重 Map 合并；或直接改「替换」而非「追加」 |

### 2.4 低危条目的定位速查

| 编号 | 位置 | 根因与修法 |
|---|---|---|
| B-L1 | `server/src/index.ts:4448` | `/api/overview` 既没 try/catch 也不是 `asyncRoute`。包成 `asyncRoute(async (req,res) => { ... })` 即可让 `fail()` 统一返回 JSON |
| B-L2 | `server/src/index.ts:1049-1094` | `validateTaskBody` 给 `title` 加 `slice(0,200)`、`notes` 加 `slice(0,5000)`，超长直接 400 |
| B-L3 | `server/src/campusRelay.ts:494/514` | `const waitMs = Math.max(1000, Math.min(30000, Number(req.query.wait) || 25000))` |
| B-L4 | `server/src/campusRelay.ts:248-262` | prune 后仍满则拒绝新建（返回 429 或让调用方重试），而不是无上限增长 |
| B-L5 | `server/src/homework.ts:153` | `listHomeworks` 补 `WHERE synced_at > datetime('now', '-14 days')`，与注释承诺一致 |
| B-L6 | `server/src/index.ts:6457` ↔ `uploads.ts:28` | 二者取一，把注释改成 2 小时（实现是对的，注释是错的） |
| B-L7 | `MessageCenter.tsx:50-58` | 加 `let cancelled = false` + cleanup，或复用 `lib/useAbortController` |
| B-L8 | `AdminView.tsx:121-124` | `toastTimerRef` + 覆盖前 `clearTimeout` |
| B-L9 | `AdminFeedback.tsx:88-96` | 要么 `abortRef.current?.abort()` 后再建新的，要么删掉不用的 AbortController |
| B-L10 | `NotifySettingsCard.tsx:108-128` | `askPermission` 里加 `mountedRef`，卸载时 resolve 一个 rejected/false |
| B-L11 | `lib/date.ts:80-105` | 入口处 `if (!Number.isFinite(t)) return ...`，非法日期返回空串而非「逾期 NaN 分钟」 |
| B-L12 | `lib/icsExport.ts:268` | 描述用 `compressWeeks(weeks)`（`lib/weeks.ts` 已有）替代「第 min-max 周」 |
| B-L13 | `App.tsx:947-964` | `exitTimerRef` + 卸载 cleanup |
| B-L14 | `App.tsx:311-314` | 把时间戳写入移到 `await` 成功之后 |
| B-L15 | `DDLView.tsx:138-139` | 复用现成的 `lib/useNowMinute`（`HomeView` 已在用），它会对齐 `visibilitychange` |
| B-L16 | `TaskForm.tsx:61-71` | 两个 effect 里加 `cancelled` 标志 |
| B-L17 | `ProfileView.tsx:208-223` | 复用 `lib/useAbortController` 或手传 `signal` |
| B-L18 | `CoupleView.tsx:227-239` | `if (!silent) { setLoading(true) }` 的同时把 `catch` 里的 `setErr` 也套 `if (!silent)` |
| B-L19 | `ShareView.tsx:103-118` | 同 B-L18 |
| B-L20 | `TaskForm.tsx:96`/`CourseForm.tsx:112`/`FeedbackForm.tsx:64` | 三个 `handleSubmit` 开头加 `if (submitting) return`（`disabled` 只挡鼠标，回车与快速连击仍能进） |
| B-L21 | `DDLView.tsx:313` | 有自定义排序时文案改成「自定义顺序」 |
| B-L22 | `ShareView.tsx:372-380` | 切群组时先 `setDetail(null)`，或按 groupId 加 `key` 强制重挂 |

<!--SECTION-3-SECURITY-->
