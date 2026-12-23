package ops

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

var startFormActionRe = regexp.MustCompile(`<form[^>]*method="post"[^>]*action="([^"]+)"`)
var manifestInputRe = regexp.MustCompile(`<input[^>]*name="manifest"[^>]*value="([^"]*)"`)

func parseStartPage(t *testing.T, startURL string) (actionURL string, manifest GitHubAppManifest) {
	t.Helper()
	resp, err := http.Get(startURL)
	if err != nil {
		t.Fatalf("GET /start: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /start status = %d", resp.StatusCode)
	}
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	page := string(body)
	m := startFormActionRe.FindStringSubmatch(page)
	if len(m) != 2 {
		t.Fatalf("start page missing form action:\n%s", page)
	}
	actionURL = html.UnescapeString(m[1])
	mi := manifestInputRe.FindStringSubmatch(page)
	if len(mi) != 2 {
		t.Fatalf("start page missing manifest input:\n%s", page)
	}
	manifestJSON := html.UnescapeString(mi[1])
	if err := json.Unmarshal([]byte(manifestJSON), &manifest); err != nil {
		t.Fatalf("manifest JSON invalid: %v\n%s", err, manifestJSON)
	}
	return actionURL, manifest
}

func callbackStatus(t *testing.T, callbackURL string) (int, string) {
	t.Helper()
	resp, err := http.Get(callbackURL)
	if err != nil {
		t.Fatalf("GET callback: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(body)
}

func TestRunGitHubAppManifestFlow(t *testing.T) {
	githubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/app-manifests/test-code/conversions" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		if !strings.Contains(r.Header.Get("Accept"), "github+json") {
			t.Errorf("GitHub conversion Accept = %q", r.Header.Get("Accept"))
		}
		if r.Header.Get("X-GitHub-Api-Version") == "" {
			t.Errorf("missing GitHub API version header")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"id": 12345,
			"slug": "osdi-demo",
			"pem": "-----BEGIN PRIVATE KEY-----\nTOP-SECRET-PEM\n-----END PRIVATE KEY-----",
			"webhook_secret": "whsec-top-secret",
			"html_url": "https://github.com/apps/osdi-demo"
		}`))
	}))
	defer githubSrv.Close()

	var browserCalled bool
	var sawReplay bool
	onStart := func(startURL string) {
		if !strings.HasPrefix(startURL, "http://127.0.0.1:") || !strings.HasSuffix(startURL, "/start") {
			t.Errorf("unexpected loopback start URL %q", startURL)
		}
		actionURL, manifest := parseStartPage(t, startURL)
		if !strings.HasPrefix(actionURL, "https://github.com/organizations/demo-org/settings/apps/new?state=") {
			t.Errorf("unexpected manifest action URL %q", actionURL)
		}
		if manifest.Name != "Demo Org OSDI" || manifest.URL != "https://open.demo.dev" || !manifest.Public {
			t.Errorf("unexpected manifest fields: %+v", manifest)
		}
		if manifest.HookAttributes.URL != "https://open.demo.dev/webhooks/github" || !manifest.HookAttributes.Active {
			t.Errorf("unexpected hook attributes: %+v", manifest.HookAttributes)
		}
		if !strings.HasPrefix(manifest.RedirectURL, "http://127.0.0.1:") || !strings.HasSuffix(manifest.RedirectURL, "/callback") {
			t.Errorf("unexpected redirect_url %q (want loopback /callback without query parameters)", manifest.RedirectURL)
		}
		if strings.Contains(manifest.RedirectURL, "?") {
			t.Errorf("manifest.redirect_url must not contain a query string: %q", manifest.RedirectURL)
		}
		if manifest.RequestOAuthOnInstall || !manifest.SetupOnUpdate {
			t.Errorf("unexpected manifest flags: %+v", manifest)
		}
		wantPerms := map[string]string{
			"metadata": "read", "issues": "read", "pull_requests": "read",
			"discussions": "read", "contents": "read", "members": "read",
		}
		if len(manifest.DefaultPermissions) != len(wantPerms) {
			t.Errorf("permissions = %v", manifest.DefaultPermissions)
		}
		for k, v := range wantPerms {
			if manifest.DefaultPermissions[k] != v {
				t.Errorf("permission %s = %q, want %q", k, manifest.DefaultPermissions[k], v)
			}
		}
		for _, wantEvent := range []string{
			"push", "issues", "pull_request", "discussion", "release",
			"repository", "label", "team", "membership", "organization",
		} {
			if !hasString(manifest.DefaultEvents, wantEvent) {
				t.Errorf("events missing %q: %v", wantEvent, manifest.DefaultEvents)
			}
		}
		for _, unwantedEvent := range []string{"installation", "installation_repositories"} {
			if hasString(manifest.DefaultEvents, unwantedEvent) {
				t.Errorf("events must not list %q: %v", unwantedEvent, manifest.DefaultEvents)
			}
		}
		if len(manifest.DefaultEvents) != 14 {
			t.Errorf("events count = %d, want 14: %v", len(manifest.DefaultEvents), manifest.DefaultEvents)
		}
		parsedAction, err := url.Parse(actionURL)
		if err != nil {
			t.Fatal(err)
		}
		state := parsedAction.Query().Get("state")
		if len(state) != 64 {
			t.Errorf("state should be 32-byte hex, got %q", state)
		}
		redirect, err := url.Parse(manifest.RedirectURL)
		if err != nil {
			t.Fatal(err)
		}
		callbackBase := redirect.Scheme + "://" + redirect.Host + redirect.Path
		codeMismatch, bodyMismatch := callbackStatus(t, callbackBase+"?state=wrong&code=test-code")
		if codeMismatch != http.StatusBadRequest || !hiddenContains(bodyMismatch, "state") {
			t.Errorf("mismatched state status = %d body=%s", codeMismatch, bodyMismatch)
		}
		codeOK, bodyOK := callbackStatus(t, callbackBase+"?state="+url.QueryEscape(state)+"&code=test-code")
		if codeOK != http.StatusOK || !strings.Contains(bodyOK, "You can close this tab and return to your terminal") {
			t.Errorf("valid callback status=%d body=%s", codeOK, bodyOK)
		}
		codeReplay, _ := callbackStatus(t, callbackBase+"?state="+url.QueryEscape(state)+"&code=test-code")
		if codeReplay != http.StatusBadRequest {
			t.Errorf("replay callback status = %d", codeReplay)
		}
		sawReplay = true
	}

	var out, errOut bytes.Buffer
	creds, err := RunGitHubAppManifestFlow(context.Background(), GitHubAppManifestOptions{
		SiteName:      "Demo Org",
		PublicURL:     "https://open.demo.dev",
		Org:           "demo-org",
		NoBrowser:     true,
		Out:           &out,
		Err:           &errOut,
		GitHubAPIBase: githubSrv.URL,
		OnStartURL:    onStart,
		OpenBrowser:   func(string) error { browserCalled = true; return nil },
		Timeout:       10 * time.Second,
	})
	if err != nil {
		t.Fatalf("RunGitHubAppManifestFlow: %v\nstdout:\n%s\nstderr:\n%s", err, out.String(), errOut.String())
	}
	if !sawReplay {
		t.Fatal("callback replay check did not run")
	}
	if browserCalled {
		t.Fatal("NoBrowser should not invoke browser opener")
	}
	if creds.ID != "12345" || creds.Slug != "osdi-demo" ||
		creds.PEM != "-----BEGIN PRIVATE KEY-----\nTOP-SECRET-PEM\n-----END PRIVATE KEY-----" ||
		creds.WebhookSecret != "whsec-top-secret" || creds.HTMLURL != "https://github.com/apps/osdi-demo" {
		t.Fatalf("credentials = %+v", creds)
	}
	if !strings.Contains(out.String(), "http://127.0.0.1:") {
		t.Fatalf("loopback URL not printed: %q", out.String())
	}
	for _, secret := range []string{"TOP-SECRET-PEM", "whsec-top-secret"} {
		if strings.Contains(out.String(), secret) {
			t.Fatalf("manifest output leaked secret %q", secret)
		}
	}
}

func TestRunGitHubAppManifestFlowPersonalAccount(t *testing.T) {
	githubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"77","slug":"yaml-app","pem":"pem","webhook_secret":"whsec","html_url":"https://github.com/apps/yaml-app"}`))
	}))
	defer githubSrv.Close()
	var actionSeen string
	var out bytes.Buffer
	creds, err := RunGitHubAppManifestFlow(context.Background(), GitHubAppManifestOptions{
		SiteName:      "YAML Org",
		PublicURL:     "https://yaml.example.dev",
		NoBrowser:     true,
		Out:           &out,
		Err:           &out,
		GitHubAPIBase: githubSrv.URL,
		OnStartURL: func(startURL string) {
			actionURL, manifest := parseStartPage(t, startURL)
			actionSeen = actionURL
			parsed, err := url.Parse(actionURL)
			if err != nil {
				t.Fatal(err)
			}
			state := parsed.Query().Get("state")
			redirect, _ := url.Parse(manifest.RedirectURL)
			base := redirect.Scheme + "://" + redirect.Host + redirect.Path
			code, body := callbackStatus(t, base+"?state="+url.QueryEscape(state)+"&code=discovered-code")
			if code != http.StatusOK {
				t.Errorf("callback status=%d body=%s", code, body)
			}
		},
		Timeout: 10 * time.Second,
	})
	if err != nil {
		t.Fatalf("RunGitHubAppManifestFlow: %v\n%s", err, out.String())
	}
	if !strings.HasPrefix(actionSeen, "https://github.com/settings/apps/new?state=") {
		t.Fatalf("personal account action URL unexpected: %q", actionSeen)
	}
	if creds.ID != "77" || creds.Slug != "yaml-app" {
		t.Fatalf("credentials = %+v", creds)
	}
}

func hiddenContains(s, sub string) bool {
	return strings.Contains(strings.ToLower(s), strings.ToLower(sub))
}

func hasString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func TestGenerateEd25519JWK(t *testing.T) {
	privJSON, pubJSON, err := GenerateEd25519JWK()
	if err != nil {
		t.Fatalf("GenerateEd25519JWK: %v", err)
	}
	var priv, pub map[string]string
	if err := json.Unmarshal([]byte(privJSON), &priv); err != nil {
		t.Fatalf("private JWK invalid JSON: %v", err)
	}
	if err := json.Unmarshal([]byte(pubJSON), &pub); err != nil {
		t.Fatalf("public JWK invalid JSON: %v", err)
	}
	for _, jwk := range []map[string]string{priv, pub} {
		if jwk["kty"] != "OKP" || jwk["crv"] != "Ed25519" {
			t.Fatalf("unexpected JWK header: %v", jwk)
		}
		if len(jwk["x"]) == 0 {
			t.Fatalf("missing x coordinate: %v", jwk)
		}
	}
	if priv["x"] != pub["x"] {
		t.Fatalf("public x mismatch: priv=%s pub=%s", priv["x"], pub["x"])
	}
	if len(priv["d"]) == 0 || priv["d"] == pub["x"] {
		t.Fatalf("private d value invalid: %v", priv)
	}
	seed, err := base64.RawURLEncoding.DecodeString(priv["d"])
	if err != nil || len(seed) != ed25519.SeedSize {
		t.Fatalf("private d is not a 32-byte base64url seed: len=%d err=%v", len(seed), err)
	}
	xBytes, err := base64.RawURLEncoding.DecodeString(pub["x"])
	if err != nil || len(xBytes) != ed25519.PublicKeySize {
		t.Fatalf("public x invalid: len=%d err=%v", len(xBytes), err)
	}
	derived := ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey)
	if !bytes.Equal(derived, xBytes) {
		t.Fatal("public x does not match private seed")
	}
	// Sanity-check signing with the exported private JWK material.
	msg := []byte("osdi proof payload")
	sig := ed25519.Sign(ed25519.NewKeyFromSeed(seed), msg)
	if !ed25519.Verify(ed25519.PublicKey(xBytes), msg, sig) {
		t.Fatal("signature generated from JWK seed failed verification")
	}
	// Two calls must generate distinct keys.
	privJSON2, _, err := GenerateEd25519JWK()
	if err != nil {
		t.Fatal(err)
	}
	if privJSON2 == privJSON {
		t.Fatal("GenerateEd25519JWK returned the same key twice")
	}
}

func TestValidateDiscordBotToken(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/users/@me" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.Header.Get("Authorization") {
		case "Bot good-token":
			_, _ = w.Write([]byte(`{"id":"42","username":"osdi-bot"}`))
		case "Bot bad-token":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"message":"401: Unauthorized","code":0}`))
		default:
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	defer srv.Close()

	username, err := ValidateDiscordBotToken(context.Background(), "good-token", srv.URL, srv.Client())
	if err != nil || username != "osdi-bot" {
		t.Fatalf("good token: username=%q err=%v", username, err)
	}
	_, err = ValidateDiscordBotToken(context.Background(), "bad-token", srv.URL, srv.Client())
	if err == nil {
		t.Fatal("expected 401 error for bad token")
	}
	if StatusCode(err) != http.StatusUnauthorized {
		t.Fatalf("status code = %d, want 401 (%v)", StatusCode(err), err)
	}
	if _, err := ValidateDiscordBotToken(context.Background(), "", srv.URL, srv.Client()); err == nil {
		t.Fatal("expected error for empty token")
	}
}

func TestFetchHealthMetaPubkeyAndVisibility(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			if r.URL.Query().Get("migrated") == "no" {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"ok":false,"error":"database_not_migrated"}`))
				return
			}
			_, _ = w.Write([]byte(`{
				"ok": true,
				"site_name": "Demo",
				"d1": "ok",
				"instance": {
					"github_app_configured": true,
					"github_app_valid": true,
					"github_app_slug": "osdi-demo",
					"signing_key_configured": true,
					"discord_bot_configured": false
				},
				"orgs": {
					"demo-org": {
						"github_app_installed": true,
						"config_synced": true,
						"discord_sources": 2,
						"last_error": null
					}
				}
			}`))
		case "/.well-known/osdi-pubkey.json":
			_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
		case "/api/v1/meta":
			_, _ = w.Write([]byte(`{"site_name":"Demo","public_url":"https://demo.example.dev","orgs":[{"github_org":"demo-org","commit_sha":"abc123","pushed_at":1700000000000}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	health, err := FetchHealth(context.Background(), srv.URL+"/", srv.Client())
	if err != nil {
		t.Fatalf("FetchHealth: %v", err)
	}
	if !health.OK || health.Instance.GitHubAppSlug != "osdi-demo" || !health.Instance.SigningKeyConfigured || health.Instance.DiscordBotConfigured {
		t.Fatalf("health = %+v", health)
	}
	orgHealth, ok := health.OrgHealth("DEMO-ORG")
	if !ok || !orgHealth.GitHubAppInstalled || !orgHealth.ConfigSynced || orgHealth.DiscordSources != 2 {
		t.Fatalf("org health = %+v ok=%v", orgHealth, ok)
	}
	if _, ok := health.OrgHealth("missing"); ok {
		t.Fatal("unexpected org health for missing org")
	}

	jwk, err := FetchPublicJWK(context.Background(), srv.URL, srv.Client())
	if err != nil {
		t.Fatalf("FetchPublicJWK: %v", err)
	}
	if !jwk.Valid() || jwk.Kty != "OKP" || jwk.Crv != "Ed25519" {
		t.Fatalf("jwk = %+v", jwk)
	}
	if (&PublicJWK{Kty: "RSA", Crv: "Ed25519", X: "AA"}).Valid() {
		t.Fatal("non-OKP JWK must not be valid")
	}

	meta, err := FetchMeta(context.Background(), srv.URL, srv.Client())
	if err != nil {
		t.Fatalf("FetchMeta: %v", err)
	}
	if !meta.Allowed("Demo-Org") || meta.Allowed("other-org") || meta.SiteName != "Demo" {
		t.Fatalf("meta = %+v", meta)
	}
	entry, ok := meta.Org("demo-org")
	if !ok || entry.CommitSHA == nil || *entry.CommitSHA != "abc123" {
		t.Fatalf("meta org = %+v ok=%v", entry, ok)
	}

	unmigratedSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"ok":false,"error":"database_not_migrated"}`))
	}))
	defer unmigratedSrv.Close()
	_, err = FetchHealth(context.Background(), unmigratedSrv.URL, unmigratedSrv.Client())
	if StatusCode(err) != http.StatusServiceUnavailable {
		t.Fatalf("503 status code = %d err=%v", StatusCode(err), err)
	}
}

func TestCheckDotOsdiPublic(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/demo-org/.osdi":
			_, _ = w.Write([]byte(`{"full_name":"demo-org/.osdi","private":false}`))
		case "/repos/private-org/.osdi":
			http.NotFound(w, r)
		default:
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"message":"rate limited"}`))
		}
	}))
	defer srv.Close()

	ok, err := CheckDotOsdiPublic(context.Background(), "demo-org", srv.URL, srv.Client())
	if err != nil || !ok {
		t.Fatalf("public repo: ok=%v err=%v", ok, err)
	}
	ok, err = CheckDotOsdiPublic(context.Background(), "private-org", srv.URL, srv.Client())
	if err != nil || ok {
		t.Fatalf("private repo: ok=%v err=%v", ok, err)
	}
	if _, err := CheckDotOsdiPublic(context.Background(), "other-org", srv.URL, srv.Client()); StatusCode(err) != http.StatusForbidden {
		t.Fatalf("403 should surface error, got %v", err)
	}
}

func TestExportCredentialsFormatsAndFileMode(t *testing.T) {
	creds := ExportedCredentials{
		GitHubAppID:         "12345",
		GitHubAppPrivateKey: "-----BEGIN PRIVATE KEY-----\nline2\n-----END PRIVATE KEY-----",
		GitHubWebhookSecret: "whsec",
		GitHubAppSlug:       "osdi-demo",
		DiscordBotToken:     "discord-secret",
		Ed25519PrivateKey:   `{"kty":"OKP"}`,
		OSDIAdminToken:      strings.Repeat("a", 64),
	}
	jsonData, err := FormatCredentialExport("json", creds)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]string
	if err := json.Unmarshal(jsonData, &decoded); err != nil {
		t.Fatalf("exported JSON invalid: %v", err)
	}
	if decoded["github_app_id"] != "12345" || decoded["discord_bot_token"] != "discord-secret" || decoded["github_app_slug"] != "osdi-demo" {
		t.Fatalf("JSON export = %v", decoded)
	}
	envData, err := FormatCredentialExport("env", creds)
	if err != nil {
		t.Fatal(err)
	}
	envText := string(envData)
	for _, want := range []string{
		"GITHUB_APP_ID=12345\n",
		"GITHUB_WEBHOOK_SECRET=whsec\n",
		"DISCORD_BOT_TOKEN=discord-secret\n",
		"GITHUB_APP_PRIVATE_KEY='-----BEGIN PRIVATE KEY-----",
		"OSDI_ADMIN_TOKEN=" + strings.Repeat("a", 64),
	} {
		if !strings.Contains(envText, want) {
			t.Fatalf("env export missing %q:\n%s", want, envText)
		}
	}
	if _, err := FormatCredentialExport("yaml", creds); err == nil {
		t.Fatal("expected invalid format error")
	}
	emptyEnv, err := FormatCredentialExport("env", ExportedCredentials{})
	if err != nil || len(emptyEnv) != 0 {
		t.Fatalf("empty env export = %q err=%v", emptyEnv, err)
	}

	path := filepath.Join(t.TempDir(), "nested", "osdi.env")
	if err := WriteCredentialFile(path, envData); err != nil {
		t.Fatalf("WriteCredentialFile: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("credential file mode = %o, want 600", info.Mode().Perm())
	}
	if _, err := GenerateAdminToken(); err != nil {
		t.Fatal(err)
	}
	token, err := GenerateAdminToken()
	if err != nil || len(token) != 64 {
		t.Fatalf("GenerateAdminToken len=%d err=%v", len(token), err)
	}
}

func TestDiscoverProjectDefaultsAndDiscordSources(t *testing.T) {
	root := t.TempDir()
	projectDir := filepath.Join(root, ".osdi")
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "osdi.yaml"), []byte(`organization:
  github_org: acme-core
  display_name: Acme Core
  osdi_endpoint: https://contrib.acme.dev/
`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(projectDir, "sources.yaml"), []byte(`sources:
  - provider: discord
    name: community
    space_id: "123"
    channel_id: "456"
`), 0o644); err != nil {
		t.Fatal(err)
	}
	defaults := DiscoverProjectDefaults(root)
	if defaults.GitHubOrg != "acme-core" || defaults.DisplayName != "Acme Core" ||
		defaults.Endpoint != "https://contrib.acme.dev" || defaults.Domain != "contrib.acme.dev" ||
		!defaults.DiscordSources {
		t.Fatalf("defaults = %+v", defaults)
	}
	if !HasDiscordSources(projectDir) {
		t.Fatal("HasDiscordSources(projectDir) = false")
	}
	noDiscordDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(noDiscordDir, "sources.yaml"), []byte("# sources commented out\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if HasDiscordSources(noDiscordDir) {
		t.Fatal("HasDiscordSources should be false for commented sources")
	}
}
