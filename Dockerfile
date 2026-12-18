# syntax=docker/dockerfile:1.7

# ─────────────────────────────────────────────
# Stage 1: Build (esbuild – bundle src/ only)
# ─────────────────────────────────────────────
FROM --platform=$BUILDPLATFORM node:26-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

COPY src ./src

# All node_modules remain external – only the src/ code is bundled.
# ESM format required due to "type": "module" in package.json.
RUN npx esbuild src/index.js \
    --bundle \
    --platform=node \
    --format=esm \
    --packages=external \
    --outfile=dist/server.js

# ─────────────────────────────────────────────
# Stage 2: Runtime
# ─────────────────────────────────────────────
FROM node:26-alpine

WORKDIR /app

ENV NODE_ENV=production

# Install production dependencies only (no devDependencies)
COPY package*.json ./

# Copy OpenAPI source file used by /api/v2/openapi.json endpoint
COPY docs/knxiot_api_openapi.yaml ./knxiot_api_openapi.yaml

RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

# Copy bundled code (no src/ needed at runtime)
COPY --from=builder /app/dist/server.js ./server.js

# Version reported by GET /info and GET /api/v2/health: the release (e.g.
# 2026.12.18.1) or branch build the workflow passes in. Empty, as with a plain
# `docker build`, means the version of package.json. Declared last, so a new
# version does not invalidate the cached layers above.
ARG VERSION=""
ENV APP_VERSION=$VERSION

EXPOSE 3000

CMD ["node", "server.js"]
