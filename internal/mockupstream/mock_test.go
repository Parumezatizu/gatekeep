package mockupstream

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
)

func TestMockUpstreamEndpoints(t *testing.T) {
	srv := httptest.NewServer(NewHandler())
	defer srv.Close()

	t.Run("healthz", func(t *testing.T) {
		resp, err := http.Get(srv.URL + "/healthz")
		if err != nil {
			t.Fatalf("GET /healthz failed: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200, got %d", resp.StatusCode)
		}
		var body map[string]any
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if body["status"] != "ok" || body["service"] != "gatekeep-mock-upstream" {
			t.Fatalf("unexpected healthz payload: %v", body)
		}
	})

	t.Run("models", func(t *testing.T) {
		resp, err := http.Get(srv.URL + "/v1/models")
		if err != nil {
			t.Fatalf("GET /v1/models failed: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200, got %d", resp.StatusCode)
		}
		var body struct {
			Object string `json:"object"`
			Data   []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if body.Object != "list" || len(body.Data) < 5 {
			t.Fatalf("expected at least 5 models, got %+v", body)
		}
	})

	t.Run("chat_completions_json_echo", func(t *testing.T) {
		payload := `{"model":"gpt-4o","stream":false,"messages":[{"role":"user","content":"Hello sanitized world [REDACTED:OPENAI_KEY]"}]}`
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/chat/completions", strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-GateKeep-User", "alice@example.com")
		req.Header.Set("X-GateKeep-Role", "developer")
		req.Header.Set("X-GateKeep-Tenant", "engineering")
		req.Header.Set("X-GateKeep-Request-ID", "req-123")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("POST /v1/chat/completions failed: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected 200, got %d", resp.StatusCode)
		}
		var out struct {
			Model   string `json:"model"`
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
			Usage struct {
				PromptTokens     int64 `json:"prompt_tokens"`
				CompletionTokens int64 `json:"completion_tokens"`
				TotalTokens      int64 `json:"total_tokens"`
			} `json:"usage"`
			Echo UpstreamEcho `json:"gatekeep_upstream_echo"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode failed: %v", err)
		}
		if out.Echo.ReceivedPrompt != "Hello sanitized world [REDACTED:OPENAI_KEY]" {
			t.Fatalf("unexpected received_prompt: %q", out.Echo.ReceivedPrompt)
		}
		if out.Echo.ReceivedHeaders["X-GateKeep-User"] != "alice@example.com" || out.Echo.ReceivedHeaders["X-GateKeep-Role"] != "developer" {
			t.Fatalf("unexpected received_headers: %+v", out.Echo.ReceivedHeaders)
		}
		if out.Usage.TotalTokens <= 0 || out.Usage.TotalTokens != out.Usage.PromptTokens+out.Usage.CompletionTokens {
			t.Fatalf("invalid usage: %+v", out.Usage)
		}
		if len(out.Choices) == 0 || !strings.Contains(out.Choices[0].Message.Content, "[Upstream Echo]") {
			t.Fatalf("missing [Upstream Echo] in assistant content: %+v", out.Choices)
		}
	})

	t.Run("chat_completions_sse_stream", func(t *testing.T) {
		payload := `{"model":"gpt-4o-mini","stream":true,"messages":[{"role":"user","content":"Stream test prompt"}]}`
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/chat/completions", strings.NewReader(payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Mock-Fast", "1")
		req.Header.Set("X-GateKeep-User", "bob@example.com")
		req.Header.Set("X-GateKeep-Role", "admin")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("SSE request failed: %v", err)
		}
		defer resp.Body.Close()
		if !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
			t.Fatalf("expected text/event-stream, got %q", resp.Header.Get("Content-Type"))
		}

		var assembled strings.Builder
		sawDone := false
		sawUsage := false
		dataFrames := 0

		scanner := bufio.NewScanner(resp.Body)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if !strings.HasPrefix(line, "data:") {
				continue
			}
			data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
			if data == "[DONE]" {
				sawDone = true
				break
			}
			dataFrames++
			var chunk struct {
				Choices []struct {
					Delta struct {
						Content string `json:"content"`
					} `json:"delta"`
				} `json:"choices"`
				Usage *struct {
					TotalTokens int64 `json:"total_tokens"`
				} `json:"usage"`
			}
			if err := json.Unmarshal([]byte(data), &chunk); err != nil {
				t.Fatalf("invalid SSE JSON chunk %q: %v", data, err)
			}
			for _, c := range chunk.Choices {
				assembled.WriteString(c.Delta.Content)
			}
			if chunk.Usage != nil && chunk.Usage.TotalTokens > 0 {
				sawUsage = true
			}
		}
		if !sawDone || !sawUsage || dataFrames < 5 {
			t.Fatalf("expected >=5 chunks, usage frame, and [DONE]; got frames=%d usage=%v done=%v", dataFrames, sawUsage, sawDone)
		}
		if !strings.Contains(assembled.String(), "[Upstream Echo] Received sanitized prompt: Stream test prompt (User: bob@example.com, Role: admin)") {
			t.Fatalf("unexpected assembled stream text: %q", assembled.String())
		}
	})

	t.Run("dify_and_openwebui_and_n8n_ws", func(t *testing.T) {
		// Dify streaming
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/dify/v1/chat-messages", bytes.NewBufferString(`{"query":"hello dify","response_mode":"streaming"}`))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("dify stream failed: %v", err)
		}
		resp.Body.Close()
		if !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
			t.Fatalf("expected dify SSE, got %q", resp.Header.Get("Content-Type"))
		}

		// OpenWebUI JSON
		owResp, err := http.Post(srv.URL+"/openwebui/api/chat", "application/json", bytes.NewBufferString(`{"messages":[{"role":"user","content":"hi openwebui"}]}`))
		if err != nil {
			t.Fatalf("openwebui failed: %v", err)
		}
		owResp.Body.Close()
		if owResp.StatusCode != http.StatusOK {
			t.Fatalf("openwebui status: %d", owResp.StatusCode)
		}

		// n8n WebSocket
		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/n8n/ws"
		hdr := http.Header{}
		hdr.Set("X-GateKeep-User", "ws-agent@example.com")
		conn, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
		if err != nil {
			t.Fatalf("ws dial failed: %v", err)
		}
		defer conn.Close()

		if err := conn.WriteMessage(websocket.TextMessage, []byte("ping-workflow")); err != nil {
			t.Fatalf("ws write failed: %v", err)
		}
		_, reply, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("ws read failed: %v", err)
		}
		if !strings.Contains(string(reply), "ping-workflow") || !strings.Contains(string(reply), "ws-agent@example.com") {
			t.Fatalf("unexpected ws reply: %s", string(reply))
		}
	})
}
