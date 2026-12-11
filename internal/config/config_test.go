package config

import (
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

func TestLoadAndValidateDefaultConfig(t *testing.T) {
	mgr, err := LoadFromFile(filepath.Join("..", "..", "gatekeep.yaml"))
	if err != nil {
		t.Fatalf("expected gatekeep.yaml to load cleanly, got: %v", err)
	}
	cfg := mgr.Get()
	if cfg.Server.ProxyListen != "0.0.0.0:8110" {
		t.Fatalf("unexpected proxy_listen: %s", cfg.Server.ProxyListen)
	}
	if cfg.Server.AdminListen != "0.0.0.0:8111" {
		t.Fatalf("unexpected admin_listen: %s", cfg.Server.AdminListen)
	}
	if len(cfg.Upstreams) < 4 {
		t.Fatalf("expected >= 4 upstreams, got %d", len(cfg.Upstreams))
	}
}

func TestSSRFUpstreamValidation(t *testing.T) {
	badTargets := []string{
		"http://169.254.169.254/latest/meta-data/",
		"http://metadata.google.internal/computeMetadata/v1/",
		"file:///etc/passwd",
		"gopher://127.0.0.1:6379/_INFO",
		"http://0.0.0.0:8112",
		"http://user:pass@127.0.0.1:8112",
	}
	for _, target := range badTargets {
		if err := ValidateUpstreamTarget(target); err == nil {
			t.Errorf("expected target %q to be rejected by SSRF validator", target)
		}
	}
	goodTargets := []string{
		"http://127.0.0.1:8112",
		"http://dify-web:3000",
		"https://api.openai.com",
	}
	for _, target := range goodTargets {
		if err := ValidateUpstreamTarget(target); err != nil {
			t.Errorf("expected target %q to be accepted, got %v", target, err)
		}
	}
}

func TestConcurrentHotReloadRaceFree(t *testing.T) {
	baseYAML := []byte(`
version: "1.0"
auth:
  enabled: true
  jwt_secret: "0123456789abcdef0123456789abcdef"
upstreams:
  - name: "openai"
    path_prefix: "/v1"
    target_url: "http://127.0.0.1:8112"
rbac:
  roles:
    admin:
      allowed_prefixes: ["/*"]
      allowed_methods: ["GET", "POST"]
      allowed_models: ["*"]
      rpm_limit: 100
dlp:
  enabled: true
  mode: "redact"
`)
	mgr, err := NewManager("", baseYAML)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	var reloads atomic.Int32
	mgr.OnReload(func(c *Config) {
		reloads.Add(1)
	})

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 50; j++ {
				c := mgr.Get()
				if c == nil || c.DLP.Mode == "" {
					t.Errorf("invalid snapshot")
				}
			}
		}()
	}
	for i := 0; i < 5; i++ {
		if _, err := mgr.UpdateFromYAML(baseYAML, false); err != nil {
			t.Fatalf("UpdateFromYAML: %v", err)
		}
	}
	wg.Wait()
	if reloads.Load() != 5 {
		t.Fatalf("expected 5 reload callbacks, got %d", reloads.Load())
	}
}
