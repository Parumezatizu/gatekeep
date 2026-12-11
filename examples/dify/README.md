# GateKeep + Dify Enterprise Protection Template

Drop **GateKeep** directly in front of self-hosted **Dify** (`dify-api` + `dify-web`) to add enterprise guardrails without modifying a single line of Dify's Python or Next.js source code.

## What GateKeep Adds to Dify Community Edition

1. **OIDC SSO & Per-Tenant API Key Governance**: Gate `/console/api/*` and Studio UI behind Keycloak / Google Workspace / Okta / Authentik OIDC (PKCE `S256`) while issuing revocable `gk_live_...` keys (`X-GateKeep-Key`) in front of Dify `/v1/chat-messages` and `/v1/workflows/run`.
2. **Trusted Identity Header Injection**: Strips any spoofed `X-GateKeep-*` headers from external callers and injects verified `X-GateKeep-User`, `X-GateKeep-Role`, and `X-GateKeep-Tenant` headers upstream.
3. **Pre-Flight DLP Secret & PII Redaction**: Scans `/v1/chat-messages`, `/v1/workflows/run`, and `/console/api/*` payloads in linear time (RE2 + Luhn) and replaces leaked OpenAI/AWS/GitHub keys, credit cards, Japanese My Number, and phone numbers with `[REDACTED:<RULE_ID>]` before Dify forwards prompts to external LLM providers.
4. **Zero-Buffering SSE Streaming Accounting**: Preserves Dify's `response_mode: "streaming"` (`text/event-stream`) token-by-token responsiveness via Go `FlushInterval: -1` while extracting final `workflow_finished` / `message_end` token usage into SQLite WAL.
5. **Runaway Agent Workflow Loop Breaker**: Detects stuck Dify Agent / Workflow tool-call retry loops (`identical_threshold: 4` within `30s`) and halts execution with `429 Too Many Requests` (`circuit_breaker_open`) before burning API credits.

## Quickstart

```bash
cd examples/dify
docker compose up -d
```

- **Protected Dify Studio & App API Ingress**: `http://127.0.0.1:8110`
- **GateKeep Admin Console & Live DLP Audit UI**: `http://127.0.0.1:8111` (bootstrap login: `admin` / `change-me-dify-admin-2026`)

## Testing Protected Dify `/v1/chat-messages` (SSE + DLP Masking)

Pass your GateKeep key in `X-GateKeep-Key` alongside Dify's `app-...` token in `Authorization` (or use `Authorization: Bearer gk_live_...` when `inject_api_key` is set on the upstream):

```bash
curl -N http://127.0.0.1:8110/v1/chat-messages \
  -H "X-GateKeep-Key: gk_live_dify_app_11223344556677889900aabb" \
  -H "Authorization: Bearer app-YOUR_DIFY_APP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "inputs": {},
    "query": "Summarize deployment logs for AWS key AKIAIOSFODNN7EXAMPLE and card 4532-0151-1283-0366",
    "response_mode": "streaming",
    "user": "alice@example.com"
  }'
```

Open `http://127.0.0.1:8111` -> **Live Audit & DLP** to inspect the real-time redaction proof (`[REDACTED:AWS_ACCESS_KEY]`, `[REDACTED:CREDIT_CARD]`) and per-tenant USD/JPY budget consumption.
