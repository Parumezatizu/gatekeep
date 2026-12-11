package config

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"gopkg.in/yaml.v3"
)

const RedactedSecretPlaceholder = "********"

type Config struct {
	Version       string                   `yaml:"version" json:"version"`
	Server        ServerConfig             `yaml:"server" json:"server"`
	Storage       StorageConfig            `yaml:"storage" json:"storage"`
	Currency      CurrencyConfig           `yaml:"currency" json:"currency"`
	Auth          AuthConfig               `yaml:"auth" json:"auth"`
	Upstreams     []UpstreamConfig         `yaml:"upstreams" json:"upstreams"`
	RBAC          RBACConfig               `yaml:"rbac" json:"rbac"`
	DLP           DLPConfig                `yaml:"dlp" json:"dlp"`
	Breaker       BreakerConfig            `yaml:"breaker" json:"breaker"`
	Models        map[string]ModelPricing  `yaml:"models" json:"models"`
	Tenants       []TenantConfig           `yaml:"tenants" json:"tenants"`
	BootstrapKeys []BootstrapKeyConfig     `yaml:"bootstrap_keys,omitempty" json:"-"`
}

type ServerConfig struct {
	ProxyListen         string `yaml:"proxy_listen" json:"proxy_listen"`
	AdminListen         string `yaml:"admin_listen" json:"admin_listen"`
	MaxBodyBytes        int64  `yaml:"max_body_bytes" json:"max_body_bytes"`
	ReadTimeoutSeconds  int    `yaml:"read_timeout_seconds" json:"read_timeout_seconds"`
	WriteTimeoutSeconds int    `yaml:"write_timeout_seconds" json:"write_timeout_seconds"`
}

type StorageConfig struct {
	SQLitePath         string `yaml:"sqlite_path" json:"sqlite_path"`
	AuditRetentionDays int    `yaml:"audit_retention_days" json:"audit_retention_days"`
}

type CurrencyConfig struct {
	USDToJPY float64 `yaml:"usd_to_jpy" json:"usd_to_jpy"`
}

type AuthConfig struct {
	Enabled                  bool              `yaml:"enabled" json:"enabled"`
	JWTSecret                string            `yaml:"jwt_secret" json:"-"`
	SessionTTLHours          int               `yaml:"session_ttl_hours" json:"session_ttl_hours"`
	AllowAnonymousHealth     bool              `yaml:"allow_anonymous_health" json:"allow_anonymous_health"`
	AdminConsoleRequireLogin bool              `yaml:"admin_console_require_login" json:"admin_console_require_login"`
	LocalUsers               []LocalUserConfig `yaml:"local_users" json:"local_users"`
	OIDC                     OIDCConfig        `yaml:"oidc" json:"oidc"`
}

type LocalUserConfig struct {
	Username          string `yaml:"username" json:"username"`
	PasswordHash      string `yaml:"password_hash,omitempty" json:"-"`
	BootstrapPassword string `yaml:"bootstrap_password,omitempty" json:"-"`
	Role              string `yaml:"role" json:"role"`
	TenantID          string `yaml:"tenant_id" json:"tenant_id"`
}

type OIDCConfig struct {
	Enabled       bool     `yaml:"enabled" json:"enabled"`
	ProviderName  string   `yaml:"provider_name" json:"provider_name"`
	IssuerURL     string   `yaml:"issuer_url" json:"issuer_url"`
	ClientID      string   `yaml:"client_id" json:"client_id"`
	ClientSecret  string   `yaml:"client_secret,omitempty" json:"-"`
	RedirectURL   string   `yaml:"redirect_url" json:"redirect_url"`
	Scopes        []string `yaml:"scopes" json:"scopes"`
	DefaultRole   string   `yaml:"default_role" json:"default_role"`
	DefaultTenant string   `yaml:"default_tenant" json:"default_tenant"`
}

type UpstreamConfig struct {
	Name           string `yaml:"name" json:"name"`
	PathPrefix     string `yaml:"path_prefix" json:"path_prefix"`
	Host           string `yaml:"host,omitempty" json:"host,omitempty"`
	TargetURL      string `yaml:"target_url" json:"target_url"`
	StripPrefix    bool   `yaml:"strip_prefix" json:"strip_prefix"`
	InjectAPIKey   string `yaml:"inject_api_key,omitempty" json:"-"`
	TimeoutSeconds int    `yaml:"timeout_seconds" json:"timeout_seconds"`
}

type RBACConfig struct {
	Roles map[string]RolePolicy `yaml:"roles" json:"roles"`
}

type RolePolicy struct {
	AllowedPrefixes []string `yaml:"allowed_prefixes" json:"allowed_prefixes"`
	DeniedPrefixes  []string `yaml:"denied_prefixes,omitempty" json:"denied_prefixes,omitempty"`
	AllowedMethods  []string `yaml:"allowed_methods" json:"allowed_methods"`
	AllowedModels   []string `yaml:"allowed_models" json:"allowed_models"`
	RPMLimit        int      `yaml:"rpm_limit" json:"rpm_limit"`
}

type DLPConfig struct {
	Enabled      bool            `yaml:"enabled" json:"enabled"`
	Mode         string          `yaml:"mode" json:"mode"` // redact | block | audit_only
	ScanRequests bool            `yaml:"scan_requests" json:"scan_requests"`
	Rules        []DLPRuleConfig `yaml:"rules" json:"rules"`
}

type DLPRuleConfig struct {
	ID       string `yaml:"id" json:"id"`
	Name     string `yaml:"name" json:"name"`
	Category string `yaml:"category" json:"category"`
	Enabled  bool   `yaml:"enabled" json:"enabled"`
	Builtin  string `yaml:"builtin,omitempty" json:"builtin,omitempty"`
	Pattern  string `yaml:"pattern,omitempty" json:"pattern,omitempty"`
}

type BreakerConfig struct {
	Enabled            bool `yaml:"enabled" json:"enabled"`
	IdenticalThreshold int  `yaml:"identical_threshold" json:"identical_threshold"`
	WindowSeconds      int  `yaml:"window_seconds" json:"window_seconds"`
	BurstMaxRequests   int  `yaml:"burst_max_requests" json:"burst_max_requests"`
	BurstWindowSeconds int  `yaml:"burst_window_seconds" json:"burst_window_seconds"`
	CooldownSeconds    int  `yaml:"cooldown_seconds" json:"cooldown_seconds"`
}

type ModelPricing struct {
	InputUSDPer1M  float64 `yaml:"input_usd_per_1m" json:"input_usd_per_1m"`
	OutputUSDPer1M float64 `yaml:"output_usd_per_1m" json:"output_usd_per_1m"`
}

type TenantConfig struct {
	ID                string  `yaml:"id" json:"id"`
	Name              string  `yaml:"name" json:"name"`
	DailyTokenLimit   int64   `yaml:"daily_token_limit" json:"daily_token_limit"`
	MonthlyTokenLimit int64   `yaml:"monthly_token_limit" json:"monthly_token_limit"`
	DailyUSDLimit     float64 `yaml:"daily_usd_limit" json:"daily_usd_limit"`
	MonthlyUSDLimit   float64 `yaml:"monthly_usd_limit" json:"monthly_usd_limit"`
}

type BootstrapKeyConfig struct {
	Label    string `yaml:"label"`
	RawKey   string `yaml:"raw_key"`
	UserID   string `yaml:"user_id"`
	TenantID string `yaml:"tenant_id"`
	Role     string `yaml:"role"`
}

// ParseAndValidate parses YAML bytes, applies safe defaults & env overrides, and enforces security invariants.
func ParseAndValidate(raw []byte) (*Config, error) {
	var cfg Config
	if err := yaml.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("invalid YAML syntax: %w", err)
	}
	applyDefaults(&cfg)
	if err := Validate(&cfg); err != nil {
		return nil, err
	}
	return &cfg, nil
}

func applyDefaults(cfg *Config) {
	if cfg.Version == "" {
		cfg.Version = "1.0"
	}
	if cfg.Server.ProxyListen == "" {
		cfg.Server.ProxyListen = "0.0.0.0:8110"
	}
	if cfg.Server.AdminListen == "" {
		cfg.Server.AdminListen = "0.0.0.0:8111"
	}
	if cfg.Server.MaxBodyBytes <= 0 {
		cfg.Server.MaxBodyBytes = 10 * 1024 * 1024
	}
	if cfg.Server.ReadTimeoutSeconds <= 0 {
		cfg.Server.ReadTimeoutSeconds = 60
	}
	if cfg.Server.WriteTimeoutSeconds <= 0 {
		cfg.Server.WriteTimeoutSeconds = 300
	}
	if cfg.Storage.SQLitePath == "" {
		cfg.Storage.SQLitePath = "./data/gatekeep.db"
	}
	if cfg.Currency.USDToJPY <= 0 {
		cfg.Currency.USDToJPY = 150.0
	}
	if envSecret := os.Getenv("GATEKEEP_JWT_SECRET"); envSecret != "" {
		cfg.Auth.JWTSecret = envSecret
	}
	if cfg.Auth.SessionTTLHours <= 0 {
		cfg.Auth.SessionTTLHours = 24
	}
	if cfg.DLP.Mode == "" {
		cfg.DLP.Mode = "redact"
	}
	if cfg.Breaker.IdenticalThreshold <= 0 {
		cfg.Breaker.IdenticalThreshold = 5
	}
	if cfg.Breaker.WindowSeconds <= 0 {
		cfg.Breaker.WindowSeconds = 30
	}
	if cfg.Breaker.BurstMaxRequests <= 0 {
		cfg.Breaker.BurstMaxRequests = 40
	}
	if cfg.Breaker.BurstWindowSeconds <= 0 {
		cfg.Breaker.BurstWindowSeconds = 10
	}
	if cfg.Breaker.CooldownSeconds <= 0 {
		cfg.Breaker.CooldownSeconds = 20
	}
	if cfg.Models == nil {
		cfg.Models = map[string]ModelPricing{
			"default": {InputUSDPer1M: 1.0, OutputUSDPer1M: 3.0},
		}
	}
}

// Validate enforces strict security & operational constraints (SSRF checks, RE2 compilation, DLP modes, JWT entropy).
func Validate(cfg *Config) error {
	if len(cfg.Auth.JWTSecret) < 16 {
		return errors.New("auth.jwt_secret must be at least 16 characters")
	}
	switch cfg.DLP.Mode {
	case "redact", "block", "audit_only":
	default:
		return fmt.Errorf("dlp.mode must be redact, block, or audit_only (got %q)", cfg.DLP.Mode)
	}
	if len(cfg.Upstreams) == 0 {
		return errors.New("at least one upstream must be configured")
	}
	seenNames := make(map[string]bool)
	for _, u := range cfg.Upstreams {
		if strings.TrimSpace(u.Name) == "" {
			return errors.New("upstream name cannot be empty")
		}
		if seenNames[u.Name] {
			return fmt.Errorf("duplicate upstream name %q", u.Name)
		}
		seenNames[u.Name] = true
		if !strings.HasPrefix(u.PathPrefix, "/") {
			return fmt.Errorf("upstream %q path_prefix must start with '/'", u.Name)
		}
		if err := ValidateUpstreamTarget(u.TargetURL); err != nil {
			return fmt.Errorf("upstream %q invalid target_url: %w", u.Name, err)
		}
	}
	for _, rule := range cfg.DLP.Rules {
		if strings.TrimSpace(rule.ID) == "" {
			return errors.New("dlp rule id cannot be empty")
		}
		if rule.Builtin == "" && rule.Pattern == "" {
			return fmt.Errorf("dlp rule %q must specify either builtin or pattern", rule.ID)
		}
		if rule.Pattern != "" {
			if _, err := regexp.Compile(rule.Pattern); err != nil {
				return fmt.Errorf("dlp rule %q invalid RE2 regex pattern: %w", rule.ID, err)
			}
		}
	}
	if len(cfg.RBAC.Roles) == 0 {
		return errors.New("at least one RBAC role must be defined")
	}
	if cfg.Auth.OIDC.Enabled {
		if cfg.Auth.OIDC.IssuerURL == "" || cfg.Auth.OIDC.ClientID == "" {
			return errors.New("oidc.issuer_url and oidc.client_id are required when oidc.enabled is true")
		}
		if err := ValidateUpstreamTarget(cfg.Auth.OIDC.IssuerURL); err != nil {
			return fmt.Errorf("oidc.issuer_url invalid: %w", err)
		}
	}
	return nil
}

// ValidateUpstreamTarget enforces SSRF protections against cloud metadata IPs, non-standard IP encodings, and non-HTTP schemes.
func ValidateUpstreamTarget(rawURL string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return err
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return fmt.Errorf("scheme %q is not allowed (only http/https)", parsed.Scheme)
	}
	if parsed.Host == "" {
		return errors.New("missing host")
	}
	if parsed.User != nil {
		return errors.New("embedded credentials in target_url are not allowed")
	}
	host := parsed.Hostname()
	if host == "" {
		return errors.New("missing hostname")
	}
	if strings.Contains(host, "%") || strings.Contains(rawURL, "%25") {
		return fmt.Errorf("IPv6 zone identifiers are blocked in %q (SSRF protection)", host)
	}
	lowerHost := strings.ToLower(strings.TrimSuffix(host, "."))
	if lowerHost == "metadata.google.internal" || lowerHost == "metadata" || lowerHost == "instance-data" {
		return fmt.Errorf("cloud metadata host %q is blocked (SSRF protection)", host)
	}
	// Reject decimal/hex integer IP encodings (e.g. 2852039166 or 0xa9fea9fe) and octal IPv4 octets.
	if _, err := strconv.ParseUint(lowerHost, 0, 64); err == nil {
		return fmt.Errorf("integer IP encoding %q is blocked (SSRF protection)", host)
	}
	if isNonCanonicalNumericIPv4(lowerHost) {
		return fmt.Errorf("non-canonical octal/hex IPv4 %q is blocked (SSRF protection)", host)
	}
	if addr, err := netip.ParseAddr(host); err == nil {
		if IsBlockedMetadataOrSpecialIP(addr) {
			return fmt.Errorf("metadata / link-local / unspecified IP %q is blocked (SSRF protection)", host)
		}
	}
	return nil
}

func isNonCanonicalNumericIPv4(host string) bool {
	parts := strings.Split(host, ".")
	if len(parts) < 2 || len(parts) > 4 {
		return false
	}
	allNumericOrHex := true
	hasOctalOrHex := false
	for _, p := range parts {
		if p == "" {
			return false
		}
		if strings.HasPrefix(p, "0x") {
			hasOctalOrHex = true
			if _, err := strconv.ParseUint(p, 0, 64); err != nil {
				allNumericOrHex = false
			}
			continue
		}
		if len(p) > 1 && p[0] == '0' {
			hasOctalOrHex = true
		}
		for i := 0; i < len(p); i++ {
			if p[i] < '0' || p[i] > '9' {
				allNumericOrHex = false
				break
			}
		}
	}
	return allNumericOrHex && (hasOctalOrHex || len(parts) != 4)
}

// Manager holds the live configuration snapshot atomically and notifies subscribers on hot-reload.
type Manager struct {
	filePath string
	current  atomic.Pointer[Config]

	mu          sync.RWMutex
	rawYAML     []byte
	subscribers []func(*Config)
}

func LoadFromFile(path string) (*Manager, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read config %s: %w", path, err)
	}
	return NewManager(path, raw)
}

func NewManager(filePath string, raw []byte) (*Manager, error) {
	cfg, err := ParseAndValidate(raw)
	if err != nil {
		return nil, err
	}
	m := &Manager{
		filePath: filePath,
		rawYAML:  append([]byte(nil), raw...),
	}
	m.current.Store(cfg)
	return m, nil
}

// Get returns the active immutable Config snapshot with lock-free atomic load.
func (m *Manager) Get() *Config {
	return m.current.Load()
}

// RawYAML returns a copy of the active raw YAML bytes and its SHA-256 hash prefix.
func (m *Manager) RawYAML() ([]byte, string) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	cp := append([]byte(nil), m.rawYAML...)
	sum := sha256.Sum256(cp)
	return cp, hex.EncodeToString(sum[:8])
}

// RedactedYAML returns a YAML serialization of the active config with all master secrets masked
// as RedactedSecretPlaceholder ("********") and bootstrap_keys omitted, safe for Admin UI display.
func (m *Manager) RedactedYAML() ([]byte, string, error) {
	cfg := m.Get()
	_, hash := m.RawYAML()
	cp := *cfg
	if cp.Auth.JWTSecret != "" {
		cp.Auth.JWTSecret = RedactedSecretPlaceholder
	}
	if cp.Auth.OIDC.ClientSecret != "" {
		cp.Auth.OIDC.ClientSecret = RedactedSecretPlaceholder
	}
	cp.Auth.LocalUsers = append([]LocalUserConfig(nil), cfg.Auth.LocalUsers...)
	for i := range cp.Auth.LocalUsers {
		if cp.Auth.LocalUsers[i].BootstrapPassword != "" {
			cp.Auth.LocalUsers[i].BootstrapPassword = RedactedSecretPlaceholder
		}
		if cp.Auth.LocalUsers[i].PasswordHash != "" {
			cp.Auth.LocalUsers[i].PasswordHash = RedactedSecretPlaceholder
		}
	}
	cp.Upstreams = append([]UpstreamConfig(nil), cfg.Upstreams...)
	for i := range cp.Upstreams {
		if cp.Upstreams[i].InjectAPIKey != "" {
			cp.Upstreams[i].InjectAPIKey = RedactedSecretPlaceholder
		}
	}
	cp.BootstrapKeys = nil
	out, err := yaml.Marshal(&cp)
	if err != nil {
		return nil, hash, err
	}
	return out, hash, nil
}

// HydrateRedactedSecrets parses candidate YAML from the Admin UI, restores any "********" placeholders
// and omitted bootstrap_keys from the active Config snapshot, and returns the hydrated YAML bytes.
func (m *Manager) HydrateRedactedSecrets(candidate []byte) ([]byte, error) {
	var next Config
	if err := yaml.Unmarshal(candidate, &next); err != nil {
		return nil, fmt.Errorf("invalid YAML syntax: %w", err)
	}
	cur := m.Get()
	if next.Auth.JWTSecret == "" || next.Auth.JWTSecret == RedactedSecretPlaceholder {
		next.Auth.JWTSecret = cur.Auth.JWTSecret
	}
	if next.Auth.OIDC.ClientSecret == RedactedSecretPlaceholder {
		next.Auth.OIDC.ClientSecret = cur.Auth.OIDC.ClientSecret
	}
	curUsers := make(map[string]LocalUserConfig, len(cur.Auth.LocalUsers))
	for _, u := range cur.Auth.LocalUsers {
		curUsers[u.Username] = u
	}
	for i := range next.Auth.LocalUsers {
		if prev, ok := curUsers[next.Auth.LocalUsers[i].Username]; ok {
			if next.Auth.LocalUsers[i].BootstrapPassword == RedactedSecretPlaceholder {
				next.Auth.LocalUsers[i].BootstrapPassword = prev.BootstrapPassword
			}
			if next.Auth.LocalUsers[i].PasswordHash == RedactedSecretPlaceholder {
				next.Auth.LocalUsers[i].PasswordHash = prev.PasswordHash
			}
		}
	}
	curUps := make(map[string]string, len(cur.Upstreams))
	for _, u := range cur.Upstreams {
		if u.InjectAPIKey != "" {
			curUps[u.Name] = u.InjectAPIKey
		}
	}
	for i := range next.Upstreams {
		if next.Upstreams[i].InjectAPIKey == RedactedSecretPlaceholder {
			next.Upstreams[i].InjectAPIKey = curUps[next.Upstreams[i].Name]
		}
	}
	if len(next.BootstrapKeys) == 0 && len(cur.BootstrapKeys) > 0 {
		next.BootstrapKeys = append([]BootstrapKeyConfig(nil), cur.BootstrapKeys...)
	}
	return yaml.Marshal(&next)
}

// OnReload registers a callback invoked synchronously whenever configuration is hot-reloaded.
func (m *Manager) OnReload(fn func(*Config)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.subscribers = append(m.subscribers, fn)
}

// UpdateFromYAML validates new YAML, optionally writes it atomically to disk (falling back to in-place write
// for Docker single-file bind mounts), swaps the pointer, and triggers callbacks.
func (m *Manager) UpdateFromYAML(raw []byte, persist bool) (*Config, error) {
	cfg, err := ParseAndValidate(raw)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	if persist && m.filePath != "" {
		tmpPath := m.filePath + ".tmp"
		wroteAtomic := false
		if err := os.WriteFile(tmpPath, raw, 0o600); err == nil {
			if err := os.Rename(tmpPath, m.filePath); err == nil {
				wroteAtomic = true
			} else {
				_ = os.Remove(tmpPath)
			}
		}
		if !wroteAtomic {
			if err := os.WriteFile(m.filePath, raw, 0o600); err != nil {
				m.mu.Unlock()
				return nil, fmt.Errorf("persist config %s: %w", m.filePath, err)
			}
		}
	}
	m.rawYAML = append([]byte(nil), raw...)
	m.current.Store(cfg)
	subs := append([]func(*Config){}, m.subscribers...)
	m.mu.Unlock()

	for _, fn := range subs {
		fn(cfg)
	}
	return cfg, nil
}

// UpdateStruct serializes a modified Config struct to YAML and delegates to UpdateFromYAML.
// Callers mutating UI policies should preserve hidden secrets from m.Get() before calling UpdateStruct.
func (m *Manager) UpdateStruct(cfg *Config, persist bool) (*Config, error) {
	raw, err := yaml.Marshal(cfg)
	if err != nil {
		return nil, fmt.Errorf("marshal config to YAML: %w", err)
	}
	return m.UpdateFromYAML(raw, persist)
}
