package dlp

import (
	"bytes"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

const previewMaxRunes = 500

type spanValidator func(full []byte, start, end int) bool

type compiledRule struct {
	id           string
	name         string
	category     string
	re           *regexp.Regexp
	useGroup1    bool
	validateSpan spanValidator
}

type compiledSnapshot struct {
	enabled      bool
	scanRequests bool
	mode         string
	rules        []compiledRule
}

type candidateSpan struct {
	start   int
	end     int
	ruleIdx int
}

// Engine implements types.DLPEngine using Go's linear-time RE2 regexp engine with hot-reloadable immutable snapshots.
type Engine struct {
	cfgMgr   *config.Manager
	snapshot atomic.Pointer[compiledSnapshot]
}

var _ types.DLPEngine = (*Engine)(nil)

// NewEngine compiles configured DLP detectors and subscribes to config hot-reloads.
func NewEngine(cfgMgr *config.Manager) *Engine {
	e := &Engine{cfgMgr: cfgMgr}
	e.snapshot.Store(compileConfig(cfgMgr.Get()))
	cfgMgr.OnReload(func(newCfg *config.Config) {
		e.snapshot.Store(compileConfig(newCfg))
	})
	return e
}

func compileConfig(cfg *config.Config) *compiledSnapshot {
	mode := cfg.DLP.Mode
	if mode == "" {
		mode = "redact"
	}
	snap := &compiledSnapshot{
		enabled:      cfg.DLP.Enabled,
		scanRequests: cfg.DLP.ScanRequests,
		mode:         mode,
		rules:        make([]compiledRule, 0, len(cfg.DLP.Rules)),
	}

	for _, rc := range cfg.DLP.Rules {
		if !rc.Enabled {
			continue
		}
		cr, ok := compileRule(rc)
		if ok {
			snap.rules = append(snap.rules, cr)
		}
	}
	return snap
}

func compileRule(rc config.DLPRuleConfig) (compiledRule, bool) {
	cr := compiledRule{
		id:       rc.ID,
		name:     rc.Name,
		category: rc.Category,
	}

	if rc.Builtin != "" {
		pattern, useG1, validator, ok := builtinSpec(rc.Builtin)
		if !ok {
			return compiledRule{}, false
		}
		re, err := regexp.Compile(pattern)
		if err != nil {
			return compiledRule{}, false
		}
		cr.re = re
		cr.useGroup1 = useG1
		cr.validateSpan = validator
		return cr, true
	}

	if rc.Pattern == "" {
		return compiledRule{}, false
	}
	re, err := regexp.Compile(rc.Pattern)
	if err != nil {
		return compiledRule{}, false
	}
	cr.re = re
	return cr, true
}

func builtinSpec(name string) (pattern string, useGroup1 bool, validator spanValidator, ok bool) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "openai_api_key":
		return `\bsk-(?:proj-|svcacct-|live-)?[A-Za-z0-9_-]{20,}\b`, false, func(full []byte, start, end int) bool {
			return !bytes.HasPrefix(full[start:end], []byte("sk-ant-"))
		}, true

	case "anthropic_api_key":
		return `\bsk-ant-[A-Za-z0-9_-]{20,}\b`, false, nil, true

	case "github_token":
		return `\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b`, false, nil, true

	case "aws_access_key":
		return `\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`, false, nil, true

	case "gcp_api_key":
		return `\bAIza[0-9A-Za-z_-]{35}\b`, false, nil, true

	case "bearer_token":
		return `(?i)\bBearer\s+(?:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|[A-Za-z0-9_-]{28,})\b`, false, func(full []byte, start, end int) bool {
			span := bytes.TrimSpace(full[start:end])
			if len(span) > 7 {
				rest := bytes.TrimSpace(span[6:])
				if bytes.HasPrefix(rest, []byte("sk-")) || bytes.HasPrefix(rest, []byte("ghp_")) || bytes.HasPrefix(rest, []byte("github_pat_")) {
					return false
				}
			}
			return true
		}, true

	case "pem_private_key":
		return `-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----`, false, nil, true

	case "credit_card":
		return `\b\d(?:[ -]?\d){12,18}\b`, false, func(full []byte, start, end int) bool {
			if hasAdjacentNumberContinuation(full, start, end) {
				return false
			}
			return ValidLuhn(string(full[start:end]))
		}, true

	case "email":
		return `\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b`, false, nil, true

	case "jp_phone":
		return `\b(?:0[789]0-\d{4}-\d{4}|0[789]0\d{8}|0\d{1,4}-\d{1,4}-\d{4})\b`, false, func(full []byte, start, end int) bool {
			if hasAdjacentNumberContinuation(full, start, end) {
				return false
			}
			d := countASCIIBytesDigits(full[start:end])
			return d == 10 || d == 11
		}, true

	case "jp_my_number":
		return `(?i)(?:マイナンバー|個人番号|my\s*number)[^\d]{0,12}(\d{4}[-\s]?\d{4}[-\s]?\d{4}|\d{12})|\b\d{4}-\d{4}-\d{4}\b`, true, func(full []byte, start, end int) bool {
			if hasAdjacentNumberContinuation(full, start, end) {
				return false
			}
			return countASCIIBytesDigits(full[start:end]) == 12
		}, true

	default:
		return "", false, nil, false
	}
}

// ValidLuhn verifies a 13..19 digit payment card string (ignoring spaces and hyphens) using the modulo-10 Luhn checksum.
func ValidLuhn(input string) bool {
	var digits [20]int
	n := 0
	nonZero := false
	for i := 0; i < len(input); i++ {
		ch := input[i]
		if ch == ' ' || ch == '-' {
			continue
		}
		if ch < '0' || ch > '9' {
			return false
		}
		if n >= 19 {
			return false
		}
		d := int(ch - '0')
		if d != 0 {
			nonZero = true
		}
		digits[n] = d
		n++
	}
	if n < 13 || n > 19 || !nonZero {
		return false
	}

	sum := 0
	alt := false
	for i := n - 1; i >= 0; i-- {
		d := digits[i]
		if alt {
			d *= 2
			if d > 9 {
				d -= 9
			}
		}
		sum += d
		alt = !alt
	}
	return sum%10 == 0
}

// ScanAndProcess inspects an outbound request payload for secrets and PII in O(n) linear RE2 time.
func (e *Engine) ScanAndProcess(body []byte, contentType string) types.DLPScanResult {
	snap := e.snapshot.Load()
	if len(body) == 0 {
		return types.DLPScanResult{
			Modified:      false,
			Blocked:       false,
			Mode:          snap.mode,
			SanitizedBody: body,
			Findings:      []types.DLPFinding{},
		}
	}

	if !snap.enabled || !snap.scanRequests || isTrueBinaryPayload(body, contentType) {
		preview := "[binary payload]"
		if utf8.Valid(body) && bytes.IndexByte(body, 0) < 0 {
			preview = truncateRunes(string(body), previewMaxRunes)
		}
		return types.DLPScanResult{
			Modified:        false,
			Blocked:         false,
			Mode:            snap.mode,
			SanitizedBody:   body,
			OriginalPreview: preview,
			RedactedPreview: preview,
			Findings:        []types.DLPFinding{},
		}
	}

	// Defeat JSON \u00XX ASCII escape evasion (e.g. "\u0073\u006b-proj-..." -> "sk-proj-...") while keeping valid JSON syntax (HIGH-07).
	scanTarget := normalizeSafeJSONASCIIEscapes(body)

	candidates := make([]candidateSpan, 0)
	for ruleIdx, rule := range snap.rules {
		if rule.useGroup1 {
			submatches := rule.re.FindAllSubmatchIndex(scanTarget, -1)
			for _, sm := range submatches {
				s, eIdx := sm[0], sm[1]
				if len(sm) >= 4 && sm[2] >= 0 && sm[3] > sm[2] {
					s, eIdx = sm[2], sm[3]
				}
				if s < 0 || eIdx <= s {
					continue
				}
				if rule.validateSpan != nil && !rule.validateSpan(scanTarget, s, eIdx) {
					continue
				}
				candidates = append(candidates, candidateSpan{start: s, end: eIdx, ruleIdx: ruleIdx})
			}
		} else {
			matches := rule.re.FindAllIndex(scanTarget, -1)
			for _, m := range matches {
				s, eIdx := m[0], m[1]
				if s < 0 || eIdx <= s {
					continue
				}
				if rule.validateSpan != nil && !rule.validateSpan(scanTarget, s, eIdx) {
					continue
				}
				candidates = append(candidates, candidateSpan{start: s, end: eIdx, ruleIdx: ruleIdx})
			}
		}
	}

	if len(candidates) == 0 {
		preview := truncateRunes(string(body), previewMaxRunes)
		return types.DLPScanResult{
			Modified:        false,
			Blocked:         false,
			Mode:            snap.mode,
			SanitizedBody:   body,
			OriginalPreview: preview,
			RedactedPreview: preview,
			Findings:        []types.DLPFinding{},
		}
	}

	body = scanTarget

	// Sort spans by start offset ascending, then longest match descending, then rule priority ascending.
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].start != candidates[j].start {
			return candidates[i].start < candidates[j].start
		}
		lenI := candidates[i].end - candidates[i].start
		lenJ := candidates[j].end - candidates[j].start
		if lenI != lenJ {
			return lenI > lenJ
		}
		return candidates[i].ruleIdx < candidates[j].ruleIdx
	})

	selected := make([]candidateSpan, 0, len(candidates))
	lastEnd := -1
	for _, c := range candidates {
		if c.start >= lastEnd {
			selected = append(selected, c)
			lastEnd = c.end
		}
	}

	// Build partially-masked original buffer (never exposing raw secrets!) and [REDACTED:<ID>] buffer.
	var maskedBuf bytes.Buffer
	var redactedBuf bytes.Buffer
	maskedBuf.Grow(len(body))
	redactedBuf.Grow(len(body) + len(selected)*16)

	findingIdxByRule := make(map[string]int, len(selected))
	findings := make([]types.DLPFinding, 0, len(selected))

	cursor := 0
	for _, sp := range selected {
		if sp.start > cursor {
			maskedBuf.Write(body[cursor:sp.start])
			redactedBuf.Write(body[cursor:sp.start])
		}
		rule := snap.rules[sp.ruleIdx]
		rawMatch := string(body[sp.start:sp.end])
		partiallyMasked := partialMaskSecret(rawMatch)
		replacement := "[REDACTED:" + rule.id + "]"

		maskedBuf.WriteString(partiallyMasked)
		redactedBuf.WriteString(replacement)

		if fIdx, exists := findingIdxByRule[rule.id]; exists {
			findings[fIdx].Count++
		} else {
			findingIdxByRule[rule.id] = len(findings)
			findings = append(findings, types.DLPFinding{
				RuleID:       rule.id,
				RuleName:     rule.name,
				Category:     rule.category,
				Count:        1,
				MaskedSample: partiallyMasked,
				Replacement:  replacement,
			})
		}
		cursor = sp.end
	}
	if cursor < len(body) {
		maskedBuf.Write(body[cursor:])
		redactedBuf.Write(body[cursor:])
	}

	origPreview := truncateRunes(maskedBuf.String(), previewMaxRunes)
	redPreview := truncateRunes(redactedBuf.String(), previewMaxRunes)

	switch snap.mode {
	case "block":
		return types.DLPScanResult{
			Modified:        false,
			Blocked:         true,
			Mode:            snap.mode,
			SanitizedBody:   body,
			OriginalPreview: origPreview,
			RedactedPreview: redPreview,
			Findings:        findings,
		}
	case "audit_only":
		return types.DLPScanResult{
			Modified:        false,
			Blocked:         false,
			Mode:            snap.mode,
			SanitizedBody:   body,
			OriginalPreview: origPreview,
			RedactedPreview: redPreview,
			Findings:        findings,
		}
	default: // "redact"
		return types.DLPScanResult{
			Modified:        true,
			Blocked:         false,
			Mode:            "redact",
			SanitizedBody:   redactedBuf.Bytes(),
			OriginalPreview: origPreview,
			RedactedPreview: redPreview,
			Findings:        findings,
		}
	}
}

func partialMaskSecret(raw string) string {
	// Collapse newlines in multiline keys (e.g. PEM) before building compact masked preview sample.
	compact := strings.ReplaceAll(strings.ReplaceAll(raw, "\r", ""), "\n", " ")
	runes := []rune(compact)
	n := len(runes)
	switch {
	case n <= 4:
		return "••••"
	case n <= 8:
		return string(runes[:1]) + "••••" + string(runes[n-1:])
	case n <= 14:
		return string(runes[:2]) + "••••••" + string(runes[n-2:])
	default:
		return string(runes[:4]) + "••••••" + string(runes[n-4:])
	}
}

func truncateRunes(s string, maxRunes int) string {
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	var b strings.Builder
	count := 0
	for _, r := range s {
		if count >= maxRunes {
			b.WriteString("...")
			break
		}
		b.WriteRune(r)
		count++
	}
	return b.String()
}

func hasAdjacentNumberContinuation(full []byte, start, end int) bool {
	if start > 0 {
		prev := full[start-1]
		if isASCIIDigit(prev) {
			return true
		}
		if prev == '-' && start > 1 && isASCIIDigit(full[start-2]) {
			return true
		}
	}
	if end < len(full) {
		next := full[end]
		if isASCIIDigit(next) {
			return true
		}
		if next == '-' && end+1 < len(full) && isASCIIDigit(full[end+1]) {
			return true
		}
	}
	return false
}

func isASCIIDigit(b byte) bool {
	return b >= '0' && b <= '9'
}

func countASCIIBytesDigits(b []byte) int {
	c := 0
	for _, ch := range b {
		if ch >= '0' && ch <= '9' {
			c++
		}
	}
	return c
}

// isTrueBinaryPayload only skips scanning if the payload actually contains non-UTF-8 or NUL binary bytes.
// Spoofing Content-Type: application/octet-stream on a UTF-8 JSON prompt will STILL be scanned (HIGH-07).
func isTrueBinaryPayload(body []byte, ct string) bool {
	if bytes.IndexByte(body, 0) >= 0 || !utf8.Valid(body) {
		return true
	}
	_ = ct
	return false
}

// normalizeSafeJSONASCIIEscapes decodes \u00XX escapes for printable ASCII characters (excluding '"' and '\')
// so attackers cannot evade secret/PII regexes via JSON Unicode escapes such as "\u0073\u006b-proj-...".
func normalizeSafeJSONASCIIEscapes(body []byte) []byte {
	if !bytes.Contains(body, []byte(`\u00`)) && !bytes.Contains(body, []byte(`\U00`)) {
		return body
	}
	out := make([]byte, 0, len(body))
	for i := 0; i < len(body); i++ {
		if body[i] == '\\' && i+5 < len(body) && (body[i+1] == 'u' || body[i+1] == 'U') && body[i+2] == '0' && body[i+3] == '0' {
			// Ensure the backslash itself is not escaped (odd run of backslashes).
			bsCount := 0
			for k := i; k >= 0 && body[k] == '\\'; k-- {
				bsCount++
			}
			if bsCount%2 == 1 {
				if val, err := strconv.ParseUint(string(body[i+4:i+6]), 16, 8); err == nil {
					b := byte(val)
					if b >= 0x20 && b <= 0x7e && b != '"' && b != '\\' {
						out = append(out, b)
						i += 5
						continue
					}
				}
			}
		}
		out = append(out, body[i])
	}
	return out
}
