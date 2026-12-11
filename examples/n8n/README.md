# GateKeep + n8n Workflow & AI Agent Protection Template

Place **GateKeep** directly in front of self-hosted **n8n** (`n8n:5678`) to add bidirectional WebSocket-safe SSO, scoped webhook RBAC, DLP secret/PII masking, and infinite webhook/agent loop circuit breakers.

## Why n8n Teams Run GateKeep in Front of `:5678`

1. **Full Bidirectional WebSocket Passthrough**: n8n's visual workflow canvas relies on live WebSocket push (`/rest/push`) to stream real-time node execution status. GateKeep natively inspects and upgrades `Connection: Upgrade` / `Upgrade: websocket` frames without dropping live execution sessions.
2. **Webhook RBAC Isolation**: Issue scoped `viewer`-role API keys (`gk_live_n8n_whk_...`) to external webhook producers so they can **only** call `/webhook/*` while remaining strictly blocked (`403 Forbidden`) from `/api/v1/workflows*` and `/rest/*`.
3. **Recursive Webhook & AI Agent Loop Breaker**: If an n8n `HTTP Request` or `AI Agent` node accidentally triggers its own `/webhook/*` endpoint or enters an infinite retry loop, GateKeep's SHA-256 payload fingerprint + burst breaker trips `429 Too Many Requests` (`circuit_breaker_open`) in milliseconds.
4. **Inbound Webhook DLP Redaction**: Automatically masks leaked API tokens (`ghp_...`, `sk-...`, `AKIA...`), credit cards (Luhn verified), Japanese My Number, and phone numbers before n8n stores execution history on disk or forwards payloads to OpenAI/Anthropic nodes.

## Quickstart

```bash
cd examples/n8n
docker compose up -d
```

- **Protected n8n Editor & Webhook Ingress**: `http://127.0.0.1:8110`
- **GateKeep Admin Console**: `http://127.0.0.1:8111` (bootstrap login: `admin` / `change-me-n8n-admin-2026`)

## Verify Scoped Webhook RBAC & DLP Masking

```bash
# 1. Trigger a protected n8n webhook with a leaked GitHub token (Allowed + Redacted)
curl -i http://127.0.0.1:8110/webhook/customer-ticket \
  -H "X-GateKeep-Key: gk_live_n8n_whk_aabbccddeeff00112233445566" \
  -H "Content-Type: application/json" \
  -d '{"ticket":"Deploy failed with token ghp_1234567890abcdefghijklmnopqrstuv and card 4532-0151-1283-0366"}'

# 2. Attempt to read n8n workflows using the same webhook key (Blocked 403 Forbidden!)
curl -i http://127.0.0.1:8110/api/v1/workflows \
  -H "X-GateKeep-Key: gk_live_n8n_whk_aabbccddeeff00112233445566"
```
