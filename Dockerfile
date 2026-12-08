# Buddy server + web UI. Starts with no keys and no .env.
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/nlu/package.json packages/nlu/
COPY packages/risk/package.json packages/risk/
COPY packages/broker/package.json packages/broker/
COPY packages/brokers/package.json packages/brokers/
COPY packages/db/package.json packages/db/
COPY packages/crypto/package.json packages/crypto/
COPY apps/accounts/package.json apps/accounts/
COPY apps/desktop/package.json apps/desktop/
# Only what the Buddy server and web UI need (not the desktop app's Electron or the accounts backend).
RUN pnpm install --frozen-lockfile --filter "@buddy/server..." --filter "@buddy/web..."
COPY . .
RUN pnpm build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 BUDDY_DATA_DIR=/data
COPY --from=build /app /app
RUN mkdir -p /data
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/server/dist/index.js"]
