package quota

import (
	"context"
	"math"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/gatekeep-oss/gatekeep/internal/config"
	"github.com/gatekeep-oss/gatekeep/internal/store"
	"github.com/gatekeep-oss/gatekeep/internal/types"
)

func newTestQuotaSetup(t *testing.T) (*Engine, *store.SQLiteStore) {
	t.Helper()
	raw := []byte(`
version: "1.0"
currency:
  usd_to_jpy: 150.0
auth:
  enabled: true
  jwt_secret: "quota-test-jwt-secret-min-32chars!!"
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
models:
  gpt-4o:
    input_usd_per_1m: 2.50
    output_usd_per_1m: 10.00
  gpt-4o-mini:
    input_usd_per_1m: 0.15
    output_usd_per_1m: 0.60
  llama3.3:
    input_usd_per_1m: 0.00
    output_usd_per_1m: 0.00
  default:
    input_usd_per_1m: 1.00
    output_usd_per_1m: 3.00
tenants:
  - id: "daily-tok"
    name: "Daily Token Cap"
    daily_token_limit: 150
    monthly_token_limit: 10000
    daily_usd_limit: 10.0
    monthly_usd_limit: 100.0
  - id: "monthly-tok"
    name: "Monthly Token Cap"
    daily_token_limit: 10000
    monthly_token_limit: 200
    daily_usd_limit: 10.0
    monthly_usd_limit: 100.0
  - id: "daily-usd"
    name: "Daily USD Cap"
    daily_token_limit: 10000000
    monthly_token_limit: 50000000
    daily_usd_limit: 1.00
    monthly_usd_limit: 50.00
  - id: "monthly-usd"
    name: "Monthly USD Cap"
    daily_token_limit: 10000000
    monthly_token_limit: 50000000
    daily_usd_limit: 50.00
    monthly_usd_limit: 2.00
`)
	mgr, err := config.NewManager("", raw)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	st, err := store.Open(filepath.Join(t.TempDir(), "quota.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if err := store.BootstrapFromConfig(context.Background(), st, mgr.Get()); err != nil {
		t.Fatalf("BootstrapFromConfig: %v", err)
	}
	return NewEngine(mgr, st), st
}

func TestCalculateCostAndModelResolution(t *testing.T) {
	eng, _ := newTestQuotaSetup(t)

	// Exact gpt-4o: 1M input ($2.50) + 1M output ($10.00) = $12.50 = ¥1875.0
	usd, jpy := eng.CalculateCost("gpt-4o", 1_000_000, 1_000_000)
	if math.Abs(usd-12.50) > 1e-9 || math.Abs(jpy-1875.0) > 1e-6 {
		t.Fatalf("expected $12.50 / ¥1875.0, got usd=%v jpy=%v", usd, jpy)
	}

	// Longest prefix match: gpt-4o-mini-2024-07-18 matches gpt-4o-mini ($0.15 + $0.60 = $0.75)
	usdMini, _ := eng.CalculateCost("gpt-4o-mini-2024-07-18", 1_000_000, 1_000_000)
	if math.Abs(usdMini-0.75) > 1e-9 {
		t.Fatalf("expected longest prefix match gpt-4o-mini ($0.75), got %v", usdMini)
	}

	// Zero-cost local model llama3.3
	usdLocal, jpyLocal := eng.CalculateCost("llama3.3", 500_000, 500_000)
	if usdLocal != 0 || jpyLocal != 0 {
		t.Fatalf("expected $0 / ¥0 for llama3.3, got %v / %v", usdLocal, jpyLocal)
	}

	// Fallback to default ($1.00 + $3.00 = $4.00)
	usdDef, _ := eng.CalculateCost("custom-unknown-model", 1_000_000, 1_000_000)
	if math.Abs(usdDef-4.00) > 1e-9 {
		t.Fatalf("expected default model pricing $4.00, got %v", usdDef)
	}
}

func TestDailyAndMonthlyTokenAndUSDQuotas(t *testing.T) {
	ctx := context.Background()
	eng, st := newTestQuotaSetup(t)

	fixedNow := time.Date(2026, 12, 11, 15, 30, 0, 0, time.UTC)
	eng.nowFn = func() time.Time { return fixedNow }
	expectedDailyReset := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	expectedMonthlyReset := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)

	// Unconfigured tenant defaults to unlimited.
	unlim, err := eng.CheckPreFlight(ctx, "unknown-tenant", "gpt-4o", 5000)
	if err != nil || !unlim.Allowed {
		t.Fatalf("expected unknown tenant allowed, got err=%v dec=%+v", err, unlim)
	}

	// 1. Daily token ceiling (limit 150)
	d1, err := eng.CheckPreFlight(ctx, "daily-tok", "gpt-4o-mini", 50)
	if err != nil || !d1.Allowed {
		t.Fatalf("expected initial daily-tok allowed, got err=%v dec=%+v", err, d1)
	}
	if err := eng.CommitUsage(ctx, "daily-tok", "u1", types.TokenUsage{Model: "gpt-4o-mini", PromptTokens: 80, CompletionTokens: 80}); err != nil {
		t.Fatalf("CommitUsage: %v", err)
	}
	d2, err := eng.CheckPreFlight(ctx, "daily-tok", "gpt-4o-mini", 10)
	if err != nil || d2.Allowed || d2.Reason != "daily_tokens" || d2.Period != "daily" || !d2.ResetAt.Equal(expectedDailyReset) {
		t.Fatalf("expected daily_tokens breach with reset=%v, got err=%v dec=%+v", expectedDailyReset, err, d2)
	}

	// Reset usage restores access.
	if err := st.ResetTenantUsage(ctx, "daily-tok"); err != nil {
		t.Fatalf("ResetTenantUsage: %v", err)
	}
	dAfterReset, err := eng.CheckPreFlight(ctx, "daily-tok", "gpt-4o-mini", 10)
	if err != nil || !dAfterReset.Allowed {
		t.Fatalf("expected allowed after reset, got %+v", dAfterReset)
	}

	// 2. Monthly token ceiling (limit 200)
	if err := eng.CommitUsage(ctx, "monthly-tok", "u1", types.TokenUsage{Model: "gpt-4o-mini", PromptTokens: 100, CompletionTokens: 110}); err != nil {
		t.Fatalf("CommitUsage monthly-tok: %v", err)
	}
	mDec, err := eng.CheckPreFlight(ctx, "monthly-tok", "gpt-4o-mini", 10)
	if err != nil || mDec.Allowed || mDec.Reason != "monthly_tokens" || mDec.Period != "monthly" || !mDec.ResetAt.Equal(expectedMonthlyReset) {
		t.Fatalf("expected monthly_tokens breach with reset=%v, got err=%v dec=%+v", expectedMonthlyReset, err, mDec)
	}

	// 3. Daily USD ceiling (limit $1.00 = ¥150.0): commit 100k output tokens on gpt-4o = $1.00
	if err := eng.CommitUsage(ctx, "daily-usd", "u1", types.TokenUsage{Model: "gpt-4o", PromptTokens: 0, CompletionTokens: 100_000}); err != nil {
		t.Fatalf("CommitUsage daily-usd: %v", err)
	}
	uDec, err := eng.CheckPreFlight(ctx, "daily-usd", "gpt-4o", 1000)
	if err != nil || uDec.Allowed || uDec.Reason != "daily_usd" || uDec.Period != "daily" || math.Abs(uDec.LimitJPY-150.0) > 1e-6 {
		t.Fatalf("expected daily_usd breach with LimitJPY=150, got err=%v dec=%+v", err, uDec)
	}

	// 4. Monthly USD ceiling (limit $2.00 = ¥300.0): commit 200k output tokens on gpt-4o = $2.00
	if err := eng.CommitUsage(ctx, "monthly-usd", "u1", types.TokenUsage{Model: "gpt-4o", PromptTokens: 0, CompletionTokens: 200_000}); err != nil {
		t.Fatalf("CommitUsage monthly-usd: %v", err)
	}
	muDec, err := eng.CheckPreFlight(ctx, "monthly-usd", "gpt-4o", 1000)
	if err != nil || muDec.Allowed || muDec.Reason != "monthly_usd" || muDec.Period != "monthly" || !muDec.ResetAt.Equal(expectedMonthlyReset) || math.Abs(muDec.LimitJPY-300.0) > 1e-6 {
		t.Fatalf("expected monthly_usd breach, got err=%v dec=%+v", err, muDec)
	}

	// Concurrent pre-flight & commit stress test under -race.
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = eng.CheckPreFlight(ctx, "daily-tok", "gpt-4o-mini", 1)
			_ = eng.CommitUsage(ctx, "daily-tok", "u1", types.TokenUsage{Model: "gpt-4o-mini", PromptTokens: 1, CompletionTokens: 1})
		}()
	}
	wg.Wait()
}
