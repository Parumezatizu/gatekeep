package admin

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
	"github.com/Parumezatizu/gatekeep/web"
)

const adminSessionCookieName = "gatekeep_session"

// Deps groups all dependencies injected into the GateKeep Admin Console & Management API server (:8111).
type Deps struct {
	Config        *config.Manager
	Store         types.Store
	Auth          types.Authenticator
	Breaker       types.CircuitBreaker
	Hub           *WebSocketHub
	ProxyLocalURL string
	Version       string
}

// Server serves the Admin Management REST API (/admin/api/*), Live WebSocket stream (/admin/ws/events),
// and embedded React SPA (/*).
type Server struct {
	deps       Deps
	hub        *WebSocketHub
	startedAt  time.Time
	distFS     fs.FS
	fileServer http.Handler
	policyMu   sync.Mutex
}

// NewServer initializes a new GateKeep Admin HTTP server handler.
func NewServer(deps Deps) *Server {
	if deps.Version == "" {
		deps.Version = "1.0.0"
	}
	hub := deps.Hub
	if hub == nil {
		hub = NewWebSocketHub()
	}
	distFS, err := web.DistFS()
	var fileSrv http.Handler
	if err == nil && distFS != nil {
		fileSrv = http.FileServer(http.FS(distFS))
	}
	return &Server{
		deps:       deps,
		hub:        hub,
		startedAt:  time.Now(),
		distFS:     distFS,
		fileServer: fileSrv,
	}
}

// Hub returns the underlying WebSocketHub instance.
func (s *Server) Hub() *WebSocketHub {
	return s.hub
}

// Broadcaster returns the types.EventBroadcaster implementation for wiring into proxy.Deps.
func (s *Server) Broadcaster() types.EventBroadcaster {
	return s.hub
}

// Close shuts down active WebSocket connections cleanly.
func (s *Server) Close() {
	if s.hub != nil {
		s.hub.Close()
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// Hardened security headers on all Admin Console & API responses (T-09, MED-04)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'")

	reqPath := r.URL.Path

	// Real-time WebSocket stream
	if reqPath == "/admin/ws/events" {
		if !s.authorizeAdminIfRequired(w, r) {
			return
		}
		s.hub.ServeWS(w, r)
		return
	}

	// Admin REST API
	if strings.HasPrefix(reqPath, "/admin/api/") {
		w.Header().Set("Cache-Control", "no-store")
		if !s.applyCORS(w, r) {
			return
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		s.routeAdminAPI(w, r)
		return
	}

	// Embedded React SPA
	s.serveSPA(w, r)
}

func isSameOriginRequest(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Host, r.Host)
}

func (s *Server) applyCORS(w http.ResponseWriter, r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	if !isSameOriginRequest(r) {
		writeAdminError(w, http.StatusForbidden, "cross-origin admin API access denied")
		return false
	}
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Set("Access-Control-Allow-Credentials", "true")
	w.Header().Set("Vary", "Origin")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-GateKeep-Key")
	return true
}

func (s *Server) authorizeAdminIfRequired(w http.ResponseWriter, r *http.Request) bool {
	cfg := s.deps.Config.Get()
	if !cfg.Auth.AdminConsoleRequireLogin || !cfg.Auth.Enabled {
		return true
	}
	if s.deps.Auth == nil {
		writeAdminError(w, http.StatusUnauthorized, "authentication engine unavailable")
		return false
	}
	principal, err := s.deps.Auth.AuthenticateRequest(r)
	if err != nil || principal == nil {
		writeAdminError(w, http.StatusUnauthorized, "admin login required")
		return false
	}
	if principal.Role != "admin" {
		writeAdminError(w, http.StatusForbidden, "admin role required")
		return false
	}
	return true
}

func (s *Server) routeAdminAPI(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path

	// Public / Auth bootstrap endpoints
	switch {
	case p == "/admin/api/health" && r.Method == http.MethodGet:
		s.handleHealth(w, r)
		return
	case p == "/admin/api/auth/login" && r.Method == http.MethodPost:
		s.handleAuthLogin(w, r)
		return
	case p == "/admin/api/auth/logout" && r.Method == http.MethodPost:
		s.handleAuthLogout(w, r)
		return
	case p == "/admin/api/auth/session" && r.Method == http.MethodGet:
		s.handleAuthSession(w, r)
		return
	case p == "/admin/api/auth/oidc/login" && r.Method == http.MethodGet:
		if s.deps.Auth == nil {
			writeAdminError(w, http.StatusNotImplemented, "OIDC not configured")
			return
		}
		s.deps.Auth.StartOIDCLogin(w, r)
		return
	case p == "/admin/api/auth/oidc/callback" && r.Method == http.MethodGet:
		if s.deps.Auth == nil {
			writeAdminError(w, http.StatusNotImplemented, "OIDC not configured")
			return
		}
		s.deps.Auth.HandleOIDCCallback(w, r)
		return
	}

	// Enforce admin authentication when auth.admin_console_require_login is enabled
	if !s.authorizeAdminIfRequired(w, r) {
		return
	}

	switch {
	case p == "/admin/api/stats" && r.Method == http.MethodGet:
		s.handleStats(w, r)

	case p == "/admin/api/tenants" && r.Method == http.MethodGet:
		s.handleListTenants(w, r)

	case strings.HasPrefix(p, "/admin/api/tenants/") && strings.HasSuffix(p, "/quota") && r.Method == http.MethodPut:
		id := strings.TrimSuffix(strings.TrimPrefix(p, "/admin/api/tenants/"), "/quota")
		id = strings.Trim(id, "/")
		s.handleUpdateTenantQuota(w, r, id)

	case strings.HasPrefix(p, "/admin/api/tenants/") && strings.HasSuffix(p, "/reset") && r.Method == http.MethodPost:
		id := strings.TrimSuffix(strings.TrimPrefix(p, "/admin/api/tenants/"), "/reset")
		id = strings.Trim(id, "/")
		s.handleResetTenant(w, r, id)

	case p == "/admin/api/keys" && r.Method == http.MethodGet:
		s.handleListKeys(w, r)

	case p == "/admin/api/keys" && r.Method == http.MethodPost:
		s.handleCreateKey(w, r)

	case strings.HasPrefix(p, "/admin/api/keys/") && r.Method == http.MethodDelete:
		id := strings.Trim(strings.TrimPrefix(p, "/admin/api/keys/"), "/")
		s.handleRevokeKey(w, r, id)

	case p == "/admin/api/policies" && r.Method == http.MethodGet:
		s.handleGetPolicies(w, r)

	case p == "/admin/api/policies" && r.Method == http.MethodPut:
		s.handleUpdatePolicies(w, r)

	case p == "/admin/api/config/raw" && r.Method == http.MethodGet:
		s.handleGetRawConfig(w, r)

	case p == "/admin/api/config/validate" && r.Method == http.MethodPost:
		s.handleValidateConfig(w, r)

	case p == "/admin/api/config/raw" && r.Method == http.MethodPut:
		s.handlePutRawConfig(w, r)

	case p == "/admin/api/audit" && r.Method == http.MethodGet:
		s.handleListAudit(w, r)

	case p == "/admin/api/audit/export" && r.Method == http.MethodGet:
		s.handleExportAudit(w, r)

	case p == "/admin/api/playground/run" && r.Method == http.MethodPost:
		s.handlePlaygroundRun(w, r)

	default:
		writeAdminError(w, http.StatusNotFound, fmt.Sprintf("admin API endpoint %s %s not found", r.Method, p))
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	cfg := s.deps.Config.Get()
	_, hash := s.deps.Config.RawYAML()

	upstreams := make([]map[string]any, 0, len(cfg.Upstreams))
	for _, u := range cfg.Upstreams {
		item := map[string]any{
			"name":            u.Name,
			"path_prefix":     u.PathPrefix,
			"target_url":      u.TargetURL,
			"strip_prefix":    u.StripPrefix,
			"timeout_seconds": u.TimeoutSeconds,
		}
		if u.Host != "" {
			item["host"] = u.Host
		}
		upstreams = append(upstreams, item)
	}

	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status":          "ok",
		"version":         s.deps.Version,
		"uptime_seconds":  int64(time.Since(s.startedAt).Seconds()),
		"proxy_listen":    cfg.Server.ProxyListen,
		"admin_listen":    cfg.Server.AdminListen,
		"config_hash":     hash,
		"dlp_mode":        cfg.DLP.Mode,
		"dlp_enabled":     cfg.DLP.Enabled,
		"breaker_enabled": cfg.Breaker.Enabled,
		"oidc_enabled":    cfg.Auth.OIDC.Enabled,
		"upstreams":       upstreams,
	})
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	if s.deps.Auth == nil {
		writeAdminError(w, http.StatusServiceUnavailable, "authentication engine not configured")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid login request body")
		return
	}
	token, principal, err := s.deps.Auth.LoginLocal(r.Context(), strings.TrimSpace(req.Username), req.Password)
	if err != nil {
		writeAdminError(w, http.StatusUnauthorized, "invalid username or password")
		return
	}

	cfg := s.deps.Config.Get()
	ttlSec := cfg.Auth.SessionTTLHours * 3600
	if ttlSec <= 0 {
		ttlSec = 24 * 3600
	}
	http.SetCookie(w, &http.Cookie{
		Name:     adminSessionCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   r.TLS != nil,
		SameSite: http.SameSiteStrictMode,
		MaxAge:   ttlSec,
	})

	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status":    "authenticated",
		"token":     token,
		"principal": principal,
	})
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, _ *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     adminSessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		MaxAge:   -1,
	})
	writeAdminJSON(w, http.StatusOK, map[string]any{"status": "logged_out"})
}

func (s *Server) handleAuthSession(w http.ResponseWriter, r *http.Request) {
	cfg := s.deps.Config.Get()
	if s.deps.Auth != nil {
		if principal, err := s.deps.Auth.AuthenticateRequest(r); err == nil && principal != nil {
			writeAdminJSON(w, http.StatusOK, map[string]any{
				"authenticated":      true,
				"require_login":      cfg.Auth.AdminConsoleRequireLogin,
				"oidc_enabled":       cfg.Auth.OIDC.Enabled,
				"oidc_provider_name": cfg.Auth.OIDC.ProviderName,
				"principal":          principal,
			})
			return
		}
	}

	if !cfg.Auth.AdminConsoleRequireLogin {
		writeAdminJSON(w, http.StatusOK, map[string]any{
			"authenticated":      true,
			"demo_auto_auth":     true,
			"require_login":      false,
			"oidc_enabled":       cfg.Auth.OIDC.Enabled,
			"oidc_provider_name": cfg.Auth.OIDC.ProviderName,
			"principal": types.Principal{
				UserID:     "admin",
				TenantID:   "engineering",
				Role:       "admin",
				AuthMethod: "local_console",
			},
		})
		return
	}

	writeAdminJSON(w, http.StatusOK, map[string]any{
		"authenticated":      false,
		"require_login":      true,
		"oidc_enabled":       cfg.Auth.OIDC.Enabled,
		"oidc_provider_name": cfg.Auth.OIDC.ProviderName,
	})
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	cfg := s.deps.Config.Get()
	if s.deps.Store == nil {
		writeAdminJSON(w, http.StatusOK, types.DashboardStats{
			USDToJPY:       cfg.Currency.USDToJPY,
			Timeseries:     []types.TimeseriesPoint{},
			ModelBreakdown: []types.ModelUsageStat{},
		})
		return
	}
	stats, err := s.deps.Store.GetDashboardStats(r.Context(), cfg.Currency.USDToJPY)
	if err != nil {
		writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to load dashboard stats: %v", err))
		return
	}
	if stats == nil {
		stats = &types.DashboardStats{USDToJPY: cfg.Currency.USDToJPY}
	}
	if stats.Timeseries == nil {
		stats.Timeseries = []types.TimeseriesPoint{}
	}
	if stats.ModelBreakdown == nil {
		stats.ModelBreakdown = []types.ModelUsageStat{}
	}
	if stats.USDToJPY <= 0 {
		stats.USDToJPY = cfg.Currency.USDToJPY
	}
	writeAdminJSON(w, http.StatusOK, stats)
}

func (s *Server) handleListTenants(w http.ResponseWriter, r *http.Request) {
	cfg := s.deps.Config.Get()
	var tenants []types.TenantRecord
	if s.deps.Store != nil {
		var err error
		tenants, err = s.deps.Store.ListTenants(r.Context(), cfg.Currency.USDToJPY)
		if err != nil {
			writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to list tenants: %v", err))
			return
		}
	}
	if tenants == nil {
		tenants = []types.TenantRecord{}
	}
	if s.deps.Breaker != nil {
		for i := range tenants {
			tenants[i].BreakerOpen = s.deps.Breaker.IsTenantOpen(tenants[i].ID)
		}
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"tenants":    tenants,
		"usd_to_jpy": cfg.Currency.USDToJPY,
	})
}

func (s *Server) handleUpdateTenantQuota(w http.ResponseWriter, r *http.Request, tenantID string) {
	if tenantID == "" {
		writeAdminError(w, http.StatusBadRequest, "missing tenant id")
		return
	}
	if s.deps.Store == nil {
		writeAdminError(w, http.StatusServiceUnavailable, "store not configured")
		return
	}
	var req struct {
		DailyTokenLimit   int64   `json:"daily_token_limit"`
		MonthlyTokenLimit int64   `json:"monthly_token_limit"`
		DailyUSDLimit     float64 `json:"daily_usd_limit"`
		MonthlyUSDLimit   float64 `json:"monthly_usd_limit"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid quota JSON payload")
		return
	}
	if req.DailyTokenLimit < 0 || req.MonthlyTokenLimit < 0 || req.DailyUSDLimit < 0 || req.MonthlyUSDLimit < 0 {
		writeAdminError(w, http.StatusBadRequest, "quota limits must be non-negative")
		return
	}

	cfg := s.deps.Config.Get()
	existing, err := s.deps.Store.GetTenant(r.Context(), tenantID, cfg.Currency.USDToJPY)
	if err != nil {
		writeAdminError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if existing == nil {
		writeAdminError(w, http.StatusNotFound, fmt.Sprintf("tenant %q not found", tenantID))
		return
	}

	if err := s.deps.Store.UpdateTenantQuota(r.Context(), tenantID, req.DailyTokenLimit, req.MonthlyTokenLimit, req.DailyUSDLimit, req.MonthlyUSDLimit); err != nil {
		writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to update tenant quota: %v", err))
		return
	}

	updated, err := s.deps.Store.GetTenant(r.Context(), tenantID, cfg.Currency.USDToJPY)
	if err != nil || updated == nil {
		writeAdminError(w, http.StatusInternalServerError, "failed to reload updated tenant")
		return
	}
	if s.deps.Breaker != nil {
		updated.BreakerOpen = s.deps.Breaker.IsTenantOpen(tenantID)
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status": "updated",
		"tenant": updated,
	})
}

func (s *Server) handleResetTenant(w http.ResponseWriter, r *http.Request, tenantID string) {
	if tenantID == "" {
		writeAdminError(w, http.StatusBadRequest, "missing tenant id")
		return
	}
	if s.deps.Store != nil {
		if err := s.deps.Store.ResetTenantUsage(r.Context(), tenantID); err != nil {
			writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to reset tenant usage: %v", err))
			return
		}
	}
	if s.deps.Breaker != nil {
		s.deps.Breaker.ResetTenant(tenantID)
	}

	cfg := s.deps.Config.Get()
	var tenant *types.TenantRecord
	if s.deps.Store != nil {
		var err error
		tenant, err = s.deps.Store.GetTenant(r.Context(), tenantID, cfg.Currency.USDToJPY)
		if err != nil {
			writeAdminError(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	if tenant == nil {
		writeAdminError(w, http.StatusNotFound, fmt.Sprintf("tenant %q not found", tenantID))
		return
	}
	if s.deps.Breaker != nil {
		tenant.BreakerOpen = s.deps.Breaker.IsTenantOpen(tenantID)
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status": "reset",
		"tenant": tenant,
	})
}

func (s *Server) handleListKeys(w http.ResponseWriter, r *http.Request) {
	var keys []types.APIKeyRecord
	if s.deps.Store != nil {
		var err error
		keys, err = s.deps.Store.ListAPIKeys(r.Context())
		if err != nil {
			writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to list API keys: %v", err))
			return
		}
	}
	if keys == nil {
		keys = []types.APIKeyRecord{}
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{"keys": keys})
}

func (s *Server) handleCreateKey(w http.ResponseWriter, r *http.Request) {
	if s.deps.Auth == nil {
		writeAdminError(w, http.StatusServiceUnavailable, "authentication engine not configured")
		return
	}
	var req struct {
		Label    string `json:"label"`
		UserID   string `json:"user_id"`
		TenantID string `json:"tenant_id"`
		Role     string `json:"role"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}
	req.Label = strings.TrimSpace(req.Label)
	req.UserID = strings.TrimSpace(req.UserID)
	req.TenantID = strings.TrimSpace(req.TenantID)
	req.Role = strings.TrimSpace(req.Role)

	if req.Label == "" {
		writeAdminError(w, http.StatusBadRequest, "label is required")
		return
	}
	if req.UserID == "" {
		req.UserID = req.Label
	}
	if req.TenantID == "" {
		req.TenantID = "engineering"
	}
	if req.Role == "" {
		req.Role = "developer"
	}

	plainKey, rec, err := s.deps.Auth.IssueAPIKey(r.Context(), req.Label, req.UserID, req.TenantID, req.Role)
	if err != nil {
		writeAdminError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeAdminJSON(w, http.StatusCreated, map[string]any{
		"plaintext_key": plainKey,
		"key":           rec,
	})
}

func (s *Server) handleRevokeKey(w http.ResponseWriter, r *http.Request, keyID string) {
	if keyID == "" {
		writeAdminError(w, http.StatusBadRequest, "missing key id")
		return
	}
	if s.deps.Store == nil {
		writeAdminError(w, http.StatusServiceUnavailable, "store not configured")
		return
	}
	if err := s.deps.Store.RevokeAPIKey(r.Context(), keyID); err != nil {
		writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to revoke key: %v", err))
		return
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status": "revoked",
		"id":     keyID,
	})
}

func (s *Server) handleGetPolicies(w http.ResponseWriter, _ *http.Request) {
	cfg := s.deps.Config.Get()
	rules := cfg.DLP.Rules
	if rules == nil {
		rules = []config.DLPRuleConfig{}
	}
	dlpCopy := cfg.DLP
	dlpCopy.Rules = rules

	upstreams := cfg.Upstreams
	if upstreams == nil {
		upstreams = []config.UpstreamConfig{}
	}
	models := cfg.Models
	if models == nil {
		models = map[string]config.ModelPricing{}
	}
	oidcCopy := cfg.Auth.OIDC
	if oidcCopy.Scopes == nil {
		oidcCopy.Scopes = []string{}
	}

	writeAdminJSON(w, http.StatusOK, map[string]any{
		"dlp":       dlpCopy,
		"breaker":   cfg.Breaker,
		"rbac":      cfg.RBAC,
		"upstreams": upstreams,
		"models":    models,
		"oidc":      oidcCopy,
	})
}

func (s *Server) handleUpdatePolicies(w http.ResponseWriter, r *http.Request) {
	s.policyMu.Lock()
	defer s.policyMu.Unlock()

	var req struct {
		DLP       *config.DLPConfig               `json:"dlp"`
		Breaker   *config.BreakerConfig           `json:"breaker"`
		RBAC      *config.RBACConfig              `json:"rbac"`
		Upstreams *[]config.UpstreamConfig        `json:"upstreams"`
		Models    *map[string]config.ModelPricing `json:"models"`
		OIDC      *config.OIDCConfig              `json:"oidc"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1*1024*1024)).Decode(&req); err != nil {
		writeAdminError(w, http.StatusBadRequest, fmt.Sprintf("invalid policies JSON: %v", err))
		return
	}

	cur := s.deps.Config.Get()
	cloned := cloneConfigPreservingSecrets(cur)

	if req.DLP != nil {
		cloned.DLP = *req.DLP
	}
	if req.Breaker != nil {
		cloned.Breaker = *req.Breaker
	}
	if req.RBAC != nil {
		cloned.RBAC = *req.RBAC
	}
	if req.Upstreams != nil {
		existingSecrets := make(map[string]string, len(cur.Upstreams))
		for _, u := range cur.Upstreams {
			if u.InjectAPIKey != "" {
				existingSecrets[u.Name] = u.InjectAPIKey
			}
		}
		updatedUps := make([]config.UpstreamConfig, len(*req.Upstreams))
		copy(updatedUps, *req.Upstreams)
		for i := range updatedUps {
			if updatedUps[i].InjectAPIKey == "" {
				if sec, ok := existingSecrets[updatedUps[i].Name]; ok {
					updatedUps[i].InjectAPIKey = sec
				}
			}
		}
		cloned.Upstreams = updatedUps
	}
	if req.Models != nil {
		clonedModels := make(map[string]config.ModelPricing, len(*req.Models))
		for k, v := range *req.Models {
			clonedModels[k] = v
		}
		cloned.Models = clonedModels
	}
	if req.OIDC != nil {
		secret := cur.Auth.OIDC.ClientSecret
		cloned.Auth.OIDC = *req.OIDC
		if cloned.Auth.OIDC.ClientSecret == "" {
			cloned.Auth.OIDC.ClientSecret = secret
		}
	}

	if _, err := s.deps.Config.UpdateStruct(&cloned, true); err != nil {
		writeAdminError(w, http.StatusBadRequest, err.Error())
		return
	}
	_, hash := s.deps.Config.RawYAML()
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status":      "reloaded",
		"config_hash": hash,
	})
}

func cloneConfigPreservingSecrets(src *config.Config) config.Config {
	cp := *src
	cp.Auth.LocalUsers = append([]config.LocalUserConfig(nil), src.Auth.LocalUsers...)
	cp.Auth.OIDC.Scopes = append([]string(nil), src.Auth.OIDC.Scopes...)
	cp.Upstreams = append([]config.UpstreamConfig(nil), src.Upstreams...)
	cp.DLP.Rules = append([]config.DLPRuleConfig(nil), src.DLP.Rules...)
	cp.Tenants = append([]config.TenantConfig(nil), src.Tenants...)
	cp.BootstrapKeys = append([]config.BootstrapKeyConfig(nil), src.BootstrapKeys...)

	if src.RBAC.Roles != nil {
		cp.RBAC.Roles = make(map[string]config.RolePolicy, len(src.RBAC.Roles))
		for roleName, pol := range src.RBAC.Roles {
			cp.RBAC.Roles[roleName] = config.RolePolicy{
				AllowedPrefixes: append([]string(nil), pol.AllowedPrefixes...),
				DeniedPrefixes:  append([]string(nil), pol.DeniedPrefixes...),
				AllowedMethods:  append([]string(nil), pol.AllowedMethods...),
				AllowedModels:   append([]string(nil), pol.AllowedModels...),
				RPMLimit:        pol.RPMLimit,
			}
		}
	}
	if src.Models != nil {
		cp.Models = make(map[string]config.ModelPricing, len(src.Models))
		for k, v := range src.Models {
			cp.Models[k] = v
		}
	}
	return cp
}

func (s *Server) handleGetRawConfig(w http.ResponseWriter, _ *http.Request) {
	redacted, hash, err := s.deps.Config.RedactedYAML()
	if err != nil {
		writeAdminError(w, http.StatusInternalServerError, "failed to render configuration")
		return
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"yaml":        string(redacted),
		"config_hash": hash,
	})
}

func (s *Server) handleValidateConfig(w http.ResponseWriter, r *http.Request) {
	var req struct {
		YAML string `json:"yaml"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024)).Decode(&req); err != nil {
		writeAdminJSON(w, http.StatusBadRequest, map[string]any{
			"valid": false,
			"error": "invalid JSON request body",
		})
		return
	}
	hydrated, err := s.deps.Config.HydrateRedactedSecrets([]byte(req.YAML))
	if err != nil {
		writeAdminJSON(w, http.StatusBadRequest, map[string]any{
			"valid": false,
			"error": err.Error(),
		})
		return
	}
	if _, err := config.ParseAndValidate(hydrated); err != nil {
		writeAdminJSON(w, http.StatusBadRequest, map[string]any{
			"valid": false,
			"error": err.Error(),
		})
		return
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{"valid": true})
}

func (s *Server) handlePutRawConfig(w http.ResponseWriter, r *http.Request) {
	s.policyMu.Lock()
	defer s.policyMu.Unlock()

	var req struct {
		YAML string `json:"yaml"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024)).Decode(&req); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid JSON request body")
		return
	}
	hydrated, err := s.deps.Config.HydrateRedactedSecrets([]byte(req.YAML))
	if err != nil {
		writeAdminError(w, http.StatusBadRequest, err.Error())
		return
	}
	newCfg, err := s.deps.Config.UpdateFromYAML(hydrated, true)
	if err != nil {
		writeAdminError(w, http.StatusBadRequest, err.Error())
		return
	}
	if newCfg != nil && s.deps.Store != nil {
		for _, tc := range newCfg.Tenants {
			_ = s.deps.Store.UpsertTenant(r.Context(), types.TenantRecord{
				ID:                tc.ID,
				Name:              tc.Name,
				DailyTokenLimit:   tc.DailyTokenLimit,
				MonthlyTokenLimit: tc.MonthlyTokenLimit,
				DailyUSDLimit:     tc.DailyUSDLimit,
				MonthlyUSDLimit:   tc.MonthlyUSDLimit,
			})
		}
	}
	_, hash := s.deps.Config.RawYAML()
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"status":      "reloaded",
		"config_hash": hash,
	})
}

func parseAuditFilter(r *http.Request, defaultLimit, maxLimit int) types.AuditFilter {
	q := r.URL.Query()
	action := strings.TrimSpace(q.Get("action"))
	if action == "" {
		action = strings.TrimSpace(q.Get("status"))
	}
	limit := defaultLimit
	if lStr := q.Get("limit"); lStr != "" {
		if v, err := strconv.Atoi(lStr); err == nil && v > 0 {
			limit = v
		}
	}
	if limit > maxLimit {
		limit = maxLimit
	}
	offset := 0
	if oStr := q.Get("offset"); oStr != "" {
		if v, err := strconv.Atoi(oStr); err == nil && v >= 0 {
			offset = v
		}
	}
	return types.AuditFilter{
		Action:   action,
		TenantID: strings.TrimSpace(q.Get("tenant_id")),
		Search:   strings.TrimSpace(q.Get("search")),
		Limit:    limit,
		Offset:   offset,
	}
}

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	if s.deps.Store == nil {
		writeAdminJSON(w, http.StatusOK, map[string]any{
			"events": []types.AuditEvent{},
			"total":  0,
		})
		return
	}
	filter := parseAuditFilter(r, 50, 500)
	events, total, err := s.deps.Store.ListAuditEvents(r.Context(), filter)
	if err != nil {
		writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to query audit logs: %v", err))
		return
	}
	if events == nil {
		events = []types.AuditEvent{}
	}
	for i := range events {
		if events[i].DLPFindings == nil {
			events[i].DLPFindings = []types.DLPFinding{}
		}
	}
	writeAdminJSON(w, http.StatusOK, map[string]any{
		"events": events,
		"total":  total,
	})
}

func sanitizeCSVCell(v string) string {
	if len(v) == 0 {
		return v
	}
	trimmed := strings.TrimLeft(v, " \t\r\n")
	if isCSVFormulaTrigger(v[0]) || (len(trimmed) > 0 && isCSVFormulaTrigger(trimmed[0])) {
		return "'" + v
	}
	return v
}

func isCSVFormulaTrigger(b byte) bool {
	switch b {
	case '=', '+', '-', '@', '\t', '\r', '\n', '|':
		return true
	default:
		return false
	}
}

func (s *Server) handleExportAudit(w http.ResponseWriter, r *http.Request) {
	format := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if format == "" {
		format = "csv"
	}
	filter := parseAuditFilter(r, 5000, 20000)

	var events []types.AuditEvent
	if s.deps.Store != nil {
		var err error
		events, _, err = s.deps.Store.ListAuditEvents(r.Context(), filter)
		if err != nil {
			writeAdminError(w, http.StatusInternalServerError, fmt.Sprintf("failed to export audit logs: %v", err))
			return
		}
	}
	if events == nil {
		events = []types.AuditEvent{}
	}

	if format == "json" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="gatekeep-audit.json"`)
		w.WriteHeader(http.StatusOK)
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		_ = enc.Encode(events)
		return
	}

	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="gatekeep-audit.csv"`)
	w.WriteHeader(http.StatusOK)

	cw := csv.NewWriter(w)
	_ = cw.Write([]string{
		"id", "timestamp", "request_id", "tenant_id", "user_id", "role", "auth_method",
		"method", "path", "upstream", "model", "status_code", "action", "block_reason",
		"prompt_tokens", "completion_tokens", "total_tokens", "cost_usd", "cost_jpy",
		"latency_ms", "is_streaming", "dlp_rules", "redacted_preview", "client_ip",
	})

	for _, ev := range events {
		var rules []string
		for _, f := range ev.DLPFindings {
			rules = append(rules, fmt.Sprintf("%s(%d)", f.RuleID, f.Count))
		}
		_ = cw.Write([]string{
			sanitizeCSVCell(ev.ID),
			ev.Timestamp.UTC().Format(time.RFC3339),
			sanitizeCSVCell(ev.RequestID),
			sanitizeCSVCell(ev.TenantID),
			sanitizeCSVCell(ev.UserID),
			sanitizeCSVCell(ev.Role),
			sanitizeCSVCell(ev.AuthMethod),
			sanitizeCSVCell(ev.Method),
			sanitizeCSVCell(ev.Path),
			sanitizeCSVCell(ev.Upstream),
			sanitizeCSVCell(ev.Model),
			strconv.Itoa(ev.StatusCode),
			sanitizeCSVCell(string(ev.Action)),
			sanitizeCSVCell(ev.BlockReason),
			strconv.FormatInt(ev.PromptTokens, 10),
			strconv.FormatInt(ev.CompletionTokens, 10),
			strconv.FormatInt(ev.TotalTokens, 10),
			fmt.Sprintf("%.6f", ev.CostUSD),
			fmt.Sprintf("%.4f", ev.CostJPY),
			fmt.Sprintf("%.2f", ev.LatencyMs),
			strconv.FormatBool(ev.IsStreaming),
			sanitizeCSVCell(strings.Join(rules, ";")),
			sanitizeCSVCell(ev.RedactedPreview),
			sanitizeCSVCell(ev.ClientIP),
		})
	}
	cw.Flush()
}

func (s *Server) serveSPA(w http.ResponseWriter, r *http.Request) {
	if s.distFS == nil || s.fileServer == nil {
		http.Error(w, "GateKeep Admin UI assets unavailable", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	cleaned := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if cleaned != "" && cleaned != "." {
		if f, err := s.distFS.Open(cleaned); err == nil {
			stat, sErr := f.Stat()
			_ = f.Close()
			if sErr == nil && !stat.IsDir() {
				s.fileServer.ServeHTTP(w, r)
				return
			}
		}
		// Missing asset files under /assets/ should return 404 rather than HTML
		if strings.HasPrefix(cleaned, "assets/") {
			http.NotFound(w, r)
			return
		}
	}

	indexBytes, err := fs.ReadFile(s.distFS, "index.html")
	if err != nil {
		http.Error(w, "index.html missing from embedded dist", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodGet {
		_, _ = w.Write(indexBytes)
	}
}

func writeAdminJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAdminError(w http.ResponseWriter, status int, msg string) {
	writeAdminJSON(w, status, map[string]any{
		"error": msg,
	})
}
