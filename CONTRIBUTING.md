# Contributing to GateKeep

Thank you for helping make self-hosted AI & workflow OSS safer to run in production! GateKeep is engineered around a strict **single-binary, zero-external-dependency, low-latency** philosophy.

---

## 1. Prerequisites & Local Development Setup

GateKeep requires **zero external databases** (no PostgreSQL, no Redis). All persistence uses pure-Go SQLite (`modernc.org/sqlite`) in WAL mode.

- **Go**: Toolchain matching `go.mod` (`GOTOOLCHAIN=auto` handles minor upgrades automatically)
- **Node.js**: `v22+` and `npm` (for building the embedded React + TypeScript + Vite Admin Console in `web/`)
- **Docker & Docker Compose** (optional, for testing multi-container `examples/`)

### Build & Run Locally

1. **Build the Admin Console SPA** (embedded via `web/embed.go`):
   ```bash
   cd web
   npm ci
   npm run build
   cd ..
   ```

2. **Compile Pure-Go Static Binaries (`CGO_ENABLED=0`)**:
   ```bash
   CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ./bin/gatekeep ./cmd/gatekeep
   CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ./bin/mock-upstream ./cmd/mock-upstream
   ```

3. **Start Mock Upstream & GateKeep**:
   ```bash
   ./bin/mock-upstream -listen 0.0.0.0:8112 &
   ./bin/gatekeep -config ./gatekeep.yaml
   ```
   - Proxy Ingress: `http://127.0.0.1:8110`
   - Admin Console: `http://127.0.0.1:8111`

### Frontend Hot-Reload Mode

When iterating on the React UI (`web/src/`), run `./bin/gatekeep -config ./gatekeep.yaml` on `:8111` and start Vite's dev server (`cd web && npm run dev`), which proxies `/admin/api/*` and `/admin/ws/*` directly to `:8111`.

---

## 2. Running Verification & Race-Detector Tests

Every Pull Request must pass all Go race-detector tests, `go vet`, and TypeScript strict checks before merging:

```bash
# 1. Frontend strict TypeScript check & production bundle build
cd web && npm ci && npx tsc --noEmit && npm run build && cd ..

# 2. Go static analysis
go vet ./...

# 3. Full test suite under the Go ThreadSanitizer race detector
go test -race -v ./...

# 4. Verify pure-Go static compilation (zero CGO dependency)
CGO_ENABLED=0 go build ./cmd/gatekeep
CGO_ENABLED=0 go build ./cmd/mock-upstream
```

---

## 3. Adding a New Built-In DLP Detector

GateKeep's DLP engine (`internal/dlp`) scans inline prompts and webhook payloads synchronously on the hot path. Follow these rules when adding a detector:

1. **Linear-Time RE2 Only**: Use Go's standard library `regexp` package exclusively. Never import PCRE/backtracking regex engines—every pattern must guarantee $O(n)$ scan time against multi-megabyte adversarial inputs (see Threat `T-04` in `docs/security-model.md`).
2. **Algorithmic Verification Over Naive Regexes**: For structured identifiers (such as credit cards via **Luhn modulo-10** or national IDs with check digits), pair a fast candidate RE2 pattern with a secondary deterministic checksum validator function to eliminate false positives on arbitrary UUIDs or timestamps.
3. **Register the Built-In Key**:
   - Add the compiled pattern and optional validator in `internal/dlp/`.
   - Wire the `builtin` identifier (e.g., `builtin: "slack_webhook_url"`) so users can toggle it in `gatekeep.yaml` and the Admin Console Policies UI.
4. **Never Log Raw Matches**: Audit events and debug logs must **only** record `[REDACTED:<RULE_ID>]` previews, rule IDs, and match counts—never raw secret substrings.
5. **Add Positive, Negative & Large-Input Benchmarks**: Include table-driven tests verifying true positives, near-miss false positives (e.g., invalid Luhn digit), and streaming/JSON payload integrity (`Content-Length` recalculation).

---

## 4. Core Architectural & Security Invariants

Before submitting a PR, verify that your changes uphold GateKeep's non-negotiable invariants:

- **Zero External Runtime Dependencies**: Do not add mandatory Redis, Postgres, or CGO libraries.
- **Zero SSE Stream Buffering**: Proxy changes in `internal/proxy` must preserve `FlushInterval: -1` and non-destructive `io.TeeReader` streaming so first-token latency (TTFB) stays sub-millisecond.
- **Unconditional `X-GateKeep-*` Ingress Stripping**: External requests must never be able to pass `X-GateKeep-*` headers through to upstream apps.
- **100% Parameterized SQL**: All SQLite queries in `internal/store` must use `?` positional parameters.
- **Lock-Free / Race-Free Hot Reload**: Config mutations must construct and validate a fresh immutable `*config.Config` snapshot before atomic swap.
