# GateKeep Admin Console REST & WebSocket API Contract (`:8111`)

Both `internal/admin` (Go backend) and `web/` (React frontend) MUST adhere strictly to these endpoints and JSON schemas.

## 1. `GET /admin/api/health`
Response `200 OK`:
```json
{
  "status": "ok",
  "version": "1.0.0",
  "uptime_seconds": 124,
  "proxy_listen": "0.0.0.0:8110",
  "admin_listen": "0.0.0.0:8111",
  "config_hash": "a1b2c3d4e5f60718",
  "dlp_mode": "redact",
  "breaker_enabled": true,
  "oidc_enabled": false,
  "upstreams": [
    { "name": "openai-compatible", "path_prefix": "/v1", "target_url": "http://127.0.0.1:8112" }
  ]
}
```

## 2. `GET /admin/api/stats`
Response `200 OK`: Returns `types.DashboardStats` JSON (see `internal/types/types.go`):
- `total_requests`, `allowed_requests`, `blocked_requests`, `dlp_redacted_count`, `dlp_blocked_count`, `breaker_tripped_count`, `quota_exceeded_count`, `rbac_denied_count`, `auth_failed_count`, `total_tokens`, `total_cost_usd`, `total_cost_jpy`, `avg_latency_ms`, `p95_latency_ms`, `usd_to_jpy`
- `timeseries`: array of `{ "bucket": "18:30", "requests": 12, "blocked_requests": 2, "dlp_redacted": 3, "tokens": 1450, "cost_usd": 0.012, "cost_jpy": 1.82, "avg_latency_ms": 1.4 }`
- `model_breakdown`: array of `{ "model": "gpt-4o", "requests": 10, "tokens": 1200, "cost_usd": 0.01, "cost_jpy": 1.52 }`

## 3. Tenants & Quotas
- `GET /admin/api/tenants` -> `{ "tenants": [ /* types.TenantRecord */ ], "usd_to_jpy": 152.0 }`
- `PUT /admin/api/tenants/{id}/quota`
  Request: `{ "daily_token_limit": 3000000, "monthly_token_limit": 60000000, "daily_usd_limit": 30.0, "monthly_usd_limit": 600.0 }`
  Response `200 OK`: `{ "status": "updated", "tenant": { /* types.TenantRecord */ } }`
- `POST /admin/api/tenants/{id}/reset`
  Response `200 OK`: `{ "status": "reset", "tenant": { /* types.TenantRecord */ } }`

## 4. API Keys
- `GET /admin/api/keys` -> `{ "keys": [ /* types.APIKeyRecord */ ] }`
- `POST /admin/api/keys`
  Request: `{ "label": "CI Pipeline Agent", "user_id": "ci-bot@example.com", "tenant_id": "engineering", "role": "developer" }`
  Response `201 Created`: `{ "plaintext_key": "gk_live_...", "key": { /* types.APIKeyRecord */ } }`
- `DELETE /admin/api/keys/{id}`
  Response `200 OK`: `{ "status": "revoked", "id": "..." }`

## 5. Policies & Hot-Reload Config
- `GET /admin/api/policies`
  Response `200 OK`:
  ```json
  {
    "dlp": { "enabled": true, "mode": "redact", "scan_requests": true, "rules": [ /* config.DLPRuleConfig */ ] },
    "breaker": { "enabled": true, "identical_threshold": 4, "window_seconds": 30, "burst_max_requests": 40, "burst_window_seconds": 10, "cooldown_seconds": 20 },
    "rbac": { "roles": { "admin": { ... }, "developer": { ... }, "viewer": { ... } } },
    "upstreams": [ /* config.UpstreamConfig */ ],
    "models": { "gpt-4o": { "input_usd_per_1m": 2.5, "output_usd_per_1m": 10.0 } },
    "oidc": { "enabled": false, "provider_name": "...", "issuer_url": "...", "client_id": "...", "redirect_url": "...", "scopes": ["openid", "profile", "email"], "default_role": "developer", "default_tenant": "engineering" }
  }
  ```
- `PUT /admin/api/policies`
  Request: Partial or full policy object (`dlp`, `breaker`, `rbac`, `upstreams`). Preserves hidden secrets (`jwt_secret`, `bootstrap_keys`, `client_secret`) from active config, validates, saves, and hot-reloads!
  Response `200 OK`: `{ "status": "reloaded", "config_hash": "..." }`
- `GET /admin/api/config/raw` -> `{ "yaml": "...", "config_hash": "..." }`
- `POST /admin/api/config/validate` -> Request `{ "yaml": "..." }` -> Response `200 OK` `{ "valid": true }` or `400 Bad Request` `{ "valid": false, "error": "..." }`
- `PUT /admin/api/config/raw` -> Request `{ "yaml": "..." }` -> Response `200 OK` `{ "status": "reloaded", "config_hash": "..." }` or `400 Bad Request` `{ "error": "..." }`

## 6. Live Audit & Export
- `GET /admin/api/audit?action=&tenant_id=&search=&limit=50&offset=0`
  Response `200 OK`: `{ "events": [ /* types.AuditEvent */ ], "total": 42 }`
- `GET /admin/api/audit/export?format=csv|json&action=&tenant_id=&search=`
  Response `200 OK` with `Content-Disposition: attachment; filename="gatekeep-audit.csv"` (or `.json`).
- `WS /admin/ws/events`
  Server pushes JSON frames: `{ "type": "audit_event", "event": { /* types.AuditEvent */ } }`

## 7. Interactive Playground (`POST /admin/api/playground/run`)
Executes a real HTTP request through the live GateKeep Proxy (`http://127.0.0.1:8110` or configured `proxy_listen` local loopback) against the upstream (`:8112`) using real bootstrap API keys so every single guardrail stage runs for real!

Request:
```json
{
  "scenario": "sse_stream | dlp_redact | runaway_loop | rbac_forbidden | quota_exceeded | custom",
  "custom_prompt": "Optional user-edited prompt",
  "custom_role": "developer | viewer | admin | tight_budget",
  "custom_path": "/v1/chat/completions",
  "custom_method": "POST",
  "stream": true,
  "repeat_count": 1
}
```
Behavior by `scenario`:
1. `sse_stream`: Fires `POST /v1/chat/completions` (`stream: true`, model `gpt-4o-mini`) with the `developer` bootstrap key (`gk_live_dev_demo_...`), collects all streamed SSE chunks in real time, and returns the assembled text, raw SSE chunks, token usage, latency, and upstream echo proof.
2. `dlp_redact`: Fires `POST /v1/chat/completions` (`stream: false`, model `gpt-4o`) with a prompt containing realistic test secrets & PII (OpenAI key `sk-proj-LiveSecretKey99887766554433221100`, AWS key `AKIAIOSFODNN7EXAMPLE`, valid Luhn Visa card `4532-0151-1283-0366`, phone `090-1234-5678`, email `ceo-secret@corp.jp`, internal code `PROJ-SECRET-2026`). Returns both the original sent payload and the exact `upstream_received_body` echoed back by `:8112` proving `[REDACTED:...]` substitution!
3. `runaway_loop`: Resets breaker state for a dedicated loop test user or fires `N = identical_threshold + 1` rapid identical agent tool-call requests (`POST /v1/chat/completions` with identical prompt) through `:8110`, returning the step-by-step array `attempts[]` showing requests `1..(N-1)` returning `200 OK` and request `N` tripping `429 Too Many Requests` (`circuit_breaker_open`)!
4. `rbac_forbidden`: Fires `DELETE /v1/admin/models/gpt-4o` (or `POST /n8n/api/v1/workflows` with model `gpt-4o`) using the `viewer` bootstrap key (`gk_live_vwr_demo_...`) AND attempts `X-GateKeep-Role: admin` header spoofing! Proves header spoofing was stripped and RBAC blocked with `403 Forbidden`.
5. `quota_exceeded`: Fires requests using the `sandbox-tight` bootstrap key (`gk_live_low_demo_...`, daily limit 150 tokens / `$0.001`) with a prompt/response exceeding the budget (2 consecutive calls if needed so call 1 consumes the tiny budget and call 2 immediately gets blocked pre-flight with `429 Too Many Requests` + `reset_at` & USD/JPY usage breakdown).

Response `200 OK` (always HTTP 200 wrapper containing the actual proxy HTTP status code & evidence):
```json
{
  "scenario": "dlp_redact",
  "proxy_status": 200,
  "proxy_action": "dlp_redacted",
  "latency_ms": 2.84,
  "sent_headers": { "Authorization": "Bearer gk_live_dev_demo_***", "X-GateKeep-Role": "admin (spoof attempt)" },
  "sent_body": "{ ... }",
  "proxy_response_headers": { "Content-Type": "application/json", "X-GateKeep-Request-ID": "..." },
  "proxy_response_body": "{ ... }",
  "sse_chunks": ["..."],
  "assembled_answer": "...",
  "upstream_echo": {
    "received_prompt": "... [REDACTED:OPENAI_KEY] ...",
    "received_headers": { "X-GateKeep-User": "alice@example.com", "X-GateKeep-Role": "developer", "X-GateKeep-Tenant": "engineering" }
  },
  "attempts": [
    { "attempt": 1, "status": 200, "latency_ms": 1.5, "summary": "Allowed (streak 1/4)" }
  ]
}
```
