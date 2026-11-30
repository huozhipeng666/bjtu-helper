# bjtu-helper 🎓

大学生 **DDL + 课程管理助手** —— 把课表、作业、考试和 DDL 集中管理，在截止前主动提醒。

> 一句话定位：**「我这周到底有什么事情要做，什么时候截止？」**
>

## 功能

- 👤 **我的（个人中心）**：底栏第 4 个 tab，聚合个人资料与外观偏好、**消息通知（站内信）**、**联系管理员（问题反馈）**、**我的反馈记录**、日历订阅、帮助 FAQ 与退出登录
- ✉️ **联系管理员 / 问题反馈**：站内表单提交（分类：**Bug 报错 / 功能建议 / 使用咨询 / 其他**，可附截图）；提交后管理员在后台回复，**回复以站内信形式送达用户**（权威链路），同时向管理员邮箱发提醒（可选，需配置 SMTP）
- 🔔 **提醒（三条路都通）**：① **手机通知（Android 壳 v1.10，2026-10-28）**：在「我的 → 手机通知」打开开关后，**上课前**（可设 0/10/15/30 分钟）与 **DDL 截止前**（可设提前 2 小时 / 1 天 / 两者）直接弹到系统通知栏，App 没开着也收得到；权限按需申请（Android 13+ 只在用户点开关时弹框），Android 12+ 额外检测「闹钟和提醒」并给直达设置入口。② **手机日历订阅（推荐给 iPhone / 其他客户端）**：每用户独立 ICS 订阅地址，导入系统日历后即由系统级「日历」App 在 DDL 到期前自动提醒（已内置 VALARM 闹钟，提前 1 天 + 提前 2 小时；全天任务提前一天晚 8 点）；支持 webcal 一键订阅、下载 .ics、重新生成令牌。③ **站内信（服务端投递）**：管理员反馈回复、成绩/作业/考试数据变动、共同计划到点提醒都会落一条站内信，在「我的 → 消息通知」查看（页面内浏览器通知已下线，真正的后台推送见路线图）
- 👤 **用户系统**：**本校学生用学号 + 统一身份认证密码登录**（2026-10 学校换用 `sso.bjtu.edu.cn` 的新 SSO 后**不再有图形验证码**），非本校用户走**邮箱注册 / 登录**（注册带图形验证码防刷）。每个账号的课表、DDL、设置互相独立；首个**真实**注册账号自动成为管理员（游客不计入）；支持修改昵称、上传头像
- 🧳 **未登录也能用（游客模式，2026-10-04）**：访客打开即自动获得一个**一次性游客账号**，课表、DDL、考试、学期设置、反馈全部可用；只有**课表导入 / 拍照导入 / 教务导入考试**这三个"要花钱或要打学校门户"的动作会就地弹出登录层，登录后**未登录期间的数据自动保留**（目标账号为空则静默接管，两边都有数据时让用户选合并 / 覆盖 / 不用了）。游客账号 14 天不活跃会被自动回收；提交过反馈的游客跳过回收
- 🛠️ **后台管理**：管理员「管理」页分 **用户 / 反馈** 两段——查看/新增/删除用户、重置密码、设为管理员；查看全部反馈工单、按类型与状态筛选、回复并流转状态（待处理 → 已回复 / 已关闭）
- 📱 **移动优先界面**：深色 / 浅色主题跟随系统或手动切换，青绿点缀，底部导航（本周 / 课表 / DDL / 我的）；适配 iOS 安全区避免内容贴边
- 🧩 **Android 桌面小组件（2026-10-24，壳 v1.9）**：「今日课程 + 最近 DDL 倒计时」常驻桌面，主屏即服务。**三个尺寸**（2×2 紧凑 / 4×2 标准 / 4×3 完整可滚动列表）随挑随换；课程行两行式排版、正在上的课高亮，今天没课自动显示明天预览。数据由 App 内网页经原生桥推送（浏览器 / 老壳自动 no-op），倒计时由系统每 30 分钟本地重算——App 没开，天数也始终是对的；卡片点击打开 App，深浅色跟随系统，零新权限
- 🏠 **本周**：问候 + 剩余统计 + 下一节课倒计时 + 今日课程 + 本周时间线
- 📅 **课表**：星期色块 + 课程卡片，添加/编辑课程、月视图入口
- ✅ **DDL**：过滤 + 课程筛选 + 精确截止文案（逾期/还剩 N 天）+ 拖拽排序
- 📥 **课表导入**：① 一键导入（MIS 统一认证，默认走**智慧课程平台**课表，周次与校历一致、自动跳过放假周；备选本科教务）② 拍照识别 ③ CSV 模板
- 🔄 周次过滤：每周 / 单周 / 双周；支持**放假周**（学校整周不排课，日期显示「放假无课程」）
- 🧰 **应用（校园工具，2026-10-14，现 16 个）**：入口在「我的 → 应用」，按**学习 / 校园服务 / 工具**三类分组并支持搜索。共 16 个：学习类 **课程平台作业 / 成绩查询 / 考试安排 / 课件下载 / 校历 / CITEL / 物理在线**；校园服务类 **校园卡 / 校园网 / 校园邮箱 / 教室人数 / 教室占用 / 物理实验 / 演示实验**；工具类 **成绩单下载 / 数据同步**。其中 **8 个标记 beta**（依赖解析学校系统页面，改版可能失效）。教务类应用共用**会话池**：任一应用登录一次（学号 + 统一身份认证密码，**无需验证码**、密码不落库），其余应用**打开自动复用**（不活跃 2 小时过期）——「一次登录，全部应用可用」。「数据同步」一次登录同步课表 + 成绩 + 作业 + 考试；成绩 / 作业落库后离线可查，数据有变化自动发站内信（`data_change`）；成绩统计中五级制成绩（A/A- 等）按代表分数折算后计入加权平均（对齐学校官方口径）。课件下载 / 成绩单下载 / 校园邮箱（只读收件箱，支持附件下载）为**实时查询**、不落库。CITEL / 物理在线 / 物理实验 / 演示实验 有**各自的独立账号**，密码经 RSA 信封传输 + AES-256-GCM 加密落库（见 `SECURITY.md`）

- 🧪 **物理实验 / 演示实验一键加入（2026-10-22）**：「我的 → 应用」里的**物理实验**（原 `wlsy.bjtu.edu.cn`，2026-11 起迁到 `http://59.64.5.228`）与**演示实验**（`physpace.bjtu.edu.cn:8089/phydemo`）都是独立账号平台，现在可以把排课/预约**一键写进课表与 DDL**：按**你自己设置里的作息表**把「某天 + 第几节」换算成「第几周 周几 第几大节」（周次查学期周次表，放假周不硬塞），DDL 截止时间取实验结束时刻；支持逐条加或一次全加，重复点不会产生重复条目，已加入的条目按钮会变成勾选态。
- ⬆️ **老版本 App 的更新提示（2026-10-22）**：1.7 之前的壳没有内置更新检查，此前收不到任何新版本提示。现在由网页侧兜底：启动时静默比对 `/download/manifest.json`（6 小时节流），有新版浮出提示条 → 看更新内容 → 「立即更新」按壳的能力逐级降级（系统浏览器 / 原生下载桥 / 给出可打开的下载地址）。

## 技术栈

| 端 | 技术 |
| --- | --- |
| 前端 `web/` | React 18 + TypeScript + Vite（手写 CSS，无 UI 框架） |
| 后端 `server/` | Node.js + Express + 内置 `node:sqlite`（零原生依赖） |
| 数据 | SQLite 单文件 `server/data/bjtu-helper.db`，首次启动自动建表（空库起步，不写示例数据） |

部署侧的两个实测收益：nginx 开 gzip（`deploy/nginx-*.conf` 已内置）后传输体积约为原始产物的 1/3（2026-10 复核：首屏 JS 为 app 214KB + react vendor 141KB 两个 chunk，管理后台/应用等低频页面已拆成按需 chunk，不再打进首屏）；后端用 esbuild 打成**自包含单文件** `server/dist/index.cjs`，服务器上不需要 `node_modules`，启动只读一个文件。

## 本地开发

需要 Node.js ≥ 22.5（使用了内置 `node:sqlite`，开发在 Node 24 验证）。

```bash
npm install        # 安装全部 workspace 依赖
npm run dev        # 同时启动后端(3001)与前端(5173)
```

打开 http://localhost:5173 即可使用。

> 若 5173 端口已被其他项目占用，Vite 会自动改用下一个可用端口（如 5174），
> 以终端里 `Local:` 一行显示的地址为准。
>
> 自 2026-09-05 起不再写入示例课程/DDL：新注册账号课表与任务为空，由用户自行导入（教务一键导入 / 拍照 / 手动）。
> 开学日期默认为 9 月 7 日（可用环境变量 `SEMESTER_START_DATE` 覆盖），记得在「设置」里改成真实的。

## 生产构建与本地验证

```bash
npm run build      # server 用 esbuild 打成自包含单文件 bundle（server/dist/index.cjs），web 构建到 web/dist
npm start          # 单端口运行：http://localhost:3001（API + 前端静态页一体）
```

`npm start` 默认 `NODE_ENV=production`，Express 会同时托管 `web/dist` 并回退 SPA 路由；
`PORT` 环境变量可改端口，`DATA_DIR` 可改数据目录。

> 后端是 **自包含 bundle**（express/cors 全部打进一个文件），服务器上只需要 Node 运行时，
> **不需要安装任何 npm 依赖**——部署少一个环节，少一类故障。



### 数据备份

所有数据在 `server/data/bjtu-helper.db`（Docker 方案在 `bjtu-data` 卷里）。
定期备份这一个文件即可，例如 cron：

```bash
0 3 * * * cp /opt/bjtu-helper/server/data/bjtu-helper.db /backup/bjtu-$(date +\%F).db
```

### 邮件通知（可选）

「联系管理员」提交后，**站内信是权威链路**（用户一定能在「我的 → 消息通知」里看到管理员的回复）；
向管理员邮箱发提醒是**附加能力**，需要配置 SMTP。**未配置时自动跳过发信，不影响任何功能**。

在服务端设置以下环境变量（推荐写进 `/etc/bjtu-helper.env`，由 `deploy/bjtu-helper.service` 的 `EnvironmentFile=` 读取；含密钥的变量不要写进 unit 的 `Environment=`，unit 通常 644 且会出现在 `systemctl show` 里）：

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `SMTP_HOST` | ✅ | SMTP 服务器地址，如 `smtp.qq.com` |
| `SMTP_PORT` | | 默认 `465`（隐式 TLS）；`587` 会走 STARTTLS 升级 |
| `SMTP_SECURE` | | `1` 强制隐式 TLS，`0` 强制明文/STARTTLS；不填则按端口推断 |
| `SMTP_USER` | | 登录用户名（多数服务商即邮箱地址） |
| `SMTP_PASS` | | 登录密码 / **授权码**（QQ、163 等需用授权码，不是登录密码） |
| `SMTP_FROM` | | 发件人显示地址，不填则用 `SMTP_USER` |
| `ADMIN_NOTIFY_EMAIL` | ✅ | 接收反馈提醒的管理员邮箱，多个用逗号分隔 |

> 只要 `SMTP_HOST` 或 `ADMIN_NOTIFY_EMAIL` 缺失，就视为「未配置」。
> 是否已配置可以直接看健康检查：`GET /api/health` 返回 `{"mail":{"configured":true|false}}`（不含任何凭据）。

## 常用命令

```bash
npm run dev        # 开发模式（前后端热更新）
npm run build      # 生产构建（server/dist + web/dist）
npm start          # 生产运行（单端口 3001，含前端静态托管）
node scripts/verify.mjs  # 一键校验：typecheck → build → 起临时服务 → 全部回归（CI 入口）
node scripts/smoke.mjs   # API 冒烟测试（需先启动后端）
npm run test:guest       # 游客模式回归：建号/幂等/门禁/数据迁移/游客排除（需全新空 DATA_DIR）
npm run test:couple      # 共同计划回归：双方可见/通知/状态机/权限/到点提醒（需全新空 DATA_DIR）
npm run test:courseware  # 课件解析器回归（纯逻辑，无需服务）
npm run migrate:forum -- --dry-run   # 预演「论坛历史帖子 → 反馈工单」迁移（不写库）
```

## 目录结构

```
bjtu-helper/
├── .github/workflows/ci.yml   # CI：类型检查 + 构建 + API 回归
├── deploy/                    # 部署资产
│   ├── bjtu-helper.service    #   systemd 单元
│   ├── nginx-server.conf      #   nginx 反代 + HTTPS 模板（域名处为占位符）
│   ├── nginx-server-http.conf #   纯 HTTP 版（没有域名的场景）
│   ├── nginx.conf.sample      #   单站点 nginx 示例
│   ├── remote-setup.sh        #   服务器初始化（幂等：装 Node / 建用户 / 装服务 / 配 nginx）
│   └── publish.ps1            #   Windows 一键发布（构建 → 上传 → 重启 → 健康检查）
├── scripts/                   # 测试与运维脚本（纯 .mjs / .mts，服务器上无需 node_modules 即可跑）
│   ├── verify.mjs             #   一键校验（35 步：typecheck → build → 起临时服务 → 全部回归）
│   ├── smoke.mjs              #   API 冒烟测试（25 项断言）
│   ├── test-guest-mode.mjs    #   游客模式回归（35 项断言）
│   ├── test-couple-plans.mjs  #   共同计划回归（39 项断言，含到点提醒）
│   ├── test-security-headers.mts      # 安全响应头 / 健康裁剪 / 监听地址（41 项）
│   ├── test-nginx-hardening.mts       # nginx 加固配置（47 项）
│   ├── test-data-perms.mts            # 数据目录权限（31 项）
│   ├── test-cred-plaintext-sweep.mts  # 存量明文凭据清扫（18 项）
│   ├── test-admin-cred-envelope.mjs   # 管理员凭据信封（22 项）
│   ├── backup-db.mjs          #   数据库备份（VACUUM INTO，含 WAL，不会被写坏）
│   └── migrate-forum-to-feedback.mjs  # 论坛历史帖子 → 反馈工单（含 --dry-run）
├── server/src/                # 后端（Express + 内置 node:sqlite，零原生依赖）
│   ├── index.ts               #   Express 入口与全部路由（含生产静态托管）
│   ├── db.ts                  #   SQLite 建表 / 列迁移（ensureCol）/ 设置读写
│   ├── mis.ts                 #   教务系统对接：统一身份认证（sso.bjtu.edu.cn / OAuth2）+ 门户
│   ├── ssoSm2.ts              #   SSO 登录密码的 SM2 加密（浏览器同款实现，跑在 node:vm 沙箱里）
│   ├── ssoSm2.source.ts       #   上面那份 SM2 实现的源码内联版（供 esbuild 打 cjs 时自洽）
│   ├── bksy.ts                #   智慧教学平台课表抓取（GBK 5×7 网格解析）
│   ├── credCrypto.ts          #   教务凭据**传输**信封（RSA-2048 + OAEP-SHA256，不落库）
│   ├── credAtRest.ts          #   凭据**静态**加密（AES-256-GCM，`enc:v1:` 前缀）
│   ├── credMigration.ts       #   启动时清扫存量明文凭据
│   ├── securityHeaders.ts     #   安全响应头 / 健康检查裁剪 / 监听地址解析
│   ├── dataPerms.ts           #   数据目录与库文件权限收口（0700 / 0600）
│   ├── vision.ts              #   拍照识别课表（调用视觉大模型）
│   ├── feedback.ts            #   反馈工单 + 站内信业务
│   ├── smtp.ts                #   零依赖手写 SMTP 客户端（发信给管理员）
│   ├── captcha.ts             #   图形验证码生成与校验（注册防刷）
│   ├── rateLimit.ts           #   滑动窗口限流
│   ├── passwordPolicy.ts      #   密码强度策略
│   ├── uploads.ts             #   图片上传与孤儿文件清理
│   ├── calendar.ts            #   ICS 订阅生成（含 VALARM 闹钟）
│   ├── terms.ts               #   多学期模型
│   ├── lib.ts                 #   查询 / 周视图 / 月视图聚合
│   ├── date.ts                #   日期与周次工具
│   └── types.ts               #   共享类型
├── web/src/                   # 前端（React 18 + TS + Vite，手写 CSS 无 UI 框架）
│   ├── App.tsx                #   布局 / 导航 / 提醒通知
│   ├── pages/                 #   HomeView / ScheduleView / DDLView / ProfileView / SettingsView / AdminView / AppsView
│   ├── components/            #   表单、模态框、任务项、拖拽列表、课表导入、反馈与站内信组件、24 个应用实现
│   ├── landing/               #   官网首页（`web/landing.html` 的样式与交互，`.lp-` 前缀独立令牌）
│   ├── lib/                   #   日期、周次、主题、CSV 解析、应用注册表、小组件桥、通知桥、凭据信封
│   └── styles.css             #   全站样式（单文件）
├── web/landing.html           # 官网首页（Vite 第二入口；含「应用」「桌面小部件」区块）
└── android-shell/             # Android WebView 外壳（可选，纯系统 API，无第三方依赖）
    └── app/src/main/java/com/bjtu/helper/
        ├── MainActivity.java             #   WebView + 各原生桥（日历 / 下载 / 小组件 / 通知）
        ├── BaseScheduleWidget.java       #   小组件基类（三尺寸共用读取 / 格式化 / 点击）
        ├── ScheduleWidgetProvider.java   #   4×3 完整可滚动列表
        ├── ScheduleWidgetMediumProvider.java # 4×2 标准
        ├── ScheduleWidgetSmallProvider.java  # 2×2 紧凑
        ├── NotifyScheduler.java          #   手机通知：把网页推来的计划换成 AlarmManager 闹钟
        ├── ReminderReceiver.java         #   闹钟到点建渠道并发通知
        ├── BootReceiver.java             #   重启 / 覆盖安装 / 改时区后重排提醒
        └── WidgetDataStore.java          #   小组件快照存取（SharedPreferences）
```

## 环境变量

全部配置都走环境变量，**代码里没有任何硬编码凭据**。完整清单见 [`.env.example`](.env.example)。

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `PORT` | | 监听端口，默认 `3001` |
| `DATA_DIR` | | 数据目录，默认 `server/data`（SQLite 单文件 + 上传的图片） |
| `CORS_ORIGINS` | | 允许的跨域来源，多个用逗号分隔 |
| `TRUST_PROXY` | | 部署在 nginx 之后时设为 `1`，否则拿不到真实客户端 IP |
| `MIS_MIS_ORIGIN` / `MIS_SSO_ORIGIN` / `MIS_AA_ORIGIN` | | 门户、统一身份认证、本科教务三个域的地址（默认已按本校配好）；`MIS_SSO_ORIGIN` 为 2026-10 新增，旧名 `MIS_CAS_ORIGIN` 仍兼容 |
| `VISION_API_KEY` / `VISION_BASE_URL` / `VISION_MODEL` | | 拍照识别课表用的视觉大模型（不配则该功能不可用） |
| `CRED_PRIVATE_KEY_PEM` | | 教务凭据**传输**信封的私钥（RSA-OAEP）；不配则用进程内临时密钥（重启即换），凭据不落库。配了它时**静态加密密钥也由它派生**（见 `SECURITY.md`） |
| `CRED_REQUIRE_ENCRYPTED` | | 设为 `1` 时拒绝明文提交的凭据（生产建议开启） |
| `HOST` | | 监听地址，默认 `127.0.0.1`（只对本机 nginx 开门）。只接受 IP 字面量，写错回落环回 |
| `HEALTH_DETAIL_TOKEN` | | 设了之后 `/api/health` 的版本/内存等详情需带 `X-Health-Token`；不设则远程一律拿不到 |
| `SMTP_*` / `ADMIN_NOTIFY_EMAIL` | | 管理员邮件提醒（不配则自动跳过，不影响任何功能） |

## 安全与隐私

- **不要提交 `server/data/`** —— 里面是真实用户数据库与用户上传的图片，`.gitignore` 已默认忽略。
- **不要提交任何密钥** —— SSH 私钥、SMTP 授权码、视觉模型 API Key 一律通过环境变量注入。
- 部署到公网前，请逐条走一遍 [`SECURITY.md`](SECURITY.md) 的自查清单（密钥注入方式、网络与传输、数据与备份、运行四组）。
- 完整的安全评估结论、15 项问题的修复记录与 9 项残余风险见 [`docs/reviews/安全报告_20261027.md`](docs/reviews/安全报告_20261027.md)。
- 发现安全问题请按 [`SECURITY.md`](SECURITY.md) 的方式私下反馈，**不要直接开公开 issue**。

## 路线图

- [x] 账号与多设备同步（服务端单库，任意设备登录同一账号即同一份课表/DDL；教务会话在服务端复用，不随设备走）
- [x] 本地手机通知（Android 壳 v1.10：课前 + DDL 截止前由 `AlarmManager` 本地排程弹通知，不依赖服务器推送）
- [ ] Web Push 真后台推送（当前为本地手机通知 + 站内信 + 系统日历订阅，页面内通知已下线）
- [x] 成绩管理 / 学习统计（`server/src/grades.ts`、`web/src/components/apps/GradesApp.tsx`）

## 免责声明

本项目是**非官方的个人开源项目**，与北京交通大学及任何教务系统运营方无关，未获其授权或认可。

课表导入功能需要用户**主动提供自己的学号与密码**登录学校系统；凭据仅用于当次拉取课表，默认不长期留存。
请自行确认使用方式符合所在学校的相关管理规定，因使用本项目产生的任何后果由使用者自行承担。

## 许可证

[MIT](LICENSE) © 2026 bjtu-helper contributors

x
