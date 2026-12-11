package mockupstream

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

var seqCounter atomic.Uint64

var wsUpgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	CheckOrigin: func(r *http.Request) bool {
		return true
	},
}

// UpstreamEcho provides undeniable proof of the exact headers and payload that reached upstream.
type UpstreamEcho struct {
	ReceivedPrompt  string            `json:"received_prompt"`
	ReceivedRawBody string            `json:"received_raw_body"`
	ReceivedHeaders map[string]string `json:"received_headers"`
}

// NewHandler builds a multi-protocol mock upstream server supporting OpenAI JSON & SSE,
// Dify JSON & SSE, n8n webhooks & WebSocket passthrough, and Open WebUI endpoints.
func NewHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", handleHealthz)
	mux.HandleFunc("/v1/models", handleModels)
	mux.HandleFunc("/v1/chat/completions", handleChatCompletions)
	mux.HandleFunc("/dify/health", handleDifyHealth)
	mux.HandleFunc("/dify/", handleDify)
	mux.HandleFunc("/n8n/ws", handleN8NWebSocket)
	mux.HandleFunc("/n8n/", handleN8NHTTP)
	mux.HandleFunc("/openwebui/", handleOpenWebUI)
	return mux
}

func captureGateKeepHeaders(r *http.Request) map[string]string {
	out := map[string]string{
		"X-GateKeep-User":       r.Header.Get("X-GateKeep-User"),
		"X-GateKeep-Role":       r.Header.Get("X-GateKeep-Role"),
		"X-GateKeep-Tenant":     r.Header.Get("X-GateKeep-Tenant"),
		"X-GateKeep-Request-ID": r.Header.Get("X-GateKeep-Request-ID"),
	}
	if authMethod := r.Header.Get("X-GateKeep-Auth-Method"); authMethod != "" {
		out["X-GateKeep-Auth-Method"] = authMethod
	}
	// Also record any unexpected X-GateKeep-* headers if any ever leaked through.
	for k, vals := range r.Header {
		if strings.HasPrefix(strings.ToLower(k), "x-gatekeep-") {
			canonical := http.CanonicalHeaderKey(k)
			if _, exists := out[canonical]; !exists && len(vals) > 0 {
				out[canonical] = vals[0]
			}
		}
	}
	return out
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func handleHealthz(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"service": "gatekeep-mock-upstream",
	})
}

func handleModels(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
			"error": map[string]any{"code": "method_not_allowed", "message": "only GET is supported on /v1/models"},
		})
		return
	}
	models := []struct {
		ID      string
		OwnedBy string
	}{
		{"gpt-4o", "openai"},
		{"gpt-4o-mini", "openai"},
		{"claude-3-7-sonnet", "anthropic"},
		{"gemini-2.5-flash", "google"},
		{"llama3.3", "meta-local"},
	}
	data := make([]map[string]any, 0, len(models))
	for _, m := range models {
		data = append(data, map[string]any{
			"id":       m.ID,
			"object":   "model",
			"created":  1735689600,
			"owned_by": m.OwnedBy,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"object":                 "list",
		"data":                   data,
		"gatekeep_upstream_echo": UpstreamEcho{ReceivedHeaders: captureGateKeepHeaders(r)},
	})
}

type chatCompletionReq struct {
	Model    string           `json:"model"`
	Messages []chatMessageReq `json:"messages"`
	Prompt   string           `json:"prompt"`
	Stream   bool             `json:"stream"`
}

type chatMessageReq struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

func extractContentString(c any) string {
	switch v := c.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			if m, ok := item.(map[string]any); ok {
				if txt, ok := m["text"].(string); ok {
					parts = append(parts, txt)
				}
			}
		}
		return strings.Join(parts, " ")
	default:
		return ""
	}
}

func extractLastPrompt(req chatCompletionReq, rawBody string) string {
	for i := len(req.Messages) - 1; i >= 0; i-- {
		if strings.EqualFold(req.Messages[i].Role, "user") {
			if txt := extractContentString(req.Messages[i].Content); txt != "" {
				return txt
			}
		}
	}
	if len(req.Messages) > 0 {
		if txt := extractContentString(req.Messages[len(req.Messages)-1].Content); txt != "" {
			return txt
		}
	}
	if req.Prompt != "" {
		return req.Prompt
	}
	return strings.TrimSpace(rawBody)
}

func splitUTF8Chunks(s string, targetChunks int) []string {
	runes := []rune(s)
	if len(runes) == 0 {
		return []string{""}
	}
	if targetChunks <= 1 || len(runes) <= targetChunks {
		return []string{s}
	}
	chunkSize := (len(runes) + targetChunks - 1) / targetChunks
	var chunks []string
	for i := 0; i < len(runes); i += chunkSize {
		end := i + chunkSize
		if end > len(runes) {
			end = len(runes)
		}
		chunks = append(chunks, string(runes[i:end]))
	}
	return chunks
}

func deterministicTokens(prompt, reply string) (promptTokens, completionTokens, totalTokens int64) {
	p := int64((len(prompt) + 3) / 4)
	if p < 8 {
		p = 8
	}
	c := int64((len(reply) + 3) / 4)
	if c < 20 {
		c = 20
	}
	return p, c, p + c
}

func handleChatCompletions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
			"error": map[string]any{"code": "method_not_allowed", "message": "POST required"},
		})
		return
	}
	rawBytes, err := io.ReadAll(io.LimitReader(r.Body, 16*1024*1024))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": map[string]any{"code": "read_error", "message": err.Error()},
		})
		return
	}
	rawBody := string(rawBytes)

	var req chatCompletionReq
	_ = json.Unmarshal(rawBytes, &req)
	if strings.TrimSpace(req.Model) == "" {
		req.Model = "gpt-4o-mini"
	}

	headers := captureGateKeepHeaders(r)
	gkUser := headers["X-GateKeep-User"]
	if gkUser == "" {
		gkUser = "anonymous"
	}
	gkRole := headers["X-GateKeep-Role"]
	if gkRole == "" {
		gkRole = "none"
	}

	prompt := extractLastPrompt(req, rawBody)
	replyText := fmt.Sprintf(
		"GateKeep Mock LLM (%s) processed request safely. [Upstream Echo] Received sanitized prompt: %s (User: %s, Role: %s)",
		req.Model, prompt, gkUser, gkRole,
	)
	promptTokens, completionTokens, totalTokens := deterministicTokens(prompt, replyText)
	seq := seqCounter.Add(1)
	compID := fmt.Sprintf("chatcmpl-gk-%d", seq)
	created := time.Now().Unix()

	if req.Stream {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)

		flusher, _ := w.(http.Flusher)
		fast := r.Header.Get("X-Mock-Fast") == "1"
		delay := 15 * time.Millisecond
		if fast {
			delay = 0
		}

		chunks := splitUTF8Chunks(replyText, 5)
		for idx, piece := range chunks {
			if idx > 0 && delay > 0 {
				select {
				case <-r.Context().Done():
					return
				case <-time.After(delay):
				}
			}
			delta := map[string]any{"content": piece}
			if idx == 0 {
				delta["role"] = "assistant"
			}
			frame := map[string]any{
				"id":      compID,
				"object":  "chat.completion.chunk",
				"created": created,
				"model":   req.Model,
				"choices": []map[string]any{
					{
						"index":         0,
						"delta":         delta,
						"finish_reason": nil,
					},
				},
			}
			b, _ := json.Marshal(frame)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			if flusher != nil {
				flusher.Flush()
			}
		}

		// Emit finish_reason: stop chunk
		stopFrame := map[string]any{
			"id":      compID,
			"object":  "chat.completion.chunk",
			"created": created,
			"model":   req.Model,
			"choices": []map[string]any{
				{
					"index":         0,
					"delta":         map[string]any{},
					"finish_reason": "stop",
				},
			},
		}
		sb, _ := json.Marshal(stopFrame)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", sb)
		if flusher != nil {
			flusher.Flush()
		}

		// Emit final usage chunk + [DONE]
		usageFrame := map[string]any{
			"id":      compID,
			"object":  "chat.completion.chunk",
			"created": created,
			"model":   req.Model,
			"choices": []any{},
			"usage": map[string]any{
				"prompt_tokens":     promptTokens,
				"completion_tokens": completionTokens,
				"total_tokens":      totalTokens,
			},
		}
		ub, _ := json.Marshal(usageFrame)
		_, _ = fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", ub)
		if flusher != nil {
			flusher.Flush()
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"id":      compID,
		"object":  "chat.completion",
		"created": created,
		"model":   req.Model,
		"choices": []map[string]any{
			{
				"index": 0,
				"message": map[string]any{
					"role":    "assistant",
					"content": replyText,
				},
				"finish_reason": "stop",
			},
		},
		"usage": map[string]any{
			"prompt_tokens":     promptTokens,
			"completion_tokens": completionTokens,
			"total_tokens":      totalTokens,
		},
		"gatekeep_upstream_echo": UpstreamEcho{
			ReceivedPrompt:  prompt,
			ReceivedRawBody: rawBody,
			ReceivedHeaders: headers,
		},
	})
}

func handleDifyHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"service": "dify-mock",
	})
}

func handleDify(w http.ResponseWriter, r *http.Request) {
	rawBytes, _ := io.ReadAll(io.LimitReader(r.Body, 16*1024*1024))
	rawBody := string(rawBytes)
	headers := captureGateKeepHeaders(r)

	var payload struct {
		Query        string         `json:"query"`
		ResponseMode string         `json:"response_mode"`
		Model        string         `json:"model"`
		Inputs       map[string]any `json:"inputs"`
	}
	_ = json.Unmarshal(rawBytes, &payload)
	query := payload.Query
	if query == "" {
		query = strings.TrimSpace(rawBody)
	}
	model := payload.Model
	if model == "" {
		model = "gpt-4o-mini"
	}
	answer := fmt.Sprintf("[Dify Mock] [Upstream Echo] Received sanitized prompt: %s (User: %s, Role: %s)",
		query, headers["X-GateKeep-User"], headers["X-GateKeep-Role"])
	pt, ct, tt := deterministicTokens(query, answer)
	msgID := fmt.Sprintf("dify-msg-%d", seqCounter.Add(1))

	if strings.EqualFold(payload.ResponseMode, "streaming") {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		flusher, _ := w.(http.Flusher)

		for _, piece := range splitUTF8Chunks(answer, 4) {
			frame, _ := json.Marshal(map[string]any{
				"event":      "message",
				"message_id": msgID,
				"answer":     piece,
			})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", frame)
			if flusher != nil {
				flusher.Flush()
			}
		}
		endFrame, _ := json.Marshal(map[string]any{
			"event":      "message_end",
			"message_id": msgID,
			"model":      model,
			"metadata": map[string]any{
				"usage": map[string]any{
					"prompt_tokens":     pt,
					"completion_tokens": ct,
					"total_tokens":      tt,
				},
			},
		})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", endFrame)
		if flusher != nil {
			flusher.Flush()
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"event":      "message",
		"message_id": msgID,
		"model":      model,
		"answer":     answer,
		"metadata": map[string]any{
			"usage": map[string]any{
				"prompt_tokens":     pt,
				"completion_tokens": ct,
				"total_tokens":      tt,
			},
		},
		"gatekeep_upstream_echo": UpstreamEcho{
			ReceivedPrompt:  query,
			ReceivedRawBody: rawBody,
			ReceivedHeaders: headers,
		},
	})
}

func handleN8NWebSocket(w http.ResponseWriter, r *http.Request) {
	headers := captureGateKeepHeaders(r)
	conn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	for {
		mt, msg, err := conn.ReadMessage()
		if err != nil {
			return
		}
		if mt == websocket.BinaryMessage {
			if err := conn.WriteMessage(websocket.BinaryMessage, msg); err != nil {
				return
			}
			continue
		}
		resp, _ := json.Marshal(map[string]any{
			"service":          "n8n-ws",
			"echo":             string(msg),
			"received_headers": headers,
		})
		if err := conn.WriteMessage(websocket.TextMessage, resp); err != nil {
			return
		}
	}
}

func handleN8NHTTP(w http.ResponseWriter, r *http.Request) {
	rawBytes, _ := io.ReadAll(io.LimitReader(r.Body, 16*1024*1024))
	rawBody := string(rawBytes)
	headers := captureGateKeepHeaders(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "executed",
		"service": "n8n-mock",
		"method":  r.Method,
		"path":    r.URL.Path,
		"gatekeep_upstream_echo": UpstreamEcho{
			ReceivedPrompt:  strings.TrimSpace(rawBody),
			ReceivedRawBody: rawBody,
			ReceivedHeaders: headers,
		},
	})
}

func handleOpenWebUI(w http.ResponseWriter, r *http.Request) {
	rawBytes, _ := io.ReadAll(io.LimitReader(r.Body, 16*1024*1024))
	rawBody := string(rawBytes)
	headers := captureGateKeepHeaders(r)

	var req chatCompletionReq
	_ = json.Unmarshal(rawBytes, &req)
	prompt := extractLastPrompt(req, rawBody)
	reply := fmt.Sprintf("[Open WebUI Mock] [Upstream Echo] Received sanitized prompt: %s", prompt)
	pt, ct, tt := deterministicTokens(prompt, reply)

	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "ok",
		"service": "openwebui-mock",
		"method":  r.Method,
		"path":    r.URL.Path,
		"message": reply,
		"usage": map[string]any{
			"prompt_tokens":     pt,
			"completion_tokens": ct,
			"total_tokens":      tt,
		},
		"gatekeep_upstream_echo": UpstreamEcho{
			ReceivedPrompt:  prompt,
			ReceivedRawBody: rawBody,
			ReceivedHeaders: headers,
		},
	})
}
