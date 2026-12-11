package admin

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/mockupstream"
	"github.com/Parumezatizu/gatekeep/internal/proxy"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

// --- Independent In-Memory Test Doubles for internal/admin ---

type memAdminStore struct {
	mu      sync.Mutex
	tenants map[string]types.TenantRecord
	keys    []types.APIKeyRecord
	audits  []types.AuditEvent
}

func newMemAdminStore() *memAdminStore {
	return &memAdminStore{
		tenants: map[string]types.TenantRecord{
			"engineering": {
				ID:                "engineering",
				Name:              "AI Product Engineering",
				DailyTokenLimit:   2000000,
				MonthlyTokenLimit: 50000000,
				DailyUSDLimit:     25.0,
				MonthlyUSDLimit:   500.0,
			},
			"sandbox-tight": {
				ID:                "sandbox-tight",
				Name:              "Low-Budget Sandbox",
				DailyTokenLimit:   120,
				MonthlyTokenLimit: 500,
				DailyUSDLimit:     0.0008,
				MonthlyUSDLimit:   0.01,
			},
			"audit-viewers": {
				ID:                "audit-viewers",
				Name:              "Compliance Viewers",
				DailyTokenLimit:   100000,
				MonthlyTokenLimit: 1000000,
				DailyUSDLimit:     1.0,
				MonthlyUSDLimit:   10.0,
			},
		},
	}
}

func (s *memAdminStore) Close() error { return nil }

func (s *memAdminStore) UpsertTenant(_ context.Context, t types.TenantRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ex, ok := s.tenants[t.ID]
	if ok {
		ex.Name = t.Name
		ex.DailyTokenLimit = t.DailyTokenLimit
		ex.MonthlyTokenLimit = t.MonthlyTokenLimit
		ex.DailyUSDLimit = t.DailyUSDLimit
		ex.MonthlyUSDLimit = t.MonthlyUSDLimit
		s.tenants[t.ID] = ex
	} else {
		s.tenants[t.ID] = t
	}
	return nil
}

func (s *memAdminStore) ListTenants(_ context.Context, rate float64) ([]types.TenantRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]types.TenantRecord, 0, len(s.tenants))
	for _, t := range s.tenants {
		t.DailyJPYLimit = t.DailyUSDLimit * rate
		t.MonthlyJPYLimit = t.MonthlyUSDLimit * rate
		t.DailyJPYUsed = t.DailyUSDUsed * rate
		t.MonthlyJPYUsed = t.MonthlyUSDUsed * rate
		out = append(out, t)
	}
	return out, nil
}

func (s *memAdminStore) GetTenant(_ context.Context, id string, rate float64) (*types.TenantRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tenants[id]
	if !ok {
		return nil, nil
	}
	t.DailyJPYLimit = t.DailyUSDLimit * rate
	t.MonthlyJPYLimit = t.MonthlyUSDLimit * rate
	t.DailyJPYUsed = t.DailyUSDUsed * rate
	t.MonthlyJPYUsed = t.MonthlyUSDUsed * rate
	return &t, nil
}

func (s *memAdminStore) UpdateTenantQuota(_ context.Context, id string, dt, mt int64, du, mu float64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tenants[id]
	if !ok {
		return errors.New("not found")
	}
	t.DailyTokenLimit = dt
	t.MonthlyTokenLimit = mt
	t.DailyUSDLimit = du
	t.MonthlyUSDLimit = mu
	s.tenants[id] = t
	return nil
}

func (s *memAdminStore) RecordUsage(_ context.Context, tenantID, _, _ string, pt, ct int64, usd float64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tenants[tenantID]
	t.DailyTokensUsed += pt + ct
	t.MonthlyTokensUsed += pt + ct
	t.DailyUSDUsed += usd
	t.MonthlyUSDUsed += usd
	s.tenants[tenantID] = t
	return nil
}

func (s *memAdminStore) ResetTenantUsage(_ context.Context, tenantID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if t, ok := s.tenants[tenantID]; ok {
		t.DailyTokensUsed = 0
		t.MonthlyTokensUsed = 0
		t.DailyUSDUsed = 0
		t.MonthlyUSDUsed = 0
		s.tenants[tenantID] = t
	}
	return nil
}

func (s *memAdminStore) UpsertBootstrapKey(_ context.Context, rec types.APIKeyRecord) error {
	return s.CreateAPIKey(context.Background(), rec)
}

func (s *memAdminStore) CreateAPIKey(_ context.Context, rec types.APIKeyRecord) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.keys = append(s.keys, rec)
	return nil
}

func (s *memAdminStore) ListAPIKeys(_ context.Context) ([]types.APIKeyRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := append([]types.APIKeyRecord(nil), s.keys...)
	return cp, nil
}

func (s *memAdminStore) LookupAPIKeyByHash(_ context.Context, hash string) (*types.APIKeyRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, k := range s.keys {
		if k.KeyHash == hash {
			cp := k
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *memAdminStore) TouchAPIKey(context.Context, string) error { return nil }

func (s *memAdminStore) RevokeAPIKey(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.keys {
		if s.keys[i].ID == id {
			s.keys[i].Revoked = true
			return nil
		}
	}
	return nil
}

func (s *memAdminStore) UpsertLocalUser(context.Context, types.LocalUserRecord) error { return nil }
func (s *memAdminStore) GetLocalUser(context.Context, string) (*types.LocalUserRecord, error) {
	return nil, nil
}

func (s *memAdminStore) InsertAuditEvent(_ context.Context, ev types.AuditEvent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.audits = append(s.audits, ev)
	return nil
}

func (s *memAdminStore) ListAuditEvents(_ context.Context, f types.AuditFilter) ([]types.AuditEvent, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var filtered []types.AuditEvent
	for i := len(s.audits) - 1; i >= 0; i-- {
		ev := s.audits[i]
		if f.Action != "" && string(ev.Action) != f.Action {
			continue
		}
		if f.TenantID != "" && ev.TenantID != f.TenantID {
			continue
		}
		if f.Search != "" && !strings.Contains(strings.ToLower(ev.Path+ev.RedactedPreview+ev.UserID), strings.ToLower(f.Search)) {
			continue
		}
		filtered = append(filtered, ev)
	}
	total := int64(len(filtered))
	if f.Offset >= len(filtered) {
		return []types.AuditEvent{}, total, nil
	}
	end := len(filtered)
	if f.Limit > 0 && f.Offset+f.Limit < end {
		end = f.Offset + f.Limit
	}
	return filtered[f.Offset:end], total, nil
}

func (s *memAdminStore) GetDashboardStats(_ context.Context, rate float64) (*types.DashboardStats, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := &types.DashboardStats{
		TotalRequests:  int64(len(s.audits)),
		USDToJPY:       rate,
		Timeseries:     []types.TimeseriesPoint{},
		ModelBreakdown: []types.ModelUsageStat{},
	}
	for _, ev := range s.audits {
		if ev.Action == types.ActionAllowed || ev.Action == types.ActionDLPRedacted {
			st.AllowedRequests++
		} else {
			st.BlockedRequests++
		}
		if ev.Action == types.ActionDLPRedacted {
			st.DLPRedactedCount++
		}
		st.TotalTokens += ev.TotalTokens
		st.TotalCostUSD += ev.CostUSD
		st.TotalCostJPY += ev.CostJPY
	}
	return st, nil
}

type memAdminAuth struct {
	mu    sync.Mutex
	store *memAdminStore
	keys  map[string]types.Principal
	seq   int
}

func (a *memAdminAuth) AuthenticateRequest(r *http.Request) (*types.Principal, error) {
	tok := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if tok == "" {
		tok = strings.TrimSpace(r.Header.Get("X-GateKeep-Key"))
	}
	if tok == "" {
		if c, err := r.Cookie(adminSessionCookieName); err == nil {
			tok = c.Value
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if p, ok := a.keys[tok]; ok {
		cp := p
		return &cp, nil
	}
	return nil, errors.New("unauthenticated")
}

func (a *memAdminAuth) LoginLocal(_ context.Context, user, pass string) (string, *types.Principal, error) {
	if user == "admin" && pass == "gatekeep-admin-2026" {
		p := types.Principal{UserID: "admin", TenantID: "engineering", Role: "admin", AuthMethod: "jwt"}
		a.mu.Lock()
		a.keys["jwt-admin-token"] = p
		a.mu.Unlock()
		return "jwt-admin-token", &p, nil
	}
	return "", nil, errors.New("bad credentials")
}

func (a *memAdminAuth) IssueAPIKey(ctx context.Context, label, userID, tenantID, role string) (string, *types.APIKeyRecord, error) {
	a.mu.Lock()
	a.seq++
	id := fmt.Sprintf("key-%d", a.seq)
	raw := fmt.Sprintf("gk_live_issued_%016d", a.seq)
	a.keys[raw] = types.Principal{UserID: userID, TenantID: tenantID, Role: role, AuthMethod: "api_key", KeyID: id}
	a.mu.Unlock()

	rec := types.APIKeyRecord{
		ID:        id,
		Label:     label,
		KeyPrefix: raw[:12],
		KeyHash:   "sha256-hidden",
		UserID:    userID,
		TenantID:  tenantID,
		Role:      role,
		CreatedAt: time.Now().UTC(),
	}
	_ = a.store.CreateAPIKey(ctx, rec)
	return raw, &rec, nil
}
func (a *memAdminAuth) StartOIDCLogin(http.ResponseWriter, *http.Request)     {}
func (a *memAdminAuth) HandleOIDCCallback(http.ResponseWriter, *http.Request) {}

type memAdminRBAC struct{}

func (memAdminRBAC) Authorize(p *types.Principal, method, reqPath, _ string) types.RBACDecision {
	if p.Role == "viewer" && (method == http.MethodDelete || strings.HasPrefix(reqPath, "/v1/admin")) {
		return types.RBACDecision{Allowed: false, Reason: "prefix_denied", StatusCode: http.StatusForbidden}
	}
	return types.RBACDecision{Allowed: true, StatusCode: http.StatusOK}
}

type memAdminDLP struct {
	cfg *config.Manager
}

func (d memAdminDLP) ScanAndProcess(body []byte, _ string) types.DLPScanResult {
	mode := d.cfg.Get().DLP.Mode
	s := string(body)
	if !strings.Contains(s, "sk-proj-") && !strings.Contains(s, "AKIA") {
		return types.DLPScanResult{Mode: mode}
	}
	redacted := strings.ReplaceAll(s, "sk-proj-LiveSecretKey99887766554433221100", "[REDACTED:OPENAI_KEY]")
	redacted = strings.ReplaceAll(redacted, "AKIAIOSFODNN7EXAMPLE", "[REDACTED:AWS_ACCESS_KEY]")
	f := []types.DLPFinding{{RuleID: "OPENAI_KEY", RuleName: "OpenAI API Key", Category: "secret", Count: 1, Replacement: "[REDACTED:OPENAI_KEY]"}}
	if mode == "block" {
		return types.DLPScanResult{Blocked: true, Mode: "block", Findings: f, RedactedPreview: redacted}
	}
	return types.DLPScanResult{Modified: true, Mode: "redact", SanitizedBody: []byte(redacted), Findings: f, RedactedPreview: redacted}
}

type memAdminBreaker struct {
	mu     sync.Mutex
	cfg    *config.Manager
	streaks map[string]int
	open   map[string]bool
}

func (b *memAdminBreaker) Allow(tenantID, userID, reqPath string, canonical []byte) types.BreakerDecision {
	b.mu.Lock()
	defer b.mu.Unlock()
	th := b.cfg.Get().Breaker.IdenticalThreshold
	if th <= 0 {
		th = 4
	}
	if b.open[tenantID] {
		return types.BreakerDecision{Allowed: false, Reason: "circuit_open", StreakCount: th, Threshold: th, RetryAfterSec: 20}
	}
	k := fmt.Sprintf("%s|%s|%s|%s", tenantID, userID, reqPath, string(canonical))
	b.streaks[k]++
	if b.streaks[k] >= th {
		b.open[tenantID] = true
		return types.BreakerDecision{Allowed: false, Reason: "identical_loop", StreakCount: b.streaks[k], Threshold: th, RetryAfterSec: 20}
	}
	return types.BreakerDecision{Allowed: true, StreakCount: b.streaks[k], Threshold: th}
}

func (b *memAdminBreaker) ResetTenant(tenantID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.open, tenantID)
	b.streaks = make(map[string]int)
}

func (b *memAdminBreaker) IsTenantOpen(tenantID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.open[tenantID]
}

type memAdminQuota struct {
	cfg   *config.Manager
	store *memAdminStore
}

func (q memAdminQuota) CheckPreFlight(ctx context.Context, tenantID, _ string, estPrompt int64) (types.QuotaDecision, error) {
	rate := q.cfg.Get().Currency.USDToJPY
	t, _ := q.store.GetTenant(ctx, tenantID, rate)
	if t == nil {
		return types.QuotaDecision{Allowed: true}, nil
	}
	if t.DailyTokensUsed+estPrompt > t.DailyTokenLimit || t.DailyUSDUsed >= t.DailyUSDLimit {
		return types.QuotaDecision{
			Allowed:       false,
			Reason:        "daily_tokens",
			Period:        "daily",
			CurrentTokens: t.DailyTokensUsed,
			LimitTokens:   t.DailyTokenLimit,
			CurrentUSD:    t.DailyUSDUsed,
			LimitUSD:      t.DailyUSDLimit,
			CurrentJPY:    t.DailyJPYUsed,
			LimitJPY:      t.DailyJPYLimit,
			ResetAt:       time.Now().UTC().Add(6 * time.Hour),
		}, nil
	}
	return types.QuotaDecision{Allowed: true}, nil
}

func (q memAdminQuota) CalculateCost(_ string, pt, ct int64) (float64, float64) {
	usd := (float64(pt)*2.5 + float64(ct)*10.0) / 1_000_000.0
	return usd, usd * q.cfg.Get().Currency.USDToJPY
}

func (q memAdminQuota) CommitUsage(ctx context.Context, tenantID, userID string, u types.TokenUsage) error {
	return q.store.RecordUsage(ctx, tenantID, userID, u.Model, u.PromptTokens, u.CompletionTokens, u.CostUSD)
}

func TestAdminServerRESTWebSocketHotReloadAndPlayground(t *testing.T) {
	upSrv := httptest.NewServer(mockupstream.NewHandler())
	defer upSrv.Close()

	cfgPath := filepath.Join(t.TempDir(), "gatekeep-test.yaml")
	rawYAML := fmt.Sprintf(`
version: "1.0"
currency:
  usd_to_jpy: 152.0
auth:
  enabled: true
  jwt_secret: "admin-test-secret-32-bytes-minimum!!"
  admin_console_require_login: false
upstreams:
  - name: "openai-compatible"
    path_prefix: "/v1"
    target_url: %q
    inject_api_key: "sk-upstream-hidden-master-key"
rbac:
  roles:
    admin:
      allowed_prefixes: ["/*"]
      allowed_methods: ["GET", "POST", "DELETE"]
      allowed_models: ["*"]
      rpm_limit: 500
    developer:
      allowed_prefixes: ["/v1/*"]
      allowed_methods: ["GET", "POST"]
      allowed_models: ["*"]
      rpm_limit: 200
    viewer:
      allowed_prefixes: ["/v1/models"]
      allowed_methods: ["GET"]
      allowed_models: ["gpt-4o-mini"]
      rpm_limit: 60
dlp:
  enabled: true
  mode: "redact"
  scan_requests: true
  rules:
    - id: "OPENAI_KEY"
      name: "OpenAI Key"
      category: "secret"
      enabled: true
      builtin: "openai_api_key"
breaker:
  enabled: true
  identical_threshold: 3
  cooldown_seconds: 20
bootstrap_keys:
  - label: "Dev Key"
    raw_key: "gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98"
    user_id: "alice@example.com"
    tenant_id: "engineering"
    role: "developer"
  - label: "Viewer Key"
    raw_key: "gk_live_vwr_demo_ccddeeff0011223344556677"
    user_id: "viewer@example.com"
    tenant_id: "audit-viewers"
    role: "viewer"
  - label: "Tight Key"
    raw_key: "gk_live_low_demo_887766554433221100ffeedd"
    user_id: "bot@example.com"
    tenant_id: "sandbox-tight"
    role: "developer"
`, upSrv.URL)

	cfgMgr, err := config.NewManager(cfgPath, []byte(rawYAML))
	if err != nil {
		t.Fatalf("NewManager failed: %v", err)
	}
	// Persist initial file so hot-reload atomic persist works
	if _, err := cfgMgr.UpdateFromYAML([]byte(rawYAML), true); err != nil {
		t.Fatalf("initial persist failed: %v", err)
	}

	st := newMemAdminStore()
	authEng := &memAdminAuth{
		store: st,
		keys: map[string]types.Principal{
			"gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98": {UserID: "alice@example.com", TenantID: "engineering", Role: "developer", AuthMethod: "api_key"},
			"gk_live_vwr_demo_ccddeeff0011223344556677": {UserID: "viewer@example.com", TenantID: "audit-viewers", Role: "viewer", AuthMethod: "api_key"},
			"gk_live_low_demo_887766554433221100ffeedd": {UserID: "bot@example.com", TenantID: "sandbox-tight", Role: "developer", AuthMethod: "api_key"},
		},
	}
	brk := &memAdminBreaker{cfg: cfgMgr, streaks: map[string]int{}, open: map[string]bool{}}
	hub := NewWebSocketHub()

	proxySrv := httptest.NewServer(proxy.NewHandler(proxy.Deps{
		Config:      cfgMgr,
		Store:       st,
		Auth:        authEng,
		RBAC:        memAdminRBAC{},
		DLP:         memAdminDLP{cfg: cfgMgr},
		Breaker:     brk,
		Quota:       memAdminQuota{cfg: cfgMgr, store: st},
		Broadcaster: hub,
	}))
	defer proxySrv.Close()

	adminHandler := NewServer(Deps{
		Config:        cfgMgr,
		Store:         st,
		Auth:          authEng,
		Breaker:       brk,
		Hub:           hub,
		ProxyLocalURL: proxySrv.URL,
		Version:       "1.0.0-test",
	})
	defer adminHandler.Close()

	adminSrv := httptest.NewServer(adminHandler)
	defer adminSrv.Close()

	// Connect a live WebSocket client to /admin/ws/events before running Playground scenarios!
	wsURL := "ws" + strings.TrimPrefix(adminSrv.URL, "http") + "/admin/ws/events"
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("failed to connect to /admin/ws/events: %v", err)
	}
	defer wsConn.Close()

	wsEventsCh := make(chan types.AuditEvent, 32)
	go func() {
		for {
			_, data, err := wsConn.ReadMessage()
			if err != nil {
				return
			}
			var frame struct {
				Type  string           `json:"type"`
				Event types.AuditEvent `json:"event"`
			}
			if json.Unmarshal(data, &frame) == nil && frame.Type == "audit_event" {
				wsEventsCh <- frame.Event
			}
		}
	}()

	t.Run("health_and_security_headers_and_spa", func(t *testing.T) {
		resp, err := http.Get(adminSrv.URL + "/admin/api/health")
		if err != nil {
			t.Fatalf("GET /admin/api/health failed: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200, got %d", resp.StatusCode)
		}
		if resp.Header.Get("X-Content-Type-Options") != "nosniff" || resp.Header.Get("X-Frame-Options") != "DENY" {
			t.Fatalf("missing security headers: %+v", resp.Header)
		}

		// SPA fallback on client route /playground
		spaResp, err := http.Get(adminSrv.URL + "/playground")
		if err != nil {
			t.Fatalf("GET /playground failed: %v", err)
		}
		spaBody, _ := io.ReadAll(spaResp.Body)
		spaResp.Body.Close()
		if spaResp.StatusCode != http.StatusOK || !strings.Contains(strings.ToLower(string(spaBody)), "<html") {
			t.Fatalf("expected SPA index.html on /playground, got status=%d body=%q", spaResp.StatusCode, string(spaBody))
		}
	})

	t.Run("keys_issue_list_revoke_and_tenants_quota_reset", func(t *testing.T) {
		createBody := `{"label":"CI Runner","user_id":"ci@example.com","tenant_id":"engineering","role":"developer"}`
		resp, err := http.Post(adminSrv.URL+"/admin/api/keys", "application/json", strings.NewReader(createBody))
		if err != nil {
			t.Fatalf("POST /admin/api/keys failed: %v", err)
		}
		var created struct {
			PlaintextKey string             `json:"plaintext_key"`
			Key          types.APIKeyRecord `json:"key"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&created)
		resp.Body.Close()
		if resp.StatusCode != http.StatusCreated || !strings.HasPrefix(created.PlaintextKey, "gk_live_") {
			t.Fatalf("expected 201 with gk_live_ key, got status=%d %+v", resp.StatusCode, created)
		}

		// Revoke key
		delReq, _ := http.NewRequest(http.MethodDelete, adminSrv.URL+"/admin/api/keys/"+created.Key.ID, nil)
		delResp, err := http.DefaultClient.Do(delReq)
		if err != nil {
			t.Fatalf("DELETE key failed: %v", err)
		}
		delResp.Body.Close()
		if delResp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 on key revoke, got %d", delResp.StatusCode)
		}

		// Update tenant quota
		qReq, _ := http.NewRequest(http.MethodPut, adminSrv.URL+"/admin/api/tenants/engineering/quota",
			strings.NewReader(`{"daily_token_limit":5000000,"monthly_token_limit":90000000,"daily_usd_limit":50.0,"monthly_usd_limit":900.0}`))
		qResp, err := http.DefaultClient.Do(qReq)
		if err != nil {
			t.Fatalf("PUT tenant quota failed: %v", err)
		}
		var qOut struct {
			Status string             `json:"status"`
			Tenant types.TenantRecord `json:"tenant"`
		}
		_ = json.NewDecoder(qResp.Body).Decode(&qOut)
		qResp.Body.Close()
		if qResp.StatusCode != http.StatusOK || qOut.Tenant.DailyTokenLimit != 5000000 {
			t.Fatalf("unexpected quota update response: status=%d %+v", qResp.StatusCode, qOut)
		}
	})

	t.Run("policies_secret_preservation_and_yaml_hot_reload", func(t *testing.T) {
		// PUT /admin/api/policies updating breaker threshold while preserving hidden JWTSecret, BootstrapKeys, and InjectAPIKey!
		polBody := `{"breaker":{"enabled":true,"identical_threshold":4,"window_seconds":30,"burst_max_requests":40,"burst_window_seconds":10,"cooldown_seconds":20}}`
		pReq, _ := http.NewRequest(http.MethodPut, adminSrv.URL+"/admin/api/policies", strings.NewReader(polBody))
		pResp, err := http.DefaultClient.Do(pReq)
		if err != nil {
			t.Fatalf("PUT /admin/api/policies failed: %v", err)
		}
		pResp.Body.Close()
		if pResp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 on policies update, got %d", pResp.StatusCode)
		}
		snap := cfgMgr.Get()
		if snap.Breaker.IdenticalThreshold != 4 {
			t.Fatalf("expected threshold=4 after hot-reload, got %d", snap.Breaker.IdenticalThreshold)
		}
		if len(snap.BootstrapKeys) != 3 || snap.Upstreams[0].InjectAPIKey != "sk-upstream-hidden-master-key" {
			t.Fatalf("CRITICAL: hidden secrets lost during PUT /admin/api/policies! keys=%d inject=%q",
				len(snap.BootstrapKeys), snap.Upstreams[0].InjectAPIKey)
		}

		// Validate invalid SSRF YAML -> 400 valid:false
		valResp, err := http.Post(adminSrv.URL+"/admin/api/config/validate", "application/json",
			strings.NewReader(`{"yaml":"auth:\n  jwt_secret: short\n"}`))
		if err != nil {
			t.Fatalf("validate failed: %v", err)
		}
		valResp.Body.Close()
		if valResp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 on invalid config validate, got %d", valResp.StatusCode)
		}
	})

	t.Run("all_5_live_playground_scenarios_and_ws_push_and_csv_export", func(t *testing.T) {
		runScenario := func(name string) PlaygroundRunResponse {
			t.Helper()
			body, _ := json.Marshal(map[string]any{"scenario": name})
			resp, err := http.Post(adminSrv.URL+"/admin/api/playground/run", "application/json", bytes.NewReader(body))
			if err != nil {
				t.Fatalf("playground %s failed: %v", name, err)
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("playground %s expected wrapper 200, got %d", name, resp.StatusCode)
			}
			var out PlaygroundRunResponse
			if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
				t.Fatalf("decode playground %s failed: %v", name, err)
			}
			return out
		}

		// 1. sse_stream
		sseOut := runScenario("sse_stream")
		if sseOut.ProxyStatus != http.StatusOK || len(sseOut.SSEChunks) < 5 || !strings.Contains(sseOut.AssembledAnswer, "[Upstream Echo]") {
			t.Fatalf("sse_stream failed: status=%d chunks=%d answer=%q", sseOut.ProxyStatus, len(sseOut.SSEChunks), sseOut.AssembledAnswer)
		}

		// 2. dlp_redact
		dlpOut := runScenario("dlp_redact")
		if dlpOut.ProxyStatus != http.StatusOK || dlpOut.ProxyAction != "dlp_redacted" || dlpOut.UpstreamEcho == nil || !strings.Contains(dlpOut.UpstreamEcho.ReceivedPrompt, "[REDACTED:OPENAI_KEY]") {
			t.Fatalf("dlp_redact failed: %+v echo=%+v", dlpOut, dlpOut.UpstreamEcho)
		}

		// 3. runaway_loop (threshold was hot-reloaded to 4 above: attempts 1,2,3 -> 200, attempt 4 -> 429!)
		loopOut := runScenario("runaway_loop")
		if loopOut.ProxyStatus != http.StatusTooManyRequests || loopOut.ProxyAction != "breaker_tripped" || len(loopOut.Attempts) != 4 {
			t.Fatalf("runaway_loop failed: status=%d action=%s attempts=%+v", loopOut.ProxyStatus, loopOut.ProxyAction, loopOut.Attempts)
		}
		// Reset engineering tenant via POST /admin/api/tenants/engineering/reset and verify breaker clears!
		rstResp, err := http.Post(adminSrv.URL+"/admin/api/tenants/engineering/reset", "application/json", nil)
		if err != nil || rstResp.StatusCode != http.StatusOK {
			t.Fatalf("tenant reset failed: err=%v", err)
		}
		rstResp.Body.Close()
		if brk.IsTenantOpen("engineering") {
			t.Fatalf("expected POST /admin/api/tenants/engineering/reset to clear open circuit breaker")
		}

		// 4. rbac_forbidden
		rbacOut := runScenario("rbac_forbidden")
		if rbacOut.ProxyStatus != http.StatusForbidden || rbacOut.ProxyAction != "rbac_denied" {
			t.Fatalf("rbac_forbidden failed: %+v", rbacOut)
		}

		// 5. quota_exceeded
		quotaOut := runScenario("quota_exceeded")
		if quotaOut.ProxyStatus != http.StatusTooManyRequests || quotaOut.ProxyAction != "quota_exceeded" || len(quotaOut.Attempts) < 2 {
			t.Fatalf("quota_exceeded failed: status=%d action=%s attempts=%+v", quotaOut.ProxyStatus, quotaOut.ProxyAction, quotaOut.Attempts)
		}

		// Verify live WebSocket push received real AuditEvent frames!
		select {
		case ev := <-wsEventsCh:
			if ev.RequestID == "" {
				t.Fatalf("expected valid RequestID on pushed WebSocket AuditEvent: %+v", ev)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for live AuditEvent over /admin/ws/events")
		}

		// Verify GET /admin/api/stats reflects recorded traffic
		statsResp, err := http.Get(adminSrv.URL + "/admin/api/stats")
		if err != nil {
			t.Fatalf("GET /admin/api/stats failed: %v", err)
		}
		var stats types.DashboardStats
		_ = json.NewDecoder(statsResp.Body).Decode(&stats)
		statsResp.Body.Close()
		if stats.TotalRequests < 7 || stats.DLPRedactedCount < 1 {
			t.Fatalf("unexpected dashboard stats: %+v", stats)
		}

		// Verify CSV export
		csvResp, err := http.Get(adminSrv.URL + "/admin/api/audit/export?format=csv")
		if err != nil {
			t.Fatalf("GET /admin/api/audit/export failed: %v", err)
		}
		defer csvResp.Body.Close()
		if !strings.Contains(csvResp.Header.Get("Content-Type"), "text/csv") {
			t.Fatalf("expected text/csv, got %q", csvResp.Header.Get("Content-Type"))
		}
		records, err := csv.NewReader(csvResp.Body).ReadAll()
		if err != nil || len(records) < 8 {
			t.Fatalf("expected >=8 CSV rows (header + >=7 events), got len=%d err=%v", len(records), err)
		}
	})
}
