package breaker

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"sync"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

const (
	maxTrackedTenants = 1024
	maxUsersPerTenant = 2048
)

type callEntry struct {
	ts         time.Time
	promptHash string
}

type userCircuit struct {
	openUntil time.Time
	calls     []callEntry
}

type tenantCircuit struct {
	openUntil time.Time
	users     map[string]*userCircuit
}

// Engine implements types.CircuitBreaker detecting identical prompt/tool loops and short-window request bursts.
type Engine struct {
	cfgMgr *config.Manager
	nowFn  func() time.Time

	mu      sync.Mutex
	tenants map[string]*tenantCircuit
}

var _ types.CircuitBreaker = (*Engine)(nil)

// NewEngine creates a thread-safe runaway AI agent circuit breaker.
func NewEngine(cfgMgr *config.Manager) *Engine {
	return &Engine{
		cfgMgr:  cfgMgr,
		nowFn:   time.Now,
		tenants: make(map[string]*tenantCircuit),
	}
}

// Allow evaluates whether the request triggers or hits an open circuit breaker.
func (e *Engine) Allow(tenantID, userID, reqPath string, canonicalPayload []byte) types.BreakerDecision {
	cfg := e.cfgMgr.Get()
	shortHash := computePromptHash(reqPath, canonicalPayload)

	identicalThreshold := cfg.Breaker.IdenticalThreshold
	if identicalThreshold <= 0 {
		identicalThreshold = 5
	}
	if !cfg.Breaker.Enabled {
		return types.BreakerDecision{
			Allowed:    true,
			Threshold:  identicalThreshold,
			PromptHash: shortHash,
		}
	}

	windowDur := time.Duration(maxInt(cfg.Breaker.WindowSeconds, 1)) * time.Second
	burstWinDur := time.Duration(maxInt(cfg.Breaker.BurstWindowSeconds, 1)) * time.Second
	cooldownDur := time.Duration(maxInt(cfg.Breaker.CooldownSeconds, 1)) * time.Second
	cooldownSec := maxInt(cfg.Breaker.CooldownSeconds, 1)
	burstMax := cfg.Breaker.BurstMaxRequests
	if burstMax <= 0 {
		burstMax = 40
	}

	if tenantID == "" {
		tenantID = "default"
	}
	if userID == "" {
		userID = "anonymous"
	}

	now := e.nowFn().UTC()

	e.mu.Lock()
	defer e.mu.Unlock()

	tc, ok := e.tenants[tenantID]
	if !ok {
		if len(e.tenants) >= maxTrackedTenants {
			for k, oldTC := range e.tenants {
				if !now.Before(oldTC.openUntil) {
					delete(e.tenants, k)
					break
				}
			}
		}
		tc = &tenantCircuit{
			users: make(map[string]*userCircuit),
		}
		e.tenants[tenantID] = tc
	}
	uc, ok := tc.users[userID]
	if !ok {
		if len(tc.users) >= maxUsersPerTenant {
			maxH := windowDur
			if burstWinDur > maxH {
				maxH = burstWinDur
			}
			cut := now.Add(-maxH)
			for uKey, oldUC := range tc.users {
				if !now.Before(oldUC.openUntil) && (len(oldUC.calls) == 0 || !oldUC.calls[len(oldUC.calls)-1].ts.After(cut)) {
					delete(tc.users, uKey)
				}
			}
			if len(tc.users) >= maxUsersPerTenant {
				for uKey := range tc.users {
					delete(tc.users, uKey)
					break
				}
			}
		}
		uc = &userCircuit{}
		tc.users[userID] = uc
	}

	// Check active cooldown on user or tenant.
	activeOpenUntil := uc.openUntil
	if tc.openUntil.After(activeOpenUntil) {
		activeOpenUntil = tc.openUntil
	}
	if now.Before(activeOpenUntil) {
		retrySec := int(math.Ceil(activeOpenUntil.Sub(now).Seconds()))
		if retrySec < 1 {
			retrySec = 1
		}
		return types.BreakerDecision{
			Allowed:       false,
			Reason:        "circuit_open",
			Threshold:     identicalThreshold,
			PromptHash:    shortHash,
			RetryAfterSec: retrySec,
			CooldownUntil: activeOpenUntil,
		}
	}

	// Prune timestamps older than max(WindowSeconds, BurstWindowSeconds).
	maxHorizon := windowDur
	if burstWinDur > maxHorizon {
		maxHorizon = burstWinDur
	}
	pruneCutoff := now.Add(-maxHorizon)
	kept := uc.calls[:0]
	for _, entry := range uc.calls {
		if entry.ts.After(pruneCutoff) {
			kept = append(kept, entry)
		}
	}
	uc.calls = kept

	// Count identical PromptHash calls within WindowSeconds (including current request)
	// and total calls within BurstWindowSeconds (including current request).
	identicalCutoff := now.Add(-windowDur)
	burstCutoff := now.Add(-burstWinDur)
	identicalCount := 1
	burstCount := 1

	for _, entry := range uc.calls {
		if !entry.ts.Before(identicalCutoff) && entry.promptHash == shortHash {
			identicalCount++
		}
		if !entry.ts.Before(burstCutoff) {
			burstCount++
		}
	}

	if identicalCount >= identicalThreshold {
		openUntil := now.Add(cooldownDur)
		uc.openUntil = openUntil
		uc.calls = nil
		return types.BreakerDecision{
			Allowed:       false,
			Reason:        "identical_loop",
			StreakCount:   identicalCount,
			Threshold:     identicalThreshold,
			PromptHash:    shortHash,
			RetryAfterSec: cooldownSec,
			CooldownUntil: openUntil,
		}
	}

	if burstCount > burstMax {
		openUntil := now.Add(cooldownDur)
		uc.openUntil = openUntil
		uc.calls = nil
		return types.BreakerDecision{
			Allowed:       false,
			Reason:        "burst_rate",
			StreakCount:   identicalCount,
			Threshold:     burstMax,
			PromptHash:    shortHash,
			RetryAfterSec: cooldownSec,
			CooldownUntil: openUntil,
		}
	}

	uc.calls = append(uc.calls, callEntry{
		ts:         now,
		promptHash: shortHash,
	})

	return types.BreakerDecision{
		Allowed:     true,
		StreakCount: identicalCount,
		Threshold:   identicalThreshold,
		PromptHash:  shortHash,
	}
}

// ResetTenant clears all sliding windows and open circuit states for the given tenant.
func (e *Engine) ResetTenant(tenantID string) {
	if tenantID == "" {
		tenantID = "default"
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	delete(e.tenants, tenantID)
}

// IsTenantOpen reports whether any user/agent circuit within tenantID is currently tripped open.
func (e *Engine) IsTenantOpen(tenantID string) bool {
	cfg := e.cfgMgr.Get()
	if !cfg.Breaker.Enabled {
		return false
	}
	if tenantID == "" {
		tenantID = "default"
	}
	now := e.nowFn().UTC()

	e.mu.Lock()
	defer e.mu.Unlock()

	tc, ok := e.tenants[tenantID]
	if !ok {
		return false
	}
	if now.Before(tc.openUntil) {
		return true
	}
	for _, uc := range tc.users {
		if now.Before(uc.openUntil) {
			return true
		}
	}
	return false
}

func computePromptHash(reqPath string, payload []byte) string {
	normalized := normalizePayload(payload)
	h := sha256.New()
	_, _ = h.Write([]byte(reqPath))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write(normalized)
	sum := h.Sum(nil)
	return hex.EncodeToString(sum)[:16]
}

func normalizePayload(raw []byte) []byte {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	if trimmed[0] == '{' || trimmed[0] == '[' {
		var compact bytes.Buffer
		compact.Grow(len(trimmed))
		if err := json.Compact(&compact, trimmed); err == nil {
			return compact.Bytes()
		}
	}
	return trimmed
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
