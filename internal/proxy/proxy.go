package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

// Deps holds all modular dependencies injected into the GateKeep Proxy engine.
type Deps struct {
	Config      *config.Manager
	Store       types.Store
	Auth        types.Authenticator
	RBAC        types.RBACEngine
	DLP         types.DLPEngine
	Breaker     types.CircuitBreaker
	Quota       types.QuotaEngine
	Broadcaster types.EventBroadcaster
}

// Handler implements http.Handler for the GateKeep zero-trust security reverse proxy (:8110).
type Handler struct {
	deps      Deps
	transport *http.Transport
}

// NewHandler creates a new GateKeep proxy HTTP handler with SSRF-guarded connection pooling and SSE/WebSocket support.
func NewHandler(deps Deps) *Handler {
	tr := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           config.SafeDialContext(true),
		ForceAttemptHTTP2:     false, // Keep HTTP/1.1 upgrade capability for WebSockets
		DisableCompression:    true,  // Zero gzip buffering for real-time SSE & token inspection
		MaxIdleConns:          256,
		MaxIdleConnsPerHost:   64,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	return &Handler{
		deps:      deps,
		transport: tr,
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	requestID := uuid.NewString()
	w.Header().Set("X-GateKeep-Request-ID", requestID)

	cfg := h.deps.Config.Get()
	clientIP := extractClientIP(r)

	// Stage 0: Canonical Path Normalization & Traversal Rejection (HIGH-01).
	if strings.Contains(r.URL.RawPath, "%2f") || strings.Contains(r.URL.RawPath, "%2F") ||
		strings.Contains(r.URL.RawPath, "%5c") || strings.Contains(r.URL.RawPath, "%5C") ||
		strings.Contains(r.URL.Path, "\\") {
		writeProxyJSON(w, http.StatusBadRequest, map[string]any{
			"error": map[string]any{
				"code":    "invalid_path",
				"message": "encoded slashes or backslashes are not permitted",
			},
		})
		return
	}
	origTrailingSlash := len(r.URL.Path) > 1 && strings.HasSuffix(r.URL.Path, "/")
	canonicalPath := path.Clean("/" + strings.TrimLeft(r.URL.Path, "/"))
	if origTrailingSlash && canonicalPath != "/" {
		canonicalPath += "/"
	}
	r.URL.Path = canonicalPath
	r.URL.RawPath = ""

	// Stage 1: Strict RFC 6455 WebSocket Detection & Unconditional Header / Hop-by-Hop Sanitization (T-01, CRIT-04, HIGH-03).
	isWS := isWebSocketUpgrade(r)
	incomingAPIKey := strings.TrimSpace(r.Header.Get("X-GateKeep-Key"))
	stripUntrustedIdentityHeaders(r.Header)
	sanitizeHopByHopHeaders(r.Header, isWS)

	// Stage 2: Health Endpoint.
	if (r.Method == http.MethodGet || r.Method == http.MethodHead) && r.URL.Path == "/healthz" {
		if cfg.Auth.AllowAnonymousHealth || !cfg.Auth.Enabled {
			writeProxyJSON(w, http.StatusOK, map[string]any{"status": "ok"})
			return
		}
	}

	// Stage 3: Allowlisted Upstream Resolution (T-02 Anti-SSRF).
	matchedUpstream := resolveUpstream(cfg.Upstreams, r.Host, r.URL.Path)
	if matchedUpstream == nil {
		writeProxyJSON(w, http.StatusNotFound, map[string]any{
			"error": map[string]any{
				"code":    "route_not_found",
				"message": fmt.Sprintf("no configured upstream matches path %q", r.URL.Path),
			},
		})
		return
	}

	targetURL, err := url.Parse(matchedUpstream.TargetURL)
	if err != nil {
		writeProxyJSON(w, http.StatusBadGateway, map[string]any{
			"error": map[string]any{
				"code":    "invalid_upstream_target",
				"message": "configured upstream target_url is invalid",
			},
		})
		return
	}

	// Stage 4: Authentication BEFORE Body Buffering (MED-05 Anti-DoS).
	var principal *types.Principal
	if !cfg.Auth.Enabled {
		defTenant := "engineering"
		if len(cfg.Tenants) > 0 {
			defTenant = cfg.Tenants[0].ID
		}
		principal = &types.Principal{
			UserID:     "anonymous",
			TenantID:   defTenant,
			Role:       "admin",
			AuthMethod: "anonymous",
		}
	} else {
		if incomingAPIKey != "" {
			r.Header.Set("X-GateKeep-Key", incomingAPIKey)
		}
		var authErr error
		if h.deps.Auth != nil {
			principal, authErr = h.deps.Auth.AuthenticateRequest(r)
		} else {
			authErr = errors.New("authentication engine not configured")
		}
		// Immediately scrub X-GateKeep-Key so API credentials never leak to upstream services.
		r.Header.Del("X-GateKeep-Key")

		if authErr != nil || principal == nil {
			msg := "authentication required"
			if authErr != nil {
				msg = authErr.Error()
			}
			h.recordAndBroadcast(types.AuditEvent{
				ID:          uuid.NewString(),
				Timestamp:   time.Now().UTC(),
				RequestID:   requestID,
				Method:      r.Method,
				Path:        r.URL.Path,
				Upstream:    matchedUpstream.Name,
				StatusCode:  http.StatusUnauthorized,
				Action:      types.ActionAuthFailed,
				BlockReason: msg,
				LatencyMs:   elapsedMs(start),
				ClientIP:    clientIP,
			})
			writeProxyJSON(w, http.StatusUnauthorized, map[string]any{
				"error": map[string]any{
					"code":    "unauthorized",
					"message": msg,
				},
			})
			return
		}
	}

	// Stage 5: Authenticated Payload Inspection (Non-WebSocket).
	var (
		bodyBytes        []byte
		hasBody          bool
		reqModel         string
		canonicalPayload []byte
		isLLMReq         bool
	)

	if !isWS && r.Body != nil && (r.ContentLength != 0 || r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) {
		maxBytes := cfg.Server.MaxBodyBytes
		if maxBytes <= 0 {
			maxBytes = 10 * 1024 * 1024
		}
		limitedReader := http.MaxBytesReader(w, r.Body, maxBytes)
		bodyBytes, err = io.ReadAll(limitedReader)
		_ = r.Body.Close()
		if err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) || strings.Contains(err.Error(), "request body too large") {
				writeProxyJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
					"error": map[string]any{
						"code":           "payload_too_large",
						"message":        fmt.Sprintf("request body exceeds maximum allowed size (%d bytes)", maxBytes),
						"max_body_bytes": maxBytes,
					},
				})
				return
			}
			writeProxyJSON(w, http.StatusBadRequest, map[string]any{
				"error": map[string]any{
					"code":    "invalid_request_body",
					"message": "failed to read request body",
				},
			})
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(bodyBytes))
		if len(bodyBytes) > 0 {
			hasBody = true
			reqModel, canonicalPayload, isLLMReq = inspectRequestPayload(bodyBytes, r.URL.Path)
		}
	}

	// Stage 6: RBAC & Per-Role RPM Guard.
	if h.deps.RBAC != nil {
		rbacDec := h.deps.RBAC.Authorize(principal, r.Method, r.URL.Path, reqModel)
		if !rbacDec.Allowed {
			statusCode := rbacDec.StatusCode
			if statusCode == 0 {
				statusCode = http.StatusForbidden
			}
			if rbacDec.RetryAfterSec > 0 {
				w.Header().Set("Retry-After", strconv.Itoa(rbacDec.RetryAfterSec))
			}
			errCode := "rbac_denied"
			if statusCode == http.StatusTooManyRequests {
				errCode = "rate_limit_exceeded"
			}
			h.recordAndBroadcast(types.AuditEvent{
				ID:          uuid.NewString(),
				Timestamp:   time.Now().UTC(),
				RequestID:   requestID,
				TenantID:    principal.TenantID,
				UserID:      principal.UserID,
				Role:        principal.Role,
				AuthMethod:  principal.AuthMethod,
				Method:      r.Method,
				Path:        r.URL.Path,
				Upstream:    matchedUpstream.Name,
				Model:       reqModel,
				StatusCode:  statusCode,
				Action:      types.ActionRBACDenied,
				BlockReason: rbacDec.Reason,
				LatencyMs:   elapsedMs(start),
				ClientIP:    clientIP,
			})
			writeProxyJSON(w, statusCode, map[string]any{
				"error": map[string]any{
					"code":                errCode,
					"reason":              rbacDec.Reason,
					"message":             fmt.Sprintf("request denied by RBAC policy (%s)", rbacDec.Reason),
					"role":                principal.Role,
					"retry_after_seconds": rbacDec.RetryAfterSec,
				},
			})
			return
		}
	}

	// Stage 7: Runaway Agent Circuit Breaker.
	if cfg.Breaker.Enabled && h.deps.Breaker != nil {
		shouldCheckBreaker := hasBody ||
			isWS ||
			r.Method == http.MethodPost ||
			r.Method == http.MethodPut ||
			r.Method == http.MethodPatch ||
			h.deps.Breaker.IsTenantOpen(principal.TenantID)

		if shouldCheckBreaker {
			bDec := h.deps.Breaker.Allow(principal.TenantID, principal.UserID, r.URL.Path, canonicalPayload)
			if !bDec.Allowed {
				retrySec := bDec.RetryAfterSec
				if retrySec <= 0 {
					retrySec = cfg.Breaker.CooldownSeconds
				}
				if retrySec > 0 {
					w.Header().Set("Retry-After", strconv.Itoa(retrySec))
				}
				h.recordAndBroadcast(types.AuditEvent{
					ID:          uuid.NewString(),
					Timestamp:   time.Now().UTC(),
					RequestID:   requestID,
					TenantID:    principal.TenantID,
					UserID:      principal.UserID,
					Role:        principal.Role,
					AuthMethod:  principal.AuthMethod,
					Method:      r.Method,
					Path:        r.URL.Path,
					Upstream:    matchedUpstream.Name,
					Model:       reqModel,
					StatusCode:  http.StatusTooManyRequests,
					Action:      types.ActionBreakerTripped,
					BlockReason: bDec.Reason,
					LatencyMs:   elapsedMs(start),
					ClientIP:    clientIP,
				})
				writeProxyJSON(w, http.StatusTooManyRequests, map[string]any{
					"error": map[string]any{
						"code":                "circuit_breaker_open",
						"message":             "runaway agent circuit breaker tripped",
						"reason":              bDec.Reason,
						"streak_count":        bDec.StreakCount,
						"threshold":           bDec.Threshold,
						"retry_after_seconds": retrySec,
					},
				})
				return
			}
		}
	}

	// Stage 8: DLP Secret & PII Auto-Masking.
	var dlpRes types.DLPScanResult
	if hasBody && cfg.DLP.Enabled && cfg.DLP.ScanRequests && h.deps.DLP != nil {
		dlpRes = h.deps.DLP.ScanAndProcess(bodyBytes, r.Header.Get("Content-Type"))
		if dlpRes.Blocked {
			h.recordAndBroadcast(types.AuditEvent{
				ID:              uuid.NewString(),
				Timestamp:       time.Now().UTC(),
				RequestID:       requestID,
				TenantID:        principal.TenantID,
				UserID:          principal.UserID,
				Role:            principal.Role,
				AuthMethod:      principal.AuthMethod,
				Method:          r.Method,
				Path:            r.URL.Path,
				Upstream:        matchedUpstream.Name,
				Model:           reqModel,
				StatusCode:      http.StatusBadRequest,
				Action:          types.ActionDLPBlocked,
				BlockReason:     "dlp_policy_violation",
				DLPFindings:     dlpRes.Findings,
				OriginalPreview: dlpRes.OriginalPreview,
				RedactedPreview: dlpRes.RedactedPreview,
				LatencyMs:       elapsedMs(start),
				ClientIP:        clientIP,
			})
			writeProxyJSON(w, http.StatusBadRequest, map[string]any{
				"error": map[string]any{
					"code":     "dlp_policy_violation",
					"message":  "request blocked by DLP policy due to sensitive data detection",
					"findings": dlpRes.Findings,
				},
			})
			return
		}
		if dlpRes.Modified && dlpRes.SanitizedBody != nil {
			bodyBytes = dlpRes.SanitizedBody
		}
	}

	// Stage 9: Pre-Flight Token & Monetary Budget Check.
	if h.deps.Quota != nil {
		var estPromptTokens int64
		if len(bodyBytes) > 0 {
			estPromptTokens = maxInt64(1, int64((len(bodyBytes)+3)/4))
		}
		qDec, qErr := h.deps.Quota.CheckPreFlight(r.Context(), principal.TenantID, reqModel, estPromptTokens)
		if qErr != nil {
			writeProxyJSON(w, http.StatusInternalServerError, map[string]any{
				"error": map[string]any{
					"code":    "quota_engine_error",
					"message": "failed to evaluate tenant quota",
				},
			})
			return
		}
		if !qDec.Allowed {
			resetAt := ""
			if !qDec.ResetAt.IsZero() {
				resetAt = qDec.ResetAt.UTC().Format(time.RFC3339)
			}
			h.recordAndBroadcast(types.AuditEvent{
				ID:              uuid.NewString(),
				Timestamp:       time.Now().UTC(),
				RequestID:       requestID,
				TenantID:        principal.TenantID,
				UserID:          principal.UserID,
				Role:            principal.Role,
				AuthMethod:      principal.AuthMethod,
				Method:          r.Method,
				Path:            r.URL.Path,
				Upstream:        matchedUpstream.Name,
				Model:           reqModel,
				StatusCode:      http.StatusTooManyRequests,
				Action:          types.ActionQuotaExceeded,
				BlockReason:     qDec.Reason,
				DLPFindings:     dlpRes.Findings,
				OriginalPreview: dlpRes.OriginalPreview,
				RedactedPreview: dlpRes.RedactedPreview,
				LatencyMs:       elapsedMs(start),
				ClientIP:        clientIP,
			})
			writeProxyJSON(w, http.StatusTooManyRequests, map[string]any{
				"error": map[string]any{
					"code":           "quota_exceeded",
					"message":        fmt.Sprintf("tenant %q exceeded %s quota (%s)", principal.TenantID, qDec.Period, qDec.Reason),
					"reason":         qDec.Reason,
					"period":         qDec.Period,
					"current_tokens": qDec.CurrentTokens,
					"limit_tokens":   qDec.LimitTokens,
					"current_usd":    qDec.CurrentUSD,
					"limit_usd":      qDec.LimitUSD,
					"current_jpy":    qDec.CurrentJPY,
					"limit_jpy":      qDec.LimitJPY,
					"reset_at":       resetAt,
				},
			})
			return
		}
	}

	// Stage 10: Reverse Proxy Dispatch (HTTP / Zero-Buffered SSE / WebSocket Tunnel).
	proxyCtx := r.Context()
	var cancelTimeout context.CancelFunc
	if !isWS && matchedUpstream.TimeoutSeconds > 0 {
		proxyCtx, cancelTimeout = context.WithTimeout(proxyCtx, time.Duration(matchedUpstream.TimeoutSeconds)*time.Second)
		defer cancelTimeout()
	}
	outReqBase := r.WithContext(proxyCtx)

	pw := newProxyResponseWriter(w)
	var upstreamErr error

	rp := &httputil.ReverseProxy{
		Transport:     h.transport,
		FlushInterval: -1, // Immediate zero-buffering flush for text/event-stream SSE chunks
		Director: func(outReq *http.Request) {
			outReq.URL.Scheme = targetURL.Scheme
			outReq.URL.Host = targetURL.Host
			outReq.Host = targetURL.Host

			forwardPath := outReq.URL.Path
			if matchedUpstream.StripPrefix {
				cleanPrefix := normalizeRoutePrefix(matchedUpstream.PathPrefix)
				if cleanPrefix != "/" {
					forwardPath = strings.TrimPrefix(forwardPath, cleanPrefix)
					if forwardPath == "" || !strings.HasPrefix(forwardPath, "/") {
						forwardPath = "/" + forwardPath
					}
				}
			}
			outReq.URL.Path = singleJoiningSlash(targetURL.Path, forwardPath)
			outReq.URL.RawPath = ""
			if targetURL.RawQuery == "" || outReq.URL.RawQuery == "" {
				outReq.URL.RawQuery = targetURL.RawQuery + outReq.URL.RawQuery
			} else {
				outReq.URL.RawQuery = targetURL.RawQuery + "&" + outReq.URL.RawQuery
			}

			// Defense-in-depth: strip any untrusted SSO / hop-by-hop headers before injecting verified Principal claims.
			stripUntrustedIdentityHeaders(outReq.Header)
			sanitizeHopByHopHeaders(outReq.Header, isWS)
			outReq.Header.Set("X-GateKeep-User", principal.UserID)
			outReq.Header.Set("X-GateKeep-Role", principal.Role)
			outReq.Header.Set("X-GateKeep-Tenant", principal.TenantID)
			outReq.Header.Set("X-GateKeep-Auth-Method", principal.AuthMethod)
			outReq.Header.Set("X-GateKeep-Request-ID", requestID)

			if matchedUpstream.InjectAPIKey != "" {
				outReq.Header.Set("Authorization", "Bearer "+matchedUpstream.InjectAPIKey)
			}

			if isWS {
				outReq.Body = nil
				outReq.ContentLength = 0
				outReq.Header.Del("Content-Length")
			} else {
				outReq.Header.Del("Accept-Encoding")
				if bodyBytes != nil {
					outReq.Body = io.NopCloser(bytes.NewReader(bodyBytes))
					outReq.ContentLength = int64(len(bodyBytes))
					outReq.GetBody = func() (io.ReadCloser, error) {
						return io.NopCloser(bytes.NewReader(bodyBytes)), nil
					}
					outReq.Header.Set("Content-Length", strconv.Itoa(len(bodyBytes)))
				}
			}
		},
		ErrorHandler: func(rw http.ResponseWriter, req *http.Request, err error) {
			upstreamErr = err
			writeProxyJSON(rw, http.StatusBadGateway, map[string]any{
				"error": map[string]any{
					"code":     "upstream_unavailable",
					"upstream": matchedUpstream.Name,
					"message":  err.Error(),
				},
			})
		},
	}

	rp.ServeHTTP(pw, outReqBase)

	// Stage 11: Non-Destructive Token Accounting, Quota Commit, Audit Persistence & Live Broadcast.
	statusCode := pw.StatusCode()
	usage, finalModel := pw.observer.finalize(len(bodyBytes), reqModel, isLLMReq, pw.bytesWritten, statusCode)

	var costUSD, costJPY float64
	if h.deps.Quota != nil && (usage.PromptTokens > 0 || usage.CompletionTokens > 0 || usage.TotalTokens > 0) && statusCode < 500 && upstreamErr == nil {
		costUSD, costJPY = h.deps.Quota.CalculateCost(finalModel, usage.PromptTokens, usage.CompletionTokens)
		usage.Model = finalModel
		usage.CostUSD = costUSD
		usage.CostJPY = costJPY

		commitCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = h.deps.Quota.CommitUsage(commitCtx, principal.TenantID, principal.UserID, usage)
		cancel()
	}

	finalAction := types.ActionAllowed
	var blockReason string
	if upstreamErr != nil || statusCode >= 500 {
		finalAction = types.ActionUpstreamError
		if upstreamErr != nil {
			blockReason = upstreamErr.Error()
		}
	} else if len(dlpRes.Findings) > 0 && dlpRes.Modified {
		finalAction = types.ActionDLPRedacted
	}

	redactedPreview := dlpRes.RedactedPreview
	if redactedPreview == "" && hasBody && cfg.DLP.Enabled && cfg.DLP.ScanRequests && len(dlpRes.Findings) == 0 {
		redactedPreview = safePreviewSnippet(bodyBytes, 200)
	}

	h.recordAndBroadcast(types.AuditEvent{
		ID:               uuid.NewString(),
		Timestamp:        time.Now().UTC(),
		RequestID:        requestID,
		TenantID:         principal.TenantID,
		UserID:           principal.UserID,
		Role:             principal.Role,
		AuthMethod:       principal.AuthMethod,
		Method:           r.Method,
		Path:             r.URL.Path,
		Upstream:         matchedUpstream.Name,
		Model:            finalModel,
		StatusCode:       statusCode,
		Action:           finalAction,
		BlockReason:      blockReason,
		PromptTokens:     usage.PromptTokens,
		CompletionTokens: usage.CompletionTokens,
		TotalTokens:      usage.TotalTokens,
		CostUSD:          costUSD,
		CostJPY:          costJPY,
		LatencyMs:        elapsedMs(start),
		IsStreaming:      usage.IsStreaming,
		DLPFindings:      dlpRes.Findings,
		OriginalPreview:  dlpRes.OriginalPreview,
		RedactedPreview:  redactedPreview,
		ClientIP:         clientIP,
	})
}

func (h *Handler) recordAndBroadcast(ev types.AuditEvent) {
	if h.deps.Store != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = h.deps.Store.InsertAuditEvent(ctx, ev)
		cancel()
	}
	if h.deps.Broadcaster != nil {
		h.deps.Broadcaster.BroadcastAudit(ev)
	}
}

func stripUntrustedIdentityHeaders(hdr http.Header) {
	for k := range hdr {
		lower := strings.ToLower(k)
		if strings.HasPrefix(lower, "x-gatekeep-") ||
			strings.HasPrefix(lower, "x-auth-request-") ||
			strings.HasPrefix(lower, "remote-") ||
			lower == "x-forwarded-user" ||
			lower == "x-forwarded-role" ||
			lower == "x-forwarded-tenant" ||
			lower == "x-forwarded-email" ||
			lower == "x-forwarded-groups" ||
			lower == "x-forwarded-preferred-username" ||
			lower == "x-forwarded-host" ||
			lower == "x-forwarded-proto" {
			hdr.Del(k)
		}
	}
}

// sanitizeHopByHopHeaders prevents RFC 7230 Connection header smuggling (e.g. "Connection: X-GateKeep-User")
// from causing httputil.ReverseProxy to strip GateKeep's newly injected identity or Authorization headers.
func sanitizeHopByHopHeaders(hdr http.Header, isWS bool) {
	if isWS {
		hdr.Set("Connection", "Upgrade")
		hdr.Set("Upgrade", "websocket")
		return
	}
	hdr.Del("Connection")
	hdr.Del("Upgrade")
}

func normalizeRoutePrefix(prefix string) string {
	p := strings.TrimSpace(prefix)
	p = strings.TrimSuffix(p, "*")
	if p == "" || p == "/" {
		return "/"
	}
	return strings.TrimRight(p, "/")
}

func resolveUpstream(upstreams []config.UpstreamConfig, reqHost, reqPath string) *config.UpstreamConfig {
	reqHostOnly := stripPort(reqHost)
	var best *config.UpstreamConfig
	bestScore := -1

	for i := range upstreams {
		u := &upstreams[i]
		hostBonus := 0
		if u.Host != "" {
			uHostOnly := stripPort(u.Host)
			if !strings.EqualFold(reqHost, u.Host) && !strings.EqualFold(reqHostOnly, uHostOnly) {
				continue
			}
			hostBonus = 10000
		}

		cleanPrefix := normalizeRoutePrefix(u.PathPrefix)
		matched := false
		if cleanPrefix == "/" {
			matched = strings.HasPrefix(reqPath, "/")
		} else if reqPath == cleanPrefix || strings.HasPrefix(reqPath, cleanPrefix+"/") {
			matched = true
		}
		if !matched {
			continue
		}

		score := len(cleanPrefix) + hostBonus
		if score > bestScore {
			bestScore = score
			best = u
		}
	}
	return best
}

func inspectRequestPayload(body []byte, reqPath string) (model string, canonical []byte, isLLMReq bool) {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return "", nil, false
	}

	var rawMap map[string]any
	if err := json.Unmarshal(trimmed, &rawMap); err != nil {
		return "", trimmed, strings.HasPrefix(reqPath, "/v1/") || strings.HasPrefix(reqPath, "/dify/")
	}

	if m, ok := rawMap["model"].(string); ok {
		model = strings.TrimSpace(m)
	}

	canonFields := make(map[string]any)
	promptKeys := []string{"model", "messages", "prompt", "query", "inputs", "tools", "tool_choice"}
	foundPromptField := false
	for _, k := range promptKeys {
		if val, exists := rawMap[k]; exists {
			canonFields[k] = val
			if k != "model" {
				foundPromptField = true
			}
		}
	}
	isLLMReq = foundPromptField || model != ""

	if len(canonFields) > 0 {
		if b, err := json.Marshal(canonFields); err == nil {
			return model, b, isLLMReq
		}
	}
	return model, trimmed, isLLMReq
}

func isWebSocketUpgrade(r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") {
		return false
	}
	if strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key")) == "" ||
		strings.TrimSpace(r.Header.Get("Sec-WebSocket-Version")) != "13" {
		return false
	}
	for _, part := range strings.Split(r.Header.Get("Connection"), ",") {
		if strings.EqualFold(strings.TrimSpace(part), "upgrade") {
			return true
		}
	}
	return false
}

func singleJoiningSlash(a, b string) string {
	aslash := strings.HasSuffix(a, "/")
	bslash := strings.HasPrefix(b, "/")
	switch {
	case aslash && bslash:
		return a + b[1:]
	case !aslash && !bslash:
		return a + "/" + b
	}
	return a + b
}

func stripPort(hostport string) string {
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		return h
	}
	return hostport
}

func extractClientIP(r *http.Request) string {
	remoteHost := r.RemoteAddr
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		remoteHost = host
	}
	if ip := net.ParseIP(remoteHost); ip != nil && ip.IsLoopback() {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if first != "" {
				return first
			}
		}
	}
	return remoteHost
}

func safePreviewSnippet(b []byte, maxRunes int) string {
	s := strings.TrimSpace(string(b))
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes]) + "..."
}

func elapsedMs(start time.Time) float64 {
	return float64(time.Since(start).Microseconds()) / 1000.0
}

func writeProxyJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
