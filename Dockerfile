# syntax=docker/dockerfile:1
# Imagem única: API (Node/Fastify) + painel web (React) + ffmpeg.

# ---------- 1. painel web ----------
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- 2. servidor ----------
FROM node:22-alpine AS server
WORKDIR /server
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY server/tsconfig.json ./
COPY server/src ./src
RUN npm run build && npm prune --omit=dev

# ---------- 3. runtime ----------
FROM node:22-alpine AS runtime
RUN apk add --no-cache ffmpeg tini \
 && addgroup -S app && adduser -S -G app -h /app app \
 && mkdir -p /data && chown app:app /data
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    WEB_DIR=/app/public
COPY --from=server --chown=app:app /server/node_modules ./node_modules
COPY --from=server --chown=app:app /server/dist ./dist
COPY --chown=app:app server/package.json ./package.json
COPY --chown=app:app server/migrations ./migrations
COPY --from=web --chown=app:app /web/dist ./public
USER app
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null 2>&1 || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--max-old-space-size=512", "dist/index.js"]
