# ── Build stage ───────────────────────────────────────────────────────────────
FROM node:22-alpine AS deps

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime

# Non-root user for security
RUN addgroup -S watchdog && adduser -S watchdog -G watchdog

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY index.js .
COPY package.json .

USER watchdog

# Default environment (can be overridden at runtime)
ENV OBS_HOST=host.docker.internal \
    OBS_PORT=4455 \
    OBS_PASSWORD="" \
    CHECK_INTERVAL_MS=10000 \
    RECONNECT_BASE_MS=5000 \
    RECONNECT_MAX_MS=60000 \
    START_RETRY_LIMIT=3 \
    START_RETRY_DELAY_MS=5000

CMD ["node", "index.js"]
