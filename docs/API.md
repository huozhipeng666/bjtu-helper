> **部分恢复（不完整）**：本文件由 AI 会话日志重建（约 48%：第 179 行之后有大段缺失）。
> 缺失处为空白行，请以其它备份为准，不要当作完整文档使用。

























### 课程 Course

```
{
  "id": 1,
  "name": "高等数学",               // 必填
  "teacher": "张老师",
  "location": "逸夫楼203",
  "dayOfWeek": 1,                  // 1=周一 … 7=周日
  "weekStart": 1,                  // 起始周
  "weekEnd": 16,                   // 结束周
  "weekType": "all",               // all | odd(单周) | even(双周)
  "startPeriod": 1,                // 开始节次
  "endPeriod": 2,                  // 结束节次
  "color": "#4f7cff"               // 可选，默认 #4f7cff
}
```

### 任务/DDL Task

```
{
  "id": 1,
  "title": "高数作业 P45 1-12题",   // 必填
  "courseId": 1,                    // 可选，关联课程（可空）
  "type": "homework",              // 内置 homework | exam | other，或 1-20 字自定义标签（如 "竞赛"）
  "dueDate": "2025-09-12",         // 必填 YYYY-MM-DD
  "dueTime": "23:59",              // 可选 HH:mm
  "priority": "high",              // high | medium | low
  "status": "pending",             // pending | done
  "sortOrder": 0,                  // 手动排序权重，0=未手动排序（服务端维护）
  "notes": "",
  "courseName": "高等数学"          // 服务端 join 返回，只读
}
```

### 用户 User

```
{
  "id": 1,
  "username": "2023110001",         // 登录账号（邮箱或学号）
  "nickname": "小霍",               // 注册时必填，显示名；为空时回退到 username
  "avatar": "data:image/jpeg;base64,...",  // 头像 base64（前端压缩后上传），可空
  "theme": "system",                // system | light | dark，决定页面配色
  "role": "user"                    // user | admin
}
```

> 论坛帖子/评论的 `author` 字段统一返回 `nickname`（为空时回退 `username`）。

## 接口列表

### 健康检查
`GET /api/health` → `{ "ok": true }`

### 设置
- `GET /api/settings` → Settings 对象
- `PUT /api/settings`，body 可为 `{ semester?: {...}, periods?: [...], taskTypes?: [...] }` 的部分更新 → 返回完整 Settings
  - `taskTypes`：用户自定义的 DDL 类型名池（**不含**内置的 homework/exam/other），`string[]`。
    服务端会归一化：去重、剔除内置名与非法项、按数组顺序截断到最多 20 个，
    顺序即前端的展示顺序。**不传该字段则完全不动**；传空数组 `[]` 表示清空池子。
    注意：清空只是清掉「下拉/筛选项」，已用该 type 的任务不受影响，列表照常显示。
    该池也会在 `POST /api/tasks` / `PUT /api/tasks/:id` 写入一条自定义 `type` 的任务时**自动登记**，
    前端无需再额外调用本接口补录。

### 课程
- `GET /api/courses` → Course[]（按 dayOfWeek, startPeriod 排序）
- `POST /api/courses`，body 为 Course（不含 id）→ 返回新 Course
- `PUT /api/courses/:id`，body 为部分字段 → 返回更新后的 Course
- `DELETE /api/courses/:id` → `{ "ok": true }`（关联任务的 courseId 置空）

### 拍照识别课表（视觉大模型）
- `GET /api/courses/recognize-photo/status` → `{ "configured": true, "model": "glm-4v-flash" }`
  - `configured=false` 表示服务器未配置 `VISION_API_KEY`，前端应提示"联系管理员"。
- `POST /api/courses/recognize-photo`，body `{ "image": "data:image/jpeg;base64,..." }` →
  ```json
  {
    "courses": [
      { "name": "高等数学", "teacher": "王教授", "location": "逸夫楼203",
        "dayOfWeek": 1, "weekStart": 1, "weekEnd": 16, "weekType": "all",
        "startPeriod": 1, "endPeriod": 2 }
    ],
    "errors": [{ "index": 3, "reason": "星期无法识别（空）" }],
    "model": "glm-4v-flash"
  }
  ```
  - 只识别、**不入库**：`courses` 已通过服务端字段清洗（星期/节次/周次非法的行进 `errors`），前端展示给用户勾选确认后，逐条调 `POST /api/courses` 建课。
  - 图片仅接受 png/jpeg/webp 的 data URL，base64 ≤ 4,500,000 字符；请求体总上限 8MB。
  - 限流：每用户每小时 10 次（429）；未配置密钥返回 503；识别服务异常返回 502。
  - 供应商通过环境变量切换（OpenAI 兼容协议）：`VISION_API_KEY`（必填）、`VISION_BASE_URL`（默认智谱 `https://open.bigmodel.cn/api/paas/v4`）、`VISION_MODEL`（默认 `glm-4v-flash`，免费）。

### 任务
- `GET /api/tasks?status=&type=&from=YYYY-MM-DD&to=YYYY-MM-DD` → Task[]（含 courseName；默认全部，按手动排序权重 → 截止日期排序）
  - `type` 与写入走同一套判定：内置 `homework`/`exam`/`other`，或之前登记过的自定义标签（1-20 字）。非法值返回 400 `type 非法`。
- `POST /api/tasks` → 返回新 Task
- `PUT /api/tasks/:id` → 返回更新后的 Task
- `DELETE /api/tasks/:id` → `{ "ok": true }`
- `POST /api/tasks/:id/toggle` → 翻转 status（pending↔done，done 时记录 doneAt）→ 返回更新后的 Task
- `POST /api/tasks/reorder`，body `{ "ids": [5, 3, 8] }`（目标顺序）→ 为这些任务写入递增的 `sortOrder`（1..n，0 表示未手动排序）→ `{ "ok": true }`

### 周视图聚合（前端主页核心）

- `POST /api/mis/courses`，body `{ "sid" }` →
  `{ "ok": true, "courses": [ { "name", "teacher", "location", "dayOfWeek", "weekStart", "weekEnd", "weekType", "startPeriod", "endPeriod", "color" } ] }`
  - 课程为**大节粒度**（startPeriod = endPeriod = 1..7，与网站默认节次表一一对应），
  "createdAt": "2026-10-01 10:03:00"
}
```

> 独立成表（而非工单上的单个 `reply` 字段）是为了支持多轮来回。
> 管理员回复时在**同一个事务**里做三件事：写回复、把工单状态推到 `replied`、给提交者投一条站内信。

### 站内信 StationMessage

```
{
  "id": 31,
  "type": "feedback_reply",         // feedback_reply | couple_plan | system
  "title": "你的反馈「课表导入后周次错位」有回复了",
  "body": "已定位，是周次表没清空……",
  "feedbackId": 12,                 // 可空；只有 feedback_reply 才有关联工单
  "read": false,
  "createdAt": "2026-10-01 10:03:00"
}
```

> `type` 决定前端点击该条消息跳到哪：`feedback_reply` → 「我的 → 我的反馈」详情；
> `couple_plan` → 情侣课表「共同计划」板块；`system` 不可点。
> 服务端对 `type` 做**白名单收窄**（未知一律降级成 `system`，见 `feedback.ts` 的 `asMessageType`），
> 保证前端拿到的值一定是可路由的 —— 新增类型时务必同时改 `db.ts` 的 CHECK 约束与这份白名单。

### 共同计划 CouplePlan

双人共享的一次性安排，落在 `share_plans` 表（`group_id` 外键指向 `share_groups`，
解散情侣时 `ON DELETE CASCADE` 自动清理）。字段与状态机见下文「共同计划（情侣课表）」。

> **为什么不复用 `tasks`（DDL）**：`tasks` 是**单人**语义（`user_id` 归属、完成态），
> 而共同计划需要"双方对同一条记录有一致的状态认知"，是双人共享实体。
> **为什么不塞进 `share_groups` 的 JSON 列**：既无法按日期索引（"接下来约了什么"要排序），
> 也无法原子地改单条状态。
> 与 `share_groups` 上的纪念日（`anniversary`/`birthday`/`nextMeet`）刻意分开：
> 那些是**长期约定**（只在倒计时页展示、无状态流转），计划是**一次性安排**（有状态机、有通知）。

### 论坛 ForumPost / ForumComment / ForumNotification —— 已下架

论坛功能已从产品中移除：前端底栏 tab 与全部页面、后端业务路由、通知链路全部下线，
位置由**「我的」个人中心 + 联系管理员（反馈）**接替。

- 数据库 7 张表（`topics` / `posts` / `comments` / `post_likes` / `post_bumps` / `post_views` / `notifications`）
  与存量数据**保留在库里**，未做 DROP（删表不可逆）。
- 历史帖子已通过 `npm run migrate:forum` 迁移为反馈工单，并导出 JSON 归档。
- 接口侧仅保留兼容占位路由，行为见下文「论坛（已下架）」。

## 接口列表

### 健康检查
`GET /api/health` → `{ "ok": true, "mail": { "configured": false } }`

> `mail.configured` 表示服务端是否配齐了 SMTP（`SMTP_HOST` + `ADMIN_NOTIFY_EMAIL`）。
> 该字段**不含任何凭据**，供前端与运维判断「反馈邮件提醒是否生效」。



















































































































































### 注册（仅邮箱/自建账号）
`POST /api/auth/register`，body：
```
{
  "username": "me@example.com",      // 邮箱或自定义用户名，≥3 字符
  "nickname": "小霍",                // 必填，1–20 字符
  "password": "abc123",              // ≥6 位
  "confirmPassword": "abc123",       // 必须与 password 一致
  "captchaId": "a1b2c3...",
  "captchaCode": "Ab12"              // 不区分大小写
}
```
→ `{ "token": "...", "user": User }`（201）。首个注册账号自动成为管理员；**每个新注册用户都会自动获得一份示例课程与 DDL**（幂等，已有课程则跳过），论坛在首次部署时也会自动填充示例帖子，帮助新用户上手。

> 图形验证码**只用于这个自建账号注册**（防机器人刷号）。本校学生走下面的「本校学生登录」，那条链路**没有验证码**。

### 登录（本地账号）
`POST /api/auth/login`，body `{ "username", "password" }` → `{ "token", "user" }`。
也接受 `{ "credEnc": ... }` 凭据信封（RSA-OAEP）。学号账号的本地密码是随机的、无人可知，**只能走下面的本校学生登录**。

### 本校学生登录（学校统一身份认证，2026-10 起为新 SSO）
两步：先开一个匿名 MIS 会话，再提交学号密码。

1. `GET /api/auth/mis/session`（免鉴权，限流 60 次/小时/IP）→ `{ "ok": true, "sid": "..." }`
   - 服务端此时已去学校门户抓取统一身份认证登录页、解析出 `flowId` 等隐藏字段与 SM2 公钥。
   - **不返回验证码图片**：学校 2026-10 换成 `sso.bjtu.edu.cn` 的新 SSO 后已取消图形验证码。
2. `POST /api/auth/mis/login`，body `{ "sid": "...", "username": "2023110001", "password": "..." }`（也接受 `credEnc` 信封）
   → `{ "ok": true, "token", "user", "created" }`
   - 密码在服务端用学校公钥做 **SM2 加密**后才提交给 `sso.bjtu.edu.cn`，**不落库**。
   - 成功时按学号 get-or-create 本地账号：已存在则**轮换本地密码并作废该账号全部会话**（防抢注），登录态落到真实主人手里。
   - 失败返回 400，文案会给出两部分信息：学校原始返回（如「账号或密码错误」）+「可能是你的统一身份认证账号还没有激活，请先到 sso.bjtu.edu.cn 完成激活」。
   - 失败或成功后该 `sid` 立即作废（一次性）。
   - 另有按学号 15 次/分钟的失败限流与按 IP 的广度撞库闸门（→ 429）。

### 已登录用户的 MIS 会话（应用共用会话池）
- `GET /api/mis/session`（需登录）→ `{ "ok": true, "sid": "..." }`，同样**不返回验证码**。
- `POST /api/mis/login`，body `{ "sid", "username", "password" }` → 登录成功后该 MIS 会话挂到当前用户的会话池，
  其余教务类应用（成绩 / 作业 / 课件 / 成绩单 / 邮箱 / 同步）**打开自动复用**，不活跃 2 小时过期。
- `DELETE /api/mis/session` → 主动登出并销毁会话。
- 旧的 `GET /api/auth/mis/captcha`、`GET /api/mis/captcha` **已下线（404）**。

### 当前用户
`GET /api/auth/me`（需登录）→ `{ "user": User }`（含 nickname/avatar/theme）。

### 修改资料
`PUT /api/auth/profile`（需登录），body 可部分填写 `{ "nickname"?, "avatar"?, "theme"? }` → 返回更新后的 `User`。
- `theme` 取值 `system | light | dark`；`avatar` 为前端压缩后的 base64 字符串（建议 ≤ 512KB）。
- 修改昵称/头像/主题均不影响登录态（token 不变）。

### 退出
`POST /api/auth/logout`（需登录）→ `{ "ok": true }`。

### 独立平台账号（CITEL / 物理在线 / 物理实验 / 演示实验）
`platform ∈ citel | phyvlab | physicslab | phydemo`。四个平台的账号密码与统一身份认证无关，
凭据经 RSA 信封提交（同登录），服务端落 `independent_accounts` 表，**密码永不回传**（只回 `hasPassword`）。
- `GET /api/accounts`（需登录，非游客）→ `{ platforms, labels, accounts[] }`。
- `PUT /api/accounts/:platform`（需登录，非游客），body `{ "username", "password" }`（或信封 `credEnc`）。
  密码传空串 = 只换用户名、沿用旧密码。保存前默认先到对应平台试登录验证；
  站点连不上时仍保存并回 `verified: false`。`?verify=0` 跳过验证。
- `DELETE /api/accounts/:platform` → 解绑（保留该平台已抓过的业务数据）。
- `POST /api/accounts/:platform/verify` → 重新验证已保存的账号。

### 独立平台数据（快照）
- `GET /api/platforms/:platform/snapshot`（需登录，非游客）→ `{ ok, platform, label, data, cached }`。
  `data` 为各平台结构化数据：CITEL = `{courses, tasks}`；物理在线 = `{courses, activities}`；
  物理实验 = 实验条目数组；演示实验 = 预约条目数组。服务端缓存 5 分钟，`?force=1` 强制回源。
- `GET /api/phyvlab/assignment/:id`（需登录，非游客）→ 单个作业的提交状态/成绩详情（不在快照里，按需拉）。

### 实验 → 课表 / DDL（一键加入）
- `POST /api/platforms/:platform/add-to-schedule`（需登录，非游客，`platform ∈ physicslab | phydemo`）

  body：
  ```json
  {
    "target": "course | task | both",
    "items": [{ "name": "分光计", "date": 1792713600, "period": 4 }],
    "includePast": false
  }
  ```
  - `items` 省略 = 处理快照里的**全部**实验；给出则只处理这几条（键 = `日期|节次|名称`）。
  - `includePast` 默认 `false`，只加今天及以后的实验。
  - 转换规则见 `server/src/labToSchedule.ts`：按用户 `settings.periods` 换算大节，
    按学期周次表（含放假周）换算周次；**放假周 / 学期外的实验不硬塞进课表**，
    会出现在 `unresolved` 里并附原因。
  - 幂等：按「名称+周几+周次+大节」/「标题+日期+时间」去重，重复调用不产生重复条目。

  响应：`{ ok, platform, label, cached, scanned, handled, added: {courses, tasks},
  skipped: {courses, tasks}, unresolved: [{name, date, reason}], keys[] }`。

### 作业 → DDL（导入 / 撤销）
- `POST /api/ddl/import`（需登录，非游客）

  body：
  ```json
  {
    "source": "homework | phyvlab",
    "items": ["hw:90001", "pv:12345"],
    "includePast": false
  }
  ```
  - `source` 必填：`homework` = 课程平台作业（读本地 `homework_items` 快照，不打上游）；
    `phyvlab` = 物理在线（走 `loadPlatformSnapshot` 的 5 分钟缓存）。
  - `items` 省略 = 导入该来源的**全部**作业；给出则只处理这几条。
    键 = `hw:<upId>` / `pv:<activityId>`，上限 200 条。
  - `includePast` 默认 `false`，截止时间早于今天的不导入。
    前端两个入口的用法不同：批量的「一键导入」把它做成「含已过期」勾选框（默认关），
    单条按钮**总是**带 `includePast: true`（用户精确点了这一条，就是要它）。
  - 截止时间取平台的**截止时刻**（作业语义，与实验取开始时刻相反），
    平台没给截止时间的进 `unresolved` 而不是猜一个。
  - 幂等：按「标题+日期+时间」去重，重复调用 `added: 0`。标题统一带来源前缀
    （`课程平台作业 · 高数 · 第一次作业`），撤销靠它反查。
  - 导入的 DDL `course_id` 为 `NULL`（不凭空造 `courses` 行），`type = homework`。

  响应：`{ ok, source, label, cached, scanned, handled, added, skipped,
  unresolved: [{title, reason}], keys[] }`。
  `keys` 只含真正生成草稿的条目，前端据此显示「✓ 已有 DDL」。

- `POST /api/ddl/import/remove`（需登录，非游客），body `{ "source": "homework | phyvlab" }`
  → `{ ok, source, removed }`。

  删掉该来源导入的**全部** DDL（按标题前缀 `instr(...) = 1` 匹配，不用 `LIKE`，
  避免 `_` / `%` 通配误伤手建条目）。用户手动添加的 DDL 不受影响。重复调用返回 `removed: 0`。

### 校园网中继（三个物理平台的唯一出口）
物理在线 / 物理实验 / 演示实验只对校园网开放，公网服务器直连被学校防火墙丢包，
因此这三个平台的请求经「校园网内的一台机器」转发（详见
`docs/2026-10-22-三个物理平台修复与校园网中继.md`）。前两个接口是**机器身份**，
用共享密钥 `CAMPUS_RELAY_TOKEN`（请求头 `X-Relay-Token`）鉴权，不走用户会话。
- `POST /api/campus-relay/poll`，body `{ waitMs }`（≤30000）→ 长轮询取任务
  `{ ok, task }`，无任务时 `task: null`。
- `POST /api/campus-relay/result`，body `{ id, status, headers, bodyB64, error? }` → `{ ok }`。
  响应体走 base64（≤8MB），编码由服务端按平台解码。
- `GET /api/campus-relay/status`（需登录，非游客）→
  `{ configured, online, lastSeenAt, agentVersion, queued, inflight }`。
  中继离线时三个平台的快照接口直接返回 503 +「该平台仅限校园网访问」。

## 论坛
















































- 仅导出 `status = pending` 的未完成任务；任务完成后日历事件保留，但不再新增。

## 管理员接口

需管理员权限（`role = 'admin'`），均需在请求头带 `Authorization: Bearer <adminToken>`。

### 存量用户补种示例数据
`POST /api/admin/seed-demo`（需管理员）→ 为所有「尚无示例数据」的存量用户批量补种示例课程/DDL，并在论坛为空时补写示例帖子。返回：
```
{
  "ok": true,
  "users": { "seeded": 3, "total": 5 },  // seeded=本次新补种人数，total=总用户数
  "forum": { "seeded": 3 }               // seeded=本次写入的示例帖子数（0 表示论坛已非空，未写入）
}
```
> 该接口幂等：已拥有课程的用户会被跳过，论坛非空时也不会重复写入。用于把老用户升级到「带示例」版本。

## 课程与授课教师评价（阶段 2）

所有评价读写接口均要求已登录真实账号（`authenticate + requireRealUser`，游客返回 `403`）；写操作受 `EVALUATIONS_ENABLED`（默认 `1`）与 `EVALUATIONS_READONLY`（默认 `0`）开关及按 `userId` 的滑动窗口限流控制。

- `GET /api/evaluations/course?courseCode=&courseName=&teacher=&termKey=&sort=helpful|newest&limit=20&offset=0`
  - 返回课程聚合口碑 `summary`、授课教师分项统计 `teacherSummaries`、当前用户修读资格与时间窗 `eligibility`（含 `window`、`autoScoreBand`、`myCourseReview`、`myTeacherReviews`）、脱敏列表 `items` / `teacherItems` 与总数 `total`。
- `GET /api/evaluations/teacher?teacherKey=&courseKey=&sort=helpful|newest&limit=20&offset=0`
  - 返回教师跨课程聚合统计与脱敏评语列表。
- `PUT /api/evaluations`（限流 20 次/小时）
  - Body：`{ courseCode?, courseName, teacherName?, termKey?, termLabel?, courseReview?, teacherReview? }`。
  - 校验教务修读凭证（`verified_enrollments` / `grades`）、开课满 7 天与修改截止期（`min(下学期开学前 1 天, 结课 + 60 天)`）、标签白名单（最多 5 个）及 `contentFilter` 敏感词规则；已结课且有成绩时服务端自动写入 `score_band`。
- `DELETE /api/evaluations/:targetType/:id`（限流 20 次/小时）
  - 截止期内允许作者本人删除（`admin_hidden` 禁止删除），同事务清理关联点赞与举报。
- `POST /api/evaluations/:targetType/:id/vote`（限流 120 次/小时）
  - 切换「有用」投票（每人每条限 1 票，禁止自赞）。
- `POST /api/evaluations/:targetType/:id/report`（限流 20 次/小时）
  - Body：`{ reason: 'abuse'|'privacy'|'spam'|'inaccurate'|'other', detail? }`；不同真实用户举报满 3 人自动折叠为 `auto_hidden`。
- `GET /api/admin/evaluations/reports?status=open|dismissed|actioned&targetType=&limit=30&offset=0`（需管理员）
  - 查询评价举报审核队列与目标评价摘要。
- `POST /api/admin/evaluations/:targetType/:id/moderate`（需管理员）
  - Body：`{ action: 'hide'|'restore'|'dismiss', note? }`；`hide` 置为 `admin_hidden` 并向作者发送 `system` 站内信。

## 开发代理

Web 开发服务器（Vite，端口 5173）将 `/api` 代理到 `http://localhost:3001`，前端代码一律请求相对路径 `/api/...`。
