---

## 附录 A · 合并时剔除的结论（这些**不是** bug）

五份分报告里共有 5 条结论在合并复核时被判为**不成立**，一并记录，避免后续有人照着去"修"一个不存在的问题。

| 分报告 | 原结论 | 复核结果 | 依据 |
|---|---|---|---|
| 本报告派单假设 | 「全仓几乎没有 `prefers-reduced-motion`，这是本次最重要的一条」 | **不成立** | 全局兜底 `web/src/styles.css:8437-8465` + 7 处专项 + `web/src/landing/landing.css:2384-2445` + `NavBar.tsx:62-70`/`:296-303` + `useCountUp.ts:16-20` + `index.html` 内联骨架。真正缺的是**分级**（A-08），不是「有没有」 |
| 本报告派单假设 | 「缓动曲线各处硬编码几十个变体」 | **不成立** | `cubic-bezier(` 全文件只出现 **2 次**，就是令牌本身（`web/src/styles.css:127-130`） |
| 本报告派单假设 | 「`will-change` 用得过滥（长期占用显存）」 | **不成立** | 全文件 7 处命中里只有 1 处真实声明（`web/src/styles.css:4448` `.ocr-progress-bar`），其余 6 处是解释「为什么删掉」的注释；`NavBar.tsx:286-288/309-310` 是运动期写、停下即清 |
| bug-server 初稿 | `examToTask` 缺事务，可能部分写入 | **不成立，已作废** | `replaceExams` 与路由层都已包 `tx()`，且本项目 `tx` 不可嵌套——再包一层反而会出错 |
| bug-server 初稿 | `notifyAdminsByMail` 会造成 unhandled rejection | **不成立，已作废** | `server/src/feedback.ts:530` 用 `void .then().catch()` 兜住了；`server/src/index.ts:179` 的 `unhandledRejection` 处理器只记日志不退出进程 |

另有 4 条 bug-web 明确排除项（「查过，不是 bug」）：

| 位置 | 排除理由 |
|---|---|
| `web/src/lib/pwa.ts:84-116` SW 注册 | 该有的 `updatefound` / `controllerchange` / `skipWaiting` 链路齐全，无竞态 |
| `web/src/lib/date.ts` `parseServerTime` | 补 `Z` 的写法与 `server/src/feedback.ts:449-456` 的 UTC 口径一致，不是时区猜测 |
| `web/src/components/WeekGrid.tsx` `BREAK_H = 22` | 是栅格布局的常量，参与 `calc()`，不是魔法数字 |
| 全仓 `key={i}` | 逐处检查，全部用于静态列表或不可重排列表，无串值风险 |

---

## 附录 B · 待确认清单（我无法从代码单方面判定，需你回一句）

这 10 项**没有**写进正文的「问题清单」，因为它们要么取决于部署事实，要么取决于产品意图。逐条说明「我需要什么」以及「为什么我自己判不了」。

| # | 事项 | 我需要的输入 | 为什么判不了 |
|---|---|---|---|
| B-1 | **线上 crontab 指向哪个备份脚本** | `crontab -l` 的输出 | `deploy/backup.sh`（`VACUUM INTO`，**明文**）与 `deploy/backup-cron.sh`（AES-256）并存。若跑的是前者，每天一份明文全库落盘，与 `credAtRest.ts` 的加密意图直接冲突（S-20） |
| B-2 | **依赖 CVE 精确结论** | 在能出网的机器上跑 `pnpm audit --prod`（`server/` 与 `web/` 各一次） | 沙箱不出网，且本机 `node_modules` 只装了 4 个包，无法离线解析完整依赖树。锁文件里的版本都较新（`express 4.22.3` / `cheerio 1.2.0` / `cors 2.8.6` / `vite 5.4.21`），但我不能据此断言「无已知漏洞」 |
| B-3 | **`wantsTokenInBody` 的部署语义** | 你们的 Android 壳 / 脚本是否依赖「响应体里返回 token」 | 该函数用「有没有 `x-forwarded-for` 头」判断是否直连（`server/src/index.ts:895-897`）。经 nginx 反代后恒为 false → 响应体永不带 token。如果壳或脚本在读 `res.token`，那它在生产环境是坏的（前端 `App.tsx:576/649/838` 恰好也在 `setToken(undefined)`，见 S-19） |
| B-4 | **`server/server/data/` 是否为废弃副本** | 确认后我可给出清理建议 | 该目录有独立的 `bjtu-helper.db`(118,784 B) + 2.3 MB `.db-wal`，与 `server/data/bjtu-helper.db`(368,640 B) **不是同一份**，最后修改时间也不同（2026-10-26/27）。若是历史误建的副本，`.db-wal` 里可能含已删除的数据（含凭据密文），删除前需要你确认无引用 |
| B-5 | **`U-06` `.month-cell{min-height:78px}` 的设计意图** | 确认它是否本来就该在 `min-width:1280` 内 | 静态审查看不出这是「大屏才需要最小高度」还是「误放进了那个块」。**不确认就别动** |
| B-6 | **`U-18` 上游图例的色源** | 确认图例是否从同一批 `--occ-*` 变量渲染 | 若图例硬编码色值，我建议压深的 3 个色会与图例对不上 |
| B-7 | **`A-05` 是否接受「关闭分享图从瞬切变成 0.2s 淡出」** | 产品决定 | 补退场动画是**可见的行为变更**。若不接受，替代方案是「直接删掉 200ms 的 `setTimeout`，同步卸载」（视觉上仍是瞬切，但省掉白等）——报告里两种都给了 |
| B-8 | **`B-M11`（`/api/homework/submit` 前缀匹配）的暴露面** | `nginx` 里 `location /` 是否配了 `limit_req` | 应用层会把 10MB body 读进内存再 404。伤害大小取决于反代有没有粗粒度限流——`deploy/nginx-server.conf` 里我只看到 `client_max_body_size 10m`，没看到 `limit_req`，但线上配置可能与仓库不同步 |
| B-9 | **`mondayFromMicrosoftDate` 对 `/Date(millis+0800)/` 的时区处理** | 抓一次真实 `hidJson` 响应（脱敏后） | `server/src/mis.ts` 里对 Microsoft 日期格式的解析是「加偏移」；整个学期的周次都依赖它。若偏移方向错了，全体用户的周次会整体错一周——但这个函数是否被执行到取决于学校返回哪种格式，我只能确认代码，不能确认输入（bug-server 的 4.3） |
| B-10 | **情侣计划的 `groupId` 是否真的不需要前端传** | 确认设计 | 现在由 `getCoupleGroup(uid)` 服务端推导、前端不传，这是**刻意的防越权设计**（好）。我列在这里只是提醒：将来若要支持「一对多」或「分手后保留共享」，这个假设会被打破 |

---

## 附录 C · 分报告索引与交叉核验记录

### C.1 分报告

| 文件 | 行数 / 大小 | 内容 |
|---|---|---|
| [sec-server.md](sec-server.md) | 758 行 / 53,982 B | 服务端安全 16 条（中 6 / 低 9+1 待确认 / 高 0）+ 信任边界图 + 23 项历史修复逐个代码取证 + 11 个「已核实无问题」面 |
| [sec-web.md](sec-web.md) | 1,068 行 / 61,138 B | 前端安全 15 条（高 1 / 中 5 / 低 9）+ 逐个 XSS 汇聚点核查 + CSP 缓解能力判定 |
| [bug-server.md](bug-server.md) | 699 行 / 49,404 B | 服务端 Bug 13 条（中 4 / 低 6 / 待确认 3）+ `node:sqlite :memory:` 语义实测 |
| [bug-web.md](bug-web.md) | 803 行 / 54,665 B | 前端 Bug 22 条（高 3 / 中 6 / 低 13）+ 17 项「已核实无问题」清单 |
| [ui-anim.md](ui-anim.md) | 3,135 行 / 160,707 B | 动画 13 条 + UI 18 条 + 6 处派单误判的纠正 + 11 个完整可粘贴代码块 + 12 项复查清单 |

### C.2 合并时的交叉核验（逐条回到源码，不是照抄分报告）

| 条目 | 核验方式 | 结果 |
|---|---|---|
| B-H1 设置页返回按钮缺 `type` | 读 `web/src/pages/SettingsView.tsx:229-231` | **属实**，`:229` 是 `<form onSubmit={handleSave}>`，`:231` 的返回按钮无 `type` |
| B-H3 剪贴板可选链静默失败 | 读 `web/src/pages/ProfileView.tsx:277-284` + `web/src/lib/clipboard.ts:22` | **属实**，`await navigator.clipboard?.writeText(...)` 在 http 下 `await undefined` 立即成功 |
| B-M2 `/api/timetable` 的 `week` 校验 | 读 `server/src/index.ts:4400-4418` | **属实**，`Number('')===0` 与负数都放行；同仓 `server/src/vision.ts:439-444` 的 `toInt` 注释原文即「注意 `Number('') === 0`」 |
| B-M4 月视图 `urgency` 第三参错位 | 读 `server/src/lib.ts:405-435` | **属实**，`getMonthData` 传 `addDays(gridStart, 6)`，`getWeekData`（`:369`）传 `weekEnd` |
| B-M11（= S-08 同源）大 body 前缀匹配 | 读 `server/src/index.ts:278-302` | **属实**，`needsLargeBody` 已改精确匹配，但 `:299` 的 `startsWith('/api/homework/submit')` 漏改 |
| `courseware.ts:141` `canDownload` 写反 | 读 `server/src/courseware.ts:135-150` + `:18` 文件头注释 + 前端 3 处消费点 | **属实**，`str(it.stu_download) === '2'` 应为 `!== '2'` |
| S-01 SW 缓存键恒为 `'anon'` | 读 `web/public/sw.js:88-100` + `web/src/api.ts:320-323` + `web/src/lib/privacyCache.ts:9` | **属实**，浏览器走 Cookie 后 `getToken()` 恒空 → 从不设 `Authorization` → `authKeyOf` 恒 `'anon'` |
| S-07 课件末跳 SSRF | 读 `server/src/courseware.ts:195-245` + `server/src/mis.ts:505-552` | **属实**，`parseDownloadTicket` 只判非空；`:228` 上一跳却校验了 `BKSY_HOST`；`jarFetch` 无 host 白名单 |
| S-11 找回密码全局桶 | 读 `server/src/index.ts:1555-1578` + `:1488`/`:1490` 的限流器定义 | **属实**，`hit('global')` 在 `createPasswordReset` 之前无条件执行；500/h ÷ 30 per-IP ≈ 17 个 IP |
| U-10 全站 `:focus-visible` 只有 1 条 | `grep -c 'focus-visible' web/src/styles.css` | **属实**，只有 `.nav-tab` 一条（`styles.css:512`） |
| U-11 `aria-describedby`/`aria-invalid` 全仓 0 处 | `grep -rn 'aria-describedby\|aria-invalid' web/src/` | **属实**，0 处 |
| U-12 `aria-live` 全仓仅 1 处 | `grep -rn 'aria-live' web/src/` | **属实**，只有 `TimePicker.tsx:107` |
| U-15 / U-16 / U-18 对比度 | 本机 node 脚本按 WCAG 相对亮度公式实算 | **属实**，数字见 5.6；`#8b96a5` on `#fff` = 3.00:1、on `#f1f4f9` = 2.72:1；`#fff` on `#46b9a2` = 2.41:1、on `#ff6b6b` = 2.78:1、on `#ffb057` = 1.81:1 |
| U-17 `--radius-md` 未定义 | `grep -rn 'radius-md' web/src/` | **属实**，只有使用处（`styles.css:10407`），无定义 |
| 类型基线 | `tsc -p server/tsconfig.json --noEmit` / `tsc -p web/tsconfig.json --noEmit` | **双 exit 0**（日志 `tc-server.log` / `tc-web.log`） |

### C.3 覆盖度自查

| 任务书要求 | 本报告对应位置 | 状态 |
|---|---|---|
| 概述项目结构、关键模块与调用关系 | 第一章（含三条关键调用链） | ✅ |
| Bug 清单：位置 / 触发条件 / 影响范围 / 严重程度 / 修复建议或代码 | 第二章 36 条 | ✅ |
| 安全：输入处理、鉴权与权限、敏感信息与密钥、依赖漏洞、XSS、注入、接口暴露面 | 第三章（逐面标注，11 个「已核实无问题」面单列） | ✅（依赖 CVE 编号待 B-2） |
| 动画：性能 / 卡顿 / 时序 / 可中断性 / 无障碍 + 方案与改动点 | 第四章 13 条 | ✅ |
| UI：布局 / 样式 / 响应式 / 交互反馈 / 可访问性 + 改动方案 | 第五章 18 条 | ✅ |
| 四部分组织 + 表格或编号条目 | 二/三/四/五各自独立成章，均有汇总表 | ✅ |
| 可直接采用的代码片段 + 所属文件与上下文 | 全文共 20 个「原文 → 改后」代码块 | ✅ |
| 只提有依据的问题，不确定标「待确认」 | 附录 A 剔除 5 条 + 附录 B 列 10 项待确认 | ✅ |
| 缺源码先列需补充项 | 第〇章「未获取到的关键信息」4 项 + 附录 B 10 项 | ✅ |
| 不擅改业务逻辑 | 全文修改建议均为「不改变功能行为」；3 处必须改行为的已单独标注（A-05 补退场动画、U-02 键盘让位、U-18 色值压深） | ✅ |
| 优化建议对应到具体组件或页面 | 每条均含 `文件:行号`，动画/UI 每条落到组件或选择器 | ✅ |
| **不上报类型错误** | tsc 双 exit 0，全文零类型类问题 | ✅ |

---

## 附录 D · 本次审查的边界（没做的事，避免后人误以为已覆盖）

1. **没有 `.git`**。全部结论基于当前工作区快照，无法用 diff 界定「最近改了什么」，也无法区分历史遗留与在途改动。
2. **没有起 dev server、没有跑 Lighthouse、没有真机验证**。动画与 UI 的「收益」判断是静态推理 + CSS 规范约束推导；对比度数字是本机 node 脚本实算（可复现）。凡涉及观感的都标了「需真机确认」。`docs/部署记录_20261026_开屏动画.md` 的教训正是「自动化检查全绿 ≠ 真机可用」，本报告沿用同一标准。
3. **没有联网**。依赖 CVE 编号、`docs/` 中提到的外部平台行为变化均无法实时核对。
4. **数据库只查了结构不查内容**：把 `server/data/bjtu-helper.db` 只读复制到 `review-20261115/_dbcopy.db` 后查询表清单与行数（如 `users` 23 行、`independent_accounts` 0 行、`sessions` 18 行全为 `sha256:` 前缀），**未 dump 任何用户数据**。
5. **没有审 `web/src/pages/**` 的业务逻辑**——UI 侧只看加载态 / 空态 / 错误态结构；业务逻辑在 bug-web 分报告里。
6. **`ReminderPanel.tsx` 是 orphan**（全仓无 import）。它缺失的 ARIA 与退场动画**目前不影响用户**，只作为「重新接入时必须先补」的记录，未列入路线图。**删除它属功能变更，不在只读审查建议范围内。**
7. **没有修改任何一行源码**。所有改动都是建议稿，落在 `review-20261115/` 目录内。

---

## 附录 E · 建议的修复顺序（把 87 条压成 4 个可交付的批次）

| 批次 | 内容 | 条数 | 预估工作量 | 判定标准 |
|---|---|---|---|---|
| **第 0 批（当天，最高优先级）** | S-01（SW 缓存串号）、B-H1（返回按钮）、S-11（找回密码桶） | 3 | 半天 | 换号后断网看不到上一个人的数据；点返回不再误存；密码恢复通道不会被 17 个 IP 锁死 |
| **第 1 批（一周内）** | U-10 / U-12 / U-16 / U-18（3 个最差）/ U-11 / U-13 + A-04~A-07（四条硬等）+ S-07（课件 SSRF） | 13 | 2~3 天 | axe 跑 0 个 contrast 违规；Tab 走遍全站有描边；读屏能听到 toast；reduce 用户点完成立刻响应 |
| **第 2 批（下个迭代）** | 其余 P1：S-08~S-10、S-12~S-18、B-M1~B-M11、U-01~U-05/U-07/U-14/U-17、A-02/A-08/A-09/A-10/A-11 | 30 | 1~1.5 周 | 各分报告「已核实无问题」面保持不退化；`tsc` 仍双 exit 0 |
| **第 3 批（择机）** | 其余 P2 + 附录 B 中确认后的项 | 剩余 | — | 逐项单独评审 |

**一条提醒**：第 1 批里的 U-18 会改变观感（色块里的字从全白变成深浅不一）；A-05 会给分享图加 0.2s 淡出。这两条是**唯一两处用户可感知的行为/视觉变更**，建议单独提测、单独放量。
