# Git 双仓工作流规范

本项目采用**「本地私有开发仓（`bjtuuuyyy`） + 纯源码公开仓（`../bjtu-helper-public`）」**双仓协作模式，兼顾日常开发版本回溯、敏感运维资料隔离，以及 GitHub 开源仓库的纯源码交付。

## 1. 仓库定位与边界

| 仓库目录 | 定位 | 包含内容 | 禁止入库 |
| --- | --- | --- | --- |
| `d:\workbuddy_workspace\bjtuuuyyy` | 本地私有开发仓 | 全部开发代码、测试脚本 `scripts/`、设计文档 `docs/`、部署模板 `deploy/` | `server/data/`、`.env`、`deploy/deploy.local.json`、`*.jks`/`*.apk`/`*.idsig`、`小程序审核材料/`、`snapshots/`、`.workbuddy/` |
| `d:\workbuddy_workspace\bjtu-helper-public` | GitHub 公开仓（`huozhipeng666/bjtu_helper`） | 仅纯源码：`server/src`、`web/src`、`web/public`、`android-shell/app/src` 及根构建配置 | `deploy/`、`docs/`、`scripts/`、`reverse/`、`.github/`、`build-apk.*`、任何部署 IP/凭据 |

## 2. 分支模型

- **`main`**：稳定基线分支，保持 `npm run verify`（或对应回归 + typecheck + build）可通过。
- **`feat/<topic>`**：新功能开发分支（例如 `feat/course-eval-phase2`），开发自测通过后再合并回 `main`。
- **`fix/<topic>`**：缺陷修复分支，验证后合并回 `main`。
- **`chore/<topic>`**：构建、文档、配置与运维脚本调整。

日常开发流程：

```bash
git checkout -b feat/<topic> main
# 编码、测试、按需多次提交
npm run typecheck && npm run build
node scripts/verify.mjs
git checkout main
git merge --no-ff feat/<topic>
```

## 3. 提交信息规范（Conventional Commits）

已通过 `.githooks/commit-msg` 自动校验提交标题格式：

```text
<type>(<optional-scope>): <简明描述>
```

- 常用 `type`：`feat`（新功能）、`fix`（修 Bug）、`docs`（文档）、`refactor`（重构）、`test`（测试）、`chore`（杂项/工程）、`ci`（流水线）、`build`（构建）。
- 示例：
  - `feat(eval): 实现课程评价接口与敏感词过滤`
  - `fix(mis): 修复教务成绩课程号解析边界`

## 4. 自动防泄漏门禁（Pre-commit Hook）

私有仓已配置 `core.hooksPath=.githooks`：

- **`pre-commit`**：每次 `git commit` 自动执行 `node scripts/git/check-secrets.mjs --staged`：
  1. 拦截敏感路径与二进制产物（数据库、`.env`、`deploy.local.json`、`*.jks`/`*.apk`、审核材料等）；
  2. 扫描私钥 PEM 头、GitHub/AWS Token 及未入白名单的公网 IPv4；
  3. 校验源文件为无 BOM、无 `U+FFFD` 乱码字符的 UTF-8。
- 若希望提交前同时执行全量类型检查，可在提交时附加：

```bash
PRECOMMIT_TYPECHECK=1 git commit -m "feat(...): ..."
```

- 随时手动全仓巡检：

```bash
npm run git:check
```

## 5. 同步到公开仓（`../bjtu-helper-public`）

功能在私有仓合并到 `main` 并通过 `verify.mjs` 后，再同步纯源码到公开仓：

```bash
# 1. 预演同步清单（不落盘）
npm run git:sync-public -- --dry-run

# 2. 执行同步 + 安全扫描（暂不提交）
npm run git:sync-public

# 3. 核对公开仓 diff 后提交并推送（Windows 下需指定 openssl 后端）
git -C ../bjtu-helper-public status
git -C ../bjtu-helper-public diff
npm run git:sync-public -- --commit "feat(eval): 同步课程评价第二阶段源码" --push
```

> 注意：公开仓推送统一使用 `-c http.sslBackend=openssl`（已在 `sync-public.mjs --push` 内置）。
