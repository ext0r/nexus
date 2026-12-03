FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/shared-types/package.json packages/shared-types/
COPY apps/api/package.json apps/api/

RUN pnpm install --frozen-lockfile

COPY packages/design-tokens packages/design-tokens
COPY packages/shared-types packages/shared-types
COPY apps/api apps/api

RUN pnpm --filter @nexus/shared-types build && pnpm --filter @nexus/api build

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
RUN corepack enable

COPY --from=builder /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=builder /app/packages/design-tokens/package.json packages/design-tokens/
COPY --from=builder /app/packages/shared-types/package.json packages/shared-types/
COPY --from=builder /app/packages/shared-types/dist packages/shared-types/dist
COPY --from=builder /app/apps/api/package.json apps/api/
COPY --from=builder /app/apps/api/dist apps/api/dist
COPY --from=builder /app/apps/api/drizzle apps/api/drizzle

RUN pnpm install --prod --frozen-lockfile && rm -rf /root/.local/share/pnpm/store /root/.cache

USER node
EXPOSE 3001

CMD ["node", "apps/api/dist/server.js"]
