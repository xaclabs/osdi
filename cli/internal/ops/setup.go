package ops

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/xaclabs/osdi/cli/internal/httpx"
)

// HTTPStatusError is returned whenever an upstream OSDI, GitHub, Discord or
// Cloudflare endpoint answers with a non-2xx status.
type HTTPStatusError struct {
	Op     string
	URL    string
	Status int
	Body   string
}

func (e *HTTPStatusError) Error() string {
	body := strings.TrimSpace(e.Body)
	if len(body) > 400 {
		body = body[:400]
	}
	if body != "" {
		return fmt.Sprintf("%s (%d): %s", e.Op, e.Status, body)
	}
	return fmt.Sprintf("%s (%d)", e.Op, e.Status)
}

// StatusCode extracts an HTTP status code from err, or 0 for network errors.
func StatusCode(err error) int {
	var se *HTTPStatusError
	if errors.As(err, &se) {
		return se.Status
	}
	return 0
}

// InstanceHealth mirrors GET /api/v1/health `.instance`.
type InstanceHealth struct {
	GitHubAppConfigured  bool   `json:"github_app_configured"`
	GitHubAppValid       bool   `json:"github_app_valid"`
	GitHubAppSlug        string `json:"github_app_slug"`
	SigningKeyConfigured bool   `json:"signing_key_configured"`
	DiscordBotConfigured bool   `json:"discord_bot_configured"`
}

// OrgHealth mirrors GET /api/v1/health `.orgs[org]`.
type OrgHealth struct {
	GitHubAppInstalled bool    `json:"github_app_installed"`
	ConfigSynced       bool    `json:"config_synced"`
	DiscordSources     int     `json:"discord_sources"`
	LastError          *string `json:"last_error"`
}

// HealthStatus is the non-secret readiness payload from GET /api/v1/health.
type HealthStatus struct {
	OK          bool                 `json:"ok"`
	GeneratedAt int64                `json:"generated_at"`
	SiteName    string               `json:"site_name"`
	EventsMode  string               `json:"events_mode"`
	D1          string               `json:"d1"`
	Instance    InstanceHealth       `json:"instance"`
	Orgs        map[string]OrgHealth `json:"orgs"`
}

// OrgHealth returns readiness for org (case-insensitive).
func (h *HealthStatus) OrgHealth(org string) (OrgHealth, bool) {
	if h == nil {
		return OrgHealth{}, false
	}
	key := strings.ToLower(strings.TrimSpace(org))
	if value, ok := h.Orgs[key]; ok {
		return value, true
	}
	for k, value := range h.Orgs {
		if strings.EqualFold(k, key) {
			return value, true
		}
	}
	return OrgHealth{}, false
}

// MetaOrg is one organization entry in GET /api/v1/meta.
type MetaOrg struct {
	GitHubOrg string  `json:"github_org"`
	CommitSHA *string `json:"commit_sha"`
	PushedAt  *int64  `json:"pushed_at"`
}

// MetaStatus is the public metadata payload from GET /api/v1/meta.
type MetaStatus struct {
	SiteName    string    `json:"site_name"`
	PublicURL   string    `json:"public_url"`
	EventsMode  string    `json:"events_mode"`
	Orgs        []MetaOrg `json:"orgs"`
	GeneratedAt int64     `json:"generated_at"`
}

// Allowed reports whether org is present in the server's orgs allowlist.
func (m *MetaStatus) Allowed(org string) bool {
	_, ok := m.Org(org)
	return ok
}

// Org returns the metadata entry for org (case-insensitive).
func (m *MetaStatus) Org(org string) (MetaOrg, bool) {
	if m == nil {
		return MetaOrg{}, false
	}
	for _, entry := range m.Orgs {
		if strings.EqualFold(strings.TrimSpace(entry.GitHubOrg), strings.TrimSpace(org)) {
			return entry, true
		}
	}
	return MetaOrg{}, false
}

// PublicJWK is the Ed25519 public key JSON served at /.well-known/osdi-pubkey.json.
type PublicJWK struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Alg string `json:"alg,omitempty"`
	Use string `json:"use,omitempty"`
	Kid string `json:"kid,omitempty"`
}

// Valid reports whether the JWK is a usable OKP/Ed25519 public key.
func (j *PublicJWK) Valid() bool {
	return j != nil && j.Kty == "OKP" && j.Crv == "Ed25519" && strings.TrimSpace(j.X) != ""
}

// GitHubAppCredentials is the result of the GitHub App Manifest flow.
type GitHubAppCredentials struct {
	ID            string `json:"id"`
	Slug          string `json:"slug"`
	PEM           string `json:"pem"`
	WebhookSecret string `json:"webhook_secret"`
	HTMLURL       string `json:"html_url"`
}

// GitHubAppManifest flow payload types.
type GitHubAppManifest struct {
	Name                  string            `json:"name"`
	URL                   string            `json:"url"`
	HookAttributes        GitHubHookAttrs   `json:"hook_attributes"`
	RedirectURL           string            `json:"redirect_url"`
	Public                bool              `json:"public"`
	DefaultPermissions    map[string]string `json:"default_permissions"`
	DefaultEvents         []string          `json:"default_events"`
	RequestOAuthOnInstall bool              `json:"request_oauth_on_install"`
	SetupOnUpdate         bool              `json:"setup_on_update"`
}

// GitHubHookAttrs is the webhook configuration embedded in the App Manifest.
type GitHubHookAttrs struct {
	URL    string `json:"url"`
	Active bool   `json:"active"`
}

// GitHubAppManifestEvents is the fixed read-only webhook event subscription.
// installation and installation_repositories are delivered implicitly by GitHub
// to every App and must NOT be listed in default_events (GitHub rejects them as
// unsupported default events).
var GitHubAppManifestEvents = []string{
	"issues",
	"issue_comment",
	"pull_request",
	"pull_request_review",
	"pull_request_review_comment",
	"discussion",
	"discussion_comment",
	"release",
	"repository",
	"push",
	"label",
	"team",
	"membership",
	"organization",
}

// GitHubAppManifestPermissions is the fixed read-only permission set.
func GitHubAppManifestPermissions() map[string]string {
	return map[string]string{
		"metadata":      "read",
		"issues":        "read",
		"pull_requests": "read",
		"discussions":   "read",
		"contents":      "read",
		"members":       "read",
	}
}

// GitHubAppManifestOptions configures RunGitHubAppManifestFlow.
type GitHubAppManifestOptions struct {
	SiteName      string
	PublicURL     string
	WebhookURL    string
	Org           string
	GitHubAPIBase string
	HTTP          *http.Client
	Out           io.Writer
	Err           io.Writer
	NoBrowser     bool
	OpenBrowser   func(string) error
	OnStartURL    func(string)
	Timeout       time.Duration

	// Wait wraps the blocking callback wait (for example with a huh spinner).
	Wait func(ctx context.Context, redirectURL string, wait func(context.Context) (string, error)) (string, error)
}

type manifestConversion struct {
	ID            json.RawMessage `json:"id"`
	Slug          string          `json:"slug"`
	PEM           string          `json:"pem"`
	WebhookSecret string          `json:"webhook_secret"`
	HTMLURL       string          `json:"html_url"`
}

// RunGitHubAppManifestFlow starts a local 127.0.0.1 loopback server, opens the
// GitHub App Manifest creation page (or prints the URL) and exchanges the
// callback code for {id, slug, pem, webhook_secret, html_url}.
func RunGitHubAppManifestFlow(ctx context.Context, opts GitHubAppManifestOptions) (*GitHubAppCredentials, error) {
	out := opts.Out
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Err
	if errOut == nil {
		errOut = os.Stderr
	}
	hc := opts.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}

	stateBytes := make([]byte, 32)
	if _, err := rand.Read(stateBytes); err != nil {
		return nil, fmt.Errorf("generate CSRF state: %w", err)
	}
	state := hex.EncodeToString(stateBytes)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("start local loopback callback listener: %w", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	startURL := base + "/start"
	// GitHub's App Manifest validator rejects query parameters in
	// manifest.redirect_url. GitHub appends ?code=...&state=... to this exact
	// callback URL using the state query parameter from actionURL below.
	redirectURL := base + "/callback"

	siteName := strings.TrimSpace(opts.SiteName)
	if siteName == "" {
		siteName = "OSDI"
	}
	publicURL := strings.TrimRight(strings.TrimSpace(opts.PublicURL), "/")
	webhookURL := strings.TrimSpace(opts.WebhookURL)
	if webhookURL == "" && publicURL != "" {
		webhookURL = publicURL + "/webhooks/github"
	}

	manifest := GitHubAppManifest{
		Name: fmt.Sprintf("%s OSDI", siteName),
		URL:  publicURL,
		HookAttributes: GitHubHookAttrs{
			URL:    webhookURL,
			Active: true,
		},
		RedirectURL:           redirectURL,
		Public:                true,
		DefaultPermissions:    GitHubAppManifestPermissions(),
		DefaultEvents:         append([]string(nil), GitHubAppManifestEvents...),
		RequestOAuthOnInstall: false,
		SetupOnUpdate:         true,
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("encode GitHub App manifest: %w", err)
	}

	var actionURL string
	if org := strings.TrimSpace(opts.Org); org != "" {
		actionURL = fmt.Sprintf("https://github.com/organizations/%s/settings/apps/new?state=%s", url.PathEscape(org), url.QueryEscape(state))
	} else {
		actionURL = fmt.Sprintf("https://github.com/settings/apps/new?state=%s", url.QueryEscape(state))
	}

	startHTML := fmt.Sprintf(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OSDI GitHub App Manifest</title></head>
<body>
<p>Redirecting to GitHub to create your OSDI GitHub App…</p>
<form id="manifest-form" method="post" action="%s">
<input type="hidden" name="manifest" value="%s">
<noscript><button type="submit">Continue to GitHub</button></noscript>
</form>
<script>document.getElementById("manifest-form").submit();</script>
</body>
</html>
`, html.EscapeString(actionURL), html.EscapeString(string(manifestJSON)))

	confirmationHTML := `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OSDI Setup Complete</title></head>
<body>
<h1>GitHub App created</h1>
<p>You can close this tab and return to your terminal.</p>
</body>
</html>
`

	errorHTML := func(message string) string {
		return fmt.Sprintf(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OSDI Setup Error</title></head>
<body>
<h1>Setup failed</h1>
<p>%s</p>
</body>
</html>
`, html.EscapeString(message))
	}

	codeCh := make(chan string, 1)
	var mu sync.Mutex
	consumed := false

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.Redirect(w, r, "/start", http.StatusFound)
			return
		}
		http.NotFound(w, r)
	})
	mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, startHTML)
	})
	mux.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		gotState := r.URL.Query().Get("state")
		if subtle.ConstantTimeCompare([]byte(gotState), []byte(state)) != 1 {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, errorHTML("Invalid or missing state parameter."))
			return
		}
		mu.Lock()
		if consumed {
			mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, errorHTML("This callback has already been used."))
			return
		}
		code := strings.TrimSpace(r.URL.Query().Get("code"))
		if code == "" {
			mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, errorHTML("Missing code parameter."))
			return
		}
		consumed = true
		mu.Unlock()
		select {
		case codeCh <- code:
		default:
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, confirmationHTML)
	})

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		_ = srv.Serve(ln)
	}()
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
		_ = ln.Close()
	}()

	if opts.OnStartURL != nil {
		opts.OnStartURL(startURL)
	}
	if _, err := fmt.Fprintf(out, "Open this URL to create the GitHub App: %s\n", startURL); err != nil {
		return nil, err
	}
	if !opts.NoBrowser {
		open := opts.OpenBrowser
		if open == nil {
			open = defaultOpenBrowser
		}
		if err := open(startURL); err != nil {
			_, _ = fmt.Fprintf(errOut, "Could not open browser automatically: %v\n", err)
		}
	}

	waitFn := func(waitCtx context.Context) (string, error) {
		timeout := opts.Timeout
		if timeout <= 0 {
			timeout = 5 * time.Minute
		}
		timer := time.NewTimer(timeout)
		defer timer.Stop()
		select {
		case code := <-codeCh:
			return code, nil
		case <-timer.C:
			return "", fmt.Errorf("timed out waiting for GitHub App Manifest callback on %s", redirectURL)
		case <-waitCtx.Done():
			return "", waitCtx.Err()
		}
	}

	var code string
	if opts.Wait != nil {
		code, err = opts.Wait(ctx, redirectURL, waitFn)
	} else {
		code, err = waitFn(ctx)
	}
	if err != nil {
		return nil, err
	}
	return exchangeManifestCode(ctx, opts.GitHubAPIBase, code, hc)
}

func exchangeManifestCode(ctx context.Context, apiBase, code string, hc *http.Client) (*GitHubAppCredentials, error) {
	apiBase = strings.TrimRight(strings.TrimSpace(apiBase), "/")
	if apiBase == "" {
		if envBase := strings.TrimRight(strings.TrimSpace(os.Getenv("GITHUB_API_URL")), "/"); envBase != "" {
			apiBase = envBase
		} else {
			apiBase = "https://api.github.com"
		}
	}
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	targetURL := apiBase + "/app-manifests/" + url.PathEscape(code) + "/conversions"
	resp, err := httpx.Do(ctx, httpx.Request{
		Method: http.MethodPost,
		URL:    targetURL,
		Headers: map[string]string{
			"Accept":               "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent":           "osdi-cli",
		},
		Client: hc,
	})
	if err != nil {
		return nil, fmt.Errorf("exchange GitHub App Manifest code: %w", err)
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return nil, &HTTPStatusError{Op: "exchange GitHub App Manifest code failed", URL: targetURL, Status: resp.Status, Body: string(resp.Body)}
	}
	var conv manifestConversion
	dec := json.NewDecoder(bytes.NewReader(resp.Body))
	dec.UseNumber()
	if err := dec.Decode(&conv); err != nil {
		return nil, fmt.Errorf("decode GitHub App Manifest conversion response: %w", err)
	}
	id := rawJSONID(conv.ID)
	if id == "" || strings.TrimSpace(conv.PEM) == "" || strings.TrimSpace(conv.WebhookSecret) == "" {
		return nil, fmt.Errorf("GitHub App Manifest conversion response is missing id, pem, or webhook_secret")
	}
	return &GitHubAppCredentials{
		ID:            id,
		Slug:          strings.TrimSpace(conv.Slug),
		PEM:           conv.PEM,
		WebhookSecret: conv.WebhookSecret,
		HTMLURL:       strings.TrimSpace(conv.HTMLURL),
	}, nil
}

func rawJSONID(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err == nil {
		return strings.TrimSpace(s)
	}
	var n json.Number
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&n); err == nil {
		return strings.TrimSpace(n.String())
	}
	return strings.TrimSpace(string(trimmed))
}

func defaultOpenBrowser(targetURL string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", targetURL)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL)
	default:
		cmd = exec.Command("xdg-open", targetURL)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// GenerateEd25519JWK generates a fresh Ed25519 keypair and returns the
// standard OKP/Ed25519 private JWK JSON string and public JWK JSON string.
func GenerateEd25519JWK() (privateJWK string, publicJWK string, err error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", "", fmt.Errorf("generate Ed25519 keypair: %w", err)
	}
	x := base64.RawURLEncoding.EncodeToString(pub)
	d := base64.RawURLEncoding.EncodeToString(priv.Seed())
	private := struct {
		Kty string `json:"kty"`
		Crv string `json:"crv"`
		Alg string `json:"alg"`
		X   string `json:"x"`
		D   string `json:"d"`
	}{
		Kty: "OKP",
		Crv: "Ed25519",
		Alg: "EdDSA",
		X:   x,
		D:   d,
	}
	public := struct {
		Kty string `json:"kty"`
		Crv string `json:"crv"`
		Alg string `json:"alg"`
		X   string `json:"x"`
	}{
		Kty: "OKP",
		Crv: "Ed25519",
		Alg: "EdDSA",
		X:   x,
	}
	privBytes, err := json.Marshal(private)
	if err != nil {
		return "", "", fmt.Errorf("encode Ed25519 private JWK: %w", err)
	}
	pubBytes, err := json.Marshal(public)
	if err != nil {
		return "", "", fmt.Errorf("encode Ed25519 public JWK: %w", err)
	}
	return string(privBytes), string(pubBytes), nil
}

// GenerateAdminToken returns a cryptographically random 64-character hex token.
func GenerateAdminToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate admin token: %w", err)
	}
	return hex.EncodeToString(buf), nil
}

func httpGet(ctx context.Context, targetURL string, headers map[string]string, hc *http.Client) (*httpx.Response, error) {
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	resp, err := httpx.Do(ctx, httpx.Request{
		Method:  http.MethodGet,
		URL:     targetURL,
		Headers: headers,
		Client:  hc,
	})
	if err != nil {
		return nil, fmt.Errorf("GET %s: %w", targetURL, err)
	}
	return resp, nil
}

// FetchHealth probes GET <endpoint>/api/v1/health.
func FetchHealth(ctx context.Context, endpoint string, hc *http.Client) (*HealthStatus, error) {
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if endpoint == "" {
		return nil, fmt.Errorf("endpoint is required for health probe")
	}
	targetURL := endpoint + "/api/v1/health"
	resp, err := httpGet(ctx, targetURL, map[string]string{
		"Accept":     "application/json",
		"User-Agent": "osdi-cli",
	}, hc)
	if err != nil {
		return nil, err
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return nil, &HTTPStatusError{Op: "fetch health", URL: targetURL, Status: resp.Status, Body: string(resp.Body)}
	}
	var status HealthStatus
	if err := json.Unmarshal(resp.Body, &status); err != nil {
		return nil, fmt.Errorf("decode health response from %s: %w", targetURL, err)
	}
	return &status, nil
}

// FetchPublicJWK probes GET <endpoint>/.well-known/osdi-pubkey.json.
func FetchPublicJWK(ctx context.Context, endpoint string, hc *http.Client) (*PublicJWK, error) {
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if endpoint == "" {
		return nil, fmt.Errorf("endpoint is required for pubkey probe")
	}
	targetURL := endpoint + "/.well-known/osdi-pubkey.json"
	resp, err := httpGet(ctx, targetURL, map[string]string{
		"Accept":     "application/json",
		"User-Agent": "osdi-cli",
	}, hc)
	if err != nil {
		return nil, err
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return nil, &HTTPStatusError{Op: "fetch public JWK", URL: targetURL, Status: resp.Status, Body: string(resp.Body)}
	}
	var jwk PublicJWK
	if err := json.Unmarshal(resp.Body, &jwk); err != nil {
		return nil, fmt.Errorf("decode public JWK from %s: %w", targetURL, err)
	}
	return &jwk, nil
}

// FetchMeta probes GET <endpoint>/api/v1/meta.
func FetchMeta(ctx context.Context, endpoint string, hc *http.Client) (*MetaStatus, error) {
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	if endpoint == "" {
		return nil, fmt.Errorf("endpoint is required for meta probe")
	}
	targetURL := endpoint + "/api/v1/meta"
	resp, err := httpGet(ctx, targetURL, map[string]string{
		"Accept":     "application/json",
		"User-Agent": "osdi-cli",
	}, hc)
	if err != nil {
		return nil, err
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return nil, &HTTPStatusError{Op: "fetch site metadata", URL: targetURL, Status: resp.Status, Body: string(resp.Body)}
	}
	var meta MetaStatus
	if err := json.Unmarshal(resp.Body, &meta); err != nil {
		return nil, fmt.Errorf("decode metadata from %s: %w", targetURL, err)
	}
	return &meta, nil
}

// CheckDotOsdiPublic anonymously probes GET <apiBase>/repos/<org>/.osdi and
// reports whether the repository is publicly visible. A 404 means private or
// missing (both false).
func CheckDotOsdiPublic(ctx context.Context, org, apiBase string, hc *http.Client) (bool, error) {
	org = strings.TrimSpace(org)
	if org == "" {
		return false, fmt.Errorf("organization is required for .osdi visibility probe")
	}
	base := strings.TrimRight(strings.TrimSpace(apiBase), "/")
	if base == "" {
		base = "https://api.github.com"
	}
	targetURL := base + "/repos/" + url.PathEscape(org) + "/.osdi"
	resp, err := httpGet(ctx, targetURL, map[string]string{
		"Accept":               "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent":           "osdi-cli",
	}, hc)
	if err != nil {
		return false, err
	}
	if resp.Status == http.StatusOK {
		return true, nil
	}
	if resp.Status == http.StatusNotFound {
		return false, nil
	}
	return false, &HTTPStatusError{Op: "check .osdi repository visibility", URL: targetURL, Status: resp.Status, Body: string(resp.Body)}
}

// ValidateDiscordBotToken validates a Discord Bot Token live against
// GET <apiBase>/users/@me, returning the bot username on success.
func ValidateDiscordBotToken(ctx context.Context, token, apiBase string, hc *http.Client) (string, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return "", fmt.Errorf("discord bot token is empty")
	}
	base := strings.TrimRight(strings.TrimSpace(apiBase), "/")
	if base == "" {
		base = "https://discord.com/api/v10"
	}
	targetURL := base + "/users/@me"
	resp, err := httpGet(ctx, targetURL, map[string]string{
		"Authorization": "Bot " + token,
		"Accept":        "application/json",
		"User-Agent":    "osdi-cli",
	}, hc)
	if err != nil {
		return "", err
	}
	if resp.Status < 200 || resp.Status >= 300 {
		op := "validate Discord bot token"
		if resp.Status == http.StatusUnauthorized {
			op = "Discord rejected the bot token (invalid or expired)"
		}
		return "", &HTTPStatusError{Op: op, URL: targetURL, Status: resp.Status, Body: string(resp.Body)}
	}
	var user struct {
		Username string `json:"username"`
		ID       string `json:"id"`
	}
	if err := json.Unmarshal(resp.Body, &user); err != nil {
		return "", fmt.Errorf("decode Discord /users/@me response: %w", err)
	}
	username := strings.TrimSpace(user.Username)
	if username == "" {
		username = strings.TrimSpace(user.ID)
	}
	if username == "" {
		return "", fmt.Errorf("discord /users/@me response did not include a username")
	}
	return username, nil
}

// ProjectDefaults holds public, non-secret values discovered from osdi.yaml.
type ProjectDefaults struct {
	Endpoint       string
	GitHubOrg      string
	DisplayName    string
	Domain         string
	DiscordSources bool
}

type rawOsdiYAML struct {
	Organization struct {
		GitHubOrg    string `yaml:"github_org"`
		DisplayName  string `yaml:"display_name"`
		OsdiEndpoint string `yaml:"osdi_endpoint"`
	} `yaml:"organization"`
}

// DiscoverProjectDefaults walks dir (and cwd/parents) to locate osdi.yaml and
// sources.yaml public values.
func DiscoverProjectDefaults(dir string) ProjectDefaults {
	var defaults ProjectDefaults
	for _, base := range projectSearchDirs(dir) {
		candidates := []string{
			filepath.Join(base, "osdi.yaml"),
			filepath.Join(base, "osdi.yml"),
			filepath.Join(base, ".osdi", "osdi.yaml"),
			filepath.Join(base, ".osdi", "osdi.yml"),
		}
		for _, candidate := range candidates {
			info, err := os.Stat(candidate)
			if err != nil || info.IsDir() {
				continue
			}
			data, err := os.ReadFile(candidate)
			if err != nil {
				continue
			}
			var raw rawOsdiYAML
			if err := yaml.Unmarshal(data, &raw); err != nil {
				continue
			}
			defaults.Endpoint = strings.TrimRight(strings.TrimSpace(raw.Organization.OsdiEndpoint), "/")
			defaults.GitHubOrg = strings.TrimSpace(raw.Organization.GitHubOrg)
			defaults.DisplayName = strings.TrimSpace(raw.Organization.DisplayName)
			if defaults.Endpoint != "" {
				if parsed, parseErr := url.Parse(defaults.Endpoint); parseErr == nil {
					defaults.Domain = strings.ToLower(strings.TrimSpace(parsed.Hostname()))
				}
			}
			defaults.DiscordSources = hasDiscordSourcesInDir(filepath.Dir(candidate))
			return defaults
		}
	}
	defaults.DiscordSources = HasDiscordSources(dir)
	return defaults
}

func projectSearchDirs(dir string) []string {
	var candidates []string
	if strings.TrimSpace(dir) != "" {
		candidates = append(candidates, dir)
	}
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates, wd)
	}
	var dirs []string
	seen := map[string]bool{}
	for _, start := range candidates {
		cur, err := filepath.Abs(start)
		if err != nil {
			continue
		}
		if info, statErr := os.Stat(cur); statErr == nil && !info.IsDir() {
			cur = filepath.Dir(cur)
		}
		for {
			if !seen[cur] {
				seen[cur] = true
				dirs = append(dirs, cur)
			}
			parent := filepath.Dir(cur)
			if parent == cur {
				break
			}
			cur = parent
		}
	}
	return dirs
}

// HasDiscordSources reports whether the local sources.yaml declares at least
// one Discord source.
func HasDiscordSources(dir string) bool {
	for _, base := range projectSearchDirs(dir) {
		if hasDiscordSourcesInDir(base) {
			return true
		}
		if hasDiscordSourcesInDir(filepath.Join(base, ".osdi")) {
			return true
		}
	}
	return false
}

func hasDiscordSourcesInDir(dir string) bool {
	for _, name := range []string{"sources.yaml", "sources.yml"} {
		path := filepath.Join(dir, name)
		info, err := os.Stat(path)
		if err != nil || info.IsDir() {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return false
		}
		var raw struct {
			Sources []struct {
				Provider string `yaml:"provider"`
			} `yaml:"sources"`
		}
		if err := yaml.Unmarshal(data, &raw); err != nil {
			return false
		}
		for _, source := range raw.Sources {
			if strings.EqualFold(strings.TrimSpace(source.Provider), "discord") {
				return true
			}
		}
		return false
	}
	return false
}

// ExportedCredentials is the non-Cloudflare credential bundle written with
// `osdi setup --mode custom --format json|env`.
type ExportedCredentials struct {
	GitHubAppID         string `json:"github_app_id,omitempty"`
	GitHubAppPrivateKey string `json:"github_app_private_key,omitempty"`
	GitHubWebhookSecret string `json:"github_webhook_secret,omitempty"`
	GitHubAppSlug       string `json:"github_app_slug,omitempty"`
	DiscordBotToken     string `json:"discord_bot_token,omitempty"`
	Ed25519PrivateKey   string `json:"ed25519_private_key,omitempty"`
	OSDIAdminToken      string `json:"osdi_admin_token,omitempty"`
}

// JSON renders the credential bundle as pretty JSON.
func (c ExportedCredentials) JSON() ([]byte, error) {
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode credentials JSON: %w", err)
	}
	return append(data, '\n'), nil
}

// Env renders the credential bundle as shell/dotenv KEY=value lines.
func (c ExportedCredentials) Env() string {
	entries := []struct {
		key   string
		value string
	}{
		{"GITHUB_APP_ID", c.GitHubAppID},
		{"GITHUB_APP_PRIVATE_KEY", c.GitHubAppPrivateKey},
		{"GITHUB_WEBHOOK_SECRET", c.GitHubWebhookSecret},
		{"GITHUB_APP_SLUG", c.GitHubAppSlug},
		{"DISCORD_BOT_TOKEN", c.DiscordBotToken},
		{"ED25519_PRIVATE_KEY", c.Ed25519PrivateKey},
		{"OSDI_ADMIN_TOKEN", c.OSDIAdminToken},
	}
	var b strings.Builder
	for _, entry := range entries {
		if strings.TrimSpace(entry.value) == "" {
			continue
		}
		b.WriteString(entry.key)
		b.WriteByte('=')
		b.WriteString(envQuote(entry.value))
		b.WriteByte('\n')
	}
	return b.String()
}

func envQuote(value string) string {
	if value != "" && !strings.ContainsAny(value, " \t\n\r'\"\\$`!#&*()[]{};<>|?=") {
		return value
	}
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}

// FormatCredentialExport renders credentials in json or env format.
func FormatCredentialExport(format string, creds ExportedCredentials) ([]byte, error) {
	switch strings.ToLower(strings.TrimSpace(format)) {
	case "", "json":
		return creds.JSON()
	case "env":
		return []byte(creds.Env()), nil
	default:
		return nil, fmt.Errorf("invalid credential export format %q (expected json or env)", format)
	}
}

// WriteCredentialFile writes data to path with 0600 permissions (creating
// parent directories as needed).
func WriteCredentialFile(path string, data []byte) error {
	path = strings.TrimSpace(path)
	if path == "" {
		return fmt.Errorf("credential output path is empty")
	}
	dir := filepath.Dir(path)
	if dir != "." && dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("create credential output directory %s: %w", dir, err)
		}
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return fmt.Errorf("write credentials to %s: %w", path, err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return fmt.Errorf("chmod credentials %s: %w", path, err)
	}
	return nil
}
