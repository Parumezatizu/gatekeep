# GateKeep + Local Ollama + Cloud OpenAI Unified Gateway Template

Raw **Ollama** (`:11434`) ships with **zero authentication, zero RBAC, zero audit logs, and zero protection against `/api/delete`**. Anyone on the LAN who finds `:11434` can delete 70B model weights or saturate your GPUs.

Placing **GateKeep** in front of Ollama + Cloud OpenAI transforms your local GPU box into a **multi-tenant, API-key-protected, DLP-filtered, audited enterprise AI gateway in 10 seconds**.

## What You Get Out-of-the-Box

1. **Instant Multi-Tenant API Keys for Ollama**: Keep `ollama:11434` isolated on `ollama_internal` and issue revocable `gk_live_...` keys (`Authorization: Bearer gk_live_...`) compatible with every OpenAI SDK (`base_url="http://gatekeep:8110/v1"`), Cursor, Continue.dev, Cline, and LangChain.
2. **Destructive Endpoint RBAC**: `developer` and `viewer` keys can run `/v1/chat/completions` and `/api/chat`, while `/api/delete`, `/api/pull`, and `/api/push` are strictly locked down (`403 Forbidden`) to `admin` keys.
3. **Master OpenAI Key Vaulting (`inject_api_key`)**: Route `/openai/v1/*` to `https://api.openai.com/v1` with `inject_api_key` inside GateKeep. Developers use their own revocable `gk_live_...` keys without ever seeing the organization's master `sk-proj-...` key—while contractors (`viewer` role) are restricted strictly to `$0.00` local Ollama models!
4. **DLP + Loop Circuit Breaker + SQLite WAL Audit**: Scrubs leaked secrets & PII before prompts hit Cloud OpenAI (or local logs) and halts runaway coding-agent loops with `429 Too Many Requests`.

## Quickstart

```bash
cd examples/ollama-openai
docker compose up -d

# Pull a small local model using the GPU Admin key:
curl http://127.0.0.1:8110/api/pull \
  -H "Authorization: Bearer gk_live_ollama_adm_111122223333444455556666" \
  -d '{"name": "llama3.2:1b"}'
```

## Query via Standard OpenAI SDK / `curl`

```bash
# 1. Stream chat completions from local Ollama (Developer Key -> 200 OK SSE)
curl -N http://127.0.0.1:8110/v1/chat/completions \
  -H "Authorization: Bearer gk_live_ollama_dev_7777888899990000aaaabbbb" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "llama3.2:1b",
    "stream": true,
    "messages": [{"role": "user", "content": "Explain Go io.TeeReader in 2 sentences."}]
  }'

# 2. Developer attempts to delete model weights -> Blocked 403 Forbidden!
curl -i -X DELETE http://127.0.0.1:8110/api/delete \
  -H "Authorization: Bearer gk_live_ollama_dev_7777888899990000aaaabbbb" \
  -d '{"name": "llama3.2:1b"}'
```
