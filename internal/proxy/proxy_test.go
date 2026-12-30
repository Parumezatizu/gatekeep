package proxy

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/mockupstream"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

// --- Thread-Safe In-Memory Test Doubles for types.* Interfaces ---

type fakeStore struct {
	mu     sync.Mutex
	audits []types.AuditEvent
}

func (s *fakeStore) Close() error                                           { return nil }
func (s *fakeStore) UpsertTenant(context.Context, types.TenantRecord) error { return nil }
func (s *fakeStore) ListTenants(context.Context, float64) ([]types.TenantRecord, error) {
	return nil, nil
}
func (s *fakeStore) GetTenant(context.Context, string, float64) (*types.TenantRecord, error) {
	return nil, nil
}
func (s *fakeStore) UpdateTenantQuota(context.Context, string, int64, int64, float64, float64) error {
	return nil
}
func (s *fakeStore) RecordUsage(context.Context, string, string, string, int64, int64, float64) error {
	return nil
}
func (s *fakeStore) ResetTenantUsage(context.Context, string) error               { return nil }
func (s *fakeStore) UpsertBootstrapKey(context.Context, types.APIKeyRecord) error { return nil }
func (s *fakeStore) CreateAPIKey(context.Context, types.APIKeyRecord) error       { return nil }
func (s *fakeStore) ListAPIKeys(context.Context) ([]types.APIKeyRecord, error)    { return nil, nil }
func (s *fakeStore) LookupAPIKeyByHash(context.Context, string) (*types.APIKeyRecord, error) {
	return nil, nil
}
func (s *fakeStore) TouchAPIKey(context.Context, string) error                    { return nil }
func (s *fakeStore) RevokeAPIKey(context.Context, string) error                   { return nil }
func (s *fakeStore) UpsertLocalUser(context.Context, types.LocalUserRecord) error { return nil }
func (s *fakeStore) GetLocalUser(context.Context, string) (*types.LocalUserRecord, error) {
	return nil, nil
}
func (s *fakeStore) InsertAuditEvent(_ context.Context, ev types.AuditEvent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.audits = append(s.audits, ev)
	return nil
}
func (s *fakeStore) ListAuditEvents(context.Context, types.AuditFilter) ([]types.AuditEvent, int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := append([]types.AuditEvent(nil), s.audits...)
	return cp, int64(len(cp)), nil
}
func (s *fakeStore) GetDashboardStats(context.Context, float64) (*types.DashboardStats, error) {
	return &types.DashboardStats{}, nil
}
func (s *fakeStore) lastAudit() types.AuditEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.audits) == 0 {
		return types.AuditEvent{}
	}
	return s.audits[len(s.audits)-1]
}

// auditForRequest returns the audit event matching the given request ID, polling briefly
// in case the server-side audit persistence runs right after the response body is closed.
func (s *fakeStore) auditForRequest(requestID string) types.AuditEvent {
	if requestID == "" {
		return types.AuditEvent{}
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		s.mu.Lock()
		for i := len(s.audits) - 1; i >= 0; i-- {
			if s.audits[i].RequestID == requestID {
				ev := s.audits[i]
				s.mu.Unlock()
				return ev
			}
		}
		s.mu.Unlock()
		if time.Now().After(deadline) {
			return types.AuditEvent{}
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func auditForResp(st *fakeStore, resp *http.Response) types.AuditEvent {
	return st.auditForRequest(resp.Header.Get("X-GateKeep-Request-ID"))
}

type fakeBroadcaster struct {
	mu     sync.Mutex
	events []types.AuditEvent
}

func (b *fakeBroadcaster) BroadcastAudit(ev types.AuditEvent) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.events = append(b.events, ev)
}

type fakeAuth struct {
	keys map[string]*types.Principal
}

func (a *fakeAuth) AuthenticateRequest(r *http.Request) (*types.Principal, error) {
	// Ensure proxy stripped spoofed headers BEFORE AuthenticateRequest runs!
	if r.Header.Get("X-GateKeep-Role") != "" || r.Header.Get("X-GateKeep-User") != "" {
		return nil, errors.New("SECURITY BUG: spoofed X-GateKeep-Role/User was not stripped before AuthenticateRequest")
	}
	key := strings.TrimSpace(r.Header.Get("X-GateKeep-Key"))
	if key == "" {
		authz := strings.TrimSpace(r.Header.Get("Authorization"))
		if strings.HasPrefix(authz, "Bearer ") {
			key = strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))
		}
	}
	if p, ok := a.keys[key]; ok {
		cp := *p
		return &cp, nil
	}
	return nil, errors.New("invalid or missing API key")
}
func (a *fakeAuth) LoginLocal(context.Context, string, string) (string, *types.Principal, error) {
	return "", nil, errors.New("not implemented")
}
func (a *fakeAuth) IssueAPIKey(context.Context, string, string, string, string) (string, *types.APIKeyRecord, error) {
	return "", nil, errors.New("not implemented")
}
func (a *fakeAuth) StartOIDCLogin(http.ResponseWriter, *http.Request)     {}
func (a *fakeAuth) HandleOIDCCallback(http.ResponseWriter, *http.Request) {}

type fakeRBAC struct{}

func (fakeRBAC) Authorize(p *types.Principal, method, path, model string) types.RBACDecision {
	if p.Role == "viewer" && (method != http.MethodGet || strings.HasPrefix(path, "/v1/admin") || model == "gpt-4o") {
		return types.RBACDecision{Allowed: false, Reason: "method_or_model_denied", StatusCode: http.StatusForbidden}
	}
	return types.RBACDecision{Allowed: true, StatusCode: http.StatusOK}
}

type fakeBreaker struct {
	mu        sync.Mutex
	threshold int
	counts    map[string]int
	open      map[string]bool
}

func (b *fakeBreaker) Allow(tenantID, userID, path string, canonical []byte) types.BreakerDecision {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.open[tenantID] {
		return types.BreakerDecision{
			Allowed:       false,
			Reason:        "circuit_open",
			StreakCount:   b.threshold,
			Threshold:     b.threshold,
			RetryAfterSec: 20,
		}
	}
	sig := fmt.Sprintf("%s|%s|%s|%s", tenantID, userID, path, string(canonical))
	b.counts[sig]++
	if b.counts[sig] >= b.threshold {
		b.open[tenantID] = true
		return types.BreakerDecision{
			Allowed:       false,
			Reason:        "identical_loop",
			StreakCount:   b.counts[sig],
			Threshold:     b.threshold,
			RetryAfterSec: 20,
		}
	}
	return types.BreakerDecision{Allowed: true, StreakCount: b.counts[sig], Threshold: b.threshold}
}
func (b *fakeBreaker) ResetTenant(tenantID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.open, tenantID)
	b.counts = make(map[string]int)
}
func (b *fakeBreaker) IsTenantOpen(tenantID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.open[tenantID]
}

type fakeDLP struct {
	mu   sync.Mutex
	mode string // redact | block
}

func (d *fakeDLP) ScanAndProcess(body []byte, _ string) types.DLPScanResult {
	d.mu.Lock()
	mode := d.mode
	d.mu.Unlock()

	s := string(body)
	if !strings.Contains(s, "sk-secret-key-123456") {
		return types.DLPScanResult{Mode: mode}
	}
	finding := types.DLPFinding{
		RuleID:       "OPENAI_KEY",
		RuleName:     "OpenAI API Key",
		Category:     "secret",
		Count:        1,
		MaskedSample: "sk-sec***456",
		Replacement:  "[REDACTED:OPENAI_KEY]",
	}
	redacted := strings.ReplaceAll(s, "sk-secret-key-123456", "[REDACTED:OPENAI_KEY]")
	if mode == "block" {
		return types.DLPScanResult{
			Blocked:         true,
			Mode:            "block",
			OriginalPreview: "sk-sec***456",
			RedactedPreview: redacted,
			Findings:        []types.DLPFinding{finding},
		}
	}
	return types.DLPScanResult{
		Modified:        true,
		Mode:            "redact",
		SanitizedBody:   []byte(redacted),
		OriginalPreview: "sk-sec***456",
		RedactedPreview: redacted,
		Findings:        []types.DLPFinding{finding},
	}
}

type fakeQuota struct {
	mu          sync.Mutex
	usedTokens  map[string]int64
	limitTokens map[string]int64
	commits     []types.TokenUsage
}

func (q *fakeQuota) CheckPreFlight(_ context.Context, tenantID, _ string, estPrompt int64) (types.QuotaDecision, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	limit, hasLimit := q.limitTokens[tenantID]
	used := q.usedTokens[tenantID]
	if hasLimit && used+estPrompt > limit {
		return types.QuotaDecision{
			Allowed:       false,
			Reason:        "daily_tokens",
			Period:        "daily",
			CurrentTokens: used,
			LimitTokens:   limit,
			CurrentUSD:    0.002,
			LimitUSD:      0.001,
			CurrentJPY:    0.30,
			LimitJPY:      0.15,
			ResetAt:       time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC),
		}, nil
	}
	return types.QuotaDecision{Allowed: true}, nil
}

func (q *fakeQuota) CalculateCost(_ string, promptTokens, completionTokens int64) (float64, float64) {
	usd := (float64(promptTokens)*2.5 + float64(completionTokens)*10.0) / 1_000_000.0
	return usd, usd * 150.0
}

func (q *fakeQuota) CommitUsage(_ context.Context, tenantID, _ string, usage types.TokenUsage) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.usedTokens[tenantID] += usage.TotalTokens
	q.commits = append(q.commits, usage)
	return nil
}

func buildTestProxyEnv(t *testing.T, upstreamURL string) (*httptest.Server, *fakeStore, *fakeBroadcaster, *fakeDLP, *fakeBreaker, *fakeQuota) {
	t.Helper()
	yamlCfg := fmt.Sprintf(`
version: "1.0"
server:
  max_body_bytes: 4096
auth:
  enabled: true
  jwt_secret: "unit-test-jwt-secret-minimum-16-chars!"
  allow_anonymous_health: true
upstreams:
  - name: "openai"
    path_prefix: "/v1"
    target_url: %q
    strip_prefix: false
  - name: "n8n"
    path_prefix: "/n8n"
    target_url: %q
    strip_prefix: false
rbac:
  roles:
    admin:
      allowed_prefixes: ["/*"]
      allowed_methods: ["GET", "POST", "DELETE"]
      allowed_models: ["*"]
      rpm_limit: 100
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
  cooldown_seconds: 15
`, upstreamURL, upstreamURL)

	cfgMgr, err := config.NewManager("", []byte(yamlCfg))
	if err != nil {
		t.Fatalf("NewManager failed: %v", err)
	}

	st := &fakeStore{}
	bc := &fakeBroadcaster{}
	dlpEng := &fakeDLP{mode: "redact"}
	brk := &fakeBreaker{threshold: 3, counts: map[string]int{}, open: map[string]bool{}}
	qt := &fakeQuota{
		usedTokens:  map[string]int64{"tight": 145},
		limitTokens: map[string]int64{"tight": 150, "engineering": 1_000_000},
	}
	authEng := &fakeAuth{
		keys: map[string]*types.Principal{
			"gk_dev":   {UserID: "alice@example.com", TenantID: "engineering", Role: "developer", AuthMethod: "api_key"},
			"gk_view":  {UserID: "viewer@example.com", TenantID: "audit-viewers", Role: "viewer", AuthMethod: "api_key"},
			"gk_tight": {UserID: "bot@example.com", TenantID: "tight", Role: "developer", AuthMethod: "api_key"},
		},
	}

	handler := NewHandler(Deps{
		Config:      cfgMgr,
		Store:       st,
		Auth:        authEng,
		RBAC:        fakeRBAC{},
		DLP:         dlpEng,
		Breaker:     brk,
		Quota:       qt,
		Broadcaster: bc,
	})
	return httptest.NewServer(handler), st, bc, dlpEng, brk, qt
}

func TestProxySecurityPipelineAndStreaming(t *testing.T) {
	upSrv := httptest.NewServer(mockupstream.NewHandler())
	defer upSrv.Close()

	proxySrv, st, bc, dlpEng, brk, qt := buildTestProxyEnv(t, upSrv.URL)
	defer proxySrv.Close()

	t.Run("healthz_and_route_allowlist", func(t *testing.T) {
		resp, err := http.Get(proxySrv.URL + "/healthz")
		if err != nil {
			t.Fatalf("healthz failed: %v", err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 on /healthz, got %d", resp.StatusCode)
		}

		// /v10 must NOT match /v1 PathPrefix
		r404, err := http.Get(proxySrv.URL + "/v10/models")
		if err != nil {
			t.Fatalf("GET /v10/models failed: %v", err)
		}
		r404.Body.Close()
		if r404.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 404 on /v10/models, got %d", r404.StatusCode)
		}
	})

	t.Run("header_spoofing_sanitization_and_api_key_strip", func(t *testing.T) {
		body := `{"model":"gpt-4o-mini","stream":false,"messages":[{"role":"user","content":"Verify anti-spoofing"}]}`
		req, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-GateKeep-Key", "gk_dev")
		// Attacker attempts privilege escalation via spoofed headers
		req.Header.Set("X-GateKeep-User", "root@evil.internal")
		req.Header.Set("X-GateKeep-Role", "admin")
		req.Header.Set("X-GateKeep-Tenant", "root-tenant")
		req.Header.Set("X-GateKeep-Spoofed-Extra", "must-be-deleted")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("proxy request failed: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200, got %d", resp.StatusCode)
		}

		var out struct {
			Echo mockupstream.UpstreamEcho `json:"gatekeep_upstream_echo"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if out.Echo.ReceivedHeaders["X-GateKeep-User"] != "alice@example.com" {
			t.Fatalf("expected trusted user alice@example.com, got %q", out.Echo.ReceivedHeaders["X-GateKeep-User"])
		}
		if out.Echo.ReceivedHeaders["X-GateKeep-Role"] != "developer" {
			t.Fatalf("expected trusted role developer, got %q", out.Echo.ReceivedHeaders["X-GateKeep-Role"])
		}
		if _, leaked := out.Echo.ReceivedHeaders["X-GateKeep-Key"]; leaked {
			t.Fatalf("X-GateKeep-Key leaked to upstream: %+v", out.Echo.ReceivedHeaders)
		}
		if _, leaked := out.Echo.ReceivedHeaders["X-GateKeep-Spoofed-Extra"]; leaked {
			t.Fatalf("spoofed X-GateKeep-Spoofed-Extra leaked to upstream: %+v", out.Echo.ReceivedHeaders)
		}
	})

	t.Run("auth_401_and_rbac_403_and_max_body_413", func(t *testing.T) {
		// 401
		r401, err := http.Get(proxySrv.URL + "/v1/models")
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		r401.Body.Close()
		if r401.StatusCode != http.StatusUnauthorized || auditForResp(st, r401).Action != types.ActionAuthFailed {
			t.Fatalf("expected 401 ActionAuthFailed, got status=%d action=%s", r401.StatusCode, st.lastAudit().Action)
		}

		// 403 RBAC with spoofed admin header
		req403, _ := http.NewRequest(http.MethodDelete, proxySrv.URL+"/v1/admin/models/gpt-4o", nil)
		req403.Header.Set("Authorization", "Bearer gk_view")
		req403.Header.Set("X-GateKeep-Role", "admin")
		r403, err := http.DefaultClient.Do(req403)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		r403.Body.Close()
		if r403.StatusCode != http.StatusForbidden || auditForResp(st, r403).Action != types.ActionRBACDenied {
			t.Fatalf("expected 403 ActionRBACDenied, got status=%d action=%s", r403.StatusCode, st.lastAudit().Action)
		}

		// 413 Payload Too Large (>4096 bytes)
		hugeBody := fmt.Sprintf(`{"model":"gpt-4o-mini","messages":[{"role":"user","content":%q}]}`, strings.Repeat("A", 5000))
		req413, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions", strings.NewReader(hugeBody))
		req413.Header.Set("Authorization", "Bearer gk_dev")
		r413, err := http.DefaultClient.Do(req413)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		r413.Body.Close()
		if r413.StatusCode != http.StatusRequestEntityTooLarge {
			t.Fatalf("expected 413, got %d", r413.StatusCode)
		}
	})

	t.Run("dlp_redact_and_dlp_block", func(t *testing.T) {
		secretPayload := `{"model":"gpt-4o","stream":false,"messages":[{"role":"user","content":"My key is sk-secret-key-123456"}]}`
		req, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions", strings.NewReader(secretPayload))
		req.Header.Set("Authorization", "Bearer gk_dev")
		req.Header.Set("Content-Type", "application/json")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("dlp redact req failed: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200 on DLP redact, got %d", resp.StatusCode)
		}
		var out struct {
			Echo mockupstream.UpstreamEcho `json:"gatekeep_upstream_echo"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		if strings.Contains(out.Echo.ReceivedRawBody, "sk-secret-key-123456") {
			t.Fatalf("CRITICAL: raw secret leaked to upstream: %s", out.Echo.ReceivedRawBody)
		}
		if !strings.Contains(out.Echo.ReceivedPrompt, "[REDACTED:OPENAI_KEY]") {
			t.Fatalf("expected [REDACTED:OPENAI_KEY] at upstream, got %q", out.Echo.ReceivedPrompt)
		}
		if auditForResp(st, resp).Action != types.ActionDLPRedacted {
			t.Fatalf("expected audit action dlp_redacted, got %s", auditForResp(st, resp).Action)
		}

		// Switch DLP to block mode
		dlpEng.mu.Lock()
		dlpEng.mode = "block"
		dlpEng.mu.Unlock()
		defer func() {
			dlpEng.mu.Lock()
			dlpEng.mode = "redact"
			dlpEng.mu.Unlock()
		}()

		reqBlock, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions",
			strings.NewReader(`{"model":"gpt-4o","messages":[{"role":"user","content":"Block this sk-secret-key-123456"}]}`))
		reqBlock.Header.Set("Authorization", "Bearer gk_dev")
		rBlock, err := http.DefaultClient.Do(reqBlock)
		if err != nil {
			t.Fatalf("dlp block req failed: %v", err)
		}
		rBlock.Body.Close()
		if rBlock.StatusCode != http.StatusBadRequest || auditForResp(st, rBlock).Action != types.ActionDLPBlocked {
			t.Fatalf("expected 400 ActionDLPBlocked, got status=%d action=%s", rBlock.StatusCode, st.lastAudit().Action)
		}
	})

	t.Run("circuit_breaker_429_and_quota_429", func(t *testing.T) {
		brk.ResetTenant("engineering")
		loopBody := `{"model":"gpt-4o-mini","messages":[{"role":"user","content":"infinite_agent_loop_call()"}]}`

		for attempt := 1; attempt <= 3; attempt++ {
			req, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions", strings.NewReader(loopBody))
			req.Header.Set("Authorization", "Bearer gk_dev")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("attempt %d failed: %v", attempt, err)
			}
			var bodyMap map[string]any
			_ = json.NewDecoder(resp.Body).Decode(&bodyMap)
			resp.Body.Close()

			if attempt < 3 && resp.StatusCode != http.StatusOK {
				t.Fatalf("attempt %d expected 200, got %d", attempt, resp.StatusCode)
			}
			if attempt == 3 {
				if resp.StatusCode != http.StatusTooManyRequests {
					t.Fatalf("attempt 3 expected 429, got %d", resp.StatusCode)
				}
				if resp.Header.Get("Retry-After") == "" {
					t.Fatalf("expected Retry-After header on circuit breaker 429")
				}
				if auditForResp(st, resp).Action != types.ActionBreakerTripped {
					t.Fatalf("expected ActionBreakerTripped, got %s", st.lastAudit().Action)
				}
			}
		}
		brk.ResetTenant("engineering")

		// Quota exceeded pre-flight check ("tight" has 145/150 tokens used; 80-byte body estimates 20 tokens -> 165 > 150)
		reqQuota, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions",
			strings.NewReader(`{"model":"gpt-4o-mini","messages":[{"role":"user","content":"Exceed remaining 5 token budget"}]}`))
		reqQuota.Header.Set("Authorization", "Bearer gk_tight")
		rQuota, err := http.DefaultClient.Do(reqQuota)
		if err != nil {
			t.Fatalf("quota req failed: %v", err)
		}
		var qErrBody struct {
			Error struct {
				Code        string `json:"code"`
				LimitTokens int64  `json:"limit_tokens"`
				ResetAt     string `json:"reset_at"`
			} `json:"error"`
		}
		_ = json.NewDecoder(rQuota.Body).Decode(&qErrBody)
		rQuota.Body.Close()
		if rQuota.StatusCode != http.StatusTooManyRequests || qErrBody.Error.Code != "quota_exceeded" || qErrBody.Error.ResetAt == "" {
			t.Fatalf("expected 429 quota_exceeded with reset_at, got status=%d body=%+v", rQuota.StatusCode, qErrBody)
		}
	})

	t.Run("sse_streaming_zero_buffering_and_token_accounting", func(t *testing.T) {
		commitsBefore := len(qt.commits)
		sseBody := `{"model":"gpt-4o","stream":true,"messages":[{"role":"user","content":"Stream tokens through proxy immediately"}]}`
		req, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/v1/chat/completions", strings.NewReader(sseBody))
		req.Header.Set("Authorization", "Bearer gk_dev")
		req.Header.Set("Content-Type", "application/json")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("SSE proxy request failed: %v", err)
		}
		defer resp.Body.Close()

		var chunks int
		scanner := bufio.NewScanner(resp.Body)
		var firstChunkTime, lastChunkTime time.Time
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "data:") {
				chunks++
				if chunks == 1 {
					firstChunkTime = time.Now()
				}
				lastChunkTime = time.Now()
			}
		}
		if chunks < 5 {
			t.Fatalf("expected >=5 SSE data frames through proxy, got %d", chunks)
		}
		// Because mock upstream sleeps 15ms between 5 chunks (~60ms total) and FlushInterval is -1,
		// first chunk arrives well before last chunk rather than buffered until completion.
		if lastChunkTime.Sub(firstChunkTime) < 20*time.Millisecond {
			t.Fatalf("SSE chunks appeared buffered instead of progressive streaming: delta=%v", lastChunkTime.Sub(firstChunkTime))
		}

		// Wait briefly for post-ServeHTTP persistence if still completing
		time.Sleep(15 * time.Millisecond)

		qt.mu.Lock()
		commitsAfter := len(qt.commits)
		var latestCommit types.TokenUsage
		if commitsAfter > commitsBefore {
			latestCommit = qt.commits[commitsAfter-1]
		}
		qt.mu.Unlock()

		if commitsAfter <= commitsBefore || !latestCommit.IsStreaming || latestCommit.TotalTokens <= 0 {
			t.Fatalf("expected streaming TokenUsage committed, got %+v", latestCommit)
		}
		lastEv := auditForResp(st, resp)
		if !lastEv.IsStreaming || lastEv.TotalTokens != latestCommit.TotalTokens || lastEv.CostUSD <= 0 {
			t.Fatalf("expected streaming audit event with exact tokens & cost, got %+v", lastEv)
		}
	})

	t.Run("websocket_upgrade_passthrough_with_header_sanitization", func(t *testing.T) {
		wsURL := "ws" + strings.TrimPrefix(proxySrv.URL, "http") + "/n8n/ws"
		hdr := http.Header{}
		hdr.Set("Authorization", "Bearer gk_dev")
		hdr.Set("X-GateKeep-Role", "admin") // Spoof attempt on WebSocket handshake!
		hdr.Set("X-GateKeep-User", "spoofed@evil.com")

		conn, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
		if err != nil {
			t.Fatalf("WebSocket dial through reverse proxy failed: %v", err)
		}

		if err := conn.WriteMessage(websocket.TextMessage, []byte(`{"node":"n8n-agent","status":"running"}`)); err != nil {
			conn.Close()
			t.Fatalf("WebSocket write failed: %v", err)
		}
		_, msg, err := conn.ReadMessage()
		if err != nil {
			conn.Close()
			t.Fatalf("WebSocket read failed: %v", err)
		}
		_ = conn.Close()

		var wsEcho struct {
			Service         string            `json:"service"`
			Echo            string            `json:"echo"`
			ReceivedHeaders map[string]string `json:"received_headers"`
		}
		if err := json.Unmarshal(msg, &wsEcho); err != nil {
			t.Fatalf("invalid ws echo JSON %q: %v", string(msg), err)
		}
		if wsEcho.Service != "n8n-ws" || !strings.Contains(wsEcho.Echo, "n8n-agent") {
			t.Fatalf("unexpected ws echo payload: %+v", wsEcho)
		}
		if wsEcho.ReceivedHeaders["X-GateKeep-User"] != "alice@example.com" || wsEcho.ReceivedHeaders["X-GateKeep-Role"] != "developer" {
			t.Fatalf("WebSocket handshake failed to strip spoofed headers or inject trusted principal: %+v", wsEcho.ReceivedHeaders)
		}

		bc.mu.Lock()
		eventCount := len(bc.events)
		bc.mu.Unlock()
		if eventCount == 0 {
			t.Fatalf("expected broadcaster to receive audit events")
		}
	})
}
