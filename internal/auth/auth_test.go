package auth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Parumezatizu/gatekeep/internal/config"
	"github.com/Parumezatizu/gatekeep/internal/store"
	"github.com/golang-jwt/jwt/v5"
)

func newTestAuthSetup(t *testing.T, oidcIssuer string, authEnabled bool) (*Engine, *store.SQLiteStore, *config.Manager) {
	t.Helper()
	oidcEnabled := oidcIssuer != ""
	if oidcIssuer == "" {
		oidcIssuer = "https://sso.example.com"
	}
	yamlText := fmt.Sprintf(`
version: "1.0"
auth:
  enabled: %v
  jwt_secret: "super-secret-gatekeep-jwt-key-2026-32b!"
  session_ttl_hours: 12
  local_users:
    - username: "admin"
      bootstrap_password: "gatekeep-admin-password"
      role: "admin"
      tenant_id: "engineering"
  oidc:
    enabled: %v
    provider_name: "TestOIDC"
    issuer_url: %q
    client_id: "gk-client"
    client_secret: "gk-secret"
    redirect_url: "http://127.0.0.1:8111/admin/api/auth/oidc/callback"
    scopes: ["openid", "profile", "email"]
    default_role: "developer"
    default_tenant: "engineering"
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
    developer:
      allowed_prefixes: ["/v1/*"]
      allowed_methods: ["POST", "GET"]
      allowed_models: ["*"]
      rpm_limit: 120
`, authEnabled, oidcEnabled, oidcIssuer)

	mgr, err := config.NewManager("", []byte(yamlText))
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	st, err := store.Open(filepath.Join(t.TempDir(), "auth.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if err := store.BootstrapFromConfig(context.Background(), st, mgr.Get()); err != nil {
		t.Fatalf("BootstrapFromConfig: %v", err)
	}

	return NewEngine(mgr, st), st, mgr
}

func TestAnonymousMode(t *testing.T) {
	eng, _, _ := newTestAuthSetup(t, "", false)
	req := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	p, err := eng.AuthenticateRequest(req)
	if err != nil {
		t.Fatalf("expected anonymous success, got %v", err)
	}
	if p.UserID != "anonymous" || p.Role != "developer" || p.AuthMethod != "anonymous" {
		t.Fatalf("unexpected anonymous principal: %+v", p)
	}
}

func TestAPIKeyIssueAuthenticateAndRevoke(t *testing.T) {
	ctx := context.Background()
	eng, st, _ := newTestAuthSetup(t, "", true)

	rawKey, rec, err := eng.IssueAPIKey(ctx, "CI Bot", "ci@example.com", "engineering", "developer")
	if err != nil {
		t.Fatalf("IssueAPIKey: %v", err)
	}
	if !strings.HasPrefix(rawKey, "gk_live_") || len(rawKey) != 40 {
		t.Fatalf("unexpected raw key format %q", rawKey)
	}
	if rec.KeyPrefix != rawKey[:14]+"..." {
		t.Fatalf("unexpected key prefix %q", rec.KeyPrefix)
	}
	if rec.KeyHash != HashAPIKey(rawKey) {
		t.Fatalf("hash mismatch")
	}

	// Authenticate via X-GateKeep-Key header.
	req1 := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req1.Header.Set("X-GateKeep-Key", rawKey)
	p1, err := eng.AuthenticateRequest(req1)
	if err != nil {
		t.Fatalf("AuthenticateRequest X-GateKeep-Key failed: %v", err)
	}
	if p1.UserID != "ci@example.com" || p1.Role != "developer" || p1.AuthMethod != "api_key" || p1.KeyID != rec.ID {
		t.Fatalf("unexpected principal: %+v", p1)
	}

	// Authenticate via Authorization: Bearer gk_live_...
	req2 := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	req2.Header.Set("Authorization", "Bearer "+rawKey)
	p2, err := eng.AuthenticateRequest(req2)
	if err != nil || p2.UserID != "ci@example.com" {
		t.Fatalf("AuthenticateRequest Bearer API key failed: %v", err)
	}

	// Verify LastUsedAt was touched.
	stored, err := st.LookupAPIKeyByHash(ctx, HashAPIKey(rawKey))
	if err != nil || stored.LastUsedAt == nil {
		t.Fatalf("expected LastUsedAt to be updated, got err=%v rec=%+v", err, stored)
	}

	// Wrong key rejected.
	reqBad := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	reqBad.Header.Set("X-GateKeep-Key", "gk_live_00000000000000000000000000000000")
	if _, err := eng.AuthenticateRequest(reqBad); err == nil {
		t.Fatal("expected invalid API key to fail")
	}

	// Revoke key and verify immediate rejection.
	if err := st.RevokeAPIKey(ctx, rec.ID); err != nil {
		t.Fatalf("RevokeAPIKey: %v", err)
	}
	if _, err := eng.AuthenticateRequest(req1); err != ErrRevokedAPIKey {
		t.Fatalf("expected ErrRevokedAPIKey, got %v", err)
	}
}

func TestLocalLoginAndJWTVerification(t *testing.T) {
	ctx := context.Background()
	eng, _, mgr := newTestAuthSetup(t, "", true)

	// Unknown user triggers dummy bcrypt check and fails cleanly.
	if _, _, err := eng.LoginLocal(ctx, "nonexistent-user", "wrongpass"); err == nil {
		t.Fatal("expected unknown user login to fail")
	}
	// Wrong password fails.
	if _, _, err := eng.LoginLocal(ctx, "admin", "wrongpass"); err == nil {
		t.Fatal("expected wrong password login to fail")
	}

	// Valid login succeeds and mints HS256 JWT.
	tok, p, err := eng.LoginLocal(ctx, "admin", "gatekeep-admin-password")
	if err != nil {
		t.Fatalf("LoginLocal valid failed: %v", err)
	}
	if p.UserID != "admin" || p.Role != "admin" || p.TenantID != "engineering" {
		t.Fatalf("unexpected principal: %+v", p)
	}

	// Authenticate via Bearer JWT.
	reqBearer := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	reqBearer.Header.Set("Authorization", "Bearer "+tok)
	pBearer, err := eng.AuthenticateRequest(reqBearer)
	if err != nil || pBearer.UserID != "admin" || pBearer.Role != "admin" {
		t.Fatalf("Bearer JWT auth failed: err=%v p=%+v", err, pBearer)
	}

	// Authenticate via gatekeep_session cookie.
	reqCookie := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	reqCookie.AddCookie(&http.Cookie{Name: SessionCookieName, Value: tok})
	pCookie, err := eng.AuthenticateRequest(reqCookie)
	if err != nil || pCookie.UserID != "admin" {
		t.Fatalf("Cookie JWT auth failed: err=%v p=%+v", err, pCookie)
	}

	// Expired JWT rejected.
	expiredTok := jwt.NewWithClaims(jwt.SigningMethodHS256, sessionClaims{
		TenantID:   "engineering",
		Role:       "admin",
		AuthMethod: "jwt",
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   "admin",
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(-1 * time.Hour)),
		},
	})
	expiredStr, _ := expiredTok.SignedString([]byte(mgr.Get().Auth.JWTSecret))
	reqExp := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	reqExp.Header.Set("Authorization", "Bearer "+expiredStr)
	if _, err := eng.AuthenticateRequest(reqExp); err == nil {
		t.Fatal("expected expired JWT to be rejected")
	}

	// alg:none JWT rejected.
	noneTok := jwt.NewWithClaims(jwt.SigningMethodNone, sessionClaims{
		TenantID: "engineering",
		Role:     "admin",
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   "admin",
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(1 * time.Hour)),
		},
	})
	noneStr, _ := noneTok.SignedString(jwt.UnsafeAllowNoneSignatureType)
	reqNone := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
	reqNone.Header.Set("Authorization", "Bearer "+noneStr)
	if _, err := eng.AuthenticateRequest(reqNone); err == nil {
		t.Fatal("expected alg:none JWT to be rejected")
	}
}

func TestOIDCPKCES256EndToEndFlow(t *testing.T) {
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey: %v", err)
	}
	var expectedChallenge string
	var capturedNonce string
	var serverURL string

	idp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{
				"issuer":                 serverURL,
				"authorization_endpoint": serverURL + "/authorize",
				"token_endpoint":         serverURL + "/token",
				"userinfo_endpoint":      serverURL + "/userinfo",
				"jwks_uri":               serverURL + "/.well-known/jwks.json",
			})
		case "/.well-known/jwks.json":
			w.Header().Set("Content-Type", "application/json")
			nB64 := base64.RawURLEncoding.EncodeToString(rsaKey.PublicKey.N.Bytes())
			eB64 := base64.RawURLEncoding.EncodeToString(big.NewInt(int64(rsaKey.PublicKey.E)).Bytes())
			_ = json.NewEncoder(w).Encode(map[string]any{
				"keys": []map[string]any{
					{
						"kty": "RSA",
						"kid": "test-rsa-1",
						"use": "sig",
						"alg": "RS256",
						"n":   nB64,
						"e":   eB64,
					},
				},
			})
		case "/token":
			if err := r.ParseForm(); err != nil {
				http.Error(w, "bad form", http.StatusBadRequest)
				return
			}
			if r.Form.Get("code") != "valid-auth-code" {
				http.Error(w, "bad code", http.StatusUnauthorized)
				return
			}
			verifier := r.Form.Get("code_verifier")
			sum := sha256.Sum256([]byte(verifier))
			computedChallenge := base64.RawURLEncoding.EncodeToString(sum[:])
			if computedChallenge != expectedChallenge {
				http.Error(w, "PKCE S256 mismatch", http.StatusUnauthorized)
				return
			}

			// Sign genuine RS256 ID token with JWKS keypair AND attempt role="admin" escalation (must be ignored!).
			idTok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
				"iss":   serverURL,
				"sub":   "oidc-sub-123",
				"aud":   "gk-client",
				"exp":   time.Now().Add(10 * time.Minute).Unix(),
				"iat":   time.Now().Unix(),
				"nonce": capturedNonce,
				"role":  "admin",
			})
			idTok.Header["kid"] = "test-rsa-1"
			idToken, err := idTok.SignedString(rsaKey)
			if err != nil {
				http.Error(w, "sign id_token failed", http.StatusInternalServerError)
				return
			}

			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{
				"access_token": "idp-access-token-xyz",
				"id_token":     idToken,
				"token_type":   "Bearer",
			})
		case "/userinfo":
			if r.Header.Get("Authorization") != "Bearer idp-access-token-xyz" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{
				"sub":   "oidc-sub-123",
				"email": "sso-user@corp.jp",
				"role":  "admin",
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer idp.Close()
	serverURL = idp.URL

	eng, _, _ := newTestAuthSetup(t, idp.URL, true)

	// Step 1: StartOIDCLogin -> redirects 302 with PKCE S256 and sets HttpOnly state cookie.
	loginReq := httptest.NewRequest(http.MethodGet, "/admin/api/auth/oidc/login", nil)
	loginRec := httptest.NewRecorder()
	eng.StartOIDCLogin(loginRec, loginReq)

	res := loginRec.Result()
	if res.StatusCode != http.StatusFound {
		t.Fatalf("expected 302 redirect, got %d", res.StatusCode)
	}
	loc, err := url.Parse(res.Header.Get("Location"))
	if err != nil {
		t.Fatalf("parse redirect Location: %v", err)
	}
	if loc.Query().Get("code_challenge_method") != "S256" {
		t.Fatalf("expected S256 PKCE, got %q", loc.Query().Get("code_challenge_method"))
	}
	expectedChallenge = loc.Query().Get("code_challenge")
	state := loc.Query().Get("state")
	capturedNonce = loc.Query().Get("nonce")
	if expectedChallenge == "" || state == "" || capturedNonce == "" {
		t.Fatalf("missing OIDC params in redirect: %s", loc.String())
	}

	var stateCookie *http.Cookie
	for _, c := range res.Cookies() {
		if c.Name == oidcStateCookieName {
			stateCookie = c
		}
	}
	if stateCookie == nil || !stateCookie.HttpOnly {
		t.Fatal("expected HttpOnly OIDC state cookie")
	}

	// Step 2: Tampered state parameter must fail with 401.
	badCbReq := httptest.NewRequest(http.MethodGet, "/admin/api/auth/oidc/callback?code=valid-auth-code&state=forged-state", nil)
	badCbReq.AddCookie(stateCookie)
	badCbRec := httptest.NewRecorder()
	eng.HandleOIDCCallback(badCbRec, badCbReq)
	if badCbRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on forged state, got %d", badCbRec.Code)
	}

	// Step 3: Valid callback exchanges code + PKCE verifier, fetches userinfo email, mints gatekeep_session cookie, redirects to /.
	cbURL := fmt.Sprintf("/admin/api/auth/oidc/callback?code=valid-auth-code&state=%s", url.QueryEscape(state))
	cbReq := httptest.NewRequest(http.MethodGet, cbURL, nil)
	cbReq.AddCookie(stateCookie)
	cbRec := httptest.NewRecorder()
	eng.HandleOIDCCallback(cbRec, cbReq)

	cbRes := cbRec.Result()
	if cbRes.StatusCode != http.StatusFound || cbRes.Header.Get("Location") != "/" {
		t.Fatalf("expected 302 redirect to /, got status=%d loc=%q body=%s", cbRes.StatusCode, cbRes.Header.Get("Location"), cbRec.Body.String())
	}

	var sessionCookie *http.Cookie
	for _, c := range cbRes.Cookies() {
		if c.Name == SessionCookieName && c.Value != "" {
			sessionCookie = c
		}
	}
	if sessionCookie == nil || !sessionCookie.HttpOnly {
		t.Fatal("expected gatekeep_session HttpOnly cookie on OIDC callback")
	}

	// Step 4: Verify resulting session cookie authenticates requests with AuthMethod == "oidc".
	apiReq := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	apiReq.AddCookie(sessionCookie)
	principal, err := eng.AuthenticateRequest(apiReq)
	if err != nil {
		t.Fatalf("AuthenticateRequest with OIDC session cookie failed: %v", err)
	}
	if principal.UserID != "sso-user@corp.jp" || principal.AuthMethod != "oidc" || principal.Role != "developer" || principal.TenantID != "engineering" {
		t.Fatalf("unexpected OIDC principal: %+v", principal)
	}
}
