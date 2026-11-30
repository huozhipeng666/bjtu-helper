# 前端逻辑 Bug 排查报告（只读审查）

- 审查对象：`D:\workbuddy_workspace\bjtuuuyyy\web\`（React 18 + TS + Vite，1435 行 App + 2590 行 api + 10556 行 styles）
- 审查范围：仅「功能不正确」。安全面见 `review-20261115/sec-web.md`；动画 / 视觉 / `100vh` / 安全区见 UI 同事。
- 审查方式：逐文件通读 `pages/*`、`components/*`、`components/apps/*`、`lib/*`、`api.ts`、`App.tsx`，并对照 `server/src/*` 核实接口语义（排序、时区、`week.date` 口径）。
- **未修改任何源码文件**；`tsc -p web/tsconfig.json --noEmit` 保持 exit 0，所以本报告不含类型问题。
- 结论计数：高危 3 条、中危 6 条、低危 13 条，共 22 条（另有 3 条标「待确认」）。

---

## 1. 前端结构概览

```
main.tsx
 ├─ registerServiceWorker()            pwa.ts：load 后注册 /sw.js，precache /assets
 ├─ window 'error' / 'unhandledrejection'  → reportClientError（只上报，不阻止崩溃）
 └─ <StrictMode><ErrorBoundary><App/><AppUpdateGate/></ErrorBoundary></StrictMode>

App.tsx（全局状态机的唯一持有者）
 ├─ 会话：token / user(游客或真实账号) / booted / bootFailure
 │    └─ 启动 effect：userCache 快照先行 → me() + getSettings() → ensureGuestSession 兜底
 ├─ 导航：tab(week|schedule|ddl|profile) + showApps/appPage + 5 个全屏覆盖态
 │    ├─ parseTabHash() / hashchange → setTab（单向写 hash 用 replaceState）
 │    └─ lib/back.ts：pushState 栈 + popstate，Modal/子页各自 useBackStep
 ├─ 一次性信号：autoImport('exam'|'photo') / pendingAction / loginPrompt / claimDialog
 ├─ 未读角标：refreshUnread(30s 节流) + visibilitychange + onUnreadChanged 强制重拉
 └─ 桥接：widgetBridge(桌面小组件) / notifySync(通知排程) / theme / scheduleDisplay

pages/
 ├─ HomeView       getHome()           本周 + 概览 + 考试聚合，30s setInterval 驱动"下一节课"
 ├─ ScheduleView   getWeek()           日/周/月视图；月视图委托 MonthView
 │   ├─ WeekGrid   纯渲染网格          nowLine 每 60s setInterval
 │   ├─ ScheduleDisplaySheet(显示偏好) / ShareScheduleSheet(分享图)
 │   └─ MonthView  getMonth()          42 格月历
 ├─ DDLView        getTasks()+getCourses()  分组由 lib/ddlSections 纯函数算
 │   └─ TaskList(HTML5 拖拽) / TaskDetailModal / CourseMisImport / TaskForm
 ├─ ProfileView    子页 messages|compose|inbox|detail|…
 │   ├─ MessageCenter / FeedbackForm / FeedbackInbox / FeedbackDetail
 │   └─ NotifySettingsCard / CreditSummaryCard / 日历订阅（.ics feed）
 ├─ ShareView      空间课表群组列表 → ShareDetailPage（忙闲表 / 门槛 / 密钥）
 ├─ CoupleView     情侣课表 + 共同计划
 ├─ SettingsView   学期设置 / 学期管理 / 节次时间表（**整页是一个 <form>**）
 ├─ AdminView(+AdminFeedback)
 ├─ AppsView → AppEntryHost → components/apps/*（16 个子应用）
 └─ AuthView（游客建号失败兜底）→ AuthForm / LoginSheet

lib/（纯逻辑 + 自写 hook，多数已被单点复用）
 ├─ 数据正确性：weeks / conflicts / examWindow / ddlSections / icsExport / date / pickerData
 ├─ hook：useAbortController / useNowMinute / useDismissable / useCountUp / sessionState
 ├─ 传输层：api.ts（rawFetch + ApiError + inflightGets 合并 + 401 全局事件）
 └─ 桥：pwa / widgetBridge / notifyBridge / notifySync / calendarBridge / deviceRelay / saveFile

api.ts（2590 行，全部 HTTP 的唯一出口）
 rawFetch(path, init, timeoutMs, externalSignal)  25s 超时 / 120s 下载
   └ requestOnce → 401 时 dispatchEvent('bjtu:session-expired')（/api/auth/* 除外）
       └ request() → 无 signal 的 GET 走 inflightGets 合并（带 signal 一律不合并）
```

---

## 2. 问题清单

### 2.1 总表

| # | 位置 | 一句话 | 严重度 |
|---|---|---|---|
| H1 | `web/src/pages/SettingsView.tsx:231` | 「返回」按钮缺 `type="button"`，在 `<form>` 内默认 submit，点返回会连带保存整页设置 | 高 |
| H2 | `web/src/pages/DDLView.tsx:209-222` | `completingTimer` 单槽 ref 被直接覆盖，460ms 内连勾两条会并发 `toggleTask` 且动画互相打断 | 高 |
| H3 | `web/src/pages/ProfileView.tsx:279` | `navigator.clipboard?.writeText` 用了 `?.`，http 部署下静默跳过却提示「已复制订阅地址」 | 高 |
| M1 | `web/src/lib/recognizer.ts:88-97` | 识别任务轮询拿到响应后未二次校验 jobId，旧任务的响应会覆盖新任务状态 | 中 |
| M2 | `web/src/App.tsx:722` + `:1239` | `finishAuthFlow` 对 `'photo'` 置 `autoImport`，但只有 `'exam'` 被消费，拍照导入登录后不会自动打开 | 中 |
| M3 | `web/src/pages/HomeView.tsx:129` + `:144` | 用 `dt >= now` 筛「下一节课」，正在上的课被排除，`'现在上课 · 正在进行'` 成死分支 | 中 |
| M4 | `web/src/components/TaskList.tsx:39-59` + `pages/DDLView.tsx:234-241` | 排序只提交当前分组 id，服务端是「整批重写 1..n」，跨分组 `sort_order` 重复 | 中（待确认可见性） |
| M5 | `web/src/pages/CoupleView.tsx:479/992`、`pages/ShareView.tsx:482/502` | 裸用 `navigator.clipboard.writeText`，无语义降级；校园内网 http 下复制必然失败 | 中 |
| M6 | `web/src/components/apps/MailboxApp.tsx:136-149` | 分页 offset 取 `messages.length`，且追加时不去重，翻页会重复 / 错位 | 中 |
| L1 | `web/src/components/MessageCenter.tsx:50-58` | `reload()` 无取消、`useEffect(reload, [])`，卸载后仍 setState | 低 |
| L2 | `web/src/pages/AdminView.tsx:121-124` | toast 的 `setTimeout` 无 ref/无 clear，连点会提前清掉新消息 | 低 |
| L3 | `web/src/components/AdminFeedback.tsx:88-96` | `loadMore` 建了 `AbortController` 却从不 abort | 低 |
| L4 | `web/src/components/NotifySettingsCard.tsx:108-128` | `askPermission` 的 Promise 在卸载后永不 resolve，`busy` 悬挂 | 低 |
| L5 | `web/src/lib/date.ts:80-105` | `dueDate` 非法时 `relativeDueText` 返回「逾期 NaN 分钟」 | 低（待确认） |
| L6 | `web/src/lib/icsExport.ts:268` | 周次有洞时描述写「第 1-5 周」（实为 1/3/5），事件本身正确 | 低 |
| L7 | `web/src/App.tsx:947-964` | 「再按一次退出」的 2s `setTimeout` 无清理 | 低 |
| L8 | `web/src/App.tsx:311-314` | 未读数请求**先**写节流时间戳，失败也占掉 30s 窗口 | 低 |
| L9 | `web/src/pages/DDLView.tsx:138-139` | `todayISO` 每次渲染重算但无定时器，跨午夜分组不刷新 | 低 |
| L10 | `web/src/components/TaskForm.tsx:61-71` | 两个取数 effect 无 `cancelled`/abort，卸载后 setState | 低 |
| L11 | `web/src/pages/ProfileView.tsx:208-223` | `importIcs` 裸 `fetch` 无 signal、无卸载判断 | 低 |
| L12 | `web/src/pages/CoupleView.tsx:227-239` | `load(silent)` 的 `silent` 只挡 loading，不挡 `setErr`/`setLoading(false)` | 低 |
| L13 | `web/src/pages/ShareView.tsx:104-118` | 列表页 `reload(silent)` 失败时仍 `setErr`，静默刷新会弹错误卡 | 低 |
| L14 | `web/src/components/TaskForm.tsx:96`、`components/CourseForm.tsx:112`、`components/FeedbackForm.tsx:64` | `handleSubmit` 缺 `if (submitting) return` 幂等守卫，只靠按钮 `disabled` | 低（待确认） |
| L15 | `web/src/pages/DDLView.tsx:313` | 有手动排序后仍显示「按截止时间排列」，文案与事实不符 | 低 |
| L16 | `web/src/pages/ShareView.tsx:372-380` | 切换群组时 `detail` 未清空，短暂显示上一组的成员与密钥 | 低 |

---

### 2.2 高危

#### H1 — 设置页「返回」按钮会连带提交整页表单

`web/src/pages/SettingsView.tsx:229-234`

```tsx
  return (
    <form onSubmit={handleSave}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 2px 16px' }}>
        <button className="topbar-btn" onClick={onBack} aria-label="返回">   // ← 缺 type="button"
```

- **触发条件**：进入「课表 → 学期设置」→ 随便改一个节次时间（或什么都不改）→ 点左上角「‹ 返回」。
- **机制**：整个设置页包在 `<form onSubmit={handleSave}>` 里（`SettingsView.tsx:229`），HTML 规定 `<button>` 的默认 `type` 是 `submit`。同文件其它 7 个按钮（`:308/:312/:322/:356/:359/:398/:407`）都显式写了 `type="button"`，只有这个漏了。
- **用户可见影响**：
  1. 点「返回」→ 浏览器先派发 `submit` → `handleSave` 校验并 `await updateSettings({semester, periods})` → **服务端被写入当前表单内容**，用户完全没打算保存；
  2. 若表单当前恰好非法（比如开学日期被清空、节次被删到 0 条），会看到一闪而过的红色 `form-error`，然后页面还是退出了 —— 用户不知道发生了什么；
  3. 成功后 `setMsg('已保存 ✓')` 与 `onSaved(updated)` 都会执行，`onSaved` 会触发 App 重取 settings 并 bump `refreshKey`，所有页面无谓重拉一次。
- **修复**：

```tsx
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '10px 2px 16px' }}>
        {/* type="button" 必需：外层整页是 <form onSubmit={handleSave}>，
            不写 type 时默认 type=submit，点「返回」会连带把整张设置表单提交一次 */}
        <button type="button" className="topbar-btn" onClick={onBack} aria-label="返回">
          <IconChevronLeft size={22} />
        </button>
```

#### H2 — DDL 勾选的完成动画定时器是单槽 ref，覆盖后并发提交

`web/src/pages/DDLView.tsx:194-223`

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

- **触发条件**（桌面/移动均必现）：DDL 页在「今天」分组里连续快速勾选两条不同任务，两次点击间隔 < 460ms。
- **机制**：
  1. 第 1 次点击 → `completingTimer.current = T1`；
  2. 460ms 内第 2 次点击 → 守卫 `if (completingId === t.id) return`（`:196`）只挡「同一条」，第 2 条通过 → `completingTimer.current = T2`，**T1 仍在 window 的定时器队列里且没有任何引用**；
  3. T1 到点 → 对任务 A 调 `toggleTask`，然后 `setCompletingId(null)` 把正在播的 B 的「完成中」样式一起清掉；
  4. T2 到点 → 对 B 再调一次。结果是两次请求并发、B 的动画被提前终止。
  5. 卸载清理（`:99-105`）只能 `clearTimeout(completingTimer.current)`，即只清到 T2 —— **T1 会在组件卸载后继续执行并 setState**（React 18 不警告，但会打到一个已卸载组件的 state 上，并多打一次 `toggleTask`）。
- **用户可见影响**：连勾两条时第二条的划掉动画被瞬间撤销、条目先跳一下再消失；弱网下两条请求可能乱序返回，`onMutated()` 触发的重拉把其中一条显示回未完成（用户以为「勾了没生效」）；离开页面再回来，可能多一条被「鬼勾」完成。
- **修复**（可直接替换 `handleToggle` 的 pending→done 分支）：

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

#### H3 — 「复制订阅地址」在 http 下静默假成功

`web/src/pages/ProfileView.tsx:277-284`

```tsx
  async function copyFeed() {
    try {
      await navigator.clipboard?.writeText(feedUrl)   // ← `?.`：clipboard 为 undefined 时整句变 no-op
      setCalMsg('已复制订阅地址')
```

- **触发条件**：站点以 `http://` 访问（校园内网部署，`lib/markdownExport.ts:26-30` 的注释明确说"本项目常被部署在校园内网的 http:// 地址上"）→ 我的 → 日历订阅 → 点「复制订阅地址」。
- **机制**：`navigator.clipboard` 只在 secure context（https / localhost）存在。http 下它是 `undefined`，`navigator.clipboard?.writeText(...)` 求值为 `undefined`，`await undefined` 立即成功 → 走「已复制」分支。**剪贴板里什么都没有**。
- **用户可见影响**：提示「已复制订阅地址」→ 用户切到日历 App 粘贴 → 粘出来的是上一次复制的内容（或空）。这是"提示成功但功能完全没生效"，比报错更糟，用户会认为日历订阅功能坏了。同一文件 `importIcs`（`:213`）用的正是这个 feedUrl，用户会反复试。
- **修复**（复用仓里已有的三级降级实现，`lib/clipboard.ts:22` 与 `lib/markdownExport.ts:32` 都实现了「clipboard → textarea+execCommand → false」）：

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

---

### 2.3 中危

#### M1 — 识别任务轮询：旧任务的响应会覆盖新任务状态

`web/src/lib/recognizer.ts:76-97`

```ts
        const cur = jobRef.current
        if (!cur || cur.jobId !== jobId) return      // :78-79 只校验"进入回调时"
        ...
            const s = await getRecognizeJobStatus(cur.jobId)   // :88
            errorCountRef.current = 0
            const upd: RecogJob = { jobId: s.jobId, ... }
            setJobAndPersist(upd)                     // :97 返回后没有再次校验 jobId
```

- **触发条件**：拍照识别课表 → 结果页还没出来时用户又发起一次识别（或从其它入口 `claim()` 了新 job），两次任务的后台轮询在途请求重叠。
- **机制**：`claim()` 的第一步是 `stopPoll()`（`:68-70`），它把 `inFlightRef.current` 复位为 `false` 并 `clearTimeout`。于是**旧 job 那次已经发出去的 `getRecognizeJobStatus` 的 Promise 仍然在飞**，只是失去了"下一个周期"；它 resolve 之后走到 `:88-97`，代码没有再判 `jobRef.current?.jobId === jobId`，就把旧任务的 `status/phase/result` 写进 `job` 并落 localStorage。
- **用户可见影响**：新任务正在「识别中 62%」时，进度条突然倒回旧任务的状态；若旧任务已 `done`，`:98-102` 会 `setPending(true)` + `stopPoll()` —— **新任务的轮询被彻底掐死**，用户看到旧任务的结果（甚至几张图串错），且再也没有进度更新，只能刷新页面。因为 `claim` 会把 jobId 写进 `localStorage`，刷新后仍可能回到错误的任务。
- **修复**：

```ts
            // lib/recognizer.ts:88-97 —— 在 await 之后补一次 jobId 校验
            const s = await getRecognizeJobStatus(cur.jobId)
            /* 二次校验：请求在途期间用户可能已 claim 了新任务（stopPoll 会把
               inFlightRef 复位，旧响应照样会回来）。旧任务的响应绝不能写进新任务。 */
            if (jobRef.current?.jobId !== jobId) return
            errorCountRef.current = 0
```

> 建议同时把 `finally { inFlightRef.current = false }`（`:129-131`）也加上同样的短路，避免旧任务在 finally 里把新任务刚置上的 inFlight 清掉。

#### M2 — 游客点「拍照导入」并被拦下登录后，导入弹窗不会自动打开

`web/src/App.tsx:698-723`（`finishAuthFlow`）+ `:1239`（`DDLView` 的消费点）+ `:1215-1219`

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

- **触发条件**：以游客身份打开「课表」页 → 点拍照导入按钮（`onImportPhoto` → `requireLogin('photo')`，`App.tsx:1215-1219`）→ 弹出登录层 → 登录成功。
- **机制**：`finishAuthFlow` 只对 `'share' / 'couple' / 'mis'` 做了显式分支，`'photo'` 落到兜底 `setAutoImport('photo')`。而全仓唯一读取 `autoImport` 的地方是 `DDLView`（`:1239`），且只匹配 `'exam'`；`photoImportOpen` 只在 `ScheduleView.onImportPhoto` 的回调里被置 true。于是：
  1. 登录后**没有任何代码**把 `photoImportOpen` 置 true → 弹窗不打开，用户点击的意图丢失（与同文件 `:704-721` 注释里承诺的"用户不必再点一次"相反）；
  2. `autoImport` 永久停在 `'photo'`，没有任何路径会清它（`onAutoOpenHandled` 只在 DDLView 收到 `'exam'` 时调用）。它是 `GuestAction` 类型的一次性信号，悬挂后污染所有未来读该状态的分支。
- **用户可见影响**：游客 → 拍照导入 → 登录 → 回到课表页，**什么也没发生**；用户会以为登录把功能弄丢了。对比「课表导入」（`'mis'`）走的是 `setMisImportOpen(true)`，会正确补开 —— 体验不一致。
- **修复**：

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

#### M3 — 首页「下一节课」把正在上的课排除，「现在上课」成了死分支

`web/src/pages/HomeView.tsx:124-137` 与 `:141-150`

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

- **触发条件**：周一到周五任意一节课的上课时间内打开首页（或停在首页不动）。
- **机制**：
  1. `:129` 用 `startTime >= now` 过滤，**正在上的课（start < now < end）从不进入候选**。所以首页在 8:00–8:45 显示的是 10:00 那节课，而不是"正在上高数"。
  2. `:144` 的 `ms <= 0 → '现在上课 · 正在进行'` 因此只有一种触发方式：某节课被选中为 `next` 之后，30s 定时器（`:95-97`）把 `now` 推过了它的开始时刻，但此时 effect 依赖 `now` 会重算 useMemo → `next` 被换成更晚的课 → 文案又变回倒数。**实际观测不到该分支**。
  3. `:125` 的 `d.date === week.date`：`week.date` 是**请求时传入的 date**（`server/src/lib.ts:378` 返回 `date: dateISO`），`/api/home` 前端不传 date（`api.ts:961` + `HomeView.tsx:66-90`）时它恰好等于今天，所以现在"碰巧对"；但同文件 `:119` 已有正确口径 `week.days.find(d => d.isToday)`。这是错的写法配上了能工作的调用点，一旦以后给 `getHome` 传了日期（比如"看某天的首页"）立刻错位。
- **用户可见影响**：上课期间首页顶部提示「下一节课 · 还有 1 小时 40 分」，而用户此刻正坐在那门课的教室里。这是首页最显眼的一块信息。
- **修复**：

```tsx
    // pages/HomeView.tsx:120-137
    /* 判断"今天"必须用服务端给的 isToday：week.date 只是本次请求的锚点日期，
       不保证是今天（getHome 传了 date 参数时就不是） */
    const startMs = (dateISO: string, hm: string) => startDT(dateISO, hm).getTime()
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
    // pages/HomeView.tsx:141-150
    const countdown = useMemo(() => {
      if (!next) return ''
      if (next.running) return '现在上课 · 正在进行'
      const ms = next.dt.getTime() - now.getTime()
      ...
```

#### M4 — 分组内拖拽排序会把不同分组的 `sort_order` 写成同一批值

`web/src/components/TaskList.tsx:39-46`（上下箭头）与 `:48-59`（拖放）+ `web/src/pages/DDLView.tsx:234-241`

```tsx
  function moveItem(fromIndex: number, delta: number) {
    ...
    onReorder(next.map((i) => i.task.id))       // ← 只有"当前这个列表"的 id
  }
```

```tsx
  async function handleReorder(ids: number[]) {
    try {
      await reorderTasks(ids)
```

服务端语义（已核实）：`server/src/index.ts:4286-4312` 是**整批重写**——`parsed.forEach((id, i) => stmt.run(i + 1, id, userId))`，且 `UPDATE tasks SET sort_order = ? WHERE id = ?`，即**只给传入的 id 写 1..n，其它任务原样不动**。排序查询是 `server/src/lib.ts:106`：`ORDER BY CASE WHEN t.sort_order = 0 THEN 1 ELSE 0 END, t.sort_order, t.due_date, t.due_time, priority, t.id`。

- **触发条件**：DDL 页「今天」分组有 3 条、点一下某条的上箭头 → 前端只提交这 3 个 id，写成 `1/2/3`。此时「本周」分组的任务可能仍然是上次操作留下的 `1/2/3`。
- **机制**：`sort_order` 在**不同分组之间出现重复值**。分组渲染（`DDLView.tsx:370-409`）会把各组隔开，所以组内顺序看起来是对的；但 `sort_order` 相同时服务端退化为按 `due_date/due_time/priority/id` 排，一旦某天跨组并列（例如把「今天」的任务顺延到「本周」不会发生，但把「本周」的拖到「逾期」区间会），顺序就与用户拖的相对位置无关。
- **用户可见影响**：拖完顺序看着对，切 tab 回来 / 下拉刷新后部分条目换了位置；「全部」视图下拖一条，另一组的某条也跟着跳。用户会认为排序不生效。
- **可见性待确认**：DDL 页是分组渲染，跨组穿插只在"同组内既有手动序又有 0 值任务"或"两组共享 sort_order 后其中一组有成员换了分组"时可见。**建议按下面修法定死语义**。
- **修复**（保证全表 `sort_order` 唯一；`tasks` 已按服务端序排列，其它分组顺序原样保留）：

```tsx
  // pages/DDLView.tsx:234-241
  async function handleReorder(ids: number[]) {
    try {
      /* reorder 接口是「按传入顺序整批重写 sort_order=1..n」，未传入的任务原样保留。
         只传当前分组会让不同分组出现相同的 sort_order，重拉后跨组穿插。
         这里把本组新顺序接在其它任务现有顺序之后，全表 sort_order 才能唯一。 */
      const inGroup = new Set(ids)
      const others = tasks.filter((t) => !inGroup.has(t.id)).map((t) => t.id)
      await reorderTasks([...ids, ...others])
      onMutated()
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '更新排序失败')
    }
  }
```

> `MonthView.tsx:99-106` 的 `handleReorder` 有同样问题（同一接口），改法一致。

#### M5 — 密钥 / 邀请文案复制在 http 下直接失败（无降级）

`web/src/pages/CoupleView.tsx:479`、`:992`、`web/src/pages/ShareView.tsx:482`、`:502`

```tsx
    try {
      await navigator.clipboard.writeText(text)     // 无 ?.、无降级
      onToast('已复制邀请文案')
    } catch {
      onToast('分享失败，请手动复制密钥')
    }
```

- **触发条件**：http 部署（校园内网）→ 空闲课表 / 情侣课表 → 点「复制密钥」或「分享邀请」。
- **机制**：`navigator.clipboard` 为 `undefined` → `navigator.clipboard.writeText` 抛 `TypeError: Cannot read properties of undefined` → 被 catch。与 H3 相反，这里**至少会报错**，所以只是功能降级；但仓里已有 `lib/clipboard.ts:22` 的三级降级实现（`HomeworkApp` 就在用），这四处没用。
- **用户可见影响**：这是加入群组 / 绑定情侣的唯一通道（密钥是 4~8 位人工转述），校园内网用户点「复制」永远失败，只能长按手动选中。`ShareView:502` 的 `shareSecret` 还会先试 `nav.share`（WebView 里多半不可用）再落到必失败的 clipboard，两条路都不通。
- **修复**（四处一致）：

```tsx
// pages/ShareView.tsx / pages/CoupleView.tsx 顶部
import { copyText } from '../lib/clipboard'

  async function copySecret() {
    if (!detail) return
    const ok = await copyText(detail.group.secret)
    onToast(ok ? '密钥已复制' : '复制失败，请长按密钥手动复制')
  }

  async function shareSecret() {
    if (!detail) return
    const text = `加入「${detail.group.name}」的空闲课表，密钥：${detail.group.secret}`
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> }
    if (typeof nav.share === 'function') {
      try {
        await nav.share({ title: '空闲课表', text })
        return
      } catch {
        /* 用户取消或环境不支持 → 退回复制 */
      }
    }
    const ok = await copyText(text)
    onToast(ok ? '已复制邀请文案' : '分享失败，请手动复制密钥')
  }
```

#### M6 — 邮箱分页：offset 用本地条数、追加不去重

`web/src/components/apps/MailboxApp.tsx:136-149`

```tsx
  async function loadList(reset: boolean) {
    const start = reset ? 0 : messages.length          // :137
    ...
      setMessages((prev) => (reset ? r.messages : [...prev, ...r.messages]))   // :148
```

- **触发条件**：收件箱翻到第 2 页前后，服务端有新邮件到达（`total` 变化 → 第一页整体后移一条）；或用户在列表里把某封标记已读 / 详情页回写后本地做过增删。
- **机制**：
  1. `start = messages.length` 假设"服务端列表 = 本地列表"。服务端有新邮件时第 2 页的第一条 × 2 页首的重复（同一封出现两次）；
  2. `[...prev, ...r.messages]` 不去重，重复项会渲染两遍，且 `key` 用邮件 id → React 会因重复 key 报警告并可能错乱渲染；
  3. 本地若做过 `setMessages(prev => prev.map(...isRead))`（`:182`，不改长度，安全）；但任何删除/插入都会让 offset 错位，跳过或重复一批。
- **用户可见影响**：翻页看到重复邮件；「加载更多」之后越翻越乱，`total` 与列表条数对不上；控制台出现 duplicate key 警告。
- **修复**：

```tsx
  async function loadList(reset: boolean) {
    const start = reset ? 0 : messages.length
    setLoadingList(true)
    setError('')
    try {
      if (!sidRef.current) {
        setPhase('login')
        setLoginKey((k) => k + 1)
        return
      }
      const r = await listMails(sidRef.current, start, PAGE_SIZE)
      setTotal(r.total)
      /* 分页期间服务端列表会变（新邮件插到最前），offset 分页必然出现重复。
         合并时按 id 去重，保证同一封邮件只渲染一次。 */
      setMessages((prev) => {
        if (reset) return r.messages
        const seen = new Set(prev.map((m) => m.id))
        return [...prev, ...r.messages.filter((m) => !seen.has(m.id))]
      })
      setPhase('list')
    } catch (err) {
      fail(err, '收件箱加载失败')
    } finally {
      setLoadingList(false)
    }
  }
```

---

### 2.4 低危

#### L1 — `MessageCenter.reload()` 无取消，卸载后仍 setState
`web/src/components/MessageCenter.tsx:50-58`
```tsx
  function reload() {
    setLoaded(false)
    listMessages(false)
      .then(setItems)
      .catch((e) => setError(...))
      .finally(() => setLoaded(true))
  }
  useEffect(reload, [])
```
- **触发**：消息中心刚打开（网络慢）就按返回键。
- **影响**：请求继续飞完并打到已卸载组件上（React 18 静默），弱网下每次进出都多一次无用请求；`listMessages(false)` 不支持 signal 所以在途不会被取消。
- **修复**：
```tsx
  useEffect(() => {
    let cancelled = false
    setLoaded(false)
    listMessages(false)
      .then((rows) => { if (!cancelled) { setItems(rows); setError('') } })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : '加载失败') })
      .finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [])
```

#### L2 — `AdminView` 的 toast 定时器无 ref/无 clear
`web/src/pages/AdminView.tsx:121-124`
```tsx
  function toast(m: string) {
    setMsg(m)
    setTimeout(() => setMsg(''), 2500)
  }
```
- **触发**：管理员连续做两个操作（间隔 < 2.5s），例如先「封禁」再「重置密码」。
- **影响**：第一个 timer 到点把**第二个**消息提前清掉；同时多个 timer 会在卸载后继续 setState。
- **修复**：
```tsx
  const msgTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (msgTimer.current) clearTimeout(msgTimer.current) }, [])
  function toast(m: string) {
    setMsg(m)
    if (msgTimer.current) clearTimeout(msgTimer.current)
    msgTimer.current = setTimeout(() => { msgTimer.current = null; setMsg('') }, 2500)
  }
```

#### L3 — `AdminFeedback.loadMore` 建了 AbortController 却从不 abort
`web/src/components/AdminFeedback.tsx:88-96`
- **触发**：评论区点「加载更多」后立刻关闭管理页。
- **影响**：卸载后 `setItems/setTotal/setError` + 浪费一次请求。`reload`（`:59-82`）是正确写法（`return () => ac.abort()` 被 `useEffect` 当清理函数），`loadMore` 漏了同样的收尾。
- **修复**：
```tsx
  const moreAc = useRef<AbortController | null>(null)
  useEffect(() => () => moreAc.current?.abort(), [])
  async function loadMore() {
    moreAc.current?.abort()
    const ac = new AbortController()
    moreAc.current = ac
    ...
    if (ac.signal.aborted) return
  }
```

#### L4 — `NotifySettingsCard.askPermission` 的 Promise 卸载后永不 resolve
`web/src/components/NotifySettingsCard.tsx:108-128`
- **触发**：点开通知开关 → 系统权限框弹出 → 立刻返回上一页。
- **影响**：`handleToggle` 里 `await askPermission()` 永久挂起，`setBusy(false)` 在 `finally` 里永远不执行（组件已卸载所以看不见），但若用户很快再进来，`busy` 初值是 `false`，所以只泄漏一个闭包与一个 interval 句柄（cleanup 已 clearInterval）。
- **修复**：给 Promise 加一个 `settled` 标志，并在卸载 cleanup 里 `resolve('denied')`；更简单的是让 `askPermission` 接受一个 `signal`。

#### L5 — `relativeDueText` 对非法 `dueDate` 会输出「逾期 NaN 分钟」
`web/src/lib/date.ts:80-105`
```ts
  const due = parseISODate(dueDate)
  ...
  const diff = due.getTime() - now.getTime()   // Invalid Date → NaN
  ...
  return `逾期 ${Math.max(1, min)} 分钟`        // Math.max(1, NaN) === NaN
```
- **触发（待确认）**：`dueDate` 为 `''` 或非法串时。DDL 侧服务端有 `due_date` 校验，正常路径进不来；但 `parseISODate` 是全仓共用的工具，`TaskItem`、`TaskDetailModal`、`HomeView` 都会拿服务端/本地数据直接调。
- **影响**：UI 出现「逾期 NaN 分钟」。
- **修复**：
```ts
export function relativeDueText(dueDate: string, dueTime: string | null | undefined, urgency: Urgency, now = new Date()): string {
  const due = parseISODate(dueDate)
  if (Number.isNaN(due.getTime())) return ''   // 非法日期不编造相对时间
  ...
```

#### L6 — 导出的 .ics 描述里周次文案在"有洞"时不准确
`web/src/lib/icsExport.ts:268`
```ts
      `周次：${weeks.length === 1 ? `第 ${weeks[0]} 周` : `第 ${weeks[0]}-${maxWeek} 周`}${...}`
```
- **触发**：某门课的实际上课周是 1/3/5（假周被排除，`effectiveWeeks` 已算对），导出到日历。
- **机制**：`weeks[0]=1`、`maxWeek=5` → 写「第 1-5 周」。事件本身正确（`RRULE` 与 `EXDATE` 都对，见 `:246-302` 的正确实现），只有描述文字错。
- **影响**：日历事件备注里的周次与实际不符，用户按备注手算会多算。
- **修复**：`周次：第 ${weeks.join('、')} 周`（`weeks` 已经去重排序）。

#### L7 — 「再按一次退出」的 2s 定时器无清理
`web/src/App.tsx:947-964`
```tsx
      exitArmedRef.current = true
      showToast('再按一次退出')
      setTimeout(() => { exitArmedRef.current = false }, 2000)   // 无 clear
```
- **影响**：低（写的是 ref，卸载后无副作用）。但 effect 依赖 `[user, showToast]`，`user` 每次 `handleProfileSaved` 都是新对象 → 反复重挂 `armRootBackGuard`，旧 timer 一直活到自然到期。
- **修复**：存 ref 并在 cleanup 里 `clearTimeout`；或把 effect 依赖收窄为 `[user?.id, showToast]`。

#### L8 — 未读数失败也占掉 30s 节流窗口
`web/src/App.tsx:311-314`
```tsx
    if (!force && now - unreadFetchedAt.current < 30_000) return
    unreadFetchedAt.current = now     // 先记账，再发请求
```
- **触发**：进入应用后第一次拉未读数恰好断网 → 30s 内 `visibilitychange` 回前台也不再重试。
- **影响**：切回前台后红点最多延迟 30s 才出现。
- **修复**：把 `unreadFetchedAt.current = now` 移到 `.then()` 里（成功才记账）。

#### L9 — DDL 页的「今天 / 本周」在跨午夜后不刷新
`web/src/pages/DDLView.tsx:138-139`
```tsx
  const todayISO = toISODate(new Date())
  const weekEndISO = toISODate(endOfWeek(new Date()))
```
- **触发**：晚上 23:59 停在 DDL 页，00:01 之后不切页、不操作。
- **机制**：两个值是"每次渲染重算"，但没有像 `HomeView.tsx:95-97`（30s `setInterval`）或 `WeekGrid.tsx:120-126`（60s）那样有定时器驱动重渲染。页面静止就不会有新的渲染。
- **影响**：跨午夜后「今天」分组的任务仍显示在"今天"（实际已逾期），逾期数不增加，直到用户操作或切 tab 触发重渲染。
- **修复**：引入 `useNowMinute()`（已有，`lib/useNowMinute.ts`）拿当前时刻，或 `const [midnight, setMidnight] = useState(0)` + 每天 00:00:05 的 timeout 触发一次重渲染：
```tsx
  /* 跨午夜要重新算 todayISO/weekEndISO，否则"今天"分组整晚会停在昨天 */
  const [, forceTick] = useState(0)
  useEffect(() => {
    const now = new Date()
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5)
    const t = setTimeout(() => forceTick((n) => n + 1), nextMidnight.getTime() - now.getTime())
    return () => clearTimeout(t)
  }, [todayISO])
```

#### L10 — `TaskForm` 两个取数 effect 无 `cancelled`
`web/src/components/TaskForm.tsx:61-71`（`getCourses` / `getSettings`，都 `.catch()` 后 `setX`）
- **触发**：打开「添加任务」后立刻关闭（快速连点空白处 / 按 Esc）。
- **影响**：卸载后 setState（React 18 静默、无警告），弱网下多一次无用渲染。`CourseForm.tsx:69-75` 是正例（`ac.signal` + `cleanup ac.abort()`），照抄即可。
- **修复**：
```tsx
  useEffect(() => {
    const ac = new AbortController()
    getCourses(ac.signal).then((r) => { if (!ac.signal.aborted) setCourses(r) }).catch(() => {})
    getSettings().then((r) => { if (!ac.signal.aborted) setSettings(r) }).catch(() => {})
    return () => ac.abort()
  }, [])
```

#### L11 — `ProfileView.importIcs` 裸 `fetch`，无取消、无卸载判断
`web/src/pages/ProfileView.tsx:208-223`
```tsx
      const res = await fetch(feedUrl + '?download=1', { credentials: 'omit' })
```
- **触发**：点「导出 .ics」后立刻返回上一页（订阅文件可能几百 KB）。
- **影响**：`setCalMsg/setCalBusy(false)` 打到已卸载组件；无法取消的下载会继续占流量。`calBusy`（`:95` 注释称"期间禁用按钮，避免重复点击"）在组件卸载后也无法复位。
- **修复**：用 `AbortController` + cleanup `abort()`，并把 `fetch` 换成 `requestBlob`（`api.ts:369-399`，已内置 120s 超时与错误归一）。

#### L12 — `CoupleView.load(silent)` 的 `silent` 只挡住 loading
`web/src/pages/CoupleView.tsx:227-239`
```tsx
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try { ... } catch (e) { setErr(...) }      // silent 也 setErr
    finally { setLoading(false) }              // silent 也 setLoading(false)
  }, [])
```
- **触发**：`doRespond` / `savePlan` 等写操作后调 `load(true)` 做静默对齐，此时恰好断网。
- **影响**：本该静默的刷新失败会顶掉整个页面为「加载失败 + 重试」错误卡（`:495-505`），用户刚点成功的操作看起来失败了；另外 `getCouple()` 无 signal、无 cancelled，卸载后仍 setState。
- **修复**：`if (!silent) setErr(...)`、`finally { if (!silent) setLoading(false) }`，并给 `getCouple` 传 `AbortSignal`（`api.ts` 的 `getCouple` 已支持）。

#### L13 — 空闲课表列表页 `reload(silent)` 失败仍 `setErr`
`web/src/pages/ShareView.tsx:104-118`
- **触发**：在详情页做完操作后 `onBack` 里 `void reload(true)`（`:350-362`），此时断网。
- **影响**：同样是"静默刷新弹错误"。列表页与 `CoupleView` 是同一个模式。
- **修复**：`if (!silent) setErr(...)`；`finally { if (!silent) setLoading(false) }`。

#### L14 — 三个表单缺提交幂等守卫（待确认）
`web/src/components/TaskForm.tsx:96-104`、`web/src/components/CourseForm.tsx:112-120`、`web/src/components/FeedbackForm.tsx:64-73`
```tsx
  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (!title.trim()) { ... }
    setSubmitting(true)          // 没有 if (submitting) return
```
- **状态**：`TaskForm` / `CourseForm` 的保存按钮是 `type="submit" form="..." disabled={submitting}`。按 HTML 规范，**有 submit 按钮时隐式提交走该按钮**，按钮 disabled 时主流浏览器不会提交 —— 所以"回车双击创建两条"在 Chrome/Safari 上大概率不成立，标「待确认」。`FeedbackForm` 的提交是 `<div>` + `onClick`（不是 form），按钮 `disabled={submitting || uploading}` 能挡住。
- **残留风险**：`FeedbackForm` 成功路径**不** `setSubmitting(false)`（只在 catch 里重置，`:83`）—— 依赖 `onSubmitted()` 让父组件切页卸载。若父组件以后改成"提交后留在本页显示成功态"，按钮会永久卡在「提交中…」。
- **修复**（低成本防御，三处一致）：
```tsx
  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (submitting) return       // 幂等守卫：按钮 disabled 不能覆盖所有触发路径
    setError('')
```

#### L15 — DDL 页头部文案「按截止时间排列」在有手动排序后不成立
`web/src/pages/DDLView.tsx:313`
- **触发**：在同一分组内拖拽或点上下箭头排序后。
- **影响**：`reorder` 写入 `sort_order` 后服务端优先按它排（`server/src/lib.ts:106`），而文案仍写「按截止时间排列」—— 用户会以为自己的排序没保存。
- **修复**：改成中性文案（例如 `{tasks.length} 条`），或按 `tasks.some(t => t.sortOrder > 0)` 切换两种文案。

#### L16 — 切换群组时短暂显示上一组的成员与密钥
`web/src/pages/ShareView.tsx:372-392`（`ShareDetailPage` 的 `detail` state 与 `load` 的挂载方式）
- **触发**：从 A 组详情返回列表，立刻点进 B 组。
- **机制**：`ShareDetailPage` 同一组件、`id` 只是 props 变化 → **不卸载**，`detail` 保留 A 组数据，新 `getShareDetail` 返回前（`load` 有 `beginDetail()` 取消闸，正确）整页渲染的是 A 组的忙闲表 / 密钥 / 成员昵称。
- **影响**：几百毫秒内看到别组的隐私快照；若用户手快点了「复制密钥」，复制到的是 A 组的。这是"隐私数据错位"而非纯视觉问题。
- **修复**：
```tsx
  useEffect(() => {
    /* id 变了：同一组件不卸载，必须主动清掉上一个群组的快照 ——
       否则在新数据回来前，界面显示的是别组的成员与密钥 */
    setDetail(null)
    setErr('')
  }, [id])
```

---

## 3. 已核实无问题的关键面

> 这些是本次重点排查后**确认正确**的部分，列出以便后续复审不重复投入。

**自写 hook（全部正确）**

| 文件 | 结论 |
|---|---|
| `lib/useAbortController.ts:26-54` | `begin()` 每次先 abort 上一次；卸载时 abort 并清 ref。`isAbortError()` 同时看 `canceled === true` 与 `name === 'AbortError'` —— 这是必要的，因为 `api.ts:rawFetch` 会把 `AbortError` 包成 `ApiError('请求已取消', 0, true)`。 |
| `lib/useNowMinute.ts:11-35` | 30s `setInterval` + `visibilitychange` 对齐；cleanup 完整。 |
| `lib/useDismissable.ts:29-51` | `pointerdown` 冒泡 + `keydown` 捕获并 `stopPropagation`，Esc 只关最内层；cleanup 完整。 |
| `lib/useCountUp.ts:8-35` | `requestAnimationFrame` 动画，cleanup `cancelAnimationFrame`；`prefers-reduced-motion` 时直接跳终值。 |
| `lib/sessionState.ts:1-67` | setter 用 `useCallback([])` 稳定引用（2026-10-27 修过）；初始化 `JSON.parse` 包 try 且校验 `typeof parsed === typeof initial`；写 `sessionStorage` 包 try。 |

**导航 / 历史栈**

- `lib/back.ts:1-210`：`stack` / `rootGuarded` / `suppressPop` / `internalPopAt` 四件套语义自洽；`useBackStep` 的 cleanup 只在"自己曾是栈顶"时 `suppressPop++` + `history.back()`，避免误吞外层返回；`consumeInternalPop()` 一次性 + 1.2s 窗口（`INTERNAL_POP_WINDOW_MS`）；`useEdgeSwipeBack` 不 `preventDefault`（保住 iOS 原生边缘返回），且用 `insideHorizontalScroller`（向上找 4 层、判 `scrollWidth - clientWidth > 8` 与 `overflowX`）排除课表横滑误判。
- `App.tsx:459-472`：hash 只做单向 `replaceState`，与 `back.ts` 的 `pushState` 分工明确（注释 `:459-464` 说清了为什么不 pushState）。
- `App.tsx:474-488`：`hashchange` 先 `consumeInternalPop()` 跳过 UI 自造的回退，cleanup 完整。
- `App.tsx:1178-1195`：主 tab 容器带 `key={tab}`，因此 `ErrorBoundary` 随 tab 重建、天然复位。
- `DatePicker` 用 `useDismissable` 而非 `useBackStep`（外层 `Modal` 已压一条历史），不会重复压栈。

**数据正确性（`lib/` 纯函数）**

| 文件 | 核实结论 |
|---|---|
| `lib/weeks.ts` | `expandWeeks` 夹紧 `1` 与 `s <= e`、空集合返回 `[s]`；`compressWeeks` 空数组安全返回 `''`。 |
| `lib/conflicts.ts` | `periodsOverlap` 端点相接算重叠；`detectConflict` 要求同 `day` + 节次重叠 + **周集合有交集**，`duplicate` 需同名同节次；按 `day` 分桶避免 O(n²) 全局比较。 |
| `lib/examWindow.ts` | 非法日期返 `null`；`endTime` 缺失或 `<= startTime` 时按 120 分钟估算并标 `endEstimated`。 |
| `lib/ddlSections.ts` | `sectionOf` 用 `daysBetween` + 字符串比 `weekEndISO`；`sectionTasks` 单次遍历产出 `groups/done/pendingCount/overdueCount/urgencyById`。 |
| `lib/date.ts` | `daysBetween` 用 `Math.round(差/86400000)` 抗夏令时；`parseServerTime` 补 `'Z'` 与 `server/src/feedback.ts:449-456` 的 UTC 口径**一致**（服务端从未下发带时区的串，不构成重复拼 `Z`）。 |
| `lib/icsExport.ts:246-302` | 判断"能否用固定步长 `RRULE`"用的是**相邻差值**（`:263`）而非"跨度 == 周数"——注释 `:253-256` 记录了这个坑；有洞时 `FREQ=WEEKLY;COUNT=span` + `EXDATE` 用 `withTime(..., range.start)` 保证与被排除那次**逐字同刻**（RFC5545 §3.8.5.1）。`fold()`（`:52-73`）按 UTF-8 字节折行，续行首字节已计入上限。 |
| `lib/pickerData.ts` | `monthGrid` 固定 6×7、周一起始、`inMonth` 按年月比较；`quickDates` 去重；`minuteOptions` 含 59 与当前值。 |
| `lib/safeUrl.ts` | `safeExternalUrl` 只认 http/https、拒 `user:pass@`、拒非 80/443 端口、限长 2048、拒控制字符；`safeSameOriginPath` 逐段查 `..`。 |
| `lib/gesture.ts` | `swipeAxis` 45° 判横向（与注释一致）；`clampSwipeOffset`/`settleSwipe` 边界正确。 |
| `lib/userCache.ts` / `lib/theme.ts` / `lib/appUpdate.ts` / `lib/calendarBridge.ts` / `lib/notifyBridge.ts` / `lib/scheduleDisplay.ts` / `lib/privacyCache.ts` / `lib/avatar.ts` / `lib/misSession.ts` / `lib/saveFile.ts` | 全部 `localStorage` / `JSON.parse` 都包了 `try`；`shouldAutoCheck` 对坏数据返 `true`；`compressAvatar` 在 `finally` 里 `bmp.close()` 防泄漏；`saveFile.isInAppShell` 用 UA `/BjtuHelperApp/` 而**不是** `; wv)`（避免误判微信/QQ）。 |
| `lib/notifySync.ts:79-108` | `schedule()` 600ms 防抖并 `clearTimeout` 旧的；`dispose()` 置 `cancelled` + `clearTimeout`。 |
| `lib/deviceRelay.ts:71-149` | `nativeFetch` 的 `Map<pending>` + `setTimeout(limit)`，超时与抛错**都**清理 pending 与 timer；`startDeviceRelay` 用 `generation` 代次而非布尔（注释记录了"手机出口静默停摆"的旧坑）。 |

**传输层 `api.ts`**

- `rawFetch`（`:237-284`）：内部 `AbortController` + `setTimeout`，外部 signal 已 aborted 时立即 abort，`finally` 清 timer 与 listener。
- `request()`（`:286-325`）：**带 signal 的 GET 一律不合并**，只有无 signal 的同 path GET 走 `inflightGets`（取消语义因此不会冲突）。
- `requestOnce`（`:311-361`）：401 且非 `/api/auth/*` / `/api/client-errors` 时 dispatch `bjtu:session-expired`（`App.tsx:451-457` 接住弹登录），不会连环弹窗。
- 全仓 72 处 `setInterval` / `addEventListener` / `ResizeObserver` / `IntersectionObserver` 中，除 L2/L4 两个 `setTimeout`/Promise 悬挂外，其余（`WeekGrid:121`、`HomeView:95`、`NavBar:337-341/548-550`、`useNowMinute:22`、`useDismissable:45-46`、`back.ts:199-202`、`App.tsx:337/455/486/939`、`Modal:111`、`ShareImagePreview:60`）都有对应 cleanup。

**错误边界**

- `components/ErrorBoundary.tsx:1-86`：`getDerivedStateFromError` + `componentDidCatch → reportClientError`，`hardReload()` 会清 `caches` + `unregister` SW。
- **异步错误确实不会被它捕获**（React 设计如此）：事件回调 / 定时器 / 未 await 的 Promise 由 `main.tsx:34-43` 的 `window 'error'` + `'unhandledrejection'` 兜住 —— 但那里**只上报、不阻止**，所以一次未捕获的 rejection 仍然只有控制台 + 服务端日志，用户界面无任何提示。若要覆盖，需要在 `reportClientError` 成功后再给一个全局 toast，或把危险异步块（轮询、桥调用）自己 try/catch —— 仓里的桥调用（`widgetBridge`/`notifyBridge`/`calendarBridge`/`deviceRelay`）全部已包 try，这点是达标的。

**排序 / 乐观更新面**

- `MonthView.tsx:78-106`：`handleToggle/handleDelete/handleReorder` 都是 **await 成功后才 `onMutated()`**，失败 `onToast` —— 没有"乐观更新后不回滚"的问题。
- `DDLView` 的勾选不是乐观更新，而是"延后 460ms 才发请求"（见 H2，问题在定时器管理而非回滚）。
- `MessageCenter.open()` 乐观置已读、失败不回滚 —— 注释 `:60-62` 明确说是有意为之（重进页面会拿到服务端的真实状态），可接受。

**其它**

- `lib/pwa.ts:84-116`：`registerServiceWorker()` 在 `main.tsx:28` 的**模块顶层**调用，此时 `document.readyState` 仍是 `loading`（module 脚本 defer 语义），`window.addEventListener('load', ...)` 能挂上 —— 之前"load 已过、SW 永不注册"的怀疑**不成立**。
- `lib/widgetBridge.ts:120-177`：`buildWidgetSnapshot` 的 `tasks.filter(...).sort(...)` 作用在 `filter` 返回的新数组上，不污染 state。
- `components/WeekGrid.tsx:136-209`：`topOf` 把 `BREAK_H=22` 的分隔带高度累加进去，课程块 `top` 与 `nowLine` 共用同一偏移，无错位；`slots.map` 的 `gridRow: i + 2` 与"第 1 行是表头"对齐，无 off-by-one。
- 全仓 `key={i}` / `key={index}` 只出现在纯静态文本列表（`AppUpdateGate` 更新日志、`ConflictBanner` 冲突文案、两个导入表格、`Skeleton` 占位、`SyncApp` 文件列表），**没有"index 当 key 导致输入框串值"的风险点**。
- `components/Modal.tsx:38-119`：`onCloseRef` 镜像避免焦点被抢；焦点陷阱只依赖 `[open]` 且关闭时判断 `isConnected` 再还原焦点。
- `components/AppEntryHost.tsx`：16 个 entryId 全覆盖，`default` 落 `HomeworkApp` 防白屏。
- `components/apps/OccupancyApp.tsx:127-152`：用 `reqSeq` 序号守卫而非 AbortController，`finally` 也判 seq —— 正确且更省请求；`ClassroomApp.tsx:104-137` 同款。

---

## 4. 无法判断意图 / 需要产品确认的代码

1. **`web/src/pages/DDLView.tsx:437-455`** —— `detailId !== null` 时无条件渲染 `TaskDetailModal`，而 `detailTask` 可能为 `null`（任务被删 / 被顺延出当前筛选）。`TaskDetailModal` 自己容忍 `null`（`components/TaskDetailModal.tsx:24-130`，`task && (...)` 包住正文，`open={task !== null}`），所以不会崩；但结果是**一个空壳弹窗**（只有遮罩 + 退场动画）。究竟应该"自动关闭"还是"显示已删除提示"，是产品决策。

2. **`web/src/pages/ShareView.tsx:350-362`** —— `ShareDetailPage` 同时收 `onBack` 与 `onLeft`，两者实现**逐字相同**（`setSub({kind:'list'})` + `reload(true)`）。看不出是为未来区分（左滑 vs 按钮）预留，还是重构残留。若只是冗余，建议删掉一个。

3. **`web/src/pages/HomeView.tsx:101-110`** —— `!week || !overview` 时 `hasAnyCourse` / `hasAnyTask` 返回 `true`（即"加载中假定有数据"）。这**很可能**是有意的：让"空态引导卡"晚一拍出现，避免加载闪一下引导。但若产品希望加载期显示骨架而非"当作有数据"，这里要反过来。注释未说明，故列入待确认。

4. **`web/src/pages/HomeView.tsx:125` 的「今天」口径** —— 见 M3 第 3 点：`const isToday = d.date === week.date` 当前"碰巧成立"，是因为 `/api/home` 从不带 `date`（`api.ts:961-964` + `HomeView.tsx:66-90` 调 `getHome(undefined, signal)`）。若将来首页要支持"看历史某天"，这行必须改成 `d.isToday`。属于"写法错误但调用点未触发"，是否现在修取决于是否计划扩展 `getHome(date)`。

5. **`web/src/components/FeedbackForm.tsx:64-85`** —— 提交成功后不重置 `submitting`，依赖父组件卸载。当前 `ProfileView` 收到 `onSubmitted(id)` 就切到 `inbox` 子页（组件卸载），所以没问题；但这条依赖是隐式的、没写进注释。若以后改成"提交后就地显示成功"，按钮会永久 disabled。

---

## 5. 复现与验证附注

- 所有行号基于本次审查时的文件内容（`web/src/App.tsx` 1435 行、`web/src/pages/DDLView.tsx` 458 行、`web/src/pages/SettingsView.tsx` 454 行、`web/src/pages/ShareView.tsx` 1032 行、`web/src/lib/recognizer.ts` 165 行、`server/src/index.ts:4286` 的 reorder 实现）。
- H1 可在浏览器里 100% 复现且无需构造数据：进设置页 → 改任意节次时间 → 点返回 → 再进设置页，改动已落库。
- H2 / M1 / M6 需要"两次操作间隔小于动画/分页窗口"，建议在 DevTools 里把网络调成 Slow 3G 提高复现率。
- M4 需要对照服务端行为，验证方法：`sqlite3` 查 `SELECT id, title, sort_order FROM tasks ORDER BY id` 前后对比，确认只被传入的 id 的 `sort_order` 变了。
- H3 / M5 需要 `http://` 访问（非 localhost）；`navigator.clipboard` 在 Chrome 的非安全上下文为 `undefined`。
