package rbac

import (
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

func newTestRBACEngine(t *testing.T) *Engine {
	t.Helper()
	raw := []byte(`
version: "1.0"
auth:
  enabled: true
  jwt_secret: "rbac-test-jwt-secret-minimum-32chars!"
upstreams:
  - name: "openai"
    path_prefix: "/v1"
    target_url: "http://127.0.0.1:8112"
rbac:
  roles:
    admin:
      allowed_prefixes: ["/*"]
      allowed_methods: ["*"]
      allowed_models: ["*"]
      rpm_limit: 100
    developer:
      allowed_prefixes: ["/v1/*", "/dify/*"]
      denied_prefixes: ["/v1/admin/*"]
      allowed_methods: ["GET", "POST"]
      allowed_models: ["gpt-4o", "gpt-4o-mini"]
      rpm_limit: 3
    viewer:
      allowed_prefixes: ["/v1/models", "/openwebui/*"]
      denied_prefixes: ["/v1/admin/*", "/n8n/api/v1/workflows*"]
      allowed_methods: ["GET", "HEAD"]
      allowed_models: ["gpt-4o-mini"]
      rpm_limit: 5
`)
	mgr, err := config.NewManager("", raw)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return NewEngine(mgr)
}

func TestRBACPrefixesMethodsAndModels(t *testing.T) {
	eng := newTestRBACEngine(t)

	// Missing role -> 403 role_not_found.
	dec := eng.Authorize(&types.Principal{UserID: "u1", TenantID: "t1", Role: "hacker"}, "GET", "/v1/models", "")
	if dec.Allowed || dec.StatusCode != http.StatusForbidden || dec.Reason != "role_not_found" {
		t.Fatalf("expected role_not_found, got %+v", dec)
	}

	dev := &types.Principal{UserID: "dev1", TenantID: "t1", Role: "developer"}

	// Denied prefix overrides allowed /v1/*.
	dec = eng.Authorize(dev, "GET", "/v1/admin", "")
	if dec.Allowed || dec.Reason != "prefix_denied" || dec.StatusCode != http.StatusForbidden {
		t.Fatalf("expected prefix_denied on /v1/admin, got %+v", dec)
	}
	dec = eng.Authorize(dev, "GET", "/v1/admin/models/gpt-4o", "")
	if dec.Allowed || dec.Reason != "prefix_denied" {
		t.Fatalf("expected prefix_denied on /v1/admin/models/gpt-4o, got %+v", dec)
	}
	// Path traversal attempt /v1/chat/../admin/secret caught by Clean path.
	dec = eng.Authorize(dev, "GET", "/v1/chat/../admin/secret", "")
	if dec.Allowed || dec.Reason != "prefix_denied" {
		t.Fatalf("expected traversal to /v1/admin/secret to be denied, got %+v", dec)
	}

	// Unlisted prefix denied.
	dec = eng.Authorize(dev, "GET", "/n8n/workflows", "")
	if dec.Allowed || dec.Reason != "prefix_denied" {
		t.Fatalf("expected /n8n/workflows denied for dev, got %+v", dec)
	}

	// Disallowed HTTP method -> 403 method_denied.
	dec = eng.Authorize(dev, "DELETE", "/v1/chat/completions", "gpt-4o")
	if dec.Allowed || dec.Reason != "method_denied" || dec.StatusCode != http.StatusForbidden {
		t.Fatalf("expected method_denied, got %+v", dec)
	}

	// Disallowed LLM model -> 403 model_denied.
	dec = eng.Authorize(dev, "POST", "/v1/chat/completions", "claude-3-7-sonnet")
	if dec.Allowed || dec.Reason != "model_denied" || dec.StatusCode != http.StatusForbidden {
		t.Fatalf("expected model_denied, got %+v", dec)
	}

	// Allowed request (case-insensitive method and model).
	dec = eng.Authorize(dev, "post", "/v1/chat/completions", "GPT-4O")
	if !dec.Allowed || dec.StatusCode != http.StatusOK {
		t.Fatalf("expected allowed, got %+v", dec)
	}

	// Viewer exact path allowed vs subpath denied.
	vwr := &types.Principal{UserID: "v1", TenantID: "t1", Role: "viewer"}
	if d := eng.Authorize(vwr, "GET", "/v1/models", ""); !d.Allowed {
		t.Fatalf("expected viewer GET /v1/models allowed, got %+v", d)
	}
	if d := eng.Authorize(vwr, "GET", "/v1/chat/completions", "gpt-4o-mini"); d.Allowed || d.Reason != "prefix_denied" {
		t.Fatalf("expected viewer /v1/chat/completions denied, got %+v", d)
	}
}

func TestRBACRPMSlidingWindowAndConcurrency(t *testing.T) {
	eng := newTestRBACEngine(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	var clockMu sync.Mutex
	eng.nowFn = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}

	dev := &types.Principal{UserID: "rpm-user", TenantID: "eng", Role: "developer"} // rpm_limit: 3
	for i := 0; i < 3; i++ {
		d := eng.Authorize(dev, "POST", "/v1/chat/completions", "gpt-4o-mini")
		if !d.Allowed {
			t.Fatalf("request %d should be allowed, got %+v", i+1, d)
		}
	}

	// 4th request within 60s exceeds RPM -> 429 rpm_exceeded.
	d4 := eng.Authorize(dev, "POST", "/v1/chat/completions", "gpt-4o-mini")
	if d4.Allowed || d4.StatusCode != http.StatusTooManyRequests || d4.Reason != "rpm_exceeded" || d4.RetryAfterSec <= 0 {
		t.Fatalf("expected 429 rpm_exceeded, got %+v", d4)
	}

	// Advance clock by 61 seconds -> sliding window clears.
	clockMu.Lock()
	now = now.Add(61 * time.Second)
	clockMu.Unlock()

	d5 := eng.Authorize(dev, "POST", "/v1/chat/completions", "gpt-4o-mini")
	if !d5.Allowed {
		t.Fatalf("expected allowed after 61s window reset, got %+v", d5)
	}

	// Concurrent race check.
	admin := &types.Principal{UserID: "adm", TenantID: "eng", Role: "admin"}
	var wg sync.WaitGroup
	for i := 0; i < 25; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = eng.Authorize(admin, "POST", "/v1/chat/completions", "gpt-4o")
		}()
	}
	wg.Wait()
}
