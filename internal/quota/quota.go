package quota

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/gatekeep-oss/gatekeep/internal/config"
	"github.com/gatekeep-oss/gatekeep/internal/types"
)

// Engine implements types.QuotaEngine enforcing daily and monthly token and USD/JPY monetary ceilings.
type Engine struct {
	cfgMgr *config.Manager
	store  types.Store
	nowFn  func() time.Time
}

var _ types.QuotaEngine = (*Engine)(nil)

// NewEngine creates a token & monetary quota enforcement engine backed by SQLite usage ledgers.
func NewEngine(cfgMgr *config.Manager, st types.Store) *Engine {
	return &Engine{
		cfgMgr: cfgMgr,
		store:  st,
		nowFn:  time.Now,
	}
}

// CalculateCost computes USD and JPY cost for a model's prompt and completion token counts.
func (e *Engine) CalculateCost(model string, promptTokens, completionTokens int64) (costUSD float64, costJPY float64) {
	cfg := e.cfgMgr.Get()
	pricing := resolveModelPricing(cfg.Models, model)

	if promptTokens < 0 {
		promptTokens = 0
	}
	if completionTokens < 0 {
		completionTokens = 0
	}

	costUSD = (float64(promptTokens)/1_000_000.0)*pricing.InputUSDPer1M +
		(float64(completionTokens)/1_000_000.0)*pricing.OutputUSDPer1M

	rate := cfg.Currency.USDToJPY
	if rate <= 0 {
		rate = 150.0
	}
	costJPY = costUSD * rate
	return costUSD, costJPY
}

// CheckPreFlight verifies tenant daily & monthly token and USD/JPY ceilings prior to upstream dispatch.
func (e *Engine) CheckPreFlight(ctx context.Context, tenantID, model string, estimatedPromptTokens int64) (types.QuotaDecision, error) {
	cfg := e.cfgMgr.Get()
	rate := cfg.Currency.USDToJPY
	if rate <= 0 {
		rate = 150.0
	}
	if estimatedPromptTokens < 0 {
		estimatedPromptTokens = 0
	}

	now := e.nowFn().UTC()
	dailyReset := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, time.UTC)
	monthlyReset := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)

	t, err := e.store.GetTenant(ctx, tenantID, rate)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			return types.QuotaDecision{}, err
		}
		t = findConfiguredTenantFallback(cfg.Tenants, tenantID, rate, dailyReset, monthlyReset)
		if t == nil {
			return types.QuotaDecision{
				Allowed: true,
				ResetAt: dailyReset,
			}, nil
		}
	}
	if t == nil {
		return types.QuotaDecision{
			Allowed: true,
			ResetAt: dailyReset,
		}, nil
	}

	estUSD, _ := e.CalculateCost(model, estimatedPromptTokens, 0)

	// 1. Daily token ceiling
	if t.DailyTokenLimit > 0 && (t.DailyTokensUsed >= t.DailyTokenLimit || t.DailyTokensUsed+estimatedPromptTokens > t.DailyTokenLimit) {
		return types.QuotaDecision{
			Allowed:       false,
			Reason:        "daily_tokens",
			Period:        "daily",
			CurrentTokens: t.DailyTokensUsed,
			LimitTokens:   t.DailyTokenLimit,
			CurrentUSD:    t.DailyUSDUsed,
			LimitUSD:      t.DailyUSDLimit,
			CurrentJPY:    t.DailyUSDUsed * rate,
			LimitJPY:      t.DailyUSDLimit * rate,
			ResetAt:       dailyReset,
		}, nil
	}

	// 2. Monthly token ceiling
	if t.MonthlyTokenLimit > 0 && (t.MonthlyTokensUsed >= t.MonthlyTokenLimit || t.MonthlyTokensUsed+estimatedPromptTokens > t.MonthlyTokenLimit) {
		return types.QuotaDecision{
			Allowed:       false,
			Reason:        "monthly_tokens",
			Period:        "monthly",
			CurrentTokens: t.MonthlyTokensUsed,
			LimitTokens:   t.MonthlyTokenLimit,
			CurrentUSD:    t.MonthlyUSDUsed,
			LimitUSD:      t.MonthlyUSDLimit,
			CurrentJPY:    t.MonthlyUSDUsed * rate,
			LimitJPY:      t.MonthlyUSDLimit * rate,
			ResetAt:       monthlyReset,
		}, nil
	}

	// 3. Daily USD ceiling
	if t.DailyUSDLimit > 0 && (t.DailyUSDUsed >= t.DailyUSDLimit || (estUSD > 0 && t.DailyUSDUsed+estUSD > t.DailyUSDLimit)) {
		return types.QuotaDecision{
			Allowed:       false,
			Reason:        "daily_usd",
			Period:        "daily",
			CurrentTokens: t.DailyTokensUsed,
			LimitTokens:   t.DailyTokenLimit,
			CurrentUSD:    t.DailyUSDUsed,
			LimitUSD:      t.DailyUSDLimit,
			CurrentJPY:    t.DailyUSDUsed * rate,
			LimitJPY:      t.DailyUSDLimit * rate,
			ResetAt:       dailyReset,
		}, nil
	}

	// 4. Monthly USD ceiling
	if t.MonthlyUSDLimit > 0 && (t.MonthlyUSDUsed >= t.MonthlyUSDLimit || (estUSD > 0 && t.MonthlyUSDUsed+estUSD > t.MonthlyUSDLimit)) {
		return types.QuotaDecision{
			Allowed:       false,
			Reason:        "monthly_usd",
			Period:        "monthly",
			CurrentTokens: t.MonthlyTokensUsed,
			LimitTokens:   t.MonthlyTokenLimit,
			CurrentUSD:    t.MonthlyUSDUsed,
			LimitUSD:      t.MonthlyUSDLimit,
			CurrentJPY:    t.MonthlyUSDUsed * rate,
			LimitJPY:      t.MonthlyUSDLimit * rate,
			ResetAt:       monthlyReset,
		}, nil
	}

	return types.QuotaDecision{
		Allowed:       true,
		CurrentTokens: t.DailyTokensUsed,
		LimitTokens:   t.DailyTokenLimit,
		CurrentUSD:    t.DailyUSDUsed,
		LimitUSD:      t.DailyUSDLimit,
		CurrentJPY:    t.DailyUSDUsed * rate,
		LimitJPY:      t.DailyUSDLimit * rate,
		ResetAt:       dailyReset,
	}, nil
}

// CommitUsage records post-response prompt and completion token usage and USD cost to the SQLite ledger.
func (e *Engine) CommitUsage(ctx context.Context, tenantID, userID string, usage types.TokenUsage) error {
	costUSD := usage.CostUSD
	if costUSD <= 0 && (usage.PromptTokens > 0 || usage.CompletionTokens > 0) {
		costUSD, _ = e.CalculateCost(usage.Model, usage.PromptTokens, usage.CompletionTokens)
	}
	return e.store.RecordUsage(ctx, tenantID, userID, usage.Model, usage.PromptTokens, usage.CompletionTokens, costUSD)
}

func resolveModelPricing(models map[string]config.ModelPricing, model string) config.ModelPricing {
	if len(models) == 0 {
		return config.ModelPricing{InputUSDPer1M: 1.0, OutputUSDPer1M: 3.0}
	}
	trimmed := strings.TrimSpace(model)
	if trimmed != "" {
		if p, ok := models[trimmed]; ok {
			return p
		}
		lower := strings.ToLower(trimmed)
		for k, p := range models {
			if strings.ToLower(k) == lower {
				return p
			}
		}
		// Longest prefix match (e.g. "gpt-4o-mini-2024-07-18" matches "gpt-4o-mini" ahead of "gpt-4o").
		var bestKey string
		var bestPricing config.ModelPricing
		for k, p := range models {
			if k == "default" || k == "" {
				continue
			}
			kl := strings.ToLower(k)
			if strings.HasPrefix(lower, kl) && len(kl) > len(bestKey) {
				bestKey = kl
				bestPricing = p
			}
		}
		if bestKey != "" {
			return bestPricing
		}
	}
	if def, ok := models["default"]; ok {
		return def
	}
	return config.ModelPricing{}
}

func findConfiguredTenantFallback(tenants []config.TenantConfig, tenantID string, rate float64, dailyReset, monthlyReset time.Time) *types.TenantRecord {
	for _, tc := range tenants {
		if tc.ID == tenantID {
			return &types.TenantRecord{
				ID:                tc.ID,
				Name:              tc.Name,
				DailyTokenLimit:   tc.DailyTokenLimit,
				MonthlyTokenLimit: tc.MonthlyTokenLimit,
				DailyUSDLimit:     tc.DailyUSDLimit,
				MonthlyUSDLimit:   tc.MonthlyUSDLimit,
				DailyJPYLimit:     tc.DailyUSDLimit * rate,
				MonthlyJPYLimit:   tc.MonthlyUSDLimit * rate,
				DailyResetAt:      dailyReset,
				MonthlyResetAt:    monthlyReset,
			}
		}
	}
	return nil
}
