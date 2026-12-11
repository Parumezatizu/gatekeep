package rbac

import (
	"math"
	"net/http"
	pathpkg "path"
	"strings"
	"sync"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/types"
)

const (
	rpmWindow     = 60 * time.Second
	maxRPMBuckets = 8192
)

// Engine implements types.RBACEngine with route prefix/glob matching, method & model guards, and per-(tenant, user) sliding-window RPM rate limiting.
type Engine struct {
	cfgMgr *config.Manager
	nowFn  func() time.Time

	mu      sync.Mutex
	buckets map[string][]time.Time
}

var _ types.RBACEngine = (*Engine)(nil)

// NewEngine constructs an RBAC & RPM enforcement engine backed by the live configuration manager.
func NewEngine(cfgMgr *config.Manager) *Engine {
	return &Engine{
		cfgMgr:  cfgMgr,
		nowFn:   time.Now,
		buckets: make(map[string][]time.Time),
	}
}

// Authorize checks role existence, denied/allowed route prefixes, HTTP methods, LLM models, and per-user RPM quotas.
func (e *Engine) Authorize(p *types.Principal, method, reqPath, model string) types.RBACDecision {
	if p == nil || p.Role == "" {
		return types.RBACDecision{
			Allowed:    false,
			Reason:     "role_not_found",
			StatusCode: http.StatusForbidden,
		}
	}

	cfg := e.cfgMgr.Get()
	policy, ok := cfg.RBAC.Roles[p.Role]
	if !ok {
		return types.RBACDecision{
			Allowed:    false,
			Reason:     "role_not_found",
			StatusCode: http.StatusForbidden,
		}
	}

	rawPath := reqPath
	if rawPath == "" {
		rawPath = "/"
	}
	// Strip query string if caller included one in path.
	if qIdx := strings.IndexByte(rawPath, '?'); qIdx >= 0 {
		rawPath = rawPath[:qIdx]
	}
	cleanPath := pathpkg.Clean("/" + strings.TrimLeft(rawPath, "/"))

	// 1. DeniedPrefixes always win over AllowedPrefixes (check both raw and cleaned path against traversal tricks).
	for _, dp := range policy.DeniedPrefixes {
		if matchRoutePattern(dp, cleanPath) || matchRoutePattern(dp, rawPath) {
			return types.RBACDecision{
				Allowed:    false,
				Reason:     "prefix_denied",
				StatusCode: http.StatusForbidden,
			}
		}
	}

	// 2. AllowedPrefixes check.
	prefixAllowed := false
	for _, ap := range policy.AllowedPrefixes {
		if matchRoutePattern(ap, cleanPath) {
			prefixAllowed = true
			break
		}
	}
	if !prefixAllowed {
		return types.RBACDecision{
			Allowed:    false,
			Reason:     "prefix_denied",
			StatusCode: http.StatusForbidden,
		}
	}

	// 3. AllowedMethods check (case-insensitive, "*" allows all).
	methodAllowed := false
	trimmedMethod := strings.TrimSpace(method)
	for _, am := range policy.AllowedMethods {
		am = strings.TrimSpace(am)
		if am == "*" || strings.EqualFold(am, trimmedMethod) {
			methodAllowed = true
			break
		}
	}
	if !methodAllowed {
		return types.RBACDecision{
			Allowed:    false,
			Reason:     "method_denied",
			StatusCode: http.StatusForbidden,
		}
	}

	// 4. AllowedModels check (only when request targets a non-empty model and policy specifies AllowedModels).
	trimmedModel := strings.TrimSpace(model)
	if trimmedModel != "" && len(policy.AllowedModels) > 0 {
		modelAllowed := false
		for _, allowedModel := range policy.AllowedModels {
			allowedModel = strings.TrimSpace(allowedModel)
			if allowedModel == "*" || strings.EqualFold(allowedModel, trimmedModel) {
				modelAllowed = true
				break
			}
		}
		if !modelAllowed {
			return types.RBACDecision{
				Allowed:    false,
				Reason:     "model_denied",
				StatusCode: http.StatusForbidden,
			}
		}
	}

	// 5. Per-(tenant_id, user_id) sliding-window 60s RPM rate limit.
	if policy.RPMLimit > 0 {
		ok, retryAfter := e.allowRPM(p.TenantID, p.UserID, policy.RPMLimit)
		if !ok {
			return types.RBACDecision{
				Allowed:       false,
				Reason:        "rpm_exceeded",
				StatusCode:    http.StatusTooManyRequests,
				RetryAfterSec: retryAfter,
			}
		}
	}

	return types.RBACDecision{
		Allowed:    true,
		StatusCode: http.StatusOK,
	}
}

func (e *Engine) allowRPM(tenantID, userID string, limit int) (bool, int) {
	now := e.nowFn()
	cutoff := now.Add(-rpmWindow)
	key := tenantID + "\x00" + userID

	e.mu.Lock()
	defer e.mu.Unlock()

	if _, exists := e.buckets[key]; !exists && len(e.buckets) >= maxRPMBuckets {
		for k, timestamps := range e.buckets {
			idx := 0
			for idx < len(timestamps) && !timestamps[idx].After(cutoff) {
				idx++
			}
			if idx >= len(timestamps) {
				delete(e.buckets, k)
			} else if idx > 0 {
				e.buckets[k] = timestamps[idx:]
			}
		}
		if len(e.buckets) >= maxRPMBuckets {
			for k := range e.buckets {
				delete(e.buckets, k)
				break
			}
		}
	}

	list := e.buckets[key]
	keepIdx := 0
	for keepIdx < len(list) && !list[keepIdx].After(cutoff) {
		keepIdx++
	}
	if keepIdx > 0 {
		list = list[keepIdx:]
	}

	if len(list) >= limit {
		e.buckets[key] = list
		oldest := list[0]
		rem := rpmWindow - now.Sub(oldest)
		retrySec := int(math.Ceil(rem.Seconds()))
		if retrySec < 1 {
			retrySec = 1
		}
		return false, retrySec
	}

	list = append(list, now)
	e.buckets[key] = list
	return true, 0
}

func matchRoutePattern(pattern, target string) bool {
	p := strings.TrimSpace(pattern)
	if p == "" {
		return false
	}
	if p == "*" || p == "/*" {
		return true
	}
	if strings.HasSuffix(p, "/*") && !strings.Contains(strings.TrimSuffix(p, "/*"), "*") {
		base := strings.TrimSuffix(p, "/*")
		if base == "" {
			return true
		}
		return target == base || strings.HasPrefix(target, base+"/")
	}
	if p != "/" {
		p = strings.TrimRight(p, "/")
	}
	t := target
	if t != "/" {
		t = strings.TrimRight(t, "/")
	}
	return wildcardMatch(p, t)
}

func wildcardMatch(pattern, target string) bool {
	parts := strings.Split(pattern, "*")
	if len(parts) == 1 {
		return pattern == target
	}
	if !strings.HasPrefix(target, parts[0]) {
		return false
	}
	cur := target[len(parts[0]):]
	for i := 1; i < len(parts)-1; i++ {
		idx := strings.Index(cur, parts[i])
		if idx < 0 {
			return false
		}
		cur = cur[idx+len(parts[i]):]
	}
	return strings.HasSuffix(cur, parts[len(parts)-1])
}
