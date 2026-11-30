# 贡献指南

感谢有兴趣参与。这个项目目前由个人维护，欢迎 issue 与 PR。

## 开发环境

需要 **Node.js ≥ 22.5**（后端用了内置的 `node:sqlite`，零原生依赖）。

```bash
npm install     # 安装全部 workspace 依赖
npm run dev     # 同时起后端(3001)与前端(5173)
```

打开 http://localhost:5173 即可。

## 提交前必须自测

```bash
npm run typecheck && npm run build
node scripts/verify.mjs        # 一键校验：typecheck → build → 起临时服务 → 全部回归
```

`verify.mjs` 会在一个**全新的空数据目录**里起临时服务并跑完所有回归，不会碰到你的开发数据。

单独跑某个回归时注意两个坑：

- `scripts/smoke.mjs` **必须用全新空 `DATA_DIR`**：它依赖「首个注册用户 = 管理员」，复用旧库会假报 403。
- 游客模式回归需要实例带 `PURGE_INTERVAL_MS=1500`：
  ```bash
  NODE_ENV=development DISABLE_CAPTCHA=1 PURGE_INTERVAL_MS=1500 PORT=3012 \
    DATA_DIR=/tmp/bjtu-verify node server/dist/index.cjs
  node scripts/test-guest-mode.mjs http://127.0.0.1:3012/api /tmp/bjtu-verify/bjtu-helper.db --purge
  ```

## 代码约定

- **前端**：每个 View 返回单根元素；弹层必须 Portal 到 `body`；动画只用 `--ease-out` / `--ease-spring`，并保证 `prefers-reduced-motion` 下可关闭；请求竞态统一用 `AbortController`。
- **后端**：新增数据库列一律走 `db.ts` 的 `ensureCol()`（启动时自动 `ALTER TABLE`，不需要迁移脚本）。
- **依赖**：服务端会被 esbuild 打成**自包含单文件**，线上不装 `node_modules`。因此**不要引入需要原生编译或体积很大的依赖**（这也是为什么 SMTP 是手写的、数据库用内置 `node:sqlite`）。
- **脚本**：凡是要在服务器上直接跑的脚本一律用 `.mjs`（线上只有 Node，没有 tsx）。纯逻辑回归才用 `.mts`。

## 提交规范

- 一个 PR 只做一件事；说明「为什么改」比「改了什么」更重要。
- 涉及界面的改动请附截图（移动端优先）。
- **绝对不要提交**：`server/data/`、任何 `.env`、密钥文件、真实用户数据的截图。
