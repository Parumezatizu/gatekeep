package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	_ "modernc.org/sqlite"
)

const tsLayout = "2006-01-02T15:04:05.000000000Z"

// SQLiteStore persists tenants, usage ledgers, API keys, local users, and audit events in SQLite WAL mode.
type SQLiteStore struct {
	db *sql.DB
}

var _ types.Store = (*SQLiteStore)(nil)

// Open initializes the SQLite database at sqlitePath with WAL mode and schema migrations.
func Open(sqlitePath string) (*SQLiteStore, error) {
	if sqlitePath == "" {
		return nil, errors.New("sqlitePath cannot be empty")
	}
	if sqlitePath != ":memory:" && !strings.HasPrefix(sqlitePath, "file:") {
		dir := filepath.Dir(sqlitePath)
		if dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return nil, fmt.Errorf("create sqlite parent directory %q: %w", dir, err)
			}
		}
	}

	db, err := sql.Open("sqlite", sqlitePath)
	if err != nil {
		return nil, fmt.Errorf("open sqlite %q: %w", sqlitePath, err)
	}
	// Single connection eliminates SQLITE_BUSY contention under concurrent goroutines
	// and guarantees connection-scoped PRAGMAs remain active.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	pragmas := []string{
		"PRAGMA journal_mode=WAL;",
		"PRAGMA synchronous=NORMAL;",
		"PRAGMA busy_timeout=5000;",
		"PRAGMA foreign_keys=ON;",
	}
	for _, p := range pragmas {
		if _, err := db.Exec(p); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("exec %s: %w", p, err)
		}
	}
	if sqlitePath != ":memory:" && !strings.HasPrefix(sqlitePath, "file:") {
		_ = os.Chmod(sqlitePath, 0o600)
		_ = os.Chmod(sqlitePath+"-wal", 0o600)
		_ = os.Chmod(sqlitePath+"-shm", 0o600)
	}

	st := &SQLiteStore{db: db}
	if err := st.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}

func (s *SQLiteStore) migrate() error {
	const schema = `
CREATE TABLE IF NOT EXISTS tenants (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	daily_token_limit INTEGER NOT NULL DEFAULT 0,
	monthly_token_limit INTEGER NOT NULL DEFAULT 0,
	daily_usd_limit REAL NOT NULL DEFAULT 0,
	monthly_usd_limit REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_ledger (
	tenant_id TEXT NOT NULL,
	day_bucket TEXT NOT NULL,
	month_bucket TEXT NOT NULL,
	prompt_tokens INTEGER NOT NULL DEFAULT 0,
	completion_tokens INTEGER NOT NULL DEFAULT 0,
	total_tokens INTEGER NOT NULL DEFAULT 0,
	cost_usd REAL NOT NULL DEFAULT 0,
	PRIMARY KEY (tenant_id, day_bucket)
);
CREATE INDEX IF NOT EXISTS idx_usage_ledger_tenant_month ON usage_ledger(tenant_id, month_bucket);

CREATE TABLE IF NOT EXISTS api_keys (
	id TEXT PRIMARY KEY,
	label TEXT NOT NULL,
	key_prefix TEXT NOT NULL,
	key_hash TEXT NOT NULL UNIQUE,
	user_id TEXT NOT NULL,
	tenant_id TEXT NOT NULL,
	role TEXT NOT NULL,
	revoked INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS local_users (
	username TEXT PRIMARY KEY,
	password_hash TEXT NOT NULL,
	role TEXT NOT NULL,
	tenant_id TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
	id TEXT PRIMARY KEY,
	timestamp TEXT NOT NULL,
	minute_bucket TEXT NOT NULL,
	request_id TEXT NOT NULL,
	tenant_id TEXT NOT NULL,
	user_id TEXT NOT NULL,
	role TEXT NOT NULL,
	auth_method TEXT NOT NULL,
	method TEXT NOT NULL,
	path TEXT NOT NULL,
	upstream TEXT NOT NULL,
	model TEXT NOT NULL,
	status_code INTEGER NOT NULL,
	action TEXT NOT NULL,
	block_reason TEXT NOT NULL DEFAULT '',
	prompt_tokens INTEGER NOT NULL DEFAULT 0,
	completion_tokens INTEGER NOT NULL DEFAULT 0,
	total_tokens INTEGER NOT NULL DEFAULT 0,
	cost_usd REAL NOT NULL DEFAULT 0,
	cost_jpy REAL NOT NULL DEFAULT 0,
	latency_ms REAL NOT NULL DEFAULT 0,
	is_streaming INTEGER NOT NULL DEFAULT 0,
	dlp_findings_json TEXT NOT NULL DEFAULT '[]',
	original_preview TEXT NOT NULL DEFAULT '',
	redacted_preview TEXT NOT NULL DEFAULT '',
	client_ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_id ON audit_logs(tenant_id);
`
	if _, err := s.db.Exec(schema); err != nil {
		return fmt.Errorf("migrate sqlite schema: %w", err)
	}
	return nil
}

// Close closes the underlying SQLite database handle.
func (s *SQLiteStore) Close() error {
	return s.db.Close()
}

// BootstrapFromConfig seeds configured tenants, local users, and SHA-256 hashed bootstrap API keys.
func BootstrapFromConfig(ctx context.Context, st types.Store, cfg *config.Config) error {
	if st == nil || cfg == nil {
		return errors.New("store and config are required")
	}

	rate := normalizeRate(cfg.Currency.USDToJPY)
	for _, tc := range cfg.Tenants {
		if strings.TrimSpace(tc.ID) == "" {
			continue
		}
		existing, err := st.GetTenant(ctx, tc.ID, rate)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("check tenant %q: %w", tc.ID, err)
		}
		if existing == nil {
			err := st.UpsertTenant(ctx, types.TenantRecord{
				ID:                tc.ID,
				Name:              tc.Name,
				DailyTokenLimit:   tc.DailyTokenLimit,
				MonthlyTokenLimit: tc.MonthlyTokenLimit,
				DailyUSDLimit:     tc.DailyUSDLimit,
				MonthlyUSDLimit:   tc.MonthlyUSDLimit,
			})
			if err != nil {
				return fmt.Errorf("seed tenant %q: %w", tc.ID, err)
			}
		}
	}

	now := time.Now().UTC()
	for _, lu := range cfg.Auth.LocalUsers {
		if strings.TrimSpace(lu.Username) == "" {
			continue
		}
		pwHash := strings.TrimSpace(lu.PasswordHash)
		if pwHash == "" && lu.BootstrapPassword != "" {
			existing, err := st.GetLocalUser(ctx, lu.Username)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return fmt.Errorf("check local user %q: %w", lu.Username, err)
			}
			if existing != nil && existing.PasswordHash != "" && bcrypt.CompareHashAndPassword([]byte(existing.PasswordHash), []byte(lu.BootstrapPassword)) == nil {
				pwHash = existing.PasswordHash
			} else {
				hashed, err := bcrypt.GenerateFromPassword([]byte(lu.BootstrapPassword), bcrypt.DefaultCost)
				if err != nil {
					return fmt.Errorf("hash bootstrap password for %q: %w", lu.Username, err)
				}
				pwHash = string(hashed)
			}
		}
		if pwHash == "" {
			continue
		}
		role := lu.Role
		if role == "" {
			role = "developer"
		}
		tenantID := lu.TenantID
		if tenantID == "" {
			tenantID = "default"
		}
		if err := st.UpsertLocalUser(ctx, types.LocalUserRecord{
			Username:     lu.Username,
			PasswordHash: pwHash,
			Role:         role,
			TenantID:     tenantID,
			CreatedAt:    now,
		}); err != nil {
			return fmt.Errorf("seed local user %q: %w", lu.Username, err)
		}
	}

	for _, bk := range cfg.BootstrapKeys {
		if strings.TrimSpace(bk.RawKey) == "" {
			continue
		}
		sum := sha256.Sum256([]byte(bk.RawKey))
		hashHex := hex.EncodeToString(sum[:])
		prefix := bk.RawKey
		if len(prefix) > 12 {
			prefix = prefix[:12]
		}
		id := "boot_" + hashHex[:12]
		role := bk.Role
		if role == "" {
			role = "developer"
		}
		tenantID := bk.TenantID
		if tenantID == "" {
			tenantID = "default"
		}
		if err := st.UpsertBootstrapKey(ctx, types.APIKeyRecord{
			ID:        id,
			Label:     bk.Label,
			KeyPrefix: prefix,
			KeyHash:   hashHex,
			UserID:    bk.UserID,
			TenantID:  tenantID,
			Role:      role,
			Revoked:   false,
			CreatedAt: now,
		}); err != nil {
			return fmt.Errorf("seed bootstrap key %q: %w", bk.Label, err)
		}
	}

	return nil
}

func (s *SQLiteStore) UpsertTenant(ctx context.Context, t types.TenantRecord) error {
	nowStr := time.Now().UTC().Format(tsLayout)
	name := t.Name
	if name == "" {
		name = t.ID
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO tenants (id, name, daily_token_limit, monthly_token_limit, daily_usd_limit, monthly_usd_limit, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	name = excluded.name,
	daily_token_limit = excluded.daily_token_limit,
	monthly_token_limit = excluded.monthly_token_limit,
	daily_usd_limit = excluded.daily_usd_limit,
	monthly_usd_limit = excluded.monthly_usd_limit,
	updated_at = excluded.updated_at
`, t.ID, name, t.DailyTokenLimit, t.MonthlyTokenLimit, t.DailyUSDLimit, t.MonthlyUSDLimit, nowStr)
	return err
}

func (s *SQLiteStore) ListTenants(ctx context.Context, usdToJPY float64) ([]types.TenantRecord, error) {
	rate := normalizeRate(usdToJPY)
	now := time.Now().UTC()
	dayBucket := now.Format("2006-01-02")
	monthBucket := now.Format("2006-01")
	dailyReset, monthlyReset := resetTimestamps(now)

	rows, err := s.db.QueryContext(ctx, `
SELECT
	t.id,
	t.name,
	t.daily_token_limit,
	t.monthly_token_limit,
	t.daily_usd_limit,
	t.monthly_usd_limit,
	COALESCE((SELECT total_tokens FROM usage_ledger d WHERE d.tenant_id = t.id AND d.day_bucket = ?), 0) AS daily_tokens,
	COALESCE((SELECT cost_usd FROM usage_ledger d WHERE d.tenant_id = t.id AND d.day_bucket = ?), 0) AS daily_usd,
	COALESCE((SELECT SUM(total_tokens) FROM usage_ledger m WHERE m.tenant_id = t.id AND m.month_bucket = ?), 0) AS monthly_tokens,
	COALESCE((SELECT SUM(cost_usd) FROM usage_ledger m WHERE m.tenant_id = t.id AND m.month_bucket = ?), 0) AS monthly_usd
FROM tenants t
ORDER BY t.rowid ASC
`, dayBucket, dayBucket, monthBucket, monthBucket)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]types.TenantRecord, 0)
	for rows.Next() {
		var rec types.TenantRecord
		if err := rows.Scan(
			&rec.ID,
			&rec.Name,
			&rec.DailyTokenLimit,
			&rec.MonthlyTokenLimit,
			&rec.DailyUSDLimit,
			&rec.MonthlyUSDLimit,
			&rec.DailyTokensUsed,
			&rec.DailyUSDUsed,
			&rec.MonthlyTokensUsed,
			&rec.MonthlyUSDUsed,
		); err != nil {
			return nil, err
		}
		populateTenantCurrency(&rec, rate, dailyReset, monthlyReset)
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) GetTenant(ctx context.Context, tenantID string, usdToJPY float64) (*types.TenantRecord, error) {
	rate := normalizeRate(usdToJPY)
	now := time.Now().UTC()
	dayBucket := now.Format("2006-01-02")
	monthBucket := now.Format("2006-01")
	dailyReset, monthlyReset := resetTimestamps(now)

	var rec types.TenantRecord
	err := s.db.QueryRowContext(ctx, `
SELECT
	t.id,
	t.name,
	t.daily_token_limit,
	t.monthly_token_limit,
	t.daily_usd_limit,
	t.monthly_usd_limit,
	COALESCE((SELECT total_tokens FROM usage_ledger d WHERE d.tenant_id = t.id AND d.day_bucket = ?), 0) AS daily_tokens,
	COALESCE((SELECT cost_usd FROM usage_ledger d WHERE d.tenant_id = t.id AND d.day_bucket = ?), 0) AS daily_usd,
	COALESCE((SELECT SUM(total_tokens) FROM usage_ledger m WHERE m.tenant_id = t.id AND m.month_bucket = ?), 0) AS monthly_tokens,
	COALESCE((SELECT SUM(cost_usd) FROM usage_ledger m WHERE m.tenant_id = t.id AND m.month_bucket = ?), 0) AS monthly_usd
FROM tenants t
WHERE t.id = ?
`, dayBucket, dayBucket, monthBucket, monthBucket, tenantID).Scan(
		&rec.ID,
		&rec.Name,
		&rec.DailyTokenLimit,
		&rec.MonthlyTokenLimit,
		&rec.DailyUSDLimit,
		&rec.MonthlyUSDLimit,
		&rec.DailyTokensUsed,
		&rec.DailyUSDUsed,
		&rec.MonthlyTokensUsed,
		&rec.MonthlyUSDUsed,
	)
	if err != nil {
		return nil, err
	}
	populateTenantCurrency(&rec, rate, dailyReset, monthlyReset)
	return &rec, nil
}

func (s *SQLiteStore) UpdateTenantQuota(ctx context.Context, tenantID string, dailyTokens, monthlyTokens int64, dailyUSD, monthlyUSD float64) error {
	nowStr := time.Now().UTC().Format(tsLayout)
	res, err := s.db.ExecContext(ctx, `
UPDATE tenants
SET daily_token_limit = ?, monthly_token_limit = ?, daily_usd_limit = ?, monthly_usd_limit = ?, updated_at = ?
WHERE id = ?
`, dailyTokens, monthlyTokens, dailyUSD, monthlyUSD, nowStr, tenantID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *SQLiteStore) RecordUsage(ctx context.Context, tenantID, userID, model string, promptTokens, completionTokens int64, costUSD float64) error {
	_ = userID
	_ = model
	if promptTokens < 0 {
		promptTokens = 0
	}
	if completionTokens < 0 {
		completionTokens = 0
	}
	if costUSD < 0 || math.IsNaN(costUSD) || math.IsInf(costUSD, 0) {
		costUSD = 0
	}
	now := time.Now().UTC()
	dayBucket := now.Format("2006-01-02")
	monthBucket := now.Format("2006-01")
	totalTokens := promptTokens + completionTokens

	_, err := s.db.ExecContext(ctx, `
INSERT INTO usage_ledger (tenant_id, day_bucket, month_bucket, prompt_tokens, completion_tokens, total_tokens, cost_usd)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(tenant_id, day_bucket) DO UPDATE SET
	prompt_tokens = usage_ledger.prompt_tokens + excluded.prompt_tokens,
	completion_tokens = usage_ledger.completion_tokens + excluded.completion_tokens,
	total_tokens = usage_ledger.total_tokens + excluded.total_tokens,
	cost_usd = usage_ledger.cost_usd + excluded.cost_usd
`, tenantID, dayBucket, monthBucket, promptTokens, completionTokens, totalTokens, costUSD)
	return err
}

func (s *SQLiteStore) ResetTenantUsage(ctx context.Context, tenantID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM usage_ledger WHERE tenant_id = ?`, tenantID)
	return err
}

func (s *SQLiteStore) UpsertBootstrapKey(ctx context.Context, rec types.APIKeyRecord) error {
	createdAt := rec.CreatedAt
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	} else {
		createdAt = createdAt.UTC()
	}
	revokedInt := 0
	if rec.Revoked {
		revokedInt = 1
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO api_keys (id, label, key_prefix, key_hash, user_id, tenant_id, role, revoked, created_at, last_used_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '')
ON CONFLICT(key_hash) DO UPDATE SET
	label = excluded.label,
	key_prefix = excluded.key_prefix,
	user_id = excluded.user_id,
	tenant_id = excluded.tenant_id,
	role = excluded.role
`, rec.ID, rec.Label, rec.KeyPrefix, rec.KeyHash, rec.UserID, rec.TenantID, rec.Role, revokedInt, createdAt.Format(tsLayout))
	return err
}

func (s *SQLiteStore) CreateAPIKey(ctx context.Context, rec types.APIKeyRecord) error {
	id := rec.ID
	if id == "" {
		id = uuid.NewString()
	}
	createdAt := rec.CreatedAt
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	} else {
		createdAt = createdAt.UTC()
	}
	revokedInt := 0
	if rec.Revoked {
		revokedInt = 1
	}
	lastUsed := ""
	if rec.LastUsedAt != nil && !rec.LastUsedAt.IsZero() {
		lastUsed = rec.LastUsedAt.UTC().Format(tsLayout)
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO api_keys (id, label, key_prefix, key_hash, user_id, tenant_id, role, revoked, created_at, last_used_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`, id, rec.Label, rec.KeyPrefix, rec.KeyHash, rec.UserID, rec.TenantID, rec.Role, revokedInt, createdAt.Format(tsLayout), lastUsed)
	return err
}

func (s *SQLiteStore) ListAPIKeys(ctx context.Context) ([]types.APIKeyRecord, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, label, key_prefix, key_hash, user_id, tenant_id, role, revoked, created_at, last_used_at
FROM api_keys
ORDER BY created_at DESC, id ASC
`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]types.APIKeyRecord, 0)
	for rows.Next() {
		rec, err := scanAPIKeyRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *rec)
	}
	return out, rows.Err()
}

func (s *SQLiteStore) LookupAPIKeyByHash(ctx context.Context, sha256Hex string) (*types.APIKeyRecord, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, label, key_prefix, key_hash, user_id, tenant_id, role, revoked, created_at, last_used_at
FROM api_keys
WHERE key_hash = ?
`, sha256Hex)
	return scanAPIKeyRow(row)
}

func (s *SQLiteStore) TouchAPIKey(ctx context.Context, keyID string) error {
	nowStr := time.Now().UTC().Format(tsLayout)
	_, err := s.db.ExecContext(ctx, `UPDATE api_keys SET last_used_at = ? WHERE id = ?`, nowStr, keyID)
	return err
}

func (s *SQLiteStore) RevokeAPIKey(ctx context.Context, keyID string) error {
	res, err := s.db.ExecContext(ctx, `UPDATE api_keys SET revoked = 1 WHERE id = ?`, keyID)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return sql.ErrNoRows
	}
	return nil
}

func (s *SQLiteStore) UpsertLocalUser(ctx context.Context, u types.LocalUserRecord) error {
	createdAt := u.CreatedAt
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	} else {
		createdAt = createdAt.UTC()
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO local_users (username, password_hash, role, tenant_id, created_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(username) DO UPDATE SET
	password_hash = excluded.password_hash,
	role = excluded.role,
	tenant_id = excluded.tenant_id
`, u.Username, u.PasswordHash, u.Role, u.TenantID, createdAt.Format(tsLayout))
	return err
}

func (s *SQLiteStore) GetLocalUser(ctx context.Context, username string) (*types.LocalUserRecord, error) {
	var rec types.LocalUserRecord
	var createdStr string
	err := s.db.QueryRowContext(ctx, `
SELECT username, password_hash, role, tenant_id, created_at
FROM local_users
WHERE username = ?
`, username).Scan(&rec.Username, &rec.PasswordHash, &rec.Role, &rec.TenantID, &createdStr)
	if err != nil {
		return nil, err
	}
	rec.CreatedAt = parseTimestamp(createdStr)
	return &rec, nil
}

func (s *SQLiteStore) InsertAuditEvent(ctx context.Context, ev types.AuditEvent) error {
	id := ev.ID
	if id == "" {
		id = uuid.NewString()
	}
	ts := ev.Timestamp
	if ts.IsZero() {
		ts = time.Now().UTC()
	} else {
		ts = ts.UTC()
	}
	minuteBucket := ts.Format("2006-01-02T15:04")

	findingsJSON := "[]"
	if len(ev.DLPFindings) > 0 {
		b, err := json.Marshal(ev.DLPFindings)
		if err != nil {
			return fmt.Errorf("marshal dlp findings: %w", err)
		}
		findingsJSON = string(b)
	}
	streamInt := 0
	if ev.IsStreaming {
		streamInt = 1
	}

	_, err := s.db.ExecContext(ctx, `
INSERT INTO audit_logs (
	id, timestamp, minute_bucket, request_id, tenant_id, user_id, role, auth_method,
	method, path, upstream, model, status_code, action, block_reason,
	prompt_tokens, completion_tokens, total_tokens, cost_usd, cost_jpy, latency_ms,
	is_streaming, dlp_findings_json, original_preview, redacted_preview, client_ip
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`,
		id,
		ts.Format(tsLayout),
		minuteBucket,
		ev.RequestID,
		ev.TenantID,
		ev.UserID,
		ev.Role,
		ev.AuthMethod,
		ev.Method,
		ev.Path,
		ev.Upstream,
		ev.Model,
		ev.StatusCode,
		string(ev.Action),
		ev.BlockReason,
		ev.PromptTokens,
		ev.CompletionTokens,
		ev.TotalTokens,
		ev.CostUSD,
		ev.CostJPY,
		ev.LatencyMs,
		streamInt,
		findingsJSON,
		ev.OriginalPreview,
		ev.RedactedPreview,
		ev.ClientIP,
	)
	return err
}

func (s *SQLiteStore) ListAuditEvents(ctx context.Context, filter types.AuditFilter) ([]types.AuditEvent, int64, error) {
	var clauses []string
	var args []any

	if filter.Action != "" {
		clauses = append(clauses, "action = ?")
		args = append(args, filter.Action)
	}
	if filter.TenantID != "" {
		clauses = append(clauses, "tenant_id = ?")
		args = append(args, filter.TenantID)
	}
	if filter.Search != "" {
		esc := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(filter.Search)
		like := "%" + esc + "%"
		clauses = append(clauses, `(path LIKE ? ESCAPE '\' OR user_id LIKE ? ESCAPE '\' OR model LIKE ? ESCAPE '\' OR block_reason LIKE ? ESCAPE '\' OR redacted_preview LIKE ? ESCAPE '\' OR request_id LIKE ? ESCAPE '\' OR tenant_id LIKE ? ESCAPE '\')`)
		args = append(args, like, like, like, like, like, like, like)
	}

	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = " WHERE " + strings.Join(clauses, " AND ")
	}

	var total int64
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM audit_logs"+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = 100
	} else if limit > 10000 {
		limit = 10000
	}
	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}

	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.db.QueryContext(ctx, `
SELECT
	id, timestamp, request_id, tenant_id, user_id, role, auth_method,
	method, path, upstream, model, status_code, action, block_reason,
	prompt_tokens, completion_tokens, total_tokens, cost_usd, cost_jpy, latency_ms,
	is_streaming, dlp_findings_json, original_preview, redacted_preview, client_ip
FROM audit_logs`+whereSQL+` ORDER BY timestamp DESC LIMIT ? OFFSET ?`, queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	events := make([]types.AuditEvent, 0)
	for rows.Next() {
		var ev types.AuditEvent
		var tsStr, actionStr, findingsJSON string
		var streamInt int
		if err := rows.Scan(
			&ev.ID,
			&tsStr,
			&ev.RequestID,
			&ev.TenantID,
			&ev.UserID,
			&ev.Role,
			&ev.AuthMethod,
			&ev.Method,
			&ev.Path,
			&ev.Upstream,
			&ev.Model,
			&ev.StatusCode,
			&actionStr,
			&ev.BlockReason,
			&ev.PromptTokens,
			&ev.CompletionTokens,
			&ev.TotalTokens,
			&ev.CostUSD,
			&ev.CostJPY,
			&ev.LatencyMs,
			&streamInt,
			&findingsJSON,
			&ev.OriginalPreview,
			&ev.RedactedPreview,
			&ev.ClientIP,
		); err != nil {
			return nil, 0, err
		}
		ev.Timestamp = parseTimestamp(tsStr)
		ev.Action = types.ActionStatus(actionStr)
		ev.IsStreaming = streamInt != 0
		if findingsJSON != "" && findingsJSON != "[]" {
			_ = json.Unmarshal([]byte(findingsJSON), &ev.DLPFindings)
		}
		events = append(events, ev)
	}
	return events, total, rows.Err()
}

func (s *SQLiteStore) GetDashboardStats(ctx context.Context, usdToJPY float64) (*types.DashboardStats, error) {
	rate := normalizeRate(usdToJPY)
	stats := &types.DashboardStats{
		USDToJPY:       rate,
		Timeseries:     make([]types.TimeseriesPoint, 0, 20),
		ModelBreakdown: make([]types.ModelUsageStat, 0),
	}

	err := s.db.QueryRowContext(ctx, `
SELECT
	COUNT(*),
	COALESCE(SUM(CASE WHEN action IN ('allowed', 'dlp_redacted') THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action IN ('dlp_blocked', 'quota_exceeded', 'breaker_tripped', 'rbac_denied', 'auth_failed') THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'dlp_redacted' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'dlp_blocked' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'breaker_tripped' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'quota_exceeded' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'rbac_denied' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'auth_failed' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(total_tokens), 0),
	COALESCE(SUM(cost_usd), 0),
	COALESCE(AVG(latency_ms), 0)
FROM audit_logs
`).Scan(
		&stats.TotalRequests,
		&stats.AllowedRequests,
		&stats.BlockedRequests,
		&stats.DLPRedactedCount,
		&stats.DLPBlockedCount,
		&stats.BreakerTrippedCount,
		&stats.QuotaExceededCount,
		&stats.RBACDeniedCount,
		&stats.AuthFailedCount,
		&stats.TotalTokens,
		&stats.TotalCostUSD,
		&stats.AvgLatencyMs,
	)
	if err != nil {
		return nil, err
	}
	stats.TotalCostJPY = stats.TotalCostUSD * rate

	// Compute P95 latency from recent 1000 audit events.
	latRows, err := s.db.QueryContext(ctx, `SELECT latency_ms FROM audit_logs ORDER BY timestamp DESC LIMIT 1000`)
	if err != nil {
		return nil, err
	}
	latencies := make([]float64, 0)
	for latRows.Next() {
		var v float64
		if err := latRows.Scan(&v); err != nil {
			_ = latRows.Close()
			return nil, err
		}
		latencies = append(latencies, v)
	}
	if err := latRows.Err(); err != nil {
		_ = latRows.Close()
		return nil, err
	}
	_ = latRows.Close()

	if len(latencies) > 0 {
		sort.Float64s(latencies)
		idx := int(math.Ceil(0.95*float64(len(latencies)))) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= len(latencies) {
			idx = len(latencies) - 1
		}
		stats.P95LatencyMs = latencies[idx]
	}

	// Build 20-point minute timeseries (zero-padded for smooth chart continuity).
	type rawBucket struct {
		key   string
		point types.TimeseriesPoint
	}
	tsRows, err := s.db.QueryContext(ctx, `
SELECT
	minute_bucket,
	COUNT(*),
	COALESCE(SUM(CASE WHEN action IN ('dlp_blocked', 'quota_exceeded', 'breaker_tripped', 'rbac_denied', 'auth_failed') THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(CASE WHEN action = 'dlp_redacted' THEN 1 ELSE 0 END), 0),
	COALESCE(SUM(total_tokens), 0),
	COALESCE(SUM(cost_usd), 0),
	COALESCE(AVG(latency_ms), 0)
FROM audit_logs
GROUP BY minute_bucket
ORDER BY minute_bucket DESC
LIMIT 20
`)
	if err != nil {
		return nil, err
	}
	bucketMap := make(map[string]types.TimeseriesPoint, 20)
	rawList := make([]rawBucket, 0, 20)
	for tsRows.Next() {
		var key string
		var pt types.TimeseriesPoint
		if err := tsRows.Scan(
			&key,
			&pt.Requests,
			&pt.BlockedRequests,
			&pt.DLPRedacted,
			&pt.Tokens,
			&pt.CostUSD,
			&pt.AvgLatencyMs,
		); err != nil {
			_ = tsRows.Close()
			return nil, err
		}
		pt.Bucket = formatMinuteLabel(key)
		pt.CostJPY = pt.CostUSD * rate
		bucketMap[key] = pt
		rawList = append(rawList, rawBucket{key: key, point: pt})
	}
	if err := tsRows.Err(); err != nil {
		_ = tsRows.Close()
		return nil, err
	}
	_ = tsRows.Close()

	anchor := time.Now().UTC().Truncate(time.Minute)
	if len(rawList) > 0 {
		if latest, err := time.Parse("2006-01-02T15:04", rawList[0].key); err == nil {
			diff := anchor.Sub(latest)
			if diff < 0 || diff > 19*time.Minute {
				anchor = latest
			}
		}
	}

	// Check whether all queried DB buckets fit inside the contiguous 20-minute window [anchor-19m, anchor].
	windowStart := anchor.Add(-19 * time.Minute)
	allFitWindow := true
	for _, rb := range rawList {
		t, err := time.Parse("2006-01-02T15:04", rb.key)
		if err != nil || t.Before(windowStart) || t.After(anchor) {
			allFitWindow = false
			break
		}
	}

	if allFitWindow {
		for i := 19; i >= 0; i-- {
			slot := anchor.Add(-time.Duration(i) * time.Minute)
			key := slot.Format("2006-01-02T15:04")
			if pt, ok := bucketMap[key]; ok {
				stats.Timeseries = append(stats.Timeseries, pt)
			} else {
				stats.Timeseries = append(stats.Timeseries, types.TimeseriesPoint{
					Bucket: slot.Format("15:04"),
				})
			}
		}
	} else {
		// Include all non-empty sparse buckets in chronological order, zero-padding recent minutes up to 20 points.
		selected := make(map[string]types.TimeseriesPoint, 20)
		keys := make([]string, 0, 20)
		for i := len(rawList) - 1; i >= 0; i-- {
			selected[rawList[i].key] = rawList[i].point
			keys = append(keys, rawList[i].key)
		}
		for i := 0; len(keys) < 20 && i < 60; i++ {
			slot := anchor.Add(-time.Duration(i) * time.Minute)
			k := slot.Format("2006-01-02T15:04")
			if _, exists := selected[k]; !exists {
				selected[k] = types.TimeseriesPoint{Bucket: slot.Format("15:04")}
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		for _, k := range keys {
			stats.Timeseries = append(stats.Timeseries, selected[k])
		}
	}

	// Model breakdown.
	modRows, err := s.db.QueryContext(ctx, `
SELECT
	model,
	COUNT(*),
	COALESCE(SUM(total_tokens), 0),
	COALESCE(SUM(cost_usd), 0)
FROM audit_logs
WHERE model != ''
GROUP BY model
ORDER BY COUNT(*) DESC, COALESCE(SUM(total_tokens), 0) DESC
`)
	if err != nil {
		return nil, err
	}
	defer modRows.Close()

	for modRows.Next() {
		var m types.ModelUsageStat
		if err := modRows.Scan(&m.Model, &m.Requests, &m.Tokens, &m.CostUSD); err != nil {
			return nil, err
		}
		m.CostJPY = m.CostUSD * rate
		stats.ModelBreakdown = append(stats.ModelBreakdown, m)
	}
	if err := modRows.Err(); err != nil {
		return nil, err
	}

	return stats, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanAPIKeyRow(rs rowScanner) (*types.APIKeyRecord, error) {
	var rec types.APIKeyRecord
	var revokedInt int
	var createdStr, lastUsedStr string
	err := rs.Scan(
		&rec.ID,
		&rec.Label,
		&rec.KeyPrefix,
		&rec.KeyHash,
		&rec.UserID,
		&rec.TenantID,
		&rec.Role,
		&revokedInt,
		&createdStr,
		&lastUsedStr,
	)
	if err != nil {
		return nil, err
	}
	rec.Revoked = revokedInt != 0
	rec.CreatedAt = parseTimestamp(createdStr)
	if lastUsedStr != "" {
		lu := parseTimestamp(lastUsedStr)
		if !lu.IsZero() {
			rec.LastUsedAt = &lu
		}
	}
	return &rec, nil
}

func parseTimestamp(s string) time.Time {
	if s == "" {
		return time.Time{}
	}
	if t, err := time.Parse(tsLayout, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC()
	}
	return time.Time{}
}

func formatMinuteLabel(key string) string {
	if len(key) >= 16 && key[10] == 'T' {
		return key[11:16]
	}
	return key
}

func normalizeRate(usdToJPY float64) float64 {
	if usdToJPY <= 0 {
		return 150.0
	}
	return usdToJPY
}

func resetTimestamps(now time.Time) (time.Time, time.Time) {
	u := now.UTC()
	daily := time.Date(u.Year(), u.Month(), u.Day()+1, 0, 0, 0, 0, time.UTC)
	monthly := time.Date(u.Year(), u.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	return daily, monthly
}

func populateTenantCurrency(rec *types.TenantRecord, rate float64, dailyReset, monthlyReset time.Time) {
	rec.DailyJPYUsed = rec.DailyUSDUsed * rate
	rec.MonthlyJPYUsed = rec.MonthlyUSDUsed * rate
	rec.DailyJPYLimit = rec.DailyUSDLimit * rate
	rec.MonthlyJPYLimit = rec.MonthlyUSDLimit * rate
	rec.DailyResetAt = dailyReset
	rec.MonthlyResetAt = monthlyReset
}
