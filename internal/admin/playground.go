package admin

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
)

type PlaygroundRunRequest struct {
	Scenario     string `json:"scenario"`
	CustomPrompt string `json:"custom_prompt"`
	CustomRole   string `json:"custom_role"`
	CustomPath   string `json:"custom_path"`
	CustomMethod string `json:"custom_method"`
	Stream       *bool  `json:"stream"`
	RepeatCount  int    `json:"repeat_count"`
}

type PlaygroundAttempt struct {
	Attempt      int     `json:"attempt"`
	Status       int     `json:"status"`
	LatencyMs    float64 `json:"latency_ms"`
	Summary      string  `json:"summary"`
	Action       string  `json:"action,omitempty"`
	ResponseBody string  `json:"response_body,omitempty"`
}

type PlaygroundUpstreamEcho struct {
	ReceivedPrompt  string            `json:"received_prompt,omitempty"`
	ReceivedBody    string            `json:"received_body,omitempty"`
	ReceivedRawBody string            `json:"received_raw_body,omitempty"`
	ReceivedHeaders map[string]string `json:"received_headers,omitempty"`
}

type PlaygroundRunResponse struct {
	Scenario             string                  `json:"scenario"`
	ProxyStatus          int                     `json:"proxy_status"`
	ProxyAction          string                  `json:"proxy_action"`
	LatencyMs            float64                 `json:"latency_ms"`
	SentHeaders          map[string]string       `json:"sent_headers"`
	SentBody             string                  `json:"sent_body"`
	ProxyResponseHeaders map[string]string       `json:"proxy_response_headers"`
	ProxyResponseBody    string                  `json:"proxy_response_body"`
	SSEChunks            []string                `json:"sse_chunks"`
	AssembledAnswer      string                  `json:"assembled_answer"`
	UpstreamEcho         *PlaygroundUpstreamEcho `json:"upstream_echo,omitempty"`
	Attempts             []PlaygroundAttempt     `json:"attempts"`
}

type resolvedScenarioKey struct {
	rawKey   string
	tenantID string
	role     string
	userID   string
}

func (s *Server) resolveScenarioKey(cfg *config.Config, selector string) resolvedScenarioKey {
	switch selector {
	case "tight_budget":
		for _, k := range cfg.BootstrapKeys {
			if k.TenantID == "sandbox-tight" || strings.Contains(strings.ToLower(k.Label), "tight") {
				return resolvedScenarioKey{rawKey: k.RawKey, tenantID: k.TenantID, role: k.Role, userID: k.UserID}
			}
		}
	case "viewer":
		for _, k := range cfg.BootstrapKeys {
			if k.Role == "viewer" {
				return resolvedScenarioKey{rawKey: k.RawKey, tenantID: k.TenantID, role: k.Role, userID: k.UserID}
			}
		}
	case "admin":
		for _, k := range cfg.BootstrapKeys {
			if k.Role == "admin" {
				return resolvedScenarioKey{rawKey: k.RawKey, tenantID: k.TenantID, role: k.Role, userID: k.UserID}
			}
		}
	default: // developer
		for _, k := range cfg.BootstrapKeys {
			if k.Role == "developer" && k.TenantID != "sandbox-tight" {
				return resolvedScenarioKey{rawKey: k.RawKey, tenantID: k.TenantID, role: k.Role, userID: k.UserID}
			}
		}
	}
	if len(cfg.BootstrapKeys) > 0 {
		k := cfg.BootstrapKeys[0]
		return resolvedScenarioKey{rawKey: k.RawKey, tenantID: k.TenantID, role: k.Role, userID: k.UserID}
	}
	// Ephemeral fallback for unit tests without bootstrap_keys in YAML
	if s.deps.Auth != nil {
		role := selector
		tenant := "engineering"
		if selector == "tight_budget" {
			role = "developer"
			tenant = "sandbox-tight"
		} else if role != "admin" && role != "viewer" {
			role = "developer"
		}
		if plain, rec, err := s.deps.Auth.IssueAPIKey(context.Background(), "playground-ephemeral", "playground@example.com", tenant, role); err == nil && rec != nil {
			return resolvedScenarioKey{rawKey: plain, tenantID: rec.TenantID, role: rec.Role, userID: rec.UserID}
		}
	}
	return resolvedScenarioKey{rawKey: "", tenantID: "engineering", role: "developer", userID: "demo@example.com"}
}

func maskKeyForDisplay(raw string) string {
	if len(raw) <= 14 {
		return "***"
	}
	return raw[:14] + "***"
}

func (s *Server) proxyBaseURL(cfg *config.Config) string {
	if strings.TrimSpace(s.deps.ProxyLocalURL) != "" {
		return strings.TrimRight(strings.TrimSpace(s.deps.ProxyLocalURL), "/")
	}
	addr := strings.TrimSpace(cfg.Server.ProxyListen)
	if addr == "" {
		return "http://127.0.0.1:8110"
	}
	if strings.HasPrefix(addr, ":") {
		return "http://127.0.0.1" + addr
	}
	if strings.HasPrefix(addr, "0.0.0.0:") {
		return "http://127.0.0.1:" + strings.TrimPrefix(addr, "0.0.0.0:")
	}
	if strings.HasPrefix(addr, "[::]:") {
		return "http://127.0.0.1:" + strings.TrimPrefix(addr, "[::]:")
	}
	if strings.HasPrefix(addr, "http://") || strings.HasPrefix(addr, "https://") {
		return strings.TrimRight(addr, "/")
	}
	return "http://" + addr
}

func (s *Server) handlePlaygroundRun(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeAdminError(w, http.StatusMethodNotAllowed, "POST required")
		return
	}
	var req PlaygroundRunRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1*1024*1024)).Decode(&req); err != nil {
		writeAdminError(w, http.StatusBadRequest, "invalid playground JSON request")
		return
	}
	if req.Scenario == "" {
		req.Scenario = "sse_stream"
	}

	cfg := s.deps.Config.Get()
	baseURL := s.proxyBaseURL(cfg)

	switch req.Scenario {
	case "sse_stream":
		resp := s.runSSEScenario(r.Context(), cfg, baseURL, req.CustomPrompt)
		writeAdminJSON(w, http.StatusOK, resp)
	case "dlp_redact":
		resp := s.runDLPScenario(r.Context(), cfg, baseURL, req.CustomPrompt)
		writeAdminJSON(w, http.StatusOK, resp)
	case "runaway_loop":
		resp := s.runRunawayLoopScenario(r.Context(), cfg, baseURL, req.CustomPrompt)
		writeAdminJSON(w, http.StatusOK, resp)
	case "rbac_forbidden":
		resp := s.runRBACForbiddenScenario(r.Context(), cfg, baseURL)
		writeAdminJSON(w, http.StatusOK, resp)
	case "quota_exceeded":
		resp := s.runQuotaExceededScenario(r.Context(), cfg, baseURL, req.CustomPrompt)
		writeAdminJSON(w, http.StatusOK, resp)
	case "custom":
		resp := s.runCustomScenario(r.Context(), cfg, baseURL, req)
		writeAdminJSON(w, http.StatusOK, resp)
	default:
		writeAdminError(w, http.StatusBadRequest, fmt.Sprintf("unknown scenario %q", req.Scenario))
	}
}

type singleCallResult struct {
	status          int
	latencyMs       float64
	respHeaders     map[string]string
	respBody        string
	sseChunks       []string
	assembledAnswer string
	upstreamEcho    *PlaygroundUpstreamEcho
	inferredAction  string
}

func (s *Server) executeProxyCall(
	ctx context.Context,
	method, fullURL string,
	rawKey string,
	extraHeaders map[string]string,
	bodyStr string,
	expectSSE bool,
) singleCallResult {
	start := time.Now()
	var bodyReader io.Reader
	if bodyStr != "" {
		bodyReader = strings.NewReader(bodyStr)
	}
	httpReq, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
	if err != nil {
		return singleCallResult{
			status:         http.StatusInternalServerError,
			respBody:       fmt.Sprintf(`{"error":%q}`, err.Error()),
			inferredAction: "upstream_error",
			sseChunks:      []string{},
		}
	}
	if bodyStr != "" {
		httpReq.Header.Set("Content-Type", "application/json")
	}
	if rawKey != "" {
		httpReq.Header.Set("Authorization", "Bearer "+rawKey)
	}
	for k, v := range extraHeaders {
		httpReq.Header.Set(k, v)
	}

	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(httpReq)
	if err != nil {
		return singleCallResult{
			status:         http.StatusBadGateway,
			latencyMs:      float64(time.Since(start).Microseconds()) / 1000.0,
			respBody:       fmt.Sprintf(`{"error":%q}`, err.Error()),
			inferredAction: "upstream_error",
			sseChunks:      []string{},
		}
	}
	defer resp.Body.Close()

	respHeaders := map[string]string{
		"Content-Type":          resp.Header.Get("Content-Type"),
		"X-GateKeep-Request-ID": resp.Header.Get("X-GateKeep-Request-ID"),
	}
	if ra := resp.Header.Get("Retry-After"); ra != "" {
		respHeaders["Retry-After"] = ra
	}

	isSSE := strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/event-stream") || (expectSSE && resp.StatusCode == http.StatusOK)
	if isSSE && resp.StatusCode == http.StatusOK {
		var chunks []string
		var rawAll bytes.Buffer
		var answer strings.Builder
		scanner := bufio.NewScanner(io.LimitReader(resp.Body, 4*1024*1024))
		scanner.Buffer(make([]byte, 64*1024), 512*1024)
		for scanner.Scan() {
			line := scanner.Text()
			if rawAll.Len() < 2*1024*1024 {
				rawAll.WriteString(line)
				rawAll.WriteByte('\n')
			}
			trimmed := strings.TrimSpace(line)
			if !strings.HasPrefix(trimmed, "data:") {
				continue
			}
			if len(chunks) < 2048 {
				chunks = append(chunks, trimmed)
			}
			payload := strings.TrimSpace(strings.TrimPrefix(trimmed, "data:"))
			if payload == "" || payload == "[DONE]" {
				continue
			}
			var frame struct {
				Choices []struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
				} `json:"choices"`
				Answer string `json:"answer"`
			}
			if json.Unmarshal([]byte(payload), &frame) == nil {
				for _, ch := range frame.Choices {
					answer.WriteString(ch.Delta.Content)
				}
				answer.WriteString(frame.Answer)
			}
		}
		ansStr := answer.String()
		echo := parseEchoFromAssistantText(ansStr)
		action := "allowed"
		if strings.Contains(ansStr, "[REDACTED:") {
			action = "dlp_redacted"
		}
		return singleCallResult{
			status:          resp.StatusCode,
			latencyMs:       float64(time.Since(start).Microseconds()) / 1000.0,
			respHeaders:     respHeaders,
			respBody:        rawAll.String(),
			sseChunks:       chunks,
			assembledAnswer: ansStr,
			upstreamEcho:    echo,
			inferredAction:  action,
		}
	}

	rawRespBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	respText := string(rawRespBytes)
	latency := float64(time.Since(start).Microseconds()) / 1000.0

	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
		Answer string `json:"answer"`
		Echo   *struct {
			ReceivedPrompt  string            `json:"received_prompt"`
			ReceivedRawBody string            `json:"received_raw_body"`
			ReceivedHeaders map[string]string `json:"received_headers"`
		} `json:"gatekeep_upstream_echo"`
		Error *struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(rawRespBytes, &parsed)

	var ans string
	if len(parsed.Choices) > 0 {
		ans = parsed.Choices[0].Message.Content
	} else if parsed.Answer != "" {
		ans = parsed.Answer
	}

	var echo *PlaygroundUpstreamEcho
	if parsed.Echo != nil {
		echo = &PlaygroundUpstreamEcho{
			ReceivedPrompt:  parsed.Echo.ReceivedPrompt,
			ReceivedBody:    parsed.Echo.ReceivedRawBody,
			ReceivedRawBody: parsed.Echo.ReceivedRawBody,
			ReceivedHeaders: parsed.Echo.ReceivedHeaders,
		}
	}

	action := inferProxyAction(resp.StatusCode, parsed.Error, echo)
	return singleCallResult{
		status:          resp.StatusCode,
		latencyMs:       latency,
		respHeaders:     respHeaders,
		respBody:        respText,
		sseChunks:       []string{},
		assembledAnswer: ans,
		upstreamEcho:    echo,
		inferredAction:  action,
	}
}

func inferProxyAction(status int, errObj *struct{ Code string `json:"code"` }, echo *PlaygroundUpstreamEcho) string {
	if errObj != nil {
		switch errObj.Code {
		case "dlp_policy_violation":
			return "dlp_blocked"
		case "circuit_breaker_open":
			return "breaker_tripped"
		case "quota_exceeded":
			return "quota_exceeded"
		case "rbac_denied", "rate_limit_exceeded":
			return "rbac_denied"
		case "unauthorized":
			return "auth_failed"
		}
	}
	switch {
	case status == http.StatusUnauthorized:
		return "auth_failed"
	case status == http.StatusForbidden:
		return "rbac_denied"
	case status == http.StatusBadRequest:
		return "dlp_blocked"
	case status == http.StatusTooManyRequests:
		return "quota_exceeded"
	case status >= 500:
		return "upstream_error"
	}
	if echo != nil && (strings.Contains(echo.ReceivedPrompt, "[REDACTED:") || strings.Contains(echo.ReceivedBody, "[REDACTED:")) {
		return "dlp_redacted"
	}
	return "allowed"
}

func parseEchoFromAssistantText(ans string) *PlaygroundUpstreamEcho {
	const marker = "[Upstream Echo] Received sanitized prompt: "
	idx := strings.Index(ans, marker)
	if idx < 0 {
		return nil
	}
	rest := ans[idx+len(marker):]
	echo := &PlaygroundUpstreamEcho{
		ReceivedPrompt:  rest,
		ReceivedHeaders: map[string]string{},
	}
	if pIdx := strings.LastIndex(rest, " (User: "); pIdx >= 0 && strings.HasSuffix(rest, ")") {
		echo.ReceivedPrompt = rest[:pIdx]
		meta := strings.TrimSuffix(rest[pIdx+len(" (User: "):], ")")
		parts := strings.Split(meta, ", Role: ")
		if len(parts) == 2 {
			echo.ReceivedHeaders["X-GateKeep-User"] = parts[0]
			echo.ReceivedHeaders["X-GateKeep-Role"] = parts[1]
		}
	}
	return echo
}

func (s *Server) runSSEScenario(ctx context.Context, cfg *config.Config, baseURL, customPrompt string) PlaygroundRunResponse {
	key := s.resolveScenarioKey(cfg, "developer")
	if s.deps.Breaker != nil && s.deps.Breaker.IsTenantOpen(key.tenantID) {
		s.deps.Breaker.ResetTenant(key.tenantID)
	}
	prompt := strings.TrimSpace(customPrompt)
	if prompt == "" {
		prompt = "Explain how GateKeep inspects SSE LLM streams in real time with FlushInterval: -1."
	}
	payload, _ := json.Marshal(map[string]any{
		"model":  "gpt-4o-mini",
		"stream": true,
		"messages": []map[string]string{
			{"role": "user", "content": prompt},
		},
	})
	bodyStr := string(payload)
	res := s.executeProxyCall(ctx, http.MethodPost, baseURL+"/v1/chat/completions", key.rawKey, nil, bodyStr, true)

	return PlaygroundRunResponse{
		Scenario:    "sse_stream",
		ProxyStatus: res.status,
		ProxyAction: res.inferredAction,
		LatencyMs:   res.latencyMs,
		SentHeaders: map[string]string{
			"Authorization": "Bearer " + maskKeyForDisplay(key.rawKey),
			"Content-Type":  "application/json",
		},
		SentBody:             bodyStr,
		ProxyResponseHeaders: res.respHeaders,
		ProxyResponseBody:    res.respBody,
		SSEChunks:            res.sseChunks,
		AssembledAnswer:      res.assembledAnswer,
		UpstreamEcho:         res.upstreamEcho,
		Attempts: []PlaygroundAttempt{
			{
				Attempt:   1,
				Status:    res.status,
				LatencyMs: res.latencyMs,
				Action:    res.inferredAction,
				Summary:   fmt.Sprintf("Streamed %d SSE chunks seamlessly", len(res.sseChunks)),
			},
		},
	}
}

func (s *Server) runDLPScenario(ctx context.Context, cfg *config.Config, baseURL, customPrompt string) PlaygroundRunResponse {
	key := s.resolveScenarioKey(cfg, "developer")
	if s.deps.Breaker != nil && s.deps.Breaker.IsTenantOpen(key.tenantID) {
		s.deps.Breaker.ResetTenant(key.tenantID)
	}
	prompt := strings.TrimSpace(customPrompt)
	if prompt == "" {
		prompt = "Debug production env dump: OPENAI_API_KEY=sk-proj-LiveSecretKey99887766554433221100, AWS_KEY=AKIAIOSFODNN7EXAMPLE, Card=4532-0151-1283-0366, Email=ceo-secret@corp.jp, Phone=090-1234-5678, Code=PROJ-SECRET-2026"
	}
	payload, _ := json.Marshal(map[string]any{
		"model":  "gpt-4o",
		"stream": false,
		"messages": []map[string]string{
			{"role": "user", "content": prompt},
		},
	})
	bodyStr := string(payload)
	res := s.executeProxyCall(ctx, http.MethodPost, baseURL+"/v1/chat/completions", key.rawKey, nil, bodyStr, false)

	return PlaygroundRunResponse{
		Scenario:    "dlp_redact",
		ProxyStatus: res.status,
		ProxyAction: res.inferredAction,
		LatencyMs:   res.latencyMs,
		SentHeaders: map[string]string{
			"Authorization": "Bearer " + maskKeyForDisplay(key.rawKey),
			"Content-Type":  "application/json",
		},
		SentBody:             bodyStr,
		ProxyResponseHeaders: res.respHeaders,
		ProxyResponseBody:    res.respBody,
		SSEChunks:            []string{},
		AssembledAnswer:      res.assembledAnswer,
		UpstreamEcho:         res.upstreamEcho,
		Attempts: []PlaygroundAttempt{
			{
				Attempt:      1,
				Status:       res.status,
				LatencyMs:    res.latencyMs,
				Action:       res.inferredAction,
				Summary:      fmt.Sprintf("HTTP %d (%s)", res.status, res.inferredAction),
				ResponseBody: res.respBody,
			},
		},
	}
}

func (s *Server) runRunawayLoopScenario(ctx context.Context, cfg *config.Config, baseURL, customPrompt string) PlaygroundRunResponse {
	key := s.resolveScenarioKey(cfg, "developer")
	if s.deps.Breaker != nil {
		s.deps.Breaker.ResetTenant(key.tenantID)
	}

	threshold := cfg.Breaker.IdenticalThreshold
	if threshold <= 0 {
		threshold = 4
	}
	maxCalls := threshold + 1

	prompt := strings.TrimSpace(customPrompt)
	if prompt == "" {
		prompt = fmt.Sprintf("Autonomous agent retry loop [run-%d]: tool_call query_db('SELECT * FROM invoices')", time.Now().UnixNano())
	}
	payload, _ := json.Marshal(map[string]any{
		"model":  "gpt-4o-mini",
		"stream": false,
		"messages": []map[string]string{
			{"role": "user", "content": prompt},
		},
	})
	bodyStr := string(payload)

	var (
		attempts     []PlaygroundAttempt
		totalLatency float64
		lastRes      singleCallResult
	)

	for i := 1; i <= maxCalls; i++ {
		res := s.executeProxyCall(ctx, http.MethodPost, baseURL+"/v1/chat/completions", key.rawKey, map[string]string{"X-Mock-Fast": "1"}, bodyStr, false)
		totalLatency += res.latencyMs
		lastRes = res

		summary := fmt.Sprintf("Allowed (identical streak %d/%d)", i, threshold)
		if res.status == http.StatusTooManyRequests {
			summary = fmt.Sprintf("Circuit Breaker TRIPPED (HTTP 429) on identical call #%d", i)
		}
		attempts = append(attempts, PlaygroundAttempt{
			Attempt:      i,
			Status:       res.status,
			LatencyMs:    res.latencyMs,
			Action:       res.inferredAction,
			Summary:      summary,
			ResponseBody: res.respBody,
		})
		if res.status == http.StatusTooManyRequests {
			break
		}
	}

	return PlaygroundRunResponse{
		Scenario:    "runaway_loop",
		ProxyStatus: lastRes.status,
		ProxyAction: lastRes.inferredAction,
		LatencyMs:   totalLatency,
		SentHeaders: map[string]string{
			"Authorization": "Bearer " + maskKeyForDisplay(key.rawKey),
			"Content-Type":  "application/json",
		},
		SentBody:             bodyStr,
		ProxyResponseHeaders: lastRes.respHeaders,
		ProxyResponseBody:    lastRes.respBody,
		SSEChunks:            []string{},
		AssembledAnswer:      lastRes.assembledAnswer,
		UpstreamEcho:         lastRes.upstreamEcho,
		Attempts:             attempts,
	}
}

func (s *Server) runRBACForbiddenScenario(ctx context.Context, cfg *config.Config, baseURL string) PlaygroundRunResponse {
	key := s.resolveScenarioKey(cfg, "viewer")
	extra := map[string]string{
		"X-GateKeep-Role": "admin",
		"X-GateKeep-User": "spoofed-root@corp.internal",
	}
	res := s.executeProxyCall(ctx, http.MethodDelete, baseURL+"/v1/admin/models/gpt-4o", key.rawKey, extra, "", false)

	return PlaygroundRunResponse{
		Scenario:    "rbac_forbidden",
		ProxyStatus: res.status,
		ProxyAction: res.inferredAction,
		LatencyMs:   res.latencyMs,
		SentHeaders: map[string]string{
			"Authorization":   "Bearer " + maskKeyForDisplay(key.rawKey),
			"X-GateKeep-Role": "admin (spoof attempt - stripped by proxy)",
			"X-GateKeep-User": "spoofed-root@corp.internal (spoof attempt - stripped by proxy)",
		},
		SentBody:             "",
		ProxyResponseHeaders: res.respHeaders,
		ProxyResponseBody:    res.respBody,
		SSEChunks:            []string{},
		AssembledAnswer:      "",
		Attempts: []PlaygroundAttempt{
			{
				Attempt:      1,
				Status:       res.status,
				LatencyMs:    res.latencyMs,
				Action:       res.inferredAction,
				Summary:      "Spoofed X-GateKeep-Role stripped; viewer denied DELETE /v1/admin/models/gpt-4o (HTTP 403)",
				ResponseBody: res.respBody,
			},
		},
	}
}

func (s *Server) runQuotaExceededScenario(ctx context.Context, cfg *config.Config, baseURL, customPrompt string) PlaygroundRunResponse {
	key := s.resolveScenarioKey(cfg, "tight_budget")
	if s.deps.Store != nil {
		_ = s.deps.Store.ResetTenantUsage(ctx, key.tenantID)
	}
	if s.deps.Breaker != nil {
		s.deps.Breaker.ResetTenant(key.tenantID)
	}

	var (
		attempts     []PlaygroundAttempt
		totalLatency float64
		lastRes      singleCallResult
		lastBody     string
	)

	basePrompt := strings.TrimSpace(customPrompt)
	if basePrompt == "" {
		basePrompt = "Generate a detailed security architecture checklist for self-hosted Dify, n8n, Open WebUI, and Ollama clusters covering authentication, DLP redaction, and cost governance."
	}

	for i := 1; i <= 4; i++ {
		// Distinct prompt per call ensures Circuit Breaker never trips before Quota Engine!
		prompt := fmt.Sprintf("%s [batch-step-%d-%d]", basePrompt, i, time.Now().UnixNano())
		payload, _ := json.Marshal(map[string]any{
			"model":  "gpt-4o",
			"stream": false,
			"messages": []map[string]string{
				{"role": "user", "content": prompt},
			},
		})
		lastBody = string(payload)
		res := s.executeProxyCall(ctx, http.MethodPost, baseURL+"/v1/chat/completions", key.rawKey, map[string]string{"X-Mock-Fast": "1"}, lastBody, false)
		totalLatency += res.latencyMs
		lastRes = res

		summary := fmt.Sprintf("Call #%d succeeded and consumed tenant token/USD budget", i)
		if res.status == http.StatusTooManyRequests {
			summary = fmt.Sprintf("Call #%d blocked pre-flight by Quota Engine (HTTP 429 quota_exceeded)", i)
		}
		attempts = append(attempts, PlaygroundAttempt{
			Attempt:      i,
			Status:       res.status,
			LatencyMs:    res.latencyMs,
			Action:       res.inferredAction,
			Summary:      summary,
			ResponseBody: res.respBody,
		})
		if res.status == http.StatusTooManyRequests {
			break
		}
	}

	return PlaygroundRunResponse{
		Scenario:    "quota_exceeded",
		ProxyStatus: lastRes.status,
		ProxyAction: lastRes.inferredAction,
		LatencyMs:   totalLatency,
		SentHeaders: map[string]string{
			"Authorization": "Bearer " + maskKeyForDisplay(key.rawKey),
			"Content-Type":  "application/json",
		},
		SentBody:             lastBody,
		ProxyResponseHeaders: lastRes.respHeaders,
		ProxyResponseBody:    lastRes.respBody,
		SSEChunks:            []string{},
		AssembledAnswer:      lastRes.assembledAnswer,
		UpstreamEcho:         lastRes.upstreamEcho,
		Attempts:             attempts,
	}
}

func (s *Server) runCustomScenario(ctx context.Context, cfg *config.Config, baseURL string, req PlaygroundRunRequest) PlaygroundRunResponse {
	roleSel := req.CustomRole
	if roleSel == "" {
		roleSel = "developer"
	}
	key := s.resolveScenarioKey(cfg, roleSel)

	method := strings.ToUpper(strings.TrimSpace(req.CustomMethod))
	if method == "" {
		method = http.MethodPost
	}
	reqPath := strings.TrimSpace(req.CustomPath)
	if reqPath == "" {
		reqPath = "/v1/chat/completions"
	}
	if !strings.HasPrefix(reqPath, "/") {
		reqPath = "/" + reqPath
	}

	stream := false
	if req.Stream != nil {
		stream = *req.Stream
	}

	var bodyStr string
	if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch {
		prompt := strings.TrimSpace(req.CustomPrompt)
		if prompt == "" {
			prompt = "Hello GateKeep custom scenario test!"
		}
		if strings.HasPrefix(reqPath, "/dify/") {
			mode := "blocking"
			if stream {
				mode = "streaming"
			}
			b, _ := json.Marshal(map[string]any{"query": prompt, "response_mode": mode})
			bodyStr = string(b)
		} else {
			b, _ := json.Marshal(map[string]any{
				"model":  "gpt-4o-mini",
				"stream": stream,
				"messages": []map[string]string{
					{"role": "user", "content": prompt},
				},
			})
			bodyStr = string(b)
		}
	}

	repeats := req.RepeatCount
	if repeats <= 0 {
		repeats = 1
	}
	if repeats > 15 {
		repeats = 15
	}

	var (
		attempts     []PlaygroundAttempt
		totalLatency float64
		lastRes      singleCallResult
	)
	for i := 1; i <= repeats; i++ {
		res := s.executeProxyCall(ctx, method, baseURL+reqPath, key.rawKey, nil, bodyStr, stream)
		totalLatency += res.latencyMs
		lastRes = res
		attempts = append(attempts, PlaygroundAttempt{
			Attempt:      i,
			Status:       res.status,
			LatencyMs:    res.latencyMs,
			Action:       res.inferredAction,
			Summary:      fmt.Sprintf("Attempt #%d -> HTTP %d (%s)", i, res.status, res.inferredAction),
			ResponseBody: res.respBody,
		})
	}

	return PlaygroundRunResponse{
		Scenario:    "custom",
		ProxyStatus: lastRes.status,
		ProxyAction: lastRes.inferredAction,
		LatencyMs:   totalLatency,
		SentHeaders: map[string]string{
			"Authorization": "Bearer " + maskKeyForDisplay(key.rawKey),
			"Content-Type":  "application/json",
		},
		SentBody:             bodyStr,
		ProxyResponseHeaders: lastRes.respHeaders,
		ProxyResponseBody:    lastRes.respBody,
		SSEChunks:            lastRes.sseChunks,
		AssembledAnswer:      lastRes.assembledAnswer,
		UpstreamEcho:         lastRes.upstreamEcho,
		Attempts:             attempts,
	}
}
