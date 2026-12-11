//go:build ignore

package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

type benchResult struct {
	Name       string  `json:"name"`
	TotalReqs  int     `json:"total_requests"`
	Successes  int64   `json:"successes"`
	DurationMs float64 `json:"duration_ms"`
	RPS        float64 `json:"rps"`
	P50Ms      float64 `json:"p50_ms"`
	P95Ms      float64 `json:"p95_ms"`
	P99Ms      float64 `json:"p99_ms"`
	AvgMs      float64 `json:"avg_ms"`
}

func runTarget(name, url, apiKey string, payload []byte, totalReqs, concurrency int) benchResult {
	transport := &http.Transport{
		MaxIdleConns:        256,
		MaxIdleConnsPerHost: 256,
		IdleConnTimeout:     60 * time.Second,
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   15 * time.Second,
	}

	for i := 0; i < 20; i++ {
		body := []byte(fmt.Sprintf(`{"model":"llama3.3","stream":false,"messages":[{"role":"user","content":"warmup-%d"}]}`, i))
		req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Mock-Fast", "1")
		if apiKey != "" {
			req.Header.Set("Authorization", "Bearer "+apiKey)
		}
		if resp, err := client.Do(req); err == nil {
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
		}
	}

	latencies := make([]float64, totalReqs)
	var successes atomic.Int64
	jobs := make(chan int, totalReqs)
	for i := 0; i < totalReqs; i++ {
		jobs <- i
	}
	close(jobs)

	startAll := time.Now()
	var wg sync.WaitGroup
	for w := 0; w < concurrency; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				var body []byte
				if len(payload) > 0 {
					body = bytes.Replace(payload, []byte("__NONCE__"), []byte(fmt.Sprintf("%d", idx)), 1)
				} else {
					body = []byte(fmt.Sprintf(`{"model":"llama3.3","stream":false,"messages":[{"role":"user","content":"Benchmark query #%d: explain microservice circuit breaking concisely."}]}`, idx))
				}
				t0 := time.Now()
				req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("X-Mock-Fast", "1")
				if apiKey != "" {
					req.Header.Set("Authorization", "Bearer "+apiKey)
				}
				resp, err := client.Do(req)
				elapsed := float64(time.Since(t0).Microseconds()) / 1000.0
				latencies[idx] = elapsed
				if err == nil {
					io.Copy(io.Discard, resp.Body)
					resp.Body.Close()
					if resp.StatusCode == http.StatusOK {
						successes.Add(1)
					}
				}
			}
		}()
	}
	wg.Wait()
	totalDur := time.Since(startAll)

	sort.Float64s(latencies)
	var sum float64
	for _, l := range latencies {
		sum += l
	}
	pct := func(p float64) float64 {
		if len(latencies) == 0 {
			return 0
		}
		idx := int(math.Ceil((p/100.0)*float64(len(latencies)))) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= len(latencies) {
			idx = len(latencies) - 1
		}
		return latencies[idx]
	}

	return benchResult{
		Name:       name,
		TotalReqs:  totalReqs,
		Successes:  successes.Load(),
		DurationMs: float64(totalDur.Microseconds()) / 1000.0,
		RPS:        float64(totalReqs) / totalDur.Seconds(),
		P50Ms:      pct(50),
		P95Ms:      pct(95),
		P99Ms:      pct(99),
		AvgMs:      sum / float64(len(latencies)),
	}
}

func main() {
	upstreamURL := flag.String("upstream", "http://127.0.0.1:8112/v1/chat/completions", "Direct upstream URL")
	proxyURL := flag.String("proxy", "http://127.0.0.1:8110/v1/chat/completions", "GateKeep proxy URL")
	apiKey := flag.String("key", "gk_live_adm_demo_11223344556677889900aabb", "Admin API key")
	reqs := flag.Int("n", 500, "Total requests per scenario")
	conc := flag.Int("c", 16, "Concurrency")
	flag.Parse()

	rawRes := runTarget("Direct Upstream (No Proxy)", *upstreamURL, "", nil, *reqs, *conc)
	gkClean := runTarget("GateKeep Full Pipeline (Auth+RBAC+Breaker+DLP+Quota+SQLite WAL)", *proxyURL, *apiKey, nil, *reqs, *conc)

	dlpPayload := []byte(`{"model":"llama3.3","stream":false,"messages":[{"role":"user","content":"Req #__NONCE__: Audit key sk-proj-LiveBenchSecret99887766554433221100, AWS AKIAIOSFODNN7EXAMPLE, card 4532-0151-1283-0366, tel 090-1234-5678, mail sec@example.jp"}]}`)
	gkDLP := runTarget("GateKeep Full Pipeline + Active Multi-Secret & Luhn Redaction", *proxyURL, *apiKey, dlpPayload, *reqs, *conc)

	out := map[string]any{
		"concurrency":           *conc,
		"requests_per_scenario": *reqs,
		"results":               []benchResult{rawRes, gkClean, gkDLP},
		"added_p50_ms":          gkClean.P50Ms - rawRes.P50Ms,
		"added_p95_ms":          gkClean.P95Ms - rawRes.P50Ms,
		"added_p99_ms":          gkClean.P99Ms - rawRes.P99Ms,
	}
	enc, _ := json.MarshalIndent(out, "", "  ")
	fmt.Println(string(enc))
}
