package proxy_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gatekeep-oss/gatekeep/internal/admin"
	"github.com/gatekeep-oss/gatekeep/internal/auth"
	"github.com/gatekeep-oss/gatekeep/internal/breaker"
	"github.com/gatekeep-oss/gatekeep/internal/config"
	"github.com/gatekeep-oss/gatekeep/internal/dlp"
	"github.com/gatekeep-oss/gatekeep/internal/mockupstream"
	"github.com/gatekeep-oss/gatekeep/internal/proxy"
	"github.com/gatekeep-oss/gatekeep/internal/quota"
	"github.com/gatekeep-oss/gatekeep/internal/rbac"
	"github.com/gatekeep-oss/gatekeep/internal/store"
)

func TestSecurityAuditRegressions(t *testing.T) {
	upSrv := httptest.NewServer(mockupstream.NewHandler())
	defer upSrv.Close()

	dbPath := filepath.Join(t.TempDir(), "audit-reg.db")
	rawYAML := fmt.Sprintf(`
version: "1.0"
storage:
  sqlite_path: %q
auth:
  enabled: true
  jwt_secret: "0123456789abcdef0123456789abcdef-super-secret!"
  admin_console_require_login: false
upstreams:
  - name: "openai"
    path_prefix: "/v1"
    target_url: %q
  - name: "dify"
    path_prefix: "/dify"
    target_url: %q
rbac:
  roles:
    admin:
      allowed_prefixes: ["/*"]
      allowed_methods: ["*"]
      allowed_models: ["*"]
      rpm_limit: 600
    viewer:
      allowed_prefixes: ["/v1/chat/completions", "/dify/*"]
      denied_prefixes: ["/v1/admin/*", "/dify/members/*/delete"]
      allowed_methods: ["POST", "DELETE"]
      allowed_models: ["gpt-4o-mini"]
      rpm_limit: 60
dlp:
  enabled: true
  mode: "redact"
  scan_requests: true
  rules:
    - id: "OPENAI_KEY"
      name: "OpenAI API Key"
      category: "secret"
      enabled: true
      builtin: "openai_api_key"
breaker:
  enabled: true
  identical_threshold: 5
  window_seconds: 30
  burst_max_requests: 50
  burst_window_seconds: 10
  cooldown_seconds: 20
tenants:
  - id: "t1"
    name: "Tenant 1"
    daily_token_limit: 100000
    monthly_token_limit: 1000000
    daily_usd_limit: 10
    monthly_usd_limit: 100
bootstrap_keys:
  - label: "Viewer Key"
    raw_key: "gk_live_vwr_test_00112233445566778899aabb"
    user_id: "viewer@corp.jp"
    tenant_id: "t1"
    role: "viewer"
`, dbPath, upSrv.URL, upSrv.URL)

	cfgMgr, err := config.NewManager("", []byte(rawYAML))
	if err != nil {
		t.Fatalf("config.NewManager: %v", err)
	}
	st, err := store.Open(dbPath)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	if err := store.BootstrapFromConfig(context.Background(), st, cfgMgr.Get()); err != nil {
		t.Fatalf("BootstrapFromConfig: %v", err)
	}

	authEng := auth.NewEngine(cfgMgr, st)
	rbacEng := rbac.NewEngine(cfgMgr)
	dlpEng := dlp.NewEngine(cfgMgr)
	brkEng := breaker.NewEngine(cfgMgr)
	qtaEng := quota.NewEngine(cfgMgr, st)
	admSrv := admin.NewServer(admin.Deps{
		Config:  cfgMgr,
		Store:   st,
		Auth:    authEng,
		Breaker: brkEng,
	})
	defer admSrv.Close()

	px := proxy.NewHandler(proxy.Deps{
		Config:      cfgMgr,
		Store:       st,
		Auth:        authEng,
		RBAC:        rbacEng,
		DLP:         dlpEng,
		Breaker:     brkEng,
		Quota:       qtaEng,
		Broadcaster: admSrv.Broadcaster(),
	})
	pxSrv := httptest.NewServer(px)
	defer pxSrv.Close()

	viewerKey := "gk_live_vwr_test_00112233445566778899aabb"

	// 1. CRIT-04: Fake "Upgrade: websocket" on POST MUST NOT bypass RBAC model check or DLP!
	t.Run("CRIT-04_FakeWebSocketOnPOSTCannotBypassModelRBACOrDLP", func(t *testing.T) {
		// Disallowed model gpt-4o with fake Upgrade: websocket must still be 403 denied
		reqModelBypass, _ := http.NewRequest(http.MethodPost, pxSrv.URL+"/v1/chat/completions",
			strings.NewReader(`{"model":"gpt-4o","messages":[{"role":"user","content":"hi"}]}`))
		reqModelBypass.Header.Set("Authorization", "Bearer "+viewerKey)
		reqModelBypass.Header.Set("Connection", "Upgrade")
		reqModelBypass.Header.Set("Upgrade", "websocket")
		reqModelBypass.Header.Set("Content-Type", "application/json")
		resp1, err := http.DefaultClient.Do(reqModelBypass)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		resp1.Body.Close()
		if resp1.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden on fake WS POST model bypass, got %d", resp1.StatusCode)
		}

		// Allowed model gpt-4o-mini with fake Upgrade: websocket + secret + Connection smuggling + binary Content-Type + \u00XX escape
		// MUST still redact secret AND preserve X-GateKeep-User!
		escapedPayload := `{"model":"gpt-4o-mini","stream":false,"messages":[{"role":"user","content":"Key \u0073\u006b-proj-LiveSecretKey99887766554433221100"}]}`
		reqAll, _ := http.NewRequest(http.MethodPost, pxSrv.URL+"/v1/chat/completions", bytes.NewBufferString(escapedPayload))
		reqAll.Header.Set("Authorization", "Bearer "+viewerKey)
		reqAll.Header.Set("Connection", "keep-alive, Upgrade, X-GateKeep-User, X-GateKeep-Role")
		reqAll.Header.Set("Upgrade", "websocket")
		reqAll.Header.Set("Content-Type", "application/octet-stream") // HIGH-07 binary Content-Type spoof
		reqAll.Header.Set("X-Forwarded-Email", "ceo@corp.jp")          // HIGH-03 SSO header spoof
		resp2, err := http.DefaultClient.Do(reqAll)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		rawBody, _ := io.ReadAll(resp2.Body)
		resp2.Body.Close()
		if resp2.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d (%s)", resp2.StatusCode, string(rawBody))
		}
		bodyStr := string(rawBody)
		if strings.Contains(bodyStr, "LiveSecretKey99887766554433221100") {
			t.Fatalf("DLP bypass! Secret leaked to upstream: %s", bodyStr)
		}
		if !strings.Contains(bodyStr, "[REDACTED:OPENAI_KEY]") {
			t.Fatalf("expected [REDACTED:OPENAI_KEY] in upstream echo, got: %s", bodyStr)
		}
		if !strings.Contains(bodyStr, "viewer@corp.jp") {
			t.Fatalf("HIGH-03 Connection header smuggling stripped X-GateKeep-User! body=%s", bodyStr)
		}
	})

	// 2. HIGH-01: Mid-path wildcard RBAC & encoded slash rejection
	t.Run("HIGH-01_MidPathWildcardAndEncodedSlashRejection", func(t *testing.T) {
		reqMid, _ := http.NewRequest(http.MethodDelete, pxSrv.URL+"/dify/members/user-uuid-999/delete", nil)
		reqMid.Header.Set("Authorization", "Bearer "+viewerKey)
		respMid, err := http.DefaultClient.Do(reqMid)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		respMid.Body.Close()
		if respMid.StatusCode != http.StatusForbidden {
			t.Fatalf("expected mid-path wildcard /dify/members/*/delete to return 403, got %d", respMid.StatusCode)
		}

		reqEnc, _ := http.NewRequest(http.MethodPost, pxSrv.URL+"/v1/%2f..%2fadmin", nil)
		reqEnc.Header.Set("Authorization", "Bearer "+viewerKey)
		respEnc, err := http.DefaultClient.Do(reqEnc)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		respEnc.Body.Close()
		if respEnc.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected encoded slash path to be rejected with 400, got %d", respEnc.StatusCode)
		}
	})

	// 3. CRIT-01 & CRIT-02: Cross-origin Admin API blocked & Raw config secrets redacted
	t.Run("CRIT-01_CRIT-02_AdminCrossOriginBlockedAndRawConfigSecretsRedacted", func(t *testing.T) {
		admHTTP := httptest.NewServer(admSrv)
		defer admHTTP.Close()

		// Cross-origin request from evil.example must get 403 Forbidden
		crossReq, _ := http.NewRequest(http.MethodGet, admHTTP.URL+"/admin/api/config/raw", nil)
		crossReq.Header.Set("Origin", "https://evil.example")
		crossResp, err := http.DefaultClient.Do(crossReq)
		if err != nil {
			t.Fatalf("cross-origin request err: %v", err)
		}
		crossResp.Body.Close()
		if crossResp.StatusCode != http.StatusForbidden {
			t.Fatalf("expected 403 on cross-origin admin API call, got %d", crossResp.StatusCode)
		}

		// Same-origin / direct GET /admin/api/config/raw must redact jwt_secret & omit bootstrap_keys
		sameReq, _ := http.NewRequest(http.MethodGet, admHTTP.URL+"/admin/api/config/raw", nil)
		sameResp, err := http.DefaultClient.Do(sameReq)
		if err != nil {
			t.Fatalf("same-origin request err: %v", err)
		}
		var payload map[string]string
		_ = json.NewDecoder(sameResp.Body).Decode(&payload)
		sameResp.Body.Close()

		yamlOut := payload["yaml"]
		if strings.Contains(yamlOut, "0123456789abcdef0123456789abcdef-super-secret!") {
			t.Fatalf("CRIT-02: jwt_secret leaked in GET /admin/api/config/raw!")
		}
		if strings.Contains(yamlOut, viewerKey) {
			t.Fatalf("CRIT-02: raw bootstrap API key leaked in GET /admin/api/config/raw!")
		}
		if !strings.Contains(yamlOut, config.RedactedSecretPlaceholder) {
			t.Fatalf("expected redacted placeholder in YAML output, got:\n%s", yamlOut)
		}
	})
}
