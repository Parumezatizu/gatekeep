<div align="center">

# GateKeep

**Single-Binary Go Security, DLP & Cost-Control Reverse Proxy for Self-Hosted AI & Workflow OSS**

[**English**](./README.md) · [**日本語版 README (Japanese)**](./README.ja.md) · [**Architecture**](./docs/architecture.md) · [**Security Model**](./docs/security-model.md) · [**Drop-In Examples**](./examples/)

[![Go Static Binary](https://img.shields.io/badge/Go-Pure_Static_Binary_(CGO__ENABLED%3D0)-00ADD8?style=flat-square&logo=go)](./Dockerfile)
[![License: MIT](https://img.shields.io/badge/License-MIT-10B981?style=flat-square)](./LICENSE)
[![Zero External Dependencies](https://img.shields.io/badge/Dependencies-Zero_(Embedded_SQLite_WAL)-6366F1?style=flat-square)](./docs/architecture.md)
[![Protocols](https://img.shields.io/badge/Protocols-HTTP_%7C_SSE_%7C_WebSocket-F59E0B?style=flat-square)](./docs/architecture.md)
[![Guardrails](https://img.shields.io/badge/Guardrails-OIDC_%7C_RBAC_%7C_DLP_%7C_Loop_Breaker-EF4444?style=flat-square)](./docs/security-model.md)

</div>

> *"Self-hosted AI tools (Dify, n8n, Open WebUI, Ollama) ship fast—until Security asks for SSO, Finance panics over a $4,000 overnight runaway agent loop, or someone pastes an AWS secret key into a prompt. **GateKeep fixes all five in one `docker compose up` with zero code changes.**"*

---

## Why GateKeep?

Self-hosted AI & workflow platforms make internal prototyping effortless, yet taking Community Editions to production immediately exposes **five enterprise blockers**:

1. **Missing or Paywalled SSO & Multi-Tenant RBAC**: Raw Ollama (`:11434`) has zero authentication at all; Community builds of Dify, n8n, and Open WebUI often lack centralized OIDC SSO, route/method/model RBAC, or unified key revocation across tools.
2. **Silent Prompt Secret & PII Exfiltration**: Developers and automated webhooks routinely paste `sk-proj-...` OpenAI keys, `AKIA...` AWS credentials, PEM private keys, Luhn-valid credit cards, or national IDs (such as Japanese My Number) straight into external LLM prompts.
3. **$4,000 Overnight Runaway Agent Loops**: A single misconfigured LangGraph, Dify, or n8n tool-calling loop firing 40 identical retries per minute can drain an entire monthly OpenAI/Anthropic credit balance before sunrise.
4. **No Real-Time Token & USD/JPY Budget Ceilings**: Generic reverse proxies (Nginx, Caddy, Kong) inspect HTTP paths—not streamed `text/event-stream` SSE token chunks or per-model input/output pricing.
5. **Heavy Gateway Fatigue**: Existing LLM gateways often require maintaining external PostgreSQL + Redis clusters just to proxy API traffic, and break full-stack WebSocket UIs like n8n (`/rest/push`) or Open WebUI (`/ws/socket.io`).

**GateKeep** compiles into **one `<25MB` container / single pure-Go static binary (`CGO_ENABLED=0`)** with an embedded SQLite WAL ledger and an embedded real-time React Admin Console (`go:embed`). Drop it in front of any AI app or API in 30 seconds.

---

## Real-Time Embedded Admin Console (`:8111`)

GateKeep embeds a full observability, policy hot-reload, DLP inspection, and interactive live-test console directly inside the binary—no separate dashboard container required.

### 1. Executive Traffic, Cost (USD / JPY) & Guardrail Overview
![GateKeep Overview Dashboard](docs/screenshots/01-overview.png)

### 2. Multi-Tenant Token & USD/JPY Budget Quotas + API Key Vault
![Tenants, Quotas & API Keys](docs/screenshots/02-tenants-quotas.png)

### 3. Zero-Downtime Hot-Reload Policies (DLP, Circuit Breaker, RBAC & YAML)
![Policies & Guardrails Configuration](docs/screenshots/03-policies-guardrails.png)

### 4. Live WebSocket Audit Trail & Pre-Flight DLP Redaction Proof
![Live Audit & DLP Inspector](docs/screenshots/04-live-audit-dlp.png)

### 5. 1-Click Interactive Security Playground (Live Proxy Verification)
![Interactive Security Playground](docs/screenshots/05-playground.png)

---

## Architecture & 9-Stage Defense Pipeline

Every request hitting `:8110` traverses a deterministic, sub-millisecond defense pipeline before touching any upstream container:

```mermaid
flowchart LR
    Client["Client / AI Agent / Browser"] --> S1["1. Ingress & X-GateKeep-* Sanitizer (T-01)"]
    S1 --> S2["2. Auth (SHA-256 API Key / JWT / OIDC PKCE)"]
    S2 --> S3["3. RBAC (Path + HTTP Method + LLM Model + RPM)"]
    S3 --> S4["4. Runaway Agent Loop Circuit Breaker (SHA-256)"]
    S4 --> S5["5. Linear-Time DLP Auto-Masking (RE2 + Luhn)"]
    S5 --> S6["6. Pre-Flight Daily/Monthly Token & USD/JPY Quota"]
    S6 --> S7["7. Trusted Header Injection & Proxy (HTTP / SSE / WS)"]
    S7 --> Upstream["Upstream OSS (Dify / n8n / Open WebUI / Ollama / OpenAI)"]
    Upstream --> S8["8. Zero-Buffer SSE Tee (FlushInterval: -1) & Token Meter"]
    S8 --> S9["9. SQLite WAL Ledger + <1ms Admin WebSocket Push"]
```

### Key Engineering Highlights

- **Anti-Spoofing Trusted Header SSO (`T-01`)**: Unconditionally strips all inbound `X-GateKeep-*` headers at Stage 0 before authentication, then injects verified `X-GateKeep-User`, `X-GateKeep-Role`, and `X-GateKeep-Tenant` headers—plugging directly into Open WebUI's `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User` for zero-config SSO.
- **Zero-Buffering SSE Streaming (`FlushInterval: -1`)**: Streams LLM tokens immediately to callers with zero artificial buffering while an inline non-destructive `io.TeeReader` parses `data: {...}` chunks on the fly to record exact prompt/completion token costs.
- **Native Bidirectional WebSockets**: Transparently upgrades `Connection: Upgrade` / `Upgrade: websocket` frames so n8n live workflow execution and Open WebUI Socket.IO work seamlessly through `:8110`.
- **ReDoS-Immune DLP (`RE2` + `Luhn`)**: Scans prompts in guaranteed $O(n)$ linear time using Go's RE2 engine, validates 13–19 digit credit card candidates with modulo-10 Luhn checksums to prevent false positives, and ensures **raw unredacted secrets never touch SQLite disk logs**.

---

## 30-Second Quickstart

### Option A: Docker Compose (Zero External Postgres / Zero Redis)

```bash
git clone https://github.com/Parumezatizu/gatekeep.git
cd gatekeep
docker compose up -d --build
```

### Option B: Pure-Go Single Static Binary (`CGO_ENABLED=0`)

Git tracks `web/dist` for Go embedding. After UI changes, rebuild with the latest Node.js 22 and commit all generated additions and deletions with the source. CI checks for drift.

```bash
# Build embedded React SPA + pure-Go static binaries
cd web && npm ci && npm test && npm run build && cd ..
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ./gatekeep ./cmd/gatekeep
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o ./mock-upstream ./cmd/mock-upstream

# Launch mock OpenAI/Dify/n8n upstream (:8112) & GateKeep (:8110 proxy, :8111 admin console)
./mock-upstream -listen 0.0.0.0:8112 &
./gatekeep -config ./gatekeep.yaml
```

Open **`http://127.0.0.1:8111`** in your browser to explore the live Admin Console & 1-Click Security Playground, or test the proxy directly on **`http://127.0.0.1:8110`**:

### 1. Test Zero-Buffer SSE Token Streaming (`200 OK`)

```bash
curl -N http://127.0.0.1:8110/v1/chat/completions \
  -H "Authorization: Bearer gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "stream": true,
    "messages": [{"role": "user", "content": "Stream a rapid health check via GateKeep."}]
  }'
```

### 2. Test Pre-Flight DLP Secret & Luhn Credit Card Auto-Masking (`[REDACTED:OPENAI_KEY]`)

```bash
curl -s http://127.0.0.1:8110/v1/chat/completions \
  -H "Authorization: Bearer gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o",
    "messages": [{
      "role": "user",
      "content": "Debug key sk-proj-LiveSecretKey99887766554433221100, AWS AKIAIOSFODNN7EXAMPLE, card 4532-0151-1283-0366"
    }]
  }'
# Upstream receives: "Debug key [REDACTED:OPENAI_KEY], AWS [REDACTED:AWS_ACCESS_KEY], card [REDACTED:CREDIT_CARD]"
```

### 3. Test Runaway AI Agent Loop Circuit Breaker (`429 circuit_breaker_open`)

```bash
# Firing 4+ identical agent tool-call prompts within 30s trips the loop circuit breaker:
for i in 1 2 3 4 5; do
  echo "--- Attempt $i ---"
  curl -s -o /dev/null -w "HTTP %{http_code}\n" http://127.0.0.1:8110/v1/chat/completions \
    -H "Authorization: Bearer gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"stuck_tool_call_retry_loop()"}]}'
done
# Attempts 1-3 -> HTTP 200 | Attempt 4+ -> HTTP 429 (circuit_breaker_open)
```

---

## Copy-Paste Drop-In Templates (`examples/`)

| Target Platform | Template Directory | Killer Capabilities Unlocked |
| :--- | :--- | :--- |
| **Open WebUI** | [`examples/open-webui/`](./examples/open-webui/) | Zero-config Trusted Header OIDC SSO (`WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User`), Socket.IO WebSocket passthrough, DLP secret masking, dept USD/JPY budgets |
| **Dify** | [`examples/dify/`](./examples/dify/) | Studio `/console/api/*` RBAC & SSO, `/v1/chat-messages` SSE token accounting, RAG prompt DLP scrubbing, runaway Dify Agent workflow loop breaker |
| **n8n** | [`examples/n8n/`](./examples/n8n/) | Bidirectional `/rest/push` WebSocket live execution canvas, scoped `/webhook/*`-only external API keys, recursive webhook self-trigger circuit breaker |
| **Ollama + OpenAI** | [`examples/ollama-openai/`](./examples/ollama-openai/) | Turns raw unauthenticated Ollama (`:11434`) into a multi-tenant key-protected endpoint in 10s, locks `/api/delete` to admins, vaults master OpenAI key via `inject_api_key` |

---

## Live Hardware Performance Benchmarks

Measured against live GateKeep (`CGO_ENABLED=0` static binary + embedded SQLite WAL):

<!-- BENCHMARK_TABLE_START -->
| Benchmark Scenario | Concurrency | Throughput (RPS) | P50 Latency (Added) | P95 Latency (Added) | P99 Latency (Added) | Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| Direct Upstream Baseline (`:8112`, No Proxy) | `c=1` / `c=16` | 8,078 / 37,604 RPS | 0.115 ms (—) | 0.137 ms (—) | 0.147 ms (—) | Raw Go OpenAI-compatible HTTP endpoint |
| GateKeep Full 9-Stage Pipeline (Serial Overhead) | `c=1` (`n=300`) | 1,404.5 RPS | **0.613 ms (`+0.498 ms`)** | **0.869 ms (`+0.732 ms`)** | **1.175 ms (`+1.028 ms`)** | Auth + RBAC + Breaker + 12-Rule RE2 DLP + Quota + SQLite WAL |
| GateKeep Full Pipeline + Multi-Secret & Luhn Redaction | `c=1` (`n=300`) | 1,267.4 RPS | **0.677 ms (`+0.562 ms`)** | **0.912 ms (`+0.775 ms`)** | **1.335 ms (`+1.188 ms`)** | Actively redacting OpenAI, AWS, Luhn Visa, Email & Phone |
| GateKeep Sustained Multi-Worker Load (Durable WAL) | `c=16` (`n=1000`) | **1,706.9 RPS** | 8.516 ms (`+8.217 ms`) | 17.567 ms (`+16.549 ms`) | 21.800 ms (`+20.144 ms`) | 100% `200 OK`, synchronous SQLite WAL ledger + audit commit |
| GateKeep Sustained Load + Active Multi-Secret Redaction | `c=16` (`n=1000`) | **1,514.4 RPS** | 9.717 ms (`+9.418 ms`) | 18.949 ms (`+17.931 ms`) | 24.497 ms (`+22.841 ms`) | 5 sensitive patterns redacted per request under 16 workers |
| SSE Streaming First-Chunk Overhead (`FlushInterval: -1`) | `c=1` (`n=100`) | Streaming | **0.682 ms (`+0.452 ms`)** | **0.959 ms (`+0.675 ms`)** | **1.675 ms (`+1.193 ms`)** | Zero-buffering `text/event-stream` TTFB vs 0.230 ms direct |
<!-- BENCHMARK_TABLE_END -->

---

## How GateKeep Compares

| Capability | Raw Self-Hosted OSS (Ollama / Dify / n8n) | Traditional API Gateways (Nginx / Kong) | Python LLM Proxies (e.g. LiteLLM Proxy) | **GateKeep** |
| :--- | :---: | :---: | :---: | :---: |
| **Deployment Footprint** | App-dependent | Binary + DB / Lua plugins | Python runtime + **Postgres + Redis** | **Single Go Binary (`<25MB`, `CGO_ENABLED=0`)** |
| **External DB / Cache Required** | Varies | Often Postgres / Redis | Postgres + Redis required for prod quotas | **Zero (Embedded SQLite WAL)** |
| **Full Web UI + WebSocket Passthrough** | Native | Manual WS tuning | API-only (breaks n8n / Open WebUI SPAs) | **Native HTTP + SSE (`FlushInterval: -1`) + WS** |
| **Zero-Config Trusted Header SSO** | Partial / Enterprise-only | Complex `auth_request` setup | API-centric | **Built-in OIDC PKCE + `X-GateKeep-User` Anti-Spoof** |
| **Built-In RE2 + Luhn + JP-PII DLP** | None | Paid plugins / external WAF | External Presidio container needed | **Built-in ($O(n)$ RE2, Luhn CC, My Number, Secrets)** |
| **Runaway Agent Prompt-Hash Breaker** | None | Generic IP rate-limit only | RPM/TPM rate-limit only | **SHA-256 Identical Loop Streak + Burst Breaker** |
| **Dual-Currency Budgets (USD & JPY)** | None | None | USD only | **Native USD & JPY Real-Time Quotas** |
| **Embedded Live WebSocket Console** | None | Separate service / paid tier | Separate UI build | **Embedded in Binary (`:8111`) + 1-Click Playground** |

---

## Open-Core Roadmap: OSS (MIT) vs Enterprise Edition

| Feature Area | GateKeep OSS (MIT — Free Forever) | GateKeep Enterprise (Planned) |
| :--- | :--- | :--- |
| **Core Reverse Proxy** | HTTP, SSE (`FlushInterval: -1`), Bidirectional WebSockets | Multi-Region Active-Active Proxy Mesh |
| **Identity & Access** | API Keys (`SHA-256`), Local JWT, Single OIDC Provider (PKCE), 3-Tier RBAC | Multi-IdP SAML 2.0 / SCIM 2.0 Auto-Provisioning, Custom CEL Policies |
| **DLP & Guardrails** | 11+ Built-In RE2/Luhn Rules (Secrets, Credit Card, JP My Number/Phone) + Custom Regex | Contextual ONNX NER Classification, PDF/Image OCR Attachment DLP |
| **Cost & Loop Control** | Sliding-Window Loop Breaker, Per-Tenant Daily/Monthly Token & USD/JPY Quotas | Hierarchical Org/Cost-Center Chargeback & Slack/PagerDuty Anomaly Webhooks |
| **Storage & Audit** | Embedded SQLite WAL, Live WebSocket Stream, CSV/JSON Export | ClickHouse / S3 Object-Lock Immutable WORM SIEM Streaming |

---

## Documentation & Governance

- [**Architecture & 9-Stage Pipeline Specification**](./docs/architecture.md)
- [**Security Model & T-01..T-10 Threat Mitigations**](./docs/security-model.md)
- [**Admin REST & WebSocket API Contract**](./docs/admin-api-contract.md)
- [**Contributing Guide**](./CONTRIBUTING.md) · [**Security Vulnerability Policy**](./SECURITY.md) · [**MIT License**](./LICENSE)
