# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Build Embedded React + TypeScript Admin Console SPA
# ==============================================================================
FROM node:22-alpine AS web-builder
WORKDIR /app/web

COPY web/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

COPY web/ ./
RUN npm run build

# ==============================================================================
# Stage 2: Compile Pure-Go Static Binaries (CGO_ENABLED=0, Pure-Go SQLite WAL)
# ==============================================================================
FROM golang:alpine AS go-builder
ENV GOTOOLCHAIN=auto \
    CGO_ENABLED=0
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY web/embed.go ./web/embed.go
COPY --from=web-builder /app/web/dist ./web/dist

RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/gatekeep ./cmd/gatekeep && \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/mock-upstream ./cmd/mock-upstream

# ==============================================================================
# Stage 3: Minimal Hardened Non-Root Runtime (<25MB, UID/GID 65532:65532)
# ==============================================================================
FROM alpine:3.21 AS runtime

RUN apk add --no-cache ca-certificates tzdata && \
    addgroup -g 65532 -S gatekeep && \
    adduser -u 65532 -S -G gatekeep -h /app -s /sbin/nologin gatekeep && \
    mkdir -p /app/data && \
    chown -R 65532:65532 /app

WORKDIR /app

COPY --from=go-builder /out/gatekeep /usr/local/bin/gatekeep
COPY --from=go-builder /out/mock-upstream /usr/local/bin/mock-upstream
COPY --chown=65532:65532 gatekeep.yaml /app/gatekeep.yaml

EXPOSE 8110 8111
VOLUME ["/app/data"]

USER 65532:65532

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8111/admin/api/health >/dev/null || exit 1

CMD ["/usr/local/bin/gatekeep", "-config", "/app/gatekeep.yaml"]
