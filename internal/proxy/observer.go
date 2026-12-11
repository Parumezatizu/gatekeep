package proxy

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"net"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/gatekeep-oss/gatekeep/internal/types"
)

const (
	maxSSELineBytes = 256 * 1024
	maxJSONCapBytes = 2 * 1024 * 1024
)

// proxyResponseWriter wraps http.ResponseWriter to observe status code and response chunks
// with zero buffering while preserving http.Flusher (SSE) and http.Hijacker (WebSocket).
type proxyResponseWriter struct {
	http.ResponseWriter
	statusCode   int
	wroteHeader  bool
	hijacked     bool
	bytesWritten int64
	observer     *responseObserver
}

func newProxyResponseWriter(w http.ResponseWriter) *proxyResponseWriter {
	return &proxyResponseWriter{
		ResponseWriter: w,
		observer:       &responseObserver{},
	}
}

func (pw *proxyResponseWriter) WriteHeader(code int) {
	if pw.wroteHeader {
		return
	}
	pw.statusCode = code
	pw.wroteHeader = true
	pw.observer.initContentType(pw.Header().Get("Content-Type"))
	pw.ResponseWriter.WriteHeader(code)
}

func (pw *proxyResponseWriter) Write(p []byte) (int, error) {
	if !pw.wroteHeader {
		pw.WriteHeader(http.StatusOK)
	}
	n, err := pw.ResponseWriter.Write(p)
	if n > 0 {
		pw.bytesWritten += int64(n)
		pw.observer.observe(p[:n])
	}
	return n, err
}

func (pw *proxyResponseWriter) Flush() {
	if fl, ok := pw.ResponseWriter.(http.Flusher); ok {
		fl.Flush()
	}
}

func (pw *proxyResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hj, ok := pw.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("underlying ResponseWriter does not support http.Hijacker")
	}
	conn, rw, err := hj.Hijack()
	if err == nil {
		pw.hijacked = true
		if !pw.wroteHeader {
			pw.statusCode = http.StatusSwitchingProtocols
			pw.wroteHeader = true
		}
	}
	return conn, rw, err
}

func (pw *proxyResponseWriter) Unwrap() http.ResponseWriter {
	return pw.ResponseWriter
}

func (pw *proxyResponseWriter) StatusCode() int {
	if pw.statusCode == 0 {
		return http.StatusOK
	}
	return pw.statusCode
}

type responseObserver struct {
	initialized bool
	isSSE       bool
	isJSON      bool

	// SSE line scanner state
	lineBuf      bytes.Buffer
	lineOverflow bool

	// JSON accumulator state
	jsonBuf      bytes.Buffer
	jsonOverflow bool

	// Observed token & model state
	observedModel     string
	hasExactUsage     bool
	exactPromptTokens int64
	exactCompTokens   int64
	exactTotalTokens  int64
	streamedRunes     int64
}

func (o *responseObserver) initContentType(ct string) {
	if o.initialized {
		return
	}
	o.initialized = true
	lower := strings.ToLower(ct)
	switch {
	case strings.Contains(lower, "text/event-stream"):
		o.isSSE = true
	case strings.Contains(lower, "application/json"):
		o.isJSON = true
	}
}

func (o *responseObserver) observe(chunk []byte) {
	if o.isSSE {
		o.observeSSE(chunk)
		return
	}
	if o.isJSON && !o.jsonOverflow {
		if o.jsonBuf.Len()+len(chunk) <= maxJSONCapBytes {
			_, _ = o.jsonBuf.Write(chunk)
		} else {
			o.jsonOverflow = true
		}
	}
}

func (o *responseObserver) observeSSE(chunk []byte) {
	for len(chunk) > 0 {
		idx := bytes.IndexByte(chunk, '\n')
		if idx < 0 {
			if !o.lineOverflow {
				if o.lineBuf.Len()+len(chunk) <= maxSSELineBytes {
					_, _ = o.lineBuf.Write(chunk)
				} else {
					o.lineOverflow = true
					o.lineBuf.Reset()
				}
			}
			return
		}
		part := chunk[:idx]
		chunk = chunk[idx+1:]
		if !o.lineOverflow {
			if o.lineBuf.Len()+len(part) <= maxSSELineBytes {
				_, _ = o.lineBuf.Write(part)
				o.parseSSELine(o.lineBuf.String())
			}
		}
		o.lineBuf.Reset()
		o.lineOverflow = false
	}
}

type rawUsagePayload struct {
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
	InputTokens      int64 `json:"input_tokens"`
	OutputTokens     int64 `json:"output_tokens"`
}

func (u *rawUsagePayload) extract() (pt, ct, tt int64, ok bool) {
	if u == nil {
		return 0, 0, 0, false
	}
	pt = maxInt64(0, u.PromptTokens)
	if pt == 0 && u.InputTokens > 0 {
		pt = u.InputTokens
	}
	ct = maxInt64(0, u.CompletionTokens)
	if ct == 0 && u.OutputTokens > 0 {
		ct = u.OutputTokens
	}
	tt = maxInt64(0, u.TotalTokens)
	if tt < pt+ct {
		tt = pt + ct
	}
	if pt > 0 || ct > 0 || tt > 0 {
		return pt, ct, tt, true
	}
	return 0, 0, 0, false
}

type sseEnvelope struct {
	Model    string `json:"model"`
	Answer   string `json:"answer"`
	Response string `json:"response"`
	Choices  []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
		Text string `json:"text"`
	} `json:"choices"`
	Usage    *rawUsagePayload `json:"usage"`
	Metadata *struct {
		Usage *rawUsagePayload `json:"usage"`
	} `json:"metadata"`
	Message *struct {
		Model string           `json:"model"`
		Usage *rawUsagePayload `json:"usage"`
	} `json:"message"`
}

func (o *responseObserver) applyUsage(u *rawUsagePayload) {
	if pt, ct, tt, ok := u.extract(); ok {
		o.hasExactUsage = true
		if pt > 0 {
			o.exactPromptTokens = pt
		}
		if ct > 0 {
			o.exactCompTokens = ct
		}
		if tt > 0 {
			o.exactTotalTokens = tt
		} else {
			o.exactTotalTokens = o.exactPromptTokens + o.exactCompTokens
		}
	}
}

func (o *responseObserver) parseSSELine(rawLine string) {
	line := strings.TrimSpace(rawLine)
	if !strings.HasPrefix(line, "data:") {
		return
	}
	payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
	if payload == "" || payload == "[DONE]" {
		return
	}
	var env sseEnvelope
	if err := json.Unmarshal([]byte(payload), &env); err != nil {
		return
	}
	if env.Model != "" && o.observedModel == "" {
		o.observedModel = env.Model
	}
	if env.Message != nil && env.Message.Model != "" && o.observedModel == "" {
		o.observedModel = env.Message.Model
	}
	for _, ch := range env.Choices {
		if ch.Delta.Content != "" {
			o.streamedRunes += int64(utf8.RuneCountInString(ch.Delta.Content))
		}
		if ch.Text != "" {
			o.streamedRunes += int64(utf8.RuneCountInString(ch.Text))
		}
	}
	if env.Answer != "" {
		o.streamedRunes += int64(utf8.RuneCountInString(env.Answer))
	}
	if env.Response != "" {
		o.streamedRunes += int64(utf8.RuneCountInString(env.Response))
	}
	o.applyUsage(env.Usage)
	if env.Metadata != nil {
		o.applyUsage(env.Metadata.Usage)
	}
	if env.Message != nil {
		o.applyUsage(env.Message.Usage)
	}
}

type jsonResponseEnvelope struct {
	Model    string `json:"model"`
	Answer   string `json:"answer"`
	Response string `json:"response"`
	Choices  []struct {
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
		Text string `json:"text"`
	} `json:"choices"`
	Content []struct {
		Text string `json:"text"`
	} `json:"content"`
	Message *struct {
		Content string `json:"content"`
	} `json:"message"`
	Usage    *rawUsagePayload `json:"usage"`
	Metadata *struct {
		Usage *rawUsagePayload `json:"usage"`
	} `json:"metadata"`
	// Ollama native token fields
	PromptEvalCount int64 `json:"prompt_eval_count"`
	EvalCount       int64 `json:"eval_count"`
}

func (o *responseObserver) finalize(reqBodyBytes int, reqModel string, isLLMReq bool, totalRespBytes int64, statusCode int) (types.TokenUsage, string) {
	if o.isSSE && o.lineBuf.Len() > 0 && !o.lineOverflow {
		o.parseSSELine(o.lineBuf.String())
		o.lineBuf.Reset()
	}

	finalModel := reqModel
	usage := types.TokenUsage{
		IsStreaming: o.isSSE,
	}

	if o.isSSE {
		if finalModel == "" {
			finalModel = o.observedModel
		}
		usage.Model = finalModel
		if o.hasExactUsage {
			usage.PromptTokens = o.exactPromptTokens
			usage.CompletionTokens = o.exactCompTokens
			usage.TotalTokens = o.exactTotalTokens
			if usage.TotalTokens == 0 {
				usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
			}
			usage.IsEstimated = false
			return usage, finalModel
		}
		if statusCode < 400 && (o.streamedRunes > 0 || (isLLMReq && reqBodyBytes > 0)) {
			if reqBodyBytes > 0 {
				usage.PromptTokens = maxInt64(1, int64((reqBodyBytes+3)/4))
			}
			if o.streamedRunes > 0 {
				usage.CompletionTokens = maxInt64(1, int64(math.Ceil(float64(o.streamedRunes)/3.5)))
			} else if totalRespBytes > 0 {
				usage.CompletionTokens = maxInt64(1, totalRespBytes/8)
			}
			usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
			usage.IsEstimated = true
		}
		return usage, finalModel
	}

	if o.isJSON && !o.jsonOverflow && o.jsonBuf.Len() > 0 {
		var env jsonResponseEnvelope
		if err := json.Unmarshal(o.jsonBuf.Bytes(), &env); err == nil {
			if env.Model != "" && finalModel == "" {
				finalModel = env.Model
			}
			usage.Model = finalModel
			o.applyUsage(env.Usage)
			if env.Metadata != nil {
				o.applyUsage(env.Metadata.Usage)
			}
			if !o.hasExactUsage && (env.PromptEvalCount > 0 || env.EvalCount > 0) {
				o.hasExactUsage = true
				o.exactPromptTokens = maxInt64(0, env.PromptEvalCount)
				o.exactCompTokens = maxInt64(0, env.EvalCount)
				o.exactTotalTokens = o.exactPromptTokens + o.exactCompTokens
			}
			if o.hasExactUsage {
				usage.PromptTokens = o.exactPromptTokens
				usage.CompletionTokens = o.exactCompTokens
				usage.TotalTokens = o.exactTotalTokens
				usage.IsEstimated = false
				return usage, finalModel
			}

			// Fallback estimation only for prompt-bearing LLM calls without explicit usage
			if statusCode < 400 && isLLMReq {
				var outRunes int64
				for _, ch := range env.Choices {
					outRunes += int64(utf8.RuneCountInString(ch.Message.Content))
					outRunes += int64(utf8.RuneCountInString(ch.Text))
				}
				for _, c := range env.Content {
					outRunes += int64(utf8.RuneCountInString(c.Text))
				}
				if env.Answer != "" {
					outRunes += int64(utf8.RuneCountInString(env.Answer))
				}
				if env.Response != "" {
					outRunes += int64(utf8.RuneCountInString(env.Response))
				}
				if env.Message != nil && env.Message.Content != "" {
					outRunes += int64(utf8.RuneCountInString(env.Message.Content))
				}
				if outRunes > 0 || finalModel != "" {
					if reqBodyBytes > 0 {
						usage.PromptTokens = maxInt64(1, int64((reqBodyBytes+3)/4))
					}
					if outRunes > 0 {
						usage.CompletionTokens = maxInt64(1, int64(math.Ceil(float64(outRunes)/3.5)))
					}
					usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
					usage.IsEstimated = true
				}
			}
		}
	} else if o.isJSON && o.jsonOverflow && statusCode < 400 && isLLMReq {
		// Prevent >2 MiB JSON responses from bypassing token & monetary billing (HIGH-06).
		if reqBodyBytes > 0 {
			usage.PromptTokens = maxInt64(1, int64((reqBodyBytes+3)/4))
		}
		if totalRespBytes > 0 {
			usage.CompletionTokens = maxInt64(1, totalRespBytes/4)
		}
		usage.TotalTokens = usage.PromptTokens + usage.CompletionTokens
		usage.IsEstimated = true
	}

	usage.Model = finalModel
	return usage, finalModel
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
