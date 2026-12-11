# GateKeep Architecture Specification

**GateKeep** is a zero-code-change, drop-in security, governance, and observability reverse proxy built in pure Go (`CGO_ENABLED=0`) for self-hosted AI & workflow automation platforms (**Dify**, **n8n**, **Open WebUI**, **Ollama**, **vLLM**, **LiteLLM**, and any **OpenAI-compatible API**).

It compiles into a **single static binary** embedding both the high-throughput HTTP/SSE/WebSocket proxy engine (`:8110`) and the real-time React Admin Console & Management API (`:8111`) backed by pure-Go SQLite (`modernc.org/sqlite` in WAL mode).

---

## 1. End-to-End Proxy Pipeline Execution Order

Every inbound request arriving on `:8110` passes through a deterministic, defense-in-depth middleware pipeline before reaching any upstream service:

```mermaid
flowchart LR
    C["Client / Agent / Browser"] --> S0["1. TLS/HTTP Ingress & Header Sanitizer"]
    S0 --> S1["2. Authentication (API Key / JWT Cookie / OIDC SSO)"]
    S1 --> S2["3. RBAC & Model / Method / RPM Guard"]
    S2 --> S3["4. Runaway Agent Circuit Breaker"]
    S3 --> S4["5. DLP & Secret / PII Auto-Masking"]
    S4 --> S5["6. Pre-Flight Token & USD/JPY Quota Check"]
    S5 --> S6["7. Trusted Header Injection & ReverseProxy (HTTP / SSE / WS)"]
    S6 --> U["Allowlisted Upstream (Dify / n8n / Open WebUI / Ollama / OpenAI)"]
    U --> S7["8. Non-Destructive Response / SSE Tee & Real Token Accounting"]
    S7 --> S8["9. SQLite WAL Ledger + Audit Persistence & Live WebSocket Broadcast"]
```

### Strict Stage Semantics

1. **Ingress & Header Sanitizer (`internal/proxy`)**
   - Strips **all** client-supplied `X-GateKeep-*` headers (`X-GateKeep-User`, `X-GateKeep-Role`, `X-GateKeep-Tenant`, `X-GateKeep-Auth-Method`, `X-GateKeep-Request-ID`, etc.) unconditionally at the outermost boundary so external callers can never spoof identity or privilege to upstream OSS apps.
   - Enforces maximum inspectable request payload limits (`max_body_bytes`, default `10 MiB`) to prevent memory exhaustion.
   - Resolves the target upstream exclusively from the allowlisted routing table (`path_prefix` / `host` match). Unmatched or manipulated targets fail closed (`404` / `403`).

2. **Authentication (`internal/auth`)**
   - Evaluates credentials in order:
     1. `X-GateKeep-Key: gk_live_...` or `Authorization: Bearer gk_live_...` API Key -> hashed with SHA-256 and verified using `crypto/subtle.ConstantTimeCompare` against active keys in SQLite / bootstrap config.
     2. `Authorization: Bearer <jwt>` or `gatekeep_session` `HttpOnly` cookie -> HMAC-SHA256 / OIDC-minted signed JWT verification (`iss`, `exp`, `nbf`).
     3. Interactive OIDC Authorization Code + PKCE (`S256`) flow (`/auth/oidc/login` -> `/auth/oidc/callback`) via standard `.well-known/openid-configuration` discovery (Google, GitHub/Dex, Keycloak, Authentik, Okta).
   - Optionally forwards or replaces upstream `Authorization` header if `upstream.inject_api_key` is configured (allowing teams to hide master OpenAI/Anthropic keys inside GateKeep while issuing revocable `gk_live_...` keys to developers).

3. **RBAC & Rate Limiting (`internal/rbac`)**
   - Evaluates the authenticated `Principal` (`user_id`, `tenant_id`, `role` in `{admin, developer, viewer}`):
     - **Allowed Route Prefixes**: e.g., `viewer` blocked from `/admin/*`, `/n8n/workflows/delete`, or destructive endpoints.
     - **Allowed HTTP Methods**: e.g., `viewer` restricted to `GET`, `HEAD`, `OPTIONS`, and read-only chat endpoints if configured, or denied `DELETE` / `PUT` / `/v1/admin/*`.
     - **Allowed LLM Models**: Parses `model` from JSON request bodies (for `/v1/*`, `/dify/*`, `/ollama/*`) and verifies model allowlist (e.g., `viewer` can only invoke `gpt-4o-mini` or `llama3`, whereas `developer` & `admin` can invoke `gpt-4o`, `claude-3-7-sonnet`).
     - **Per-Role / Per-Tenant RPM Rate Limiter**: Sliding/token-bucket requests-per-minute check (`429 Too Many Requests` on breach).

4. **AI Agent Runaway Circuit Breaker (`internal/breaker`)**
   - Computes a normalized SHA-256 fingerprint of `(tenant_id, user_id, path, canonical_prompt_or_tool_call)`.
   - Tracks two sliding-window anomaly signals in memory (`sync.Mutex` per-tenant shard):
     1. **Identical Loop Streak**: Same prompt/tool payload fired $\ge N$ consecutive/windowed times within `window_seconds` (default: `5` identical calls in `30s`) — typical infinite LangGraph / Dify / n8n agent retry loop.
     2. **Short-Window Burst Limit**: Total requests from a single user/agent exceeding `burst_max_requests` within `burst_window_seconds` (default: `25` requests in `10s`).
   - Trips into `OPEN` circuit state for `cooldown_seconds`, immediately returning `429 Too Many Requests` (`error.code = "circuit_breaker_open"`) without touching upstream LLM quota, and emits a high-severity real-time WebSocket alert to the Admin Console.

5. **DLP: PII & Secret Auto-Masking (`internal/dlp`)**
   - Scans outbound text/JSON request payloads using **Go `regexp` (RE2 engine)** guaranteeing $O(n)$ linear-time execution (immune to catastrophic backtracking ReDoS).
   - Built-in detectors:
     - `openai_api_key` (`sk-[A-Za-z0-9_-]{20,}`)
     - `anthropic_api_key` (`sk-ant-[A-Za-z0-9_-]{20,}`)
     - `github_token` (`gh[pousr]_[A-Za-z0-9]{20,}`)
     - `aws_access_key` (`AKIA[0-9A-Z]{16}`)
     - `gcp_api_key` (`AIza[0-9A-Za-z_-]{35}`)
     - `bearer_jwt_secret` (embedded `Bearer eyJ...` tokens inside prompts)
     - `pem_private_key` (`-----BEGIN [A-Z ]*PRIVATE KEY-----...`)
     - `email_address`
     - `jp_phone` (Japanese mobile `070/080/090` & landline `03-...` formats)
     - `credit_card` (13–19 digit candidate spans verified via **Luhn checksum algorithm** to eliminate false positives on arbitrary numeric IDs)
     - `jp_my_number` (Japanese 12-digit Individual Number context/format)
     - User-defined custom regex rules from `gatekeep.yaml`.
   - Policy actions:
     - `redact`: Replaces sensitive spans in-place with `[REDACTED:<RULE_ID>]`, recalculates `Content-Length`, and forwards the sanitized payload upstream.
     - `block`: Rejects request immediately with `400 Bad Request` (`error.code = "dlp_policy_violation"`).
     - `audit_only`: Forwards unmodified payload while recording rule hits in the audit log.

6. **Pre-Flight Token & Monetary Budget Check (`internal/quota`)**
   - Queries current UTC daily and monthly accumulated tokens and USD cost for the `tenant_id` (and optional `user_id`) plus estimated prompt tokens (`ceil(len(prompt_bytes)/4)` heuristic prior to upstream execution).
   - Compares against tenant limits (`daily_token_limit`, `monthly_token_limit`, `daily_usd_limit`, `monthly_usd_limit`, plus JPY equivalent via `currency.usd_to_jpy`).
   - If exceeded, halts before upstream execution with `429 Too Many Requests` including structured JSON: `current_tokens`, `limit_tokens`, `current_usd`, `limit_usd`, `current_jpy`, `limit_jpy`, `period`, and ISO-8601 `reset_at`.

7. **Reverse Proxy Execution: HTTP, SSE (`FlushInterval: -1`), and WebSocket (`internal/proxy`)**
   - Built on `net/http/httputil.ReverseProxy`.
   - Injects cryptographically trusted identity headers (`X-GateKeep-User`, `X-GateKeep-Role`, `X-GateKeep-Tenant`, `X-GateKeep-Request-ID`).
   - **WebSocket Upgrade**: Detects `Connection: Upgrade` + `Upgrade: websocket` and transparently tunnels bidirectional frames (crucial for n8n live execution status and Open WebUI real-time sockets).
   - **SSE Streaming (`text/event-stream`)**: Sets `FlushInterval: -1` for zero-buffering immediate chunk delivery to clients while wrapping `http.Response.Body` in a non-destructive streaming `TeeReader` parser.

8. **Real Token & Cost Accounting (`internal/proxy` + `internal/quota`)**
   - For standard JSON responses: extracts `usage.prompt_tokens`, `usage.completion_tokens`, `usage.total_tokens` (OpenAI / Anthropic / Dify / Ollama formats).
   - For SSE streams: incrementally inspects `data: {...}` lines on the fly without delaying chunk flushes; captures the final `usage` object (e.g., `stream_options.include_usage` or final Dify `workflow_finished`/`message_end` metadata), or falls back cleanly to UTF-8 rune/BPE approximation over streamed `delta.content` chunks when an upstream omits `usage`.
   - Computes exact USD & JPY cost using the configured per-1M input/output token pricing table (`models` in `gatekeep.yaml`; local Ollama models default to `$0.00`).

9. **SQLite WAL Persistence & Real-Time Admin Stream (`internal/store`, `internal/admin`)**
   - Commits usage increments atomically to `usage_ledger` and writes the rich `AuditEvent` (including redacted preview snippets—never storing raw unredacted secrets in audit logs!) to `audit_logs` in SQLite (`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;`).
   - Broadcasts the `AuditEvent` JSON over `/admin/ws/events` to all connected Admin Console sessions in `<1ms`.

---

## 2. Port & Service Topology

| Port | Bind Address | Service | Purpose |
| :--- | :--- | :--- | :--- |
| `8110` | `0.0.0.0:8110` | **GateKeep Proxy Ingress** | Drop-in reverse proxy protecting `/v1/*`, `/dify/*`, `/n8n/*`, `/openwebui/*` |
| `8111` | `0.0.0.0:8111` | **Admin Console & Management API** | Embedded React SPA (`go:embed`) + `/admin/api/*` + `/admin/ws/events` |
| `8112` | `0.0.0.0:8112` | **Mock Upstream Server** | OpenAI-compatible JSON/SSE echo + Dify/n8n/OpenWebUI mock endpoints for instant live Playground verification |

---

## 3. Admin Management API & WebSocket Contract (`:8111`)

All frontend views communicate exclusively with real backend endpoints on `:8111`:

- `GET /admin/api/health` — System health, uptime, version, active config hash, upstream reachability.
- `POST /admin/api/auth/login` — Local admin login (returns session cookie + JWT) & `GET /admin/api/auth/session` (returns current admin status / demo auto-auth state).
- `GET /admin/api/stats` — Real-time KPI summary (`total_requests`, `allowed_requests`, `blocked_requests`, `dlp_redacted_count`, `dlp_blocked_count`, `breaker_tripped_count`, `quota_exceeded_count`, `rbac_denied_count`, `total_tokens`, `total_cost_usd`, `total_cost_jpy`, `avg_latency_ms`, `p95_latency_ms`, `timeseries[]`, `model_breakdown[]`, `status_breakdown[]`).
- `GET /admin/api/tenants` — List all tenants with real-time daily/monthly token & USD/JPY usage gauges and active breaker state.
- `PUT /admin/api/tenants/{id}/quota` — Update daily/monthly token & USD budget limits for a tenant immediately.
- `POST /admin/api/tenants/{id}/reset` — Reset accumulated usage counters & clear circuit breaker state for a tenant.
- `GET /admin/api/keys` — List API keys (prefix, label, tenant, role, created_at, last_used_at, revoked; raw key never stored or returned).
- `POST /admin/api/keys` — Issue a new `gk_live_<32_random_hex>` API key (returns plaintext key **once**, stores SHA-256 hash in SQLite).
- `DELETE /admin/api/keys/{id}` — Revoke an API key immediately.
- `GET /admin/api/policies` — Structured view of active RBAC roles, DLP rules & mode, Circuit Breaker thresholds, Upstreams, and Model Pricing.
- `PUT /admin/api/policies` — Update structured policy controls (DLP toggles/mode, breaker sliders, RBAC rules) and hot-reload atomically.
- `GET /admin/api/config/raw` — Fetch current `gatekeep.yaml` text.
- `POST /admin/api/config/validate` — Validate candidate YAML without applying.
- `PUT /admin/api/config/raw` — Validate, persist, and hot-reload `gatekeep.yaml` with zero downtime.
- `GET /admin/api/audit` — Paginated & filterable audit log query (`status`, `action`, `tenant_id`, `search`, `limit`, `offset`).
- `GET /admin/api/audit/export?format=csv|json` — Download filtered audit logs as CSV or JSON.
- `POST /admin/api/playground/run` — Executes or proxies live test scenarios against the real GateKeep Proxy (`http://127.0.0.1:8110`) using real scenario API keys (`admin`, `developer`, `viewer`, `low-budget`) so browser CORS or remote IP differences never block 1-click verification, returning full proxy HTTP status, headers, streamed/JSON response, latency, DLP diff, and upstream-received echo proof.
- `WS /admin/ws/events` — Real-time push stream of `AuditEvent` and `BreakerAlert` payloads.
