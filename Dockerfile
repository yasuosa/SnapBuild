# ==================== Stage 1: 全量构建阶段 ====================
FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/sandbox-runtime/package.json apps/sandbox-runtime/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci

COPY packages ./packages
COPY apps ./apps
COPY scripts ./scripts
COPY skills ./skills
COPY plugins ./plugins

RUN npm run build

# ==================== Stage 2: 精简生产运行阶段 ====================
FROM node:24-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    SNAPBUILD_DATA_DIR=/app/data \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning

# 仅安装服务端生产运行依赖，显著压缩镜像体积
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/sandbox-runtime/package.json apps/sandbox-runtime/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --omit=dev --workspace=@snapbuild/server --include-workspace-root=false \
    && npm cache clean --force

COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/skills ./skills
COPY --from=builder /app/plugins ./plugins
COPY --from=builder /app/scripts/run-server.mjs ./scripts/run-server.mjs

RUN mkdir -p /app/data \
    && chown -R node:node /app

USER node

EXPOSE 3001
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "apps/server/dist/index.js"]
