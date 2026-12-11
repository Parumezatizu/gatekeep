package auth

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gatekeep-oss/gatekeep/internal/config"
	"github.com/gatekeep-oss/gatekeep/internal/types"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
)

const (
	SessionCookieName   = "gatekeep_session"
	oidcStateCookieName = "gatekeep_oidc_state"
	oidcDiscoveryTTL    = 10 * time.Minute
)

var (
	ErrMissingCredentials = errors.New("missing authentication credentials")
	ErrInvalidCredentials = errors.New("invalid authentication credentials")
	ErrRevokedAPIKey      = errors.New("api key has been revoked")
)

type sessionClaims struct {
	TenantID   string `json:"tenant_id"`
	Role       string `json:"role"`
	AuthMethod string `json:"auth_method"`
	jwt.RegisteredClaims
}

type oidcStateClaims struct {
	State        string `json:"state"`
	Nonce        string `json:"nonce"`
	CodeVerifier string `json:"code_verifier"`
	jwt.RegisteredClaims
}

type oidcDiscoveryDoc struct {
	Issuer                string `json:"issuer"`
	AuthorizationEndpoint string `json:"authorization_endpoint"`
	TokenEndpoint         string `json:"token_endpoint"`
	UserinfoEndpoint      string `json:"userinfo_endpoint"`
	JwksURI               string `json:"jwks_uri"`
}

type cachedDiscovery struct {
	doc       oidcDiscoveryDoc
	expiresAt time.Time
}

// Engine implements types.Authenticator supporting constant-time API keys, HS256 JWTs, local bcrypt users, and OIDC PKCE SSO.
type Engine struct {
	cfgMgr     *config.Manager
	store      types.Store
	httpClient *http.Client
	dummyHash  []byte

	discMu    sync.RWMutex
	discCache map[string]cachedDiscovery
}

var _ types.Authenticator = (*Engine)(nil)

// NewEngine creates an authentication engine bound to the live config manager and SQLite store.
func NewEngine(cfgMgr *config.Manager, st types.Store) *Engine {
	// Precompute a real bcrypt hash so unknown-username login attempts incur identical CPU work.
	dummy, err := bcrypt.GenerateFromPassword([]byte("gatekeep-dummy-anti-enumeration-pad"), bcrypt.DefaultCost)
	if err != nil {
		dummy = []byte("$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy")
	}
	return &Engine{
		cfgMgr: cfgMgr,
		store:  st,
		httpClient: &http.Client{
			Timeout: 5 * time.Second,
			Transport: &http.Transport{
				DialContext: config.SafeDialContext(true),
			},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		dummyHash: dummy,
		discCache: make(map[string]cachedDiscovery),
	}
}

// HashAPIKey computes the lowercase hex-encoded SHA-256 digest of a raw API key.
func HashAPIKey(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// AuthenticateRequest authenticates inbound proxy or admin requests via API key, Bearer JWT, or session cookie.
func (e *Engine) AuthenticateRequest(r *http.Request) (*types.Principal, error) {
	cfg := e.cfgMgr.Get()
	if !cfg.Auth.Enabled {
		return &types.Principal{
			UserID:     "anonymous",
			TenantID:   "default",
			Role:       "developer",
			AuthMethod: "anonymous",
		}, nil
	}

	gkHeader := strings.TrimSpace(r.Header.Get("X-GateKeep-Key"))
	if gkHeader != "" {
		if !strings.HasPrefix(gkHeader, "gk_") {
			return nil, ErrInvalidCredentials
		}
		return e.authenticateAPIKey(r.Context(), gkHeader)
	}

	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if authHeader != "" {
		if len(authHeader) < 7 || !strings.EqualFold(authHeader[:7], "Bearer ") {
			return nil, ErrInvalidCredentials
		}
		token := strings.TrimSpace(authHeader[7:])
		if token == "" {
			return nil, ErrInvalidCredentials
		}
		if strings.HasPrefix(token, "gk_") {
			return e.authenticateAPIKey(r.Context(), token)
		}
		return e.validateJWT(token, cfg.Auth.JWTSecret, "jwt")
	}

	if cookie, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(cookie.Value) != "" {
		return e.validateJWT(strings.TrimSpace(cookie.Value), cfg.Auth.JWTSecret, "cookie")
	}

	return nil, ErrMissingCredentials
}

func (e *Engine) authenticateAPIKey(ctx context.Context, rawKey string) (*types.Principal, error) {
	candidateHex := HashAPIKey(rawKey)
	candidateBytes := []byte(candidateHex)

	keys, err := e.store.ListAPIKeys(ctx)
	if err != nil {
		return nil, fmt.Errorf("list api keys: %w", err)
	}

	var matched *types.APIKeyRecord
	for i := range keys {
		recHashBytes := []byte(keys[i].KeyHash)
		if len(recHashBytes) == len(candidateBytes) && subtle.ConstantTimeCompare(candidateBytes, recHashBytes) == 1 {
			recCopy := keys[i]
			matched = &recCopy
		}
	}

	if matched == nil {
		return nil, ErrInvalidCredentials
	}
	if matched.Revoked {
		return nil, ErrRevokedAPIKey
	}

	_ = e.store.TouchAPIKey(ctx, matched.ID)

	return &types.Principal{
		UserID:     matched.UserID,
		TenantID:   matched.TenantID,
		Role:       matched.Role,
		AuthMethod: "api_key",
		KeyID:      matched.ID,
	}, nil
}

func (e *Engine) validateJWT(rawToken, secret, fallbackMethod string) (*types.Principal, error) {
	if secret == "" {
		return nil, ErrInvalidCredentials
	}
	var claims sessionClaims
	parsed, err := jwt.ParseWithClaims(
		rawToken,
		&claims,
		func(t *jwt.Token) (any, error) {
			if t.Method.Alg() != jwt.SigningMethodHS256.Alg() {
				return nil, fmt.Errorf("unexpected signing method %q", t.Method.Alg())
			}
			return []byte(secret), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithExpirationRequired(),
	)
	if err != nil || !parsed.Valid {
		return nil, ErrInvalidCredentials
	}
	if strings.TrimSpace(claims.Subject) == "" {
		return nil, ErrInvalidCredentials
	}

	authMethod := claims.AuthMethod
	if authMethod == "" {
		authMethod = fallbackMethod
	}
	tenantID := claims.TenantID
	if tenantID == "" {
		tenantID = "default"
	}
	role := claims.Role
	if role == "" {
		role = "viewer"
	}

	return &types.Principal{
		UserID:     claims.Subject,
		TenantID:   tenantID,
		Role:       role,
		AuthMethod: authMethod,
	}, nil
}

func (e *Engine) mintSessionJWT(secret string, ttlHours int, p *types.Principal) (string, error) {
	if ttlHours <= 0 {
		ttlHours = 24
	}
	now := time.Now().UTC()
	claims := sessionClaims{
		TenantID:   p.TenantID,
		Role:       p.Role,
		AuthMethod: p.AuthMethod,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "gatekeep",
			Subject:   p.UserID,
			IssuedAt:  jwt.NewNumericDate(now),
			NotBefore: jwt.NewNumericDate(now.Add(-5 * time.Second)),
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Duration(ttlHours) * time.Hour)),
		},
	}
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return tok.SignedString([]byte(secret))
}

// LoginLocal verifies a local user against bcrypt (running a dummy check on unknown users) and mints a session JWT.
func (e *Engine) LoginLocal(ctx context.Context, username, password string) (string, *types.Principal, error) {
	cfg := e.cfgMgr.Get()
	u, err := e.store.GetLocalUser(ctx, strings.TrimSpace(username))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			_ = bcrypt.CompareHashAndPassword(e.dummyHash, []byte(password))
			return "", nil, ErrInvalidCredentials
		}
		return "", nil, err
	}
	if u == nil {
		_ = bcrypt.CompareHashAndPassword(e.dummyHash, []byte(password))
		return "", nil, ErrInvalidCredentials
	}

	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(password)); err != nil {
		return "", nil, ErrInvalidCredentials
	}

	principal := &types.Principal{
		UserID:     u.Username,
		TenantID:   u.TenantID,
		Role:       u.Role,
		AuthMethod: "jwt",
	}
	token, err := e.mintSessionJWT(cfg.Auth.JWTSecret, cfg.Auth.SessionTTLHours, principal)
	if err != nil {
		return "", nil, err
	}
	return token, principal, nil
}

// IssueAPIKey generates a cryptographically random gk_live_<32hex> API key, stores only its SHA-256 hash, and returns the raw key once.
func (e *Engine) IssueAPIKey(ctx context.Context, label, userID, tenantID, role string) (string, *types.APIKeyRecord, error) {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", nil, fmt.Errorf("generate random api key bytes: %w", err)
	}
	raw := "gk_live_" + hex.EncodeToString(buf[:])

	label = strings.TrimSpace(label)
	if label == "" {
		label = "API Key"
	}
	userID = strings.TrimSpace(userID)
	if userID == "" {
		userID = "api-user"
	}
	tenantID = strings.TrimSpace(tenantID)
	if tenantID == "" {
		tenantID = "default"
	}
	role = strings.TrimSpace(role)
	if role == "" {
		role = "developer"
	}

	rec := types.APIKeyRecord{
		ID:        uuid.NewString(),
		Label:     label,
		KeyPrefix: raw[:14] + "...",
		KeyHash:   HashAPIKey(raw),
		UserID:    userID,
		TenantID:  tenantID,
		Role:      role,
		Revoked:   false,
		CreatedAt: time.Now().UTC(),
	}
	if err := e.store.CreateAPIKey(ctx, rec); err != nil {
		return "", nil, err
	}
	return raw, &rec, nil
}

// StartOIDCLogin performs OIDC discovery, generates state/nonce/PKCE S256 parameters, sets a signed HttpOnly state cookie, and redirects 302.
func (e *Engine) StartOIDCLogin(w http.ResponseWriter, r *http.Request) {
	cfg := e.cfgMgr.Get()
	if !cfg.Auth.OIDC.Enabled {
		http.Error(w, "OIDC SSO is not enabled", http.StatusBadRequest)
		return
	}

	doc, err := e.discoverOIDC(r.Context(), cfg.Auth.OIDC.IssuerURL)
	if err != nil {
		http.Error(w, "failed to discover OIDC provider metadata", http.StatusBadGateway)
		return
	}

	state, err := randomBase64URL(32)
	if err != nil {
		http.Error(w, "failed to generate cryptographic state", http.StatusInternalServerError)
		return
	}
	nonce, err := randomBase64URL(32)
	if err != nil {
		http.Error(w, "failed to generate cryptographic nonce", http.StatusInternalServerError)
		return
	}
	codeVerifier, err := randomBase64URL(32)
	if err != nil {
		http.Error(w, "failed to generate PKCE verifier", http.StatusInternalServerError)
		return
	}
	challengeSum := sha256.Sum256([]byte(codeVerifier))
	codeChallenge := base64.RawURLEncoding.EncodeToString(challengeSum[:])

	now := time.Now().UTC()
	stateToken := jwt.NewWithClaims(jwt.SigningMethodHS256, oidcStateClaims{
		State:        state,
		Nonce:        nonce,
		CodeVerifier: codeVerifier,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "gatekeep-oidc",
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(10 * time.Minute)),
		},
	})
	signedStateCookie, err := stateToken.SignedString([]byte(cfg.Auth.JWTSecret))
	if err != nil {
		http.Error(w, "failed to sign OIDC state", http.StatusInternalServerError)
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     oidcStateCookieName,
		Value:    signedStateCookie,
		Path:     "/",
		MaxAge:   600,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isRequestSecure(r),
	})

	scopes := cfg.Auth.OIDC.Scopes
	if len(scopes) == 0 {
		scopes = []string{"openid", "profile", "email"}
	}

	authURL, err := url.Parse(doc.AuthorizationEndpoint)
	if err != nil {
		http.Error(w, "invalid authorization_endpoint from OIDC provider", http.StatusBadGateway)
		return
	}
	q := authURL.Query()
	q.Set("response_type", "code")
	q.Set("client_id", cfg.Auth.OIDC.ClientID)
	if cfg.Auth.OIDC.RedirectURL != "" {
		q.Set("redirect_uri", cfg.Auth.OIDC.RedirectURL)
	}
	q.Set("scope", strings.Join(scopes, " "))
	q.Set("state", state)
	q.Set("nonce", nonce)
	q.Set("code_challenge", codeChallenge)
	q.Set("code_challenge_method", "S256")
	authURL.RawQuery = q.Encode()

	http.Redirect(w, r, authURL.String(), http.StatusFound)
}

// HandleOIDCCallback verifies state in constant time, exchanges the authorization code with PKCE verifier, and sets gatekeep_session.
func (e *Engine) HandleOIDCCallback(w http.ResponseWriter, r *http.Request) {
	cfg := e.cfgMgr.Get()
	if !cfg.Auth.OIDC.Enabled {
		http.Error(w, "OIDC SSO is not enabled", http.StatusBadRequest)
		return
	}

	if idpErr := r.URL.Query().Get("error"); idpErr != "" {
		http.Error(w, "OIDC authentication failed", http.StatusUnauthorized)
		return
	}

	code := strings.TrimSpace(r.URL.Query().Get("code"))
	queryState := strings.TrimSpace(r.URL.Query().Get("state"))
	if code == "" || queryState == "" {
		http.Error(w, "missing code or state parameter", http.StatusBadRequest)
		return
	}

	stateCookie, err := r.Cookie(oidcStateCookieName)
	if err != nil || stateCookie.Value == "" {
		http.Error(w, "missing OIDC state cookie", http.StatusUnauthorized)
		return
	}

	// Immediately expire single-use OIDC state cookie to prevent replay.
	http.SetCookie(w, &http.Cookie{
		Name:     oidcStateCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isRequestSecure(r),
	})

	var savedState oidcStateClaims
	parsedState, err := jwt.ParseWithClaims(
		stateCookie.Value,
		&savedState,
		func(t *jwt.Token) (any, error) {
			return []byte(cfg.Auth.JWTSecret), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithExpirationRequired(),
	)
	if err != nil || !parsedState.Valid {
		http.Error(w, "invalid or expired OIDC state cookie", http.StatusUnauthorized)
		return
	}

	if len(queryState) != len(savedState.State) || subtle.ConstantTimeCompare([]byte(queryState), []byte(savedState.State)) != 1 {
		http.Error(w, "OIDC state mismatch", http.StatusUnauthorized)
		return
	}

	doc, err := e.discoverOIDC(r.Context(), cfg.Auth.OIDC.IssuerURL)
	if err != nil {
		http.Error(w, "failed to load OIDC provider endpoints", http.StatusBadGateway)
		return
	}

	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("code", code)
	form.Set("client_id", cfg.Auth.OIDC.ClientID)
	form.Set("code_verifier", savedState.CodeVerifier)
	if cfg.Auth.OIDC.RedirectURL != "" {
		form.Set("redirect_uri", cfg.Auth.OIDC.RedirectURL)
	}
	if cfg.Auth.OIDC.ClientSecret != "" {
		form.Set("client_secret", cfg.Auth.OIDC.ClientSecret)
	}

	tokReq, err := http.NewRequestWithContext(r.Context(), http.MethodPost, doc.TokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		http.Error(w, "failed to build token exchange request", http.StatusInternalServerError)
		return
	}
	tokReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	tokReq.Header.Set("Accept", "application/json")

	tokResp, err := e.httpClient.Do(tokReq)
	if err != nil {
		http.Error(w, "OIDC token exchange failed", http.StatusBadGateway)
		return
	}
	defer tokResp.Body.Close()

	tokBody, err := io.ReadAll(io.LimitReader(tokResp.Body, 1<<20))
	if err != nil || tokResp.StatusCode < 200 || tokResp.StatusCode >= 300 {
		http.Error(w, "OIDC token endpoint rejected code exchange", http.StatusUnauthorized)
		return
	}

	var tokenPayload struct {
		AccessToken string `json:"access_token"`
		IDToken     string `json:"id_token"`
	}
	if err := json.Unmarshal(tokBody, &tokenPayload); err != nil {
		http.Error(w, "invalid OIDC token response", http.StatusBadGateway)
		return
	}

	type rawOIDCClaims struct {
		Sub               string `json:"sub"`
		Email             string `json:"email"`
		PreferredUsername string `json:"preferred_username"`
		Nonce             string `json:"nonce"`
	}
	var merged rawOIDCClaims

	if tokenPayload.IDToken == "" {
		http.Error(w, "missing OIDC id_token in token response", http.StatusUnauthorized)
		return
	}

	idClaims, err := e.verifyOIDCIDToken(r.Context(), tokenPayload.IDToken, doc, cfg.Auth.OIDC.ClientID)
	if err != nil {
		http.Error(w, "invalid OIDC id_token: "+err.Error(), http.StatusUnauthorized)
		return
	}
	if len(idClaims.Nonce) == 0 || len(idClaims.Nonce) != len(savedState.Nonce) ||
		subtle.ConstantTimeCompare([]byte(idClaims.Nonce), []byte(savedState.Nonce)) != 1 {
		http.Error(w, "OIDC nonce missing or mismatch", http.StatusUnauthorized)
		return
	}
	merged.Sub = idClaims.Subject
	merged.Email = idClaims.Email
	merged.PreferredUsername = idClaims.PreferredUsername

	if (merged.Email == "" && merged.Sub == "") || (doc.UserinfoEndpoint != "" && tokenPayload.AccessToken != "" && merged.Email == "") {
		if doc.UserinfoEndpoint != "" && tokenPayload.AccessToken != "" && config.ValidateUpstreamTarget(doc.UserinfoEndpoint) == nil {
			uiReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, doc.UserinfoEndpoint, nil)
			if err == nil {
				uiReq.Header.Set("Authorization", "Bearer "+tokenPayload.AccessToken)
				uiReq.Header.Set("Accept", "application/json")
				if uiResp, err := e.httpClient.Do(uiReq); err == nil {
					defer uiResp.Body.Close()
					if uiResp.StatusCode >= 200 && uiResp.StatusCode < 300 {
						if uiBody, err := io.ReadAll(io.LimitReader(uiResp.Body, 1<<20)); err == nil {
							var uiClaims rawOIDCClaims
							if json.Unmarshal(uiBody, &uiClaims) == nil && (uiClaims.Sub == "" || uiClaims.Sub == merged.Sub) {
								if merged.Email == "" {
									merged.Email = uiClaims.Email
								}
								if merged.PreferredUsername == "" {
									merged.PreferredUsername = uiClaims.PreferredUsername
								}
							}
						}
					}
				}
			}
		}
	}

	userID := strings.TrimSpace(merged.Email)
	if userID == "" {
		userID = strings.TrimSpace(merged.PreferredUsername)
	}
	if userID == "" {
		userID = strings.TrimSpace(merged.Sub)
	}
	if userID == "" {
		http.Error(w, "OIDC response did not contain a valid user identity", http.StatusUnauthorized)
		return
	}

	// Security invariant (CRIT-03): bind OIDC SSO logins strictly to DefaultRole and DefaultTenant
	// so untrusted IdP profile claims ("role": "admin") can never escalate privileges.
	role := cfg.Auth.OIDC.DefaultRole
	if role == "" {
		role = "developer"
	}
	tenantID := cfg.Auth.OIDC.DefaultTenant
	if tenantID == "" {
		tenantID = "default"
	}

	principal := &types.Principal{
		UserID:     userID,
		TenantID:   tenantID,
		Role:       role,
		AuthMethod: "oidc",
	}
	ttlHours := cfg.Auth.SessionTTLHours
	if ttlHours <= 0 {
		ttlHours = 24
	}
	sessionJWT, err := e.mintSessionJWT(cfg.Auth.JWTSecret, ttlHours, principal)
	if err != nil {
		http.Error(w, "failed to mint session token", http.StatusInternalServerError)
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    sessionJWT,
		Path:     "/",
		MaxAge:   ttlHours * 3600,
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		Secure:   isRequestSecure(r),
	})

	http.Redirect(w, r, "/", http.StatusFound)
}

func (e *Engine) discoverOIDC(ctx context.Context, issuerURL string) (oidcDiscoveryDoc, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(issuerURL), "/")
	if err := config.ValidateUpstreamTarget(trimmed); err != nil {
		return oidcDiscoveryDoc{}, fmt.Errorf("ssrf guard rejected oidc issuer_url: %w", err)
	}
	now := time.Now()

	e.discMu.RLock()
	if entry, ok := e.discCache[trimmed]; ok && now.Before(entry.expiresAt) {
		e.discMu.RUnlock()
		return entry.doc, nil
	}
	e.discMu.RUnlock()

	wellKnownURL := trimmed + "/.well-known/openid-configuration"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, wellKnownURL, nil)
	if err != nil {
		return oidcDiscoveryDoc{}, err
	}
	req.Header.Set("Accept", "application/json")

	resp, err := e.httpClient.Do(req)
	if err != nil {
		return oidcDiscoveryDoc{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return oidcDiscoveryDoc{}, fmt.Errorf("oidc discovery status %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return oidcDiscoveryDoc{}, err
	}

	var doc oidcDiscoveryDoc
	if err := json.Unmarshal(body, &doc); err != nil {
		return oidcDiscoveryDoc{}, err
	}
	if doc.AuthorizationEndpoint == "" || doc.TokenEndpoint == "" || doc.JwksURI == "" {
		return oidcDiscoveryDoc{}, errors.New("incomplete oidc discovery document (missing authorization_endpoint, token_endpoint, or jwks_uri)")
	}
	if strings.TrimRight(strings.TrimSpace(doc.Issuer), "/") != trimmed {
		return oidcDiscoveryDoc{}, errors.New("oidc discovery issuer mismatch")
	}
	if err := config.ValidateUpstreamTarget(doc.TokenEndpoint); err != nil {
		return oidcDiscoveryDoc{}, fmt.Errorf("ssrf guard rejected token_endpoint: %w", err)
	}
	if err := config.ValidateUpstreamTarget(doc.JwksURI); err != nil {
		return oidcDiscoveryDoc{}, fmt.Errorf("ssrf guard rejected jwks_uri: %w", err)
	}

	e.discMu.Lock()
	if len(e.discCache) >= 64 {
		for k := range e.discCache {
			delete(e.discCache, k)
			break
		}
	}
	e.discCache[trimmed] = cachedDiscovery{
		doc:       doc,
		expiresAt: now.Add(oidcDiscoveryTTL),
	}
	e.discMu.Unlock()

	return doc, nil
}

type idTokenClaimsPayload struct {
	Email             string `json:"email"`
	PreferredUsername string `json:"preferred_username"`
	Nonce             string `json:"nonce"`
	jwt.RegisteredClaims
}

type jwksDocument struct {
	Keys []jwkEntry `json:"keys"`
}

type jwkEntry struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	N   string `json:"n"`
	E   string `json:"e"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

func (e *Engine) verifyOIDCIDToken(ctx context.Context, rawIDToken string, doc oidcDiscoveryDoc, clientID string) (*idTokenClaimsPayload, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, doc.JwksURI, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch jwks: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("jwks endpoint status %d", resp.StatusCode)
	}
	jwksBytes, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	var jwks jwksDocument
	if err := json.Unmarshal(jwksBytes, &jwks); err != nil || len(jwks.Keys) == 0 {
		return nil, errors.New("invalid or empty JWKS document")
	}

	var claims idTokenClaimsPayload
	parsed, err := jwt.ParseWithClaims(
		rawIDToken,
		&claims,
		func(t *jwt.Token) (any, error) {
			kid, _ := t.Header["kid"].(string)
			for _, k := range jwks.Keys {
				if kid != "" && k.Kid != "" && k.Kid != kid {
					continue
				}
				pub, pErr := parseJWKPublicKey(k)
				if pErr == nil {
					return pub, nil
				}
			}
			return nil, errors.New("no matching JWK public key found")
		},
		jwt.WithValidMethods([]string{"RS256", "RS384", "RS512", "ES256", "ES384"}),
		jwt.WithExpirationRequired(),
		jwt.WithIssuer(doc.Issuer),
		jwt.WithAudience(clientID),
	)
	if err != nil || !parsed.Valid {
		return nil, fmt.Errorf("signature or claims verification failed: %w", err)
	}
	if claims.Subject == "" {
		return nil, errors.New("missing sub claim")
	}
	return &claims, nil
}

func parseJWKPublicKey(k jwkEntry) (any, error) {
	switch strings.ToUpper(k.Kty) {
	case "RSA":
		nb, err := base64.RawURLEncoding.DecodeString(k.N)
		if err != nil || len(nb) == 0 {
			return nil, errors.New("invalid RSA modulus")
		}
		eb, err := base64.RawURLEncoding.DecodeString(k.E)
		if err != nil || len(eb) == 0 {
			return nil, errors.New("invalid RSA exponent")
		}
		eBig := new(big.Int).SetBytes(eb)
		if !eBig.IsInt64() || eBig.Int64() <= 1 {
			return nil, errors.New("invalid RSA exponent value")
		}
		return &rsa.PublicKey{
			N: new(big.Int).SetBytes(nb),
			E: int(eBig.Int64()),
		}, nil
	case "EC":
		var curve elliptic.Curve
		switch k.Crv {
		case "P-256":
			curve = elliptic.P256()
		case "P-384":
			curve = elliptic.P384()
		default:
			return nil, fmt.Errorf("unsupported EC curve %q", k.Crv)
		}
		xb, errX := base64.RawURLEncoding.DecodeString(k.X)
		yb, errY := base64.RawURLEncoding.DecodeString(k.Y)
		if errX != nil || errY != nil {
			return nil, errors.New("invalid EC coordinates")
		}
		return &ecdsa.PublicKey{
			Curve: curve,
			X:     new(big.Int).SetBytes(xb),
			Y:     new(big.Int).SetBytes(yb),
		}, nil
	default:
		return nil, fmt.Errorf("unsupported JWK kty %q", k.Kty)
	}
}

func randomBase64URL(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func isRequestSecure(r *http.Request) bool {
	return r.TLS != nil
}
