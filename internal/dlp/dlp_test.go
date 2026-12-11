package dlp

import (
	"strings"
	"sync"
	"testing"

	"github.com/Parumezatizu/gatekeep/internal/config"
)

func newTestDLPSetup(t *testing.T, mode string) (*Engine, *config.Manager) {
	t.Helper()
	raw := []byte(`
version: "1.0"
auth:
  enabled: true
  jwt_secret: "dlp-test-jwt-secret-minimum-32chars!!"
upstreams:
  - name: "openai"
    path_prefix: "/v1"
    target_url: "http://127.0.0.1:8112"
rbac:
  roles:
    admin:
      allowed_prefixes: ["/*"]
      allowed_methods: ["*"]
      allowed_models: ["*"]
      rpm_limit: 600
dlp:
  enabled: true
  mode: "` + mode + `"
  scan_requests: true
  rules:
    - id: "OPENAI_KEY"
      name: "OpenAI API Key"
      category: "secret"
      enabled: true
      builtin: "openai_api_key"
    - id: "ANTHROPIC_KEY"
      name: "Anthropic API Key"
      category: "secret"
      enabled: true
      builtin: "anthropic_api_key"
    - id: "GITHUB_TOKEN"
      name: "GitHub Token"
      category: "secret"
      enabled: true
      builtin: "github_token"
    - id: "AWS_ACCESS_KEY"
      name: "AWS Access Key"
      category: "secret"
      enabled: true
      builtin: "aws_access_key"
    - id: "GCP_API_KEY"
      name: "GCP API Key"
      category: "secret"
      enabled: true
      builtin: "gcp_api_key"
    - id: "BEARER_TOKEN"
      name: "Bearer JWT"
      category: "secret"
      enabled: true
      builtin: "bearer_token"
    - id: "PEM_PRIVATE_KEY"
      name: "PEM Private Key"
      category: "secret"
      enabled: true
      builtin: "pem_private_key"
    - id: "CREDIT_CARD"
      name: "Credit Card"
      category: "pii"
      enabled: true
      builtin: "credit_card"
    - id: "EMAIL"
      name: "Email"
      category: "pii"
      enabled: true
      builtin: "email"
    - id: "JP_PHONE"
      name: "JP Phone"
      category: "pii"
      enabled: true
      builtin: "jp_phone"
    - id: "JP_MY_NUMBER"
      name: "JP My Number"
      category: "pii"
      enabled: true
      builtin: "jp_my_number"
    - id: "INTERNAL_PROJECT_CODE"
      name: "Custom Internal Project Codename"
      category: "custom"
      enabled: true
      pattern: "PROJ-SECRET-[0-9]{4}"
`)
	mgr, err := config.NewManager("", raw)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return NewEngine(mgr), mgr
}

func TestValidLuhn(t *testing.T) {
	validCards := []string{
		"4532-0151-1283-0366", // Visa
		"4532015112830366",    // Visa unhyphenated
		"5425 2334 3010 9903", // Mastercard
		"378282246310005",     // Amex 15 digits
		"3530111333300000",    // JCB 16 digits
	}
	for _, c := range validCards {
		if !ValidLuhn(c) {
			t.Errorf("expected ValidLuhn(%q) == true", c)
		}
	}

	invalidCards := []string{
		"4532-0151-1283-0367", // Bad check digit
		"17339183921459",      // 14-digit timestamp failing Luhn (sum != 0 mod 10)
		"0000-0000-0000-0000", // All zeros
		"123456789012",        // Too short (12 digits)
		"12345678901234567890", // Too long (20 digits)
		"4532-ABCD-1283-0366", // Non-digits
	}
	for _, c := range invalidCards {
		if ValidLuhn(c) {
			t.Errorf("expected ValidLuhn(%q) == false", c)
		}
	}
}

func TestAll12DetectorsRedactionAndSecretHygiene(t *testing.T) {
	eng, _ := newTestDLPSetup(t, "redact")

	secrets := map[string]string{
		"OPENAI_KEY":            "sk-proj-LiveSecretKey99887766554433221100",
		"ANTHROPIC_KEY":         "sk-ant-api03-AnthropicSecret9988776655443322",
		"GITHUB_TOKEN":          "ghp_GitHubPersonalToken1234567890abcdef",
		"AWS_ACCESS_KEY":        "AKIAIOSFODNN7EXAMPLE",
		"GCP_API_KEY":           "AIzaSyDaGmWKa4JsXZ-99887766554433221100",
		"BEARER_TOKEN":          "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
		"PEM_PRIVATE_KEY":       "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestSecretKeyMaterial\n-----END RSA PRIVATE KEY-----",
		"CREDIT_CARD":           "4532-0151-1283-0366",
		"EMAIL":                 "ceo-secret@corp.jp",
		"JP_PHONE":              "090-1234-5678",
		"JP_MY_NUMBER":          "1234-5678-9012",
		"INTERNAL_PROJECT_CODE": "PROJ-SECRET-2026",
	}

	var promptBuilder strings.Builder
	promptBuilder.WriteString(`{"model":"gpt-4o","messages":[{"role":"user","content":"`)
	for ruleID, secretVal := range secrets {
		promptBuilder.WriteString(" item_")
		promptBuilder.WriteString(ruleID)
		promptBuilder.WriteString("=")
		promptBuilder.WriteString(secretVal)
	}
	// Include a non-Luhn 14-digit ID and invalid 16-digit card to verify zero false positives!
	promptBuilder.WriteString(` order_ts=17339183921459 fake_card=4532-0151-1283-0367 `)
	promptBuilder.WriteString(`"}]}`)

	res := eng.ScanAndProcess([]byte(promptBuilder.String()), "application/json")
	if !res.Modified || res.Blocked {
		t.Fatalf("expected Modified=true Blocked=false, got Modified=%v Blocked=%v", res.Modified, res.Blocked)
	}

	sanitized := string(res.SanitizedBody)
	for ruleID, rawSecret := range secrets {
		expectedTag := "[REDACTED:" + ruleID + "]"
		if !strings.Contains(sanitized, expectedTag) {
			t.Errorf("expected sanitized body to contain %s, got: %s", expectedTag, sanitized)
		}
		if strings.Contains(sanitized, rawSecret) {
			t.Errorf("SECURITY VIOLATION: sanitized body leaked raw secret for %s", ruleID)
		}
		if strings.Contains(res.OriginalPreview, rawSecret) {
			t.Errorf("SECURITY VIOLATION: OriginalPreview leaked raw secret for %s: %s", ruleID, res.OriginalPreview)
		}
		if strings.Contains(res.RedactedPreview, rawSecret) {
			t.Errorf("SECURITY VIOLATION: RedactedPreview leaked raw secret for %s", ruleID)
		}
	}

	// Verify non-Luhn timestamp and invalid card were NOT falsely redacted!
	if !strings.Contains(sanitized, "order_ts=17339183921459") {
		t.Errorf("false positive on 14-digit timestamp: %s", sanitized)
	}
	if !strings.Contains(sanitized, "fake_card=4532-0151-1283-0367") {
		t.Errorf("false positive on invalid-Luhn 16-digit number: %s", sanitized)
	}

	// Verify MaskedSample hygiene on all findings.
	if len(res.Findings) != len(secrets) {
		t.Fatalf("expected %d findings, got %d: %+v", len(secrets), len(res.Findings), res.Findings)
	}
	for _, f := range res.Findings {
		rawSecret := secrets[f.RuleID]
		if f.MaskedSample == rawSecret || !strings.Contains(f.MaskedSample, "••••") {
			t.Errorf("finding %s MaskedSample not properly masked: %q", f.RuleID, f.MaskedSample)
		}
	}
}

func TestBlockAuditModesAndHotReloadRace(t *testing.T) {
	eng, mgr := newTestDLPSetup(t, "block")

	payload := []byte(`{"prompt":"Here is my key sk-proj-LiveSecretKey99887766554433221100"}`)
	resBlock := eng.ScanAndProcess(payload, "application/json")
	if !resBlock.Blocked || resBlock.Modified {
		t.Fatalf("expected Blocked=true Modified=false in block mode, got %+v", resBlock)
	}
	if strings.Contains(resBlock.OriginalPreview, "sk-proj-LiveSecretKey99887766554433221100") {
		t.Fatal("OriginalPreview leaked raw key in block mode")
	}

	// Hot-reload to audit_only + add a new custom rule concurrently with active scans!
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				_ = eng.ScanAndProcess(payload, "application/json")
			}
		}()
	}

	cur := *mgr.Get()
	cur.DLP.Mode = "audit_only"
	cur.DLP.Rules = append([]config.DLPRuleConfig{}, cur.DLP.Rules...)
	cur.DLP.Rules = append(cur.DLP.Rules, config.DLPRuleConfig{
		ID:       "TICKET_SECRET",
		Name:     "Secret Ticket",
		Category: "custom",
		Enabled:  true,
		Pattern:  `SEC-TKT-\d{5}`,
	})
	if _, err := mgr.UpdateStruct(&cur, false); err != nil {
		t.Fatalf("UpdateStruct hot-reload failed: %v", err)
	}
	wg.Wait()

	resAudit := eng.ScanAndProcess([]byte(`{"prompt":"ticket SEC-TKT-98765"}`), "application/json")
	if resAudit.Blocked || resAudit.Modified {
		t.Fatalf("expected Blocked=false Modified=false in audit_only mode, got %+v", resAudit)
	}
	if len(resAudit.Findings) != 1 || resAudit.Findings[0].RuleID != "TICKET_SECRET" {
		t.Fatalf("expected hot-reloaded TICKET_SECRET finding, got %+v", resAudit.Findings)
	}
	if string(resAudit.SanitizedBody) != `{"prompt":"ticket SEC-TKT-98765"}` {
		t.Fatalf("expected unmodified SanitizedBody in audit_only mode")
	}
}
