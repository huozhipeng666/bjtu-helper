# bjtu-helper 生产镜像（多阶段构建）
# 需要 Node >= 22.5（内置 node:sqlite）

# ---- 构建阶段 ----
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9 --activate
COPY package.json ./
COPY server/package.json server/pnpm-lock.yaml server/
COPY web/package.json web/pnpm-lock.yaml web/
RUN pnpm --dir server install --frozen-lockfile && pnpm --dir web install --frozen-lockfile
COPY . .
RUN npm run build

# ---- 运行阶段 ----
FROM node:22-alpine
ENV NODE_ENV=production
ENV PORT=3001
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
# 评审 D6（2026-10-23）：不再以 root 运行 —— 与 systemd 侧专用账号（bjtu）同一原则。
# node:alpine 自带 uid 1000(node)。数据库与上传目录必须归它所有，否则启动建表/写库直接 EACCES。
RUN mkdir -p /app/server/data && chown -R node:node /app/server
EXPOSE 3001
# 数据目录（SQLite），建议挂载卷持久化：
#   docker run -v bjtu-data:/app/server/data ...
#   挂载卷时注意属主：docker 会以卷内属主为准，首次起容器前手动
#   docker run --rm -v bjtu-data:/d alpine chown -R 1000:1000 /d
VOLUME ["/app/server/data"]
USER node
# 产物是 .cjs 而不是 .js：server/package.json 里是 "type": "module"，而构建用
# esbuild --format=cjs 打包（server/package.json 的 build 脚本），扩展名必须是 .cjs，
# Node 才会按 CommonJS 加载；写成 index.js 会因 type:module 被当 ESM 解析而启动即崩。
CMD ["node", "server/dist/index.cjs"]
