package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
	"golang.org/x/crypto/bcrypt"
)

func sampleConfigForStoreTest() *config.Config {
	raw := []byte(`
version: "1.0"
currency:
  usd_to_jpy: 150.0
auth:
  enabled: true
  jwt_secret: "test-jwt-secret-minimum-32-characters!!"
  local_users:
    - username: "admin"
      bootstrap_password: "secret-password-2026"
      role: "admin"
      tenant_id: "engineering"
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
tenants:
  - id: "engineering"
    name: "Engineering"
    daily_token_limit: 100000
    monthly_token_limit: 1000000
    daily_usd_limit: 10.0
    monthly_usd_limit: 100.0
bootstrap_keys:
  - label: "Dev Key"
    raw_key: "gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98"
    user_id: "alice@example.com"
    tenant_id: "engineering"
    role: "developer"
`)
	cfg, err := config.ParseAndValidate(raw)
	if err != nil {
		panic(err)
	}
	return cfg
}

func TestOpenWALAndBootstrapPersistence(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "nested", "dir", "gatekeep.db")

	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	// Verify WAL journal_mode is active on file-backed SQLite database.
	var journalMode string
	if err := st.db.QueryRow(`PRAGMA journal_mode;`).Scan(&journalMode); err != nil {
		t.Fatalf("query journal_mode: %v", err)
	}
	if journalMode != "wal" {
		t.Fatalf("expected WAL journal_mode, got %q", journalMode)
	}

	cfg := sampleConfigForStoreTest()
	if err := BootstrapFromConfig(ctx, st, cfg); err != nil {
		t.Fatalf("BootstrapFromConfig failed: %v", err)
	}

	// Verify tenant seeded.
	tenant, err := st.GetTenant(ctx, "engineering", 150.0)
	if err != nil {
		t.Fatalf("GetTenant: %v", err)
	}
	if tenant.DailyTokenLimit != 100000 || tenant.DailyJPYLimit != 1500.0 {
		t.Fatalf("unexpected tenant record: %+v", tenant)
	}

	// Verify local user password hashed with bcrypt (never plaintext).
	lu, err := st.GetLocalUser(ctx, "admin")
	if err != nil {
		t.Fatalf("GetLocalUser: %v", err)
	}
	if lu.PasswordHash == "secret-password-2026" {
		t.Fatal("password stored in plaintext!")
	}
	if err := bcrypt.CompareHashAndPassword([]byte(lu.PasswordHash), []byte("secret-password-2026")); err != nil {
		t.Fatalf("bcrypt verification failed: %v", err)
	}

	// Verify bootstrap API key stored only as SHA-256 hex digest + 12-char prefix.
	rawKey := "gk_live_dev_demo_9f8e7d6c5b4a3210fedcba98"
	sum := sha256.Sum256([]byte(rawKey))
	expectedHash := hex.EncodeToString(sum[:])

	keys, err := st.ListAPIKeys(ctx)
	if err != nil {
		t.Fatalf("ListAPIKeys: %v", err)
	}
	if len(keys) != 1 {
		t.Fatalf("expected 1 bootstrap key, got %d", len(keys))
	}
	if keys[0].KeyPrefix != "gk_live_dev_" {
		t.Fatalf("expected 12-char prefix 'gk_live_dev_', got %q", keys[0].KeyPrefix)
	}
	if keys[0].KeyHash != expectedHash {
		t.Fatalf("expected hash %s, got %s", expectedHash, keys[0].KeyHash)
	}

	// Verify quota update survives re-running BootstrapFromConfig.
	if err := st.UpdateTenantQuota(ctx, "engineering", 250000, 2000000, 25.0, 200.0); err != nil {
		t.Fatalf("UpdateTenantQuota: %v", err)
	}
	if err := BootstrapFromConfig(ctx, st, cfg); err != nil {
		t.Fatalf("re-run BootstrapFromConfig: %v", err)
	}
	updated, err := st.GetTenant(ctx, "engineering", 150.0)
	if err != nil {
		t.Fatalf("GetTenant after re-bootstrap: %v", err)
	}
	if updated.DailyTokenLimit != 250000 {
		t.Fatalf("expected updated quota 250000 to be preserved, got %d", updated.DailyTokenLimit)
	}
}

func TestUsageLedgerAndDashboardStatsAndSQLInjectionSafety(t *testing.T) {
	ctx := context.Background()
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	if err := st.UpsertTenant(ctx, types.TenantRecord{
		ID:                "t1",
		Name:              "Tenant 1",
		DailyTokenLimit:   1000,
		MonthlyTokenLimit: 5000,
		DailyUSDLimit:     1.0,
		MonthlyUSDLimit:   5.0,
	}); err != nil {
		t.Fatalf("UpsertTenant: %v", err)
	}

	// Concurrent usage recording + audit event writes to verify -race safety.
	var wg sync.WaitGroup
	baseTime := time.Now().UTC().Truncate(time.Minute)
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if err := st.RecordUsage(ctx, "t1", "u1", "gpt-4o", 10, 20, 0.05); err != nil {
				t.Errorf("RecordUsage: %v", err)
			}
			action := types.ActionAllowed
			if idx == 0 {
				action = types.ActionDLPRedacted
			} else if idx == 1 {
				action = types.ActionDLPBlocked
			} else if idx == 2 {
				action = types.ActionBreakerTripped
			} else if idx == 3 {
				action = types.ActionQuotaExceeded
			} else if idx == 4 {
				action = types.ActionRBACDenied
			} else if idx == 5 {
				action = types.ActionAuthFailed
			}
			err := st.InsertAuditEvent(ctx, types.AuditEvent{
				ID:               fmt.Sprintf("ev-%02d", idx),
				Timestamp:        baseTime.Add(-time.Duration(idx%5)*time.Minute + time.Duration(idx)*time.Millisecond),
				RequestID:        fmt.Sprintf("req-%d", idx),
				TenantID:         "t1",
				UserID:           "alice'; DROP TABLE audit_logs;--",
				Role:             "developer",
				AuthMethod:       "api_key",
				Method:           "POST",
				Path:             "/v1/chat/completions",
				Upstream:         "openai",
				Model:            "gpt-4o",
				StatusCode:       200,
				Action:           action,
				PromptTokens:     10,
				CompletionTokens: 20,
				TotalTokens:      30,
				CostUSD:          0.05,
				CostJPY:          7.5,
				LatencyMs:        float64(idx + 1), // 1..20ms -> P95 of 20 items is index ceil(19)-1 = 18 -> 19ms
				DLPFindings: []types.DLPFinding{
					{RuleID: "OPENAI_KEY", RuleName: "OpenAI", Category: "secret", Count: 1, MaskedSample: "sk-p••••1100", Replacement: "[REDACTED:OPENAI_KEY]"},
				},
			})
			if err != nil {
				t.Errorf("InsertAuditEvent: %v", err)
			}
		}(i)
	}
	wg.Wait()

	ten, err := st.GetTenant(ctx, "t1", 150.0)
	if err != nil {
		t.Fatalf("GetTenant: %v", err)
	}
	if ten.DailyTokensUsed != 600 || ten.MonthlyTokensUsed != 600 {
		t.Fatalf("expected 600 tokens used, got daily=%d monthly=%d", ten.DailyTokensUsed, ten.MonthlyTokensUsed)
	}

	// Parameterized search filter with SQL injection metacharacters.
	evs, total, err := st.ListAuditEvents(ctx, types.AuditFilter{
		TenantID: "t1",
		Search:   "DROP TABLE audit_logs;--",
		Limit:    10,
	})
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	if total != 20 || len(evs) != 10 {
		t.Fatalf("expected total=20 len=10, got total=%d len=%d", total, len(evs))
	}

	stats, err := st.GetDashboardStats(ctx, 150.0)
	if err != nil {
		t.Fatalf("GetDashboardStats: %v", err)
	}
	if stats.TotalRequests != 20 || stats.AllowedRequests != 15 || stats.BlockedRequests != 5 {
		t.Fatalf("unexpected counts: %+v", stats)
	}
	if stats.DLPRedactedCount != 1 || stats.DLPBlockedCount != 1 || stats.BreakerTrippedCount != 1 ||
		stats.QuotaExceededCount != 1 || stats.RBACDeniedCount != 1 || stats.AuthFailedCount != 1 {
		t.Fatalf("unexpected breakdown counts: %+v", stats)
	}
	if stats.P95LatencyMs != 19.0 {
		t.Fatalf("expected P95 latency 19.0ms, got %v", stats.P95LatencyMs)
	}
	if len(stats.Timeseries) != 20 {
		t.Fatalf("expected 20 timeseries points, got %d", len(stats.Timeseries))
	}
	if len(stats.ModelBreakdown) != 1 || stats.ModelBreakdown[0].Model != "gpt-4o" {
		t.Fatalf("unexpected model breakdown: %+v", stats.ModelBreakdown)
	}

	// Reset usage ledger.
	if err := st.ResetTenantUsage(ctx, "t1"); err != nil {
		t.Fatalf("ResetTenantUsage: %v", err)
	}
	tenAfter, err := st.GetTenant(ctx, "t1", 150.0)
	if err != nil {
		t.Fatalf("GetTenant after reset: %v", err)
	}
	if tenAfter.DailyTokensUsed != 0 || tenAfter.DailyUSDUsed != 0 {
		t.Fatalf("expected reset usage 0, got %+v", tenAfter)
	}
}
