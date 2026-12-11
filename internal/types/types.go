package types

import (
	"context"
	"net/http"
	"time"
)

// ActionStatus categorizes how GateKeep handled a proxied request.
type ActionStatus string

const (
	ActionAllowed       ActionStatus = "allowed"
	ActionDLPRedacted   ActionStatus = "dlp_redacted"
	ActionDLPBlocked    ActionStatus = "dlp_blocked"
	ActionQuotaExceeded ActionStatus = "quota_exceeded"
	ActionBreakerTripped ActionStatus = "breaker_tripped"
	ActionRBACDenied    ActionStatus = "rbac_denied"
	ActionAuthFailed    ActionStatus = "auth_failed"
	ActionUpstreamError ActionStatus = "upstream_error"
)

// Principal represents an authenticated caller flowing through the proxy pipeline.
type Principal struct {
	UserID     string `json:"user_id"`
	TenantID   string `json:"tenant_id"`
	Role       string `json:"role"`        // admin | developer | viewer
	AuthMethod string `json:"auth_method"` // api_key | jwt | cookie | oidc | anonymous
	KeyID      string `json:"key_id,omitempty"`
}

// APIKeyRecord represents a persisted API key (only SHA-256 hash is stored).
type APIKeyRecord struct {
	ID         string     `json:"id"`
	Label      string     `json:"label"`
	KeyPrefix  string     `json:"key_prefix"`
	KeyHash    string     `json:"-"` // Hex-encoded SHA-256 digest; never serialized to JSON
	UserID     string     `json:"user_id"`
	TenantID   string     `json:"tenant_id"`
	Role       string     `json:"role"`
	Revoked    bool       `json:"revoked"`
	CreatedAt  time.Time  `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
}

// LocalUserRecord represents a local username/bcrypt-hashed user stored in SQLite.
type LocalUserRecord struct {
	Username     string    `json:"username"`
	PasswordHash string    `json:"-"`
	Role         string    `json:"role"`
	TenantID     string    `json:"tenant_id"`
	CreatedAt    time.Time `json:"created_at"`
}

// DLPFinding records a matched sensitive pattern (never storing the raw secret).
type DLPFinding struct {
	RuleID        string `json:"rule_id"`
	RuleName      string `json:"rule_name"`
	Category      string `json:"category"`
	Count         int    `json:"count"`
	MaskedSample  string `json:"masked_sample"` // e.g., "sk-proj-***...***9a" -> "[REDACTED:OPENAI_KEY]"
	Replacement   string `json:"replacement"`
}

// DLPScanResult is the outcome of scanning a request body.
type DLPScanResult struct {
	Modified        bool         `json:"modified"`
	Blocked         bool         `json:"blocked"`
	Mode            string       `json:"mode"` // redact | block | audit_only
	SanitizedBody   []byte       `json:"-"`
	OriginalPreview string       `json:"original_preview"` // Safe pre-masked summary (secrets partially obfuscated, never raw!)
	RedactedPreview string       `json:"redacted_preview"` // Post-redaction preview containing [REDACTED:...]
	Findings        []DLPFinding `json:"findings"`
}

// BreakerDecision indicates whether the AI Agent Runaway Circuit Breaker tripped.
type BreakerDecision struct {
	Allowed         bool      `json:"allowed"`
	Reason          string    `json:"reason,omitempty"` // identical_loop | burst_rate | circuit_open
	StreakCount     int       `json:"streak_count"`
	Threshold       int       `json:"threshold"`
	PromptHash      string    `json:"prompt_hash,omitempty"`
	RetryAfterSec   int       `json:"retry_after_seconds,omitempty"`
	CooldownUntil   time.Time `json:"cooldown_until,omitempty"`
}

// RBACDecision indicates whether role-based access control & RPM limiter permitted the request.
type RBACDecision struct {
	Allowed       bool   `json:"allowed"`
	Reason        string `json:"reason,omitempty"` // prefix_denied | method_denied | model_denied | rpm_exceeded
	StatusCode    int    `json:"status_code"`      // 403 or 429
	RetryAfterSec int    `json:"retry_after_seconds,omitempty"`
}

// QuotaDecision is returned by pre-flight budget check.
type QuotaDecision struct {
	Allowed          bool      `json:"allowed"`
	Reason           string    `json:"reason,omitempty"` // daily_tokens | monthly_tokens | daily_usd | monthly_usd
	Period           string    `json:"period,omitempty"` // daily | monthly
	CurrentTokens    int64     `json:"current_tokens"`
	LimitTokens      int64     `json:"limit_tokens"`
	CurrentUSD       float64   `json:"current_usd"`
	LimitUSD         float64   `json:"limit_usd"`
	CurrentJPY       float64   `json:"current_jpy"`
	LimitJPY         float64   `json:"limit_jpy"`
	ResetAt          time.Time `json:"reset_at"`
}

// TokenUsage represents extracted or estimated LLM token consumption & cost.
type TokenUsage struct {
	Model            string  `json:"model"`
	PromptTokens     int64   `json:"prompt_tokens"`
	CompletionTokens int64   `json:"completion_tokens"`
	TotalTokens      int64   `json:"total_tokens"`
	CostUSD          float64 `json:"cost_usd"`
	CostJPY          float64 `json:"cost_jpy"`
	IsEstimated      bool    `json:"is_estimated"`
	IsStreaming      bool    `json:"is_streaming"`
}

// TenantRecord holds configured quota limits and live accumulated usage.
type TenantRecord struct {
	ID                string    `json:"id"`
	Name              string    `json:"name"`
	DailyTokenLimit   int64     `json:"daily_token_limit"`
	MonthlyTokenLimit int64     `json:"monthly_token_limit"`
	DailyUSDLimit     float64   `json:"daily_usd_limit"`
	MonthlyUSDLimit   float64   `json:"monthly_usd_limit"`
	DailyTokensUsed   int64     `json:"daily_tokens_used"`
	MonthlyTokensUsed int64     `json:"monthly_tokens_used"`
	DailyUSDUsed      float64   `json:"daily_usd_used"`
	MonthlyUSDUsed    float64   `json:"monthly_usd_used"`
	DailyJPYUsed      float64   `json:"daily_jpy_used"`
	MonthlyJPYUsed    float64   `json:"monthly_jpy_used"`
	DailyJPYLimit     float64   `json:"daily_jpy_limit"`
	MonthlyJPYLimit   float64   `json:"monthly_jpy_limit"`
	BreakerOpen       bool      `json:"breaker_open"`
	DailyResetAt      time.Time `json:"daily_reset_at"`
	MonthlyResetAt    time.Time `json:"monthly_reset_at"`
}

// AuditEvent is persisted to SQLite and broadcast live over /admin/ws/events.
type AuditEvent struct {
	ID              string       `json:"id"`
	Timestamp       time.Time    `json:"timestamp"`
	RequestID       string       `json:"request_id"`
	TenantID        string       `json:"tenant_id"`
	UserID          string       `json:"user_id"`
	Role            string       `json:"role"`
	AuthMethod      string       `json:"auth_method"`
	Method          string       `json:"method"`
	Path            string       `json:"path"`
	Upstream        string       `json:"upstream"`
	Model           string       `json:"model"`
	StatusCode      int          `json:"status_code"`
	Action          ActionStatus `json:"action"`
	BlockReason     string       `json:"block_reason,omitempty"`
	PromptTokens    int64        `json:"prompt_tokens"`
	CompletionTokens int64       `json:"completion_tokens"`
	TotalTokens     int64        `json:"total_tokens"`
	CostUSD         float64      `json:"cost_usd"`
	CostJPY         float64      `json:"cost_jpy"`
	LatencyMs       float64      `json:"latency_ms"`
	IsStreaming     bool         `json:"is_streaming"`
	DLPFindings     []DLPFinding `json:"dlp_findings,omitempty"`
	OriginalPreview string       `json:"original_preview,omitempty"`
	RedactedPreview string       `json:"redacted_preview,omitempty"`
	ClientIP        string       `json:"client_ip"`
}

// AuditFilter controls paginated audit log retrieval and CSV/JSON export.
type AuditFilter struct {
	Action   string
	TenantID string
	Search   string
	Limit    int
	Offset   int
}

// TimeseriesPoint feeds the ECharts traffic & cost timeline chart.
type TimeseriesPoint struct {
	Bucket          string  `json:"bucket"`
	Requests        int64   `json:"requests"`
	BlockedRequests int64   `json:"blocked_requests"`
	DLPRedacted     int64   `json:"dlp_redacted"`
	Tokens          int64   `json:"tokens"`
	CostUSD         float64 `json:"cost_usd"`
	CostJPY         float64 `json:"cost_jpy"`
	AvgLatencyMs    float64 `json:"avg_latency_ms"`
}

// ModelUsageStat feeds the ECharts model distribution chart.
type ModelUsageStat struct {
	Model    string  `json:"model"`
	Requests int64   `json:"requests"`
	Tokens   int64   `json:"tokens"`
	CostUSD  float64 `json:"cost_usd"`
	CostJPY  float64 `json:"cost_jpy"`
}

// DashboardStats summarizes KPIs for the Overview tab.
type DashboardStats struct {
	TotalRequests       int64             `json:"total_requests"`
	AllowedRequests     int64             `json:"allowed_requests"`
	BlockedRequests     int64             `json:"blocked_requests"`
	DLPRedactedCount    int64             `json:"dlp_redacted_count"`
	DLPBlockedCount     int64             `json:"dlp_blocked_count"`
	BreakerTrippedCount int64             `json:"breaker_tripped_count"`
	QuotaExceededCount  int64             `json:"quota_exceeded_count"`
	RBACDeniedCount     int64             `json:"rbac_denied_count"`
	AuthFailedCount     int64             `json:"auth_failed_count"`
	TotalTokens         int64             `json:"total_tokens"`
	TotalCostUSD        float64           `json:"total_cost_usd"`
	TotalCostJPY        float64           `json:"total_cost_jpy"`
	AvgLatencyMs        float64           `json:"avg_latency_ms"`
	P95LatencyMs        float64           `json:"p95_latency_ms"`
	USDToJPY            float64           `json:"usd_to_jpy"`
	Timeseries          []TimeseriesPoint `json:"timeseries"`
	ModelBreakdown      []ModelUsageStat  `json:"model_breakdown"`
}

// --- Clean Component Interfaces for Zero-Collision Modular Assembly ---

type Store interface {
	Close() error
	// Tenants & Usage Ledger
	UpsertTenant(ctx context.Context, t TenantRecord) error
	ListTenants(ctx context.Context, usdToJPY float64) ([]TenantRecord, error)
	GetTenant(ctx context.Context, tenantID string, usdToJPY float64) (*TenantRecord, error)
	UpdateTenantQuota(ctx context.Context, tenantID string, dailyTokens, monthlyTokens int64, dailyUSD, monthlyUSD float64) error
	RecordUsage(ctx context.Context, tenantID, userID, model string, promptTokens, completionTokens int64, costUSD float64) error
	ResetTenantUsage(ctx context.Context, tenantID string) error

	// API Keys
	UpsertBootstrapKey(ctx context.Context, rec APIKeyRecord) error
	CreateAPIKey(ctx context.Context, rec APIKeyRecord) error
	ListAPIKeys(ctx context.Context) ([]APIKeyRecord, error)
	LookupAPIKeyByHash(ctx context.Context, sha256Hex string) (*APIKeyRecord, error)
	TouchAPIKey(ctx context.Context, keyID string) error
	RevokeAPIKey(ctx context.Context, keyID string) error

	// Local Users
	UpsertLocalUser(ctx context.Context, u LocalUserRecord) error
	GetLocalUser(ctx context.Context, username string) (*LocalUserRecord, error)

	// Audit & Analytics
	InsertAuditEvent(ctx context.Context, ev AuditEvent) error
	ListAuditEvents(ctx context.Context, filter AuditFilter) ([]AuditEvent, int64, error)
	GetDashboardStats(ctx context.Context, usdToJPY float64) (*DashboardStats, error)
}

type Authenticator interface {
	AuthenticateRequest(r *http.Request) (*Principal, error)
	LoginLocal(ctx context.Context, username, password string) (token string, principal *Principal, err error)
	IssueAPIKey(ctx context.Context, label, userID, tenantID, role string) (plaintextKey string, record *APIKeyRecord, err error)
	StartOIDCLogin(w http.ResponseWriter, r *http.Request)
	HandleOIDCCallback(w http.ResponseWriter, r *http.Request)
}

type RBACEngine interface {
	Authorize(p *Principal, method, path, model string) RBACDecision
}

type DLPEngine interface {
	ScanAndProcess(body []byte, contentType string) DLPScanResult
}

type CircuitBreaker interface {
	Allow(tenantID, userID, path string, canonicalPayload []byte) BreakerDecision
	ResetTenant(tenantID string)
	IsTenantOpen(tenantID string) bool
}

type QuotaEngine interface {
	CheckPreFlight(ctx context.Context, tenantID, model string, estimatedPromptTokens int64) (QuotaDecision, error)
	CalculateCost(model string, promptTokens, completionTokens int64) (costUSD float64, costJPY float64)
	CommitUsage(ctx context.Context, tenantID, userID string, usage TokenUsage) error
}

type EventBroadcaster interface {
	BroadcastAudit(ev AuditEvent)
}
