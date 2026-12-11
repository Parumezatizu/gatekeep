# GateKeep + Open WebUI (Zero-Config Trusted Header SSO Template)

Drop **GateKeep** in front of `ghcr.io/open-webui/open-webui:main` to unlock **instant zero-config OIDC SSO**, anti-spoofing header sanitization, real-time DLP secret/PII masking, and per-department USD/JPY budgets.

## Killer Feature: Native `WEBUI_AUTH_TRUSTED_EMAIL_HEADER=X-GateKeep-User`

Open WebUI natively supports automatic account provisioning and passwordless login via a trusted reverse-proxy email header (`WEBUI_AUTH_TRUSTED_EMAIL_HEADER`), **provided** the proxy strictly strips untrusted client headers first.

GateKeep handles the entire trust chain automatically:
1. **Stage 0 Anti-Spoofing Sanitizer**: GateKeep strips every client-sent `X-GateKeep-*` header at ingress (`T-01` defense), making identity spoofing impossible as long as `open-webui:8080` stays on the internal Docker network (`openwebui_internal`).
2. **OIDC / Session / API Key Verification**: GateKeep authenticates the user via Google Workspace, Keycloak, Okta, Authentik (OIDC + PKCE `S256`), local JWT cookie, or `gk_live_...` API key.
3. **Cryptographically Verified Header Injection**: GateKeep injects `X-GateKeep-User: alice@example.com`, `X-GateKeep-Role: developer`, and `X-GateKeep-Tenant: corporate-chat` upstream—logging the user directly into Open WebUI with zero duplicate login screens!
4. **Socket.IO WebSocket + SSE Passthrough**: Transparently proxies Open WebUI's `/ws/socket.io` WebSocket connections alongside `/api/chat/completions` SSE token streams (`FlushInterval: -1`).

## Quickstart

```bash
cd examples/open-webui
docker compose up -d
```

- **Protected Open WebUI Ingress**: `http://127.0.0.1:8110`
- **GateKeep Admin Console**: `http://127.0.0.1:8111` (bootstrap login: `admin@example.com` / `change-me-webui-admin-2026`)

## Verify Anti-Spoofing & DLP Redaction

```bash
# Attempt to spoof admin@example.com while authenticating as alice@example.com:
# GateKeep strips the spoofed X-GateKeep-User header, sets X-GateKeep-User: alice@example.com,
# and masks the pasted OpenAI secret key before it leaves your network!
curl -i http://127.0.0.1:8110/api/chat/completions \
  -H "X-GateKeep-Key: gk_live_webui_alice_1234567890abcdef12345678" \
  -H "X-GateKeep-User: ciso-spoof@example.com" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "messages": [{"role": "user", "content": "Check my leaked key sk-proj-99887766554433221100aabbccddeeff"}]
  }'
```
