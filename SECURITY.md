# 安全策略

## 报告漏洞

**请不要为安全问题开公开 issue**，那等于把漏洞告诉所有人。

请通过以下任一方式私下联系维护者：

1. GitHub 的 [Private vulnerability reporting](../../security/advisories/new)（推荐，仓库设置里开启后可用）
2. 邮件：在仓库 issue 里先发一条「想报告安全问题，请提供联系方式」的**不含细节**的说明，维护者会回复你

请尽量包含：受影响的版本/提交、复现步骤、影响范围、你的修复建议（如有）。
我们会在确认后尽快修复，并（经你同意）在 CHANGELOG 里致谢。

## 这个项目保护什么

先把资产说清楚，后面的每一条措施才有意义。按泄露后的实际后果排序：

| 资产 | 存在哪 | 泄露后果 |
| --- | --- | --- |
| 教务系统密码（学号 + 密码，能登进学生本人教务） | `independent_accounts.password`，AES-256-GCM 加密 | **最严重**：可代学生选课/退课/查看成绩单 |
| 会话令牌（30 天有效） | 客户端 localStorage，服务端存 `sha256(token)` | 可完全冒用身份 |
| 课表 / DDL / 成绩 / 考试安排 | SQLite | 个人信息泄露，可拼出作息规律 |
| 校园邮箱、CITEL、物理平台凭据 | 同上加密列 | 同上 |
| 反馈里的截图 | `server/data/uploads/` | 可能含聊天记录、成绩截图 |
| 班级/宿舍共享课表（ICS 订阅） | 48 位 feed token | 凭 URL 即可读取该用户课表 |

**明确不收集的东西**：真实姓名、身份证、手机号、定位、通讯录、相册、设备标识符。
注册只要一个自拟用户名 + 密码，邮箱是可选的（只有走「忘记密码」才需要）。

## 部署者须知（自查清单）

这个项目会被部署到公网、并且会处理**真实用户的课表、DDL 与反馈**，部署时请务必确认：

### 密钥与凭据

- [ ] `server/data/` **不在版本库里**，也没有被任何备份脚本推到公开位置
- [ ] 所有密钥（SSH 私钥、SMTP 授权码、视觉模型 API Key、教务凭据加密私钥）都通过环境变量注入，**没有写进代码或提交历史**
- [ ] ⚠️ **密钥只能写 `EnvironmentFile`，绝不能写 systemd `Environment=` / drop-in 的 `[Service] Environment=`**。后者用 `systemctl show <unit> -p Environment` 对**任何本地用户**都可读（本项目踩过：`vision.conf` drop-in 里的 `VISION_API_KEY` 被这样暴露过一段时间）。`EnvironmentFile` 的内容不会出现在该属性里。
- [ ] 若开启了「保存教务密码」，已配置 `CRED_PRIVATE_KEY_PEM`，并妥善保管该私钥（丢失后已保存的凭据无法解密）
- [ ] `CRED_REQUIRE_ENCRYPTED=1` 已开启（要求网页端用 RSA 信封提交凭据，不依赖 TLS 单层保护）

### 网络与传输

- [ ] 已启用 HTTPS；`TRUST_PROXY=1` 且 nginx 用 `$remote_addr` **覆盖**（不是追加）`X-Forwarded-For`（否则限流按代理 IP 统计，形同虚设）
- [ ] `HOST` 保持默认 `127.0.0.1`：Node 只监听环回，公网流量一律经 nginx。设成 `0.0.0.0` 等于把 3001 端口直接暴露，绕过 nginx 的全部限流与日志
- [ ] 服务器安全组只放行 22 / 80 / 443；面板类端口（如宝塔 8888）**不要**对全网开放，改为只放行自己的出口 IP
- [ ] SSH：`PermitRootLogin prohibit-password` + `PasswordAuthentication no`，只认密钥
- [ ] `NODE_ENV=production`（**不要**在生产开 `DISABLE_CAPTCHA`，该变量本身在生产也不生效）
- [ ] `HEALTH_DETAIL_TOKEN` 已设为随机串；不设的话远程一律只能看到 `{ok,db,mail}`，本机也需 `?detail=1` 且不带任何转发头

### 数据与备份

- [ ] 数据库有定期备份（`node scripts/backup-db.mjs --gzip`），并且**备份文件不在 Web 可访问目录下**
- [ ] 备份**必须加密**（gzip 是压缩不是加密，`gunzip` 即明文全量用户数据）。仓库提供 `deploy/backup-cron.sh`：gzip 后用 `openssl enc -aes-256-cbc -pbkdf2 -iter 200000` 加密成 `.db.gz.enc`，**解密回读 + `PRAGMA integrity_check` 通过才删明文**
- [ ] 备份密钥（`/etc/bjtu-backup.key`）与备份文件**分开存放**，且不在同一块盘上。同盘备份只能防误删，防不了磁盘故障
- [ ] 至少留一份**异地**副本（对象存储 / 另一台机器）。注意：丢了备份密钥 = 备份永久不可读，密钥本身要单独备份
- [ ] `server/data/` 权限 0700、库文件 0600（`server/src/dataPerms.ts` 启动时会自动收口历史快照；unit 里 `UMask=0077` 保证今后新写的文件天然是 0600）
- [ ] 生产机上的 `server/dist/*.map` 已删除（source map 内含完整未压缩源码）

### 运行

- [ ] systemd 加固项齐全（`ProtectSystem=strict` / `NoNewPrivileges` / `PrivateTmp` / `MemoryMax` 等，见 `deploy/bjtu-helper.service`）
- [ ] `deploy/nginx-server.conf` 已装入并 `nginx -t` 通过：认证专用严桶、`limit_conn`、443 `default_server` 拒握手
- [ ] 按 `docs/安全报告_20261027.md` 里的「残余风险」清单逐条确认过

## 已知的设计取舍

- **图形验证码可以在非生产环境跳过**（`NODE_ENV !== 'production'` 且 `DISABLE_CAPTCHA=1`），这是为了让自动化测试能跑。生产环境无法绕过，这是刻意设计。
- **游客账号是一等公民**：未登录访问会创建一个真实的服务端账号。它不计入管理员判定（`countUsers()` 会排除 `is_guest`），并有 14 天不活跃回收。若你要在此基础上加限制，注意别把「首个真实用户 = 管理员」这条判据改坏。
- **教务系统对接依赖对方页面结构**，学校改版就会失效；相关代码只在用户主动提供凭据时才会发起请求。
- **ICS 订阅链接（`/api/calendar/<token>.ics`）是「凭 URL 访问」**，不带登录态 —— 这是日历 App 能做到的最低摩擦方式。token 是 48 位十六进制随机串，枚举不可行；但它会出现在第三方日历服务的日志里，**不要贴到公开群**。泄露后在设置页重置即可。
- **管理员建号 / 重置密码也走 RSA 信封**（2026-10-27 起）。此前这两条路由是明文，虽然 HTTPS 下仍受 TLS 保护，但会让 `CRED_REQUIRE_ENCRYPTED=1` 这个开关名不副实。
- **`/api/health` 默认只回「活着没」**。版本号、会话数、内存用量只在带 `HEALTH_DETAIL_TOKEN` 时才返回 —— 这些数字单独看没什么，但能让攻击者判断「服务重启过没有」「大概有多少活跃用户」。
