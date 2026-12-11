package breaker

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
)

func newTestBreaker(t *testing.T, enabled bool) *Engine {
	t.Helper()
	raw := []byte(fmt.Sprintf(`
version: "1.0"
auth:
  enabled: true
  jwt_secret: "breaker-test-jwt-secret-min-32chars!"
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
      rpm_limit: 600
breaker:
  enabled: %v
  identical_threshold: 4
  window_seconds: 30
  burst_max_requests: 5
  burst_window_seconds: 10
  cooldown_seconds: 20
`, enabled))
	mgr, err := config.NewManager("", raw)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return NewEngine(mgr)
}

func TestIdenticalLoopCooldownAndReset(t *testing.T) {
	eng := newTestBreaker(t, true)
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	eng.nowFn = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}

	p1 := []byte(`{"model":"gpt-4o","messages":[{"role":"user","content":"call_tool_x"}]}`)
	p1Spaced := []byte(`{ "model" : "gpt-4o", "messages": [ { "role": "user", "content": "call_tool_x" } ] }`)

	// Attempts 1..3 allowed (streak 1, 2, 3 < threshold 4).
	for i := 1; i <= 3; i++ {
		payload := p1
		if i == 2 {
			payload = p1Spaced // Verify canonical JSON whitespace normalization hashes identically
		}
		dec := eng.Allow("engineering", "agent-1", "/v1/chat/completions", payload)
		if !dec.Allowed || dec.StreakCount != i {
			t.Fatalf("attempt %d expected Allowed=true StreakCount=%d, got %+v", i, i, dec)
		}
	}
	if eng.IsTenantOpen("engineering") {
		t.Fatal("expected IsTenantOpen=false before trip")
	}

	// Attempt 4 trips identical_loop!
	dec4 := eng.Allow("engineering", "agent-1", "/v1/chat/completions", p1)
	if dec4.Allowed || dec4.Reason != "identical_loop" || dec4.StreakCount != 4 || dec4.Threshold != 4 || len(dec4.PromptHash) != 16 || dec4.RetryAfterSec != 20 {
		t.Fatalf("expected identical_loop trip on attempt 4, got %+v", dec4)
	}
	if !eng.IsTenantOpen("engineering") {
		t.Fatal("expected IsTenantOpen=true after trip")
	}

	// Attempt 5 (even with a different prompt!) during cooldown hits circuit_open.
	mu.Lock()
	now = now.Add(5 * time.Second)
	mu.Unlock()
	dec5 := eng.Allow("engineering", "agent-1", "/v1/chat/completions", []byte(`{"prompt":"different"}`))
	if dec5.Allowed || dec5.Reason != "circuit_open" || dec5.RetryAfterSec != 15 {
		t.Fatalf("expected circuit_open with 15s remaining, got %+v", dec5)
	}

	// ResetTenant clears open circuit immediately.
	eng.ResetTenant("engineering")
	if eng.IsTenantOpen("engineering") {
		t.Fatal("expected IsTenantOpen=false after ResetTenant")
	}
	decAfterReset := eng.Allow("engineering", "agent-1", "/v1/chat/completions", p1)
	if !decAfterReset.Allowed {
		t.Fatalf("expected Allowed=true after ResetTenant, got %+v", decAfterReset)
	}
}

func TestBurstRateAndCooldownExpiryAndDisabledMode(t *testing.T) {
	// Disabled mode always allows even 10 identical calls.
	disabled := newTestBreaker(t, false)
	for i := 0; i < 10; i++ {
		if d := disabled.Allow("t1", "u1", "/v1/chat/completions", []byte(`{"a":1}`)); !d.Allowed {
			t.Fatalf("expected disabled breaker to allow, got %+v", d)
		}
	}

	// Burst rate: > 5 distinct requests within 10s trips burst_rate on 6th request.
	eng := newTestBreaker(t, true)
	now := time.Date(2026, 12, 11, 13, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	eng.nowFn = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}

	for i := 1; i <= 5; i++ {
		d := eng.Allow("ops", "bot", "/v1/chat/completions", []byte(fmt.Sprintf(`{"q":%d}`, i)))
		if !d.Allowed {
			t.Fatalf("distinct request %d should be allowed, got %+v", i, d)
		}
	}
	d6 := eng.Allow("ops", "bot", "/v1/chat/completions", []byte(`{"q":6}`))
	if d6.Allowed || d6.Reason != "burst_rate" {
		t.Fatalf("expected burst_rate on 6th request, got %+v", d6)
	}

	// Advance clock past 20s cooldown -> circuit closes automatically.
	mu.Lock()
	now = now.Add(21 * time.Second)
	mu.Unlock()
	if eng.IsTenantOpen("ops") {
		t.Fatal("expected circuit to close after cooldown elapsed")
	}
	if d7 := eng.Allow("ops", "bot", "/v1/chat/completions", []byte(`{"q":7}`)); !d7.Allowed {
		t.Fatalf("expected Allowed=true after cooldown expiry, got %+v", d7)
	}

	// Concurrent stress test under -race.
	var wg sync.WaitGroup
	for g := 0; g < 20; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			_ = eng.Allow("race-tenant", fmt.Sprintf("u-%d", id%3), "/v1/chat/completions", []byte(`{"loop":true}`))
			_ = eng.IsTenantOpen("race-tenant")
		}(g)
	}
	wg.Wait()
}
