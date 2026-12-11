# Security Policy

GateKeep sits directly on the security boundary between untrusted callers (browsers, external webhooks, autonomous AI agents) and high-privilege internal AI & workflow execution platforms (Dify, n8n, Open WebUI, Ollama, vLLM, and cloud LLM APIs). We treat every authentication, header-sanitization, DLP, and SSRF bypass report as a top-priority incident.

---

## 1. Supported Versions

| Version | Supported | Notes |
| :--- | :--- | :--- |
| `1.0.x` | Yes | Active security patches & pure-Go dependency updates |
| `< 1.0` | No | Pre-release snapshots |

---

## 2. Reporting a Vulnerability

**Please DO NOT report security vulnerabilities through public GitHub Issues or public Pull Requests.**

Instead, please report suspected vulnerabilities privately via one of the following channels:

1. **GitHub Private Vulnerability Reporting (Preferred)**: Open the **Security** tab of this repository and click **"Report a vulnerability"** to open a private security advisory draft directly with the maintainers.
2. **Encrypted / Direct Email**: Send a detailed report (reproduction steps, affected config, and proof-of-concept curl/payload) to `security@gatekeep-oss.dev`.

### Disclosure & Response SLA

- **Initial Acknowledgment**: Within **24 hours**
- **Triage & Severity Classification**: Within **72 hours**
- **Patch & Coordinated Release**: Within **7 days** for Critical/High findings (with CVE credit attributed per reporter preference)

---

## 3. Core Security Invariants

GateKeep enforces ten mandatory runtime invariants (documented in full in [`docs/security-model.md`](./docs/security-model.md)):

1. **Unconditional Trusted-Header Sanitization (`T-01`)**: Every inbound request has all `X-GateKeep-*` headers stripped at Stage 0—prior to authentication—so external callers can never spoof `X-GateKeep-User` or `X-GateKeep-Role` to upstream applications (e.g., Open WebUI `WEBUI_AUTH_TRUSTED_EMAIL_HEADER`).
2. **Static Allowlisted Upstreams & SSRF Prevention (`T-02`)**: Upstream destinations are resolved exclusively from validated `upstreams` config entries; link-local/cloud metadata ranges (`169.254.0.0/16`, `metadata.google.internal`), unspecified IPs (`0.0.0.0`), and non-`http(s)` schemes are rejected at config validation time.
3. **Hashed API Keys & Constant-Time Verification (`T-03`)**: Plaintext `gk_live_...` keys are never persisted to SQLite. Incoming keys are hashed with `SHA-256` and compared via `crypto/subtle.ConstantTimeCompare`.
4. **ReDoS-Immune Linear-Time DLP (`T-04`)**: Built-in and custom DLP regex rules compile strictly under Go's RE2 engine ($O(n)$ linear time, zero catastrophic backtracking) paired with `http.MaxBytesReader` payload caps.
5. **Zero Raw Secret Persistence (`T-05`)**: When DLP matches a secret or PII span (`redact`, `block`, or `audit_only`), SQLite `audit_logs` and WebSocket live events store only masked `[REDACTED:<RULE_ID>]` previews—raw secrets never touch disk.
6. **Dual-Layer Runaway Wallet Protection (`T-06`)**: Sliding-window SHA-256 prompt/tool-call loop circuit breakers (`internal/breaker`) combine with pre-flight daily/monthly token & USD/JPY hard limits (`internal/quota`).
7. **100% Parameterized SQLite Queries (`T-07`)**: All `internal/store` statements use `?` positional bindings.
8. **OIDC PKCE (`S256`) + Cryptographic State/Nonce (`T-08`)**: Interactive SSO flows enforce `S256` PKCE challenges and constant-time state/nonce validation bound to `HttpOnly; SameSite=Lax` cookies.
9. **XSS-Hardened Admin Console (`T-09`)**: Strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and escaped React text rendering (`dangerouslySetInnerHTML` is prohibited).
10. **Lock-Free Atomic Hot-Reload (`T-10`)**: Live policy updates swap immutable `*config.Config` pointers atomically (`atomic.Pointer`) and are continuously verified under `go test -race`.

---

## 4. Production Hardening Checklist

When deploying GateKeep in production:

- **Isolate Upstream Containers**: Keep Dify, n8n, Open WebUI, and Ollama on an internal Docker network without host-published ports (`8080`, `5678`, `11434`) so traffic cannot bypass GateKeep (`:8110`).
- **Rotate Secrets**: Inject a strong 32+ byte random secret via `GATEKEEP_JWT_SECRET` and enable `auth.admin_console_require_login: true`.
- **Restrict Admin Port (`:8111`)**: Bind `:8111` to `127.0.0.1:8111`, a VPN/Tailscale interface, or an authenticated corporate ingress rather than the public internet.
- **Run Non-Root**: Use the official hardened `Dockerfile` (`USER 65532:65532`, `no-new-privileges:true`, `cap_drop: [ALL]`).
