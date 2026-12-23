package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

type bootstrapCapture struct {
	mu       sync.Mutex
	gets     int
	posts    int
	auths    []string
	payloads []map[string]any
}

func newBootstrapServer(t *testing.T, status BootstrapStatus, cap *bootstrapCapture) *httptest.Server {
	t.Helper()
	statusJSON, err := json.Marshal(status)
	if err != nil {
		t.Fatal(err)
	}
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/bootstrap" {
			http.NotFound(w, r)
			return
		}
		cap.mu.Lock()
		cap.auths = append(cap.auths, r.Header.Get("Authorization"))
		cap.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet {
			cap.mu.Lock()
			cap.gets++
			cap.mu.Unlock()
			_, _ = w.Write(statusJSON)
			return
		}
		if r.Method == http.MethodPost {
			data, _ := io.ReadAll(r.Body)
			var payload map[string]any
			if err := json.Unmarshal(data, &payload); err != nil {
				t.Errorf("bootstrap POST invalid JSON: %v\n%s", err, data)
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			cap.mu.Lock()
			cap.posts++
			cap.payloads = append(cap.payloads, payload)
			cap.mu.Unlock()
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}))
}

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

func TestRunSetupManifestFlowAndBootstrap(t *testing.T) {
	cap := &bootstrapCapture{}
	status := BootstrapStatus{
		SiteName:            "Demo Org",
		PublicURL:           "https://open.demo.dev",
		WebhookURL:          "https://open.demo.dev/webhooks/github",
		Orgs:                []string{"demo-org"},
		SigningKeyReady:     true,
		GitHubAppConfigured: false,
		DiscordConfigured:   false,
	}
	osdiSrv := newBootstrapServer(t, status, cap)
	defer osdiSrv.Close()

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
	var sawMismatch, sawReplay bool
	onStart := func(startURL string) {
		if !strings.HasPrefix(startURL, "http://127.0.0.1:") || !strings.HasSuffix(startURL, "/start") {
			t.Errorf("unexpected loopback start URL %q", startURL)
		}
		actionURL, manifest := parseStartPage(t, startURL)
		if !strings.HasPrefix(actionURL, "https://github.com/organizations/demo-org/settings/apps/new?state=") {
			t.Errorf("unexpected manifest action URL %q", actionURL)
		}
		if manifest.Name != "Demo Org OSDI" || manifest.URL != status.PublicURL || !manifest.Public {
			t.Errorf("unexpected manifest fields: %+v", manifest)
		}
		if manifest.HookAttributes.URL != status.WebhookURL || !manifest.HookAttributes.Active {
			t.Errorf("unexpected hook attributes: %+v", manifest.HookAttributes)
		}
		if !strings.HasPrefix(manifest.RedirectURL, "http://127.0.0.1:") || !strings.Contains(manifest.RedirectURL, "/callback?state=") {
			t.Errorf("unexpected redirect_url %q", manifest.RedirectURL)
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
		if !hasString(manifest.DefaultEvents, "push") {
			t.Errorf("events = %v (missing push)", manifest.DefaultEvents)
		}
		if len(manifest.DefaultEvents) != 16 {
			t.Errorf("events = %v (len %d)", manifest.DefaultEvents, len(manifest.DefaultEvents))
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
		if codeMismatch != http.StatusBadRequest {
			t.Errorf("mismatched state status = %d body=%s", codeMismatch, bodyMismatch)
		}
		sawMismatch = hiddenContains(bodyMismatch, "state")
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
	err := RunSetup(context.Background(), SetupOptions{
		Endpoint:       osdiSrv.URL,
		Token:          "admin-secret-token",
		Org:            "demo-org",
		NoBrowser:      true,
		NonInteractive: true,
		DiscordToken:   "discord-secret-token",
		In:             strings.NewReader(""),
		Out:            &out,
		Err:            &errOut,
		GitHubAPIBase:  githubSrv.URL,
		OnStartURL:     onStart,
		OpenBrowser:    func(string) error { browserCalled = true; return nil },
		ManifestTO:     10 * time.Second,
	})
	if err != nil {
		t.Fatalf("RunSetup: %v\nstdout:\n%s\nstderr:\n%s", err, out.String(), errOut.String())
	}
	if sawMismatch != true || sawReplay != true {
		t.Fatalf("callback validation did not run as expected: mismatch=%v replay=%v", sawMismatch, sawReplay)
	}
	if browserCalled {
		t.Fatal("--no-browser should not invoke browser opener")
	}

	cap.mu.Lock()
	defer cap.mu.Unlock()
	if cap.gets != 1 || cap.posts != 1 {
		t.Fatalf("bootstrap calls gets=%d posts=%d", cap.gets, cap.posts)
	}
	for _, auth := range cap.auths {
		if auth != "Bearer admin-secret-token" {
			t.Fatalf("Authorization = %q", auth)
		}
	}
	payload := cap.payloads[0]
	if payload["github_app_id"] != "12345" {
		t.Fatalf("github_app_id = %#v", payload["github_app_id"])
	}
	if payload["github_app_private_key"] != "-----BEGIN PRIVATE KEY-----\nTOP-SECRET-PEM\n-----END PRIVATE KEY-----" {
		t.Fatalf("github_app_private_key mismatch")
	}
	if payload["github_webhook_secret"] != "whsec-top-secret" {
		t.Fatalf("github_webhook_secret = %#v", payload["github_webhook_secret"])
	}
	if payload["discord_bot_token"] != "discord-secret-token" {
		t.Fatalf("discord_bot_token = %#v", payload["discord_bot_token"])
	}

	text := out.String()
	for _, want := range []string{
		"https://github.com/apps/osdi-demo/installations/new",
		"https://open.demo.dev/.well-known/osdi-pubkey.json",
		"https://open.demo.dev/status",
		"http://127.0.0.1:",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("setup output missing %q:\n%s", want, text)
		}
	}
	for _, secret := range []string{"TOP-SECRET-PEM", "whsec-top-secret", "discord-secret-token", "admin-secret-token"} {
		if strings.Contains(text, secret) {
			t.Fatalf("setup output leaked secret %q:\n%s", secret, text)
		}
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

func TestRunSetupManualFlagsAndSkipGitHub(t *testing.T) {
	cap := &bootstrapCapture{}
	osdiSrv := newBootstrapServer(t, BootstrapStatus{
		SiteName:            "Demo",
		PublicURL:           "https://open.demo.dev",
		GitHubAppConfigured: false,
		SigningKeyReady:     true,
	}, cap)
	defer osdiSrv.Close()

	keyPath := filepath.Join(t.TempDir(), "app.pem")
	keyPEM := "-----BEGIN RSA PRIVATE KEY-----\nMANUAL-KEY-MATERIAL\n-----END RSA PRIVATE KEY-----\n"
	if err := os.WriteFile(keyPath, []byte(keyPEM), 0o600); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	err := RunSetup(context.Background(), SetupOptions{
		Endpoint:            osdiSrv.URL,
		Token:               "admin-token",
		SkipGitHub:          false,
		GitHubAppID:         "9876",
		GitHubAppKeyFile:    keyPath,
		GitHubWebhookSecret: "manual-webhook-secret",
		DiscordToken:        "manual-discord-token",
		NonInteractive:      true,
		Out:                 &out,
		Err:                 &out,
		OpenBrowser:         func(string) error { t.Error("manifest flow should be skipped for manual flags"); return nil },
	})
	if err != nil {
		t.Fatalf("RunSetup manual: %v\n%s", err, out.String())
	}
	cap.mu.Lock()
	if len(cap.payloads) != 1 {
		t.Fatalf("posts = %d", len(cap.payloads))
	}
	payload := cap.payloads[0]
	cap.mu.Unlock()
	if payload["github_app_id"] != "9876" || payload["github_app_private_key"] != keyPEM ||
		payload["github_webhook_secret"] != "manual-webhook-secret" || payload["discord_bot_token"] != "manual-discord-token" {
		t.Fatalf("manual payload = %#v", payload)
	}

	// --skip-github with Discord only must omit unset GitHub fields.
	out.Reset()
	err = RunSetup(context.Background(), SetupOptions{
		Endpoint:       osdiSrv.URL,
		Token:          "admin-token",
		SkipGitHub:     true,
		DiscordToken:   "only-discord",
		NonInteractive: true,
		Out:            &out,
		Err:            &out,
	})
	if err != nil {
		t.Fatalf("RunSetup skip-github: %v\n%s", err, out.String())
	}
	cap.mu.Lock()
	if len(cap.payloads) != 2 {
		t.Fatalf("posts = %d", len(cap.payloads))
	}
	skipPayload := cap.payloads[1]
	cap.mu.Unlock()
	if _, exists := skipPayload["github_app_id"]; exists {
		t.Fatalf("skip-github payload contains github_app_id: %#v", skipPayload)
	}
	if _, exists := skipPayload["github_app_private_key"]; exists {
		t.Fatalf("skip-github payload contains github_app_private_key: %#v", skipPayload)
	}
	if skipPayload["discord_bot_token"] != "only-discord" {
		t.Fatalf("discord token = %#v", skipPayload["discord_bot_token"])
	}
	if strings.Contains(out.String(), "MANUAL-KEY-MATERIAL") || strings.Contains(out.String(), "only-discord") || strings.Contains(out.String(), "admin-token") {
		t.Fatalf("output leaked secret: %s", out.String())
	}
}

func TestRunSetupDatabaseNotMigratedError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"ok":false,"error":"database_not_migrated"}`))
	}))
	defer srv.Close()
	err := RunSetup(context.Background(), SetupOptions{
		Endpoint:       srv.URL,
		Token:          "token",
		SkipGitHub:     true,
		NonInteractive: true,
		Out:            io.Discard,
		Err:            io.Discard,
	})
	if err == nil {
		t.Fatal("expected 503 error")
	}
	if !strings.Contains(err.Error(), "cf d1 migrations apply") || !strings.Contains(err.Error(), "mise run migrate") {
		t.Fatalf("503 error should mention migration command: %v", err)
	}
	if !strings.Contains(err.Error(), "database_not_migrated") {
		t.Fatalf("503 error should mention database_not_migrated: %v", err)
	}
}

func TestRunSetupYAMLDiscoveryAndEnvTokenOnly(t *testing.T) {
	cap := &bootstrapCapture{}
	osdiSrv := newBootstrapServer(t, BootstrapStatus{
		SiteName:  "YAML Org",
		PublicURL: "https://yaml.example.dev",
	}, cap)
	defer osdiSrv.Close()
	githubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"77","slug":"yaml-app","pem":"pem","webhook_secret":"whsec","html_url":"https://github.com/apps/yaml-app"}`))
	}))
	defer githubSrv.Close()

	root := t.TempDir()
	projectDir := filepath.Join(root, ".osdi")
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		t.Fatal(err)
	}
	osdiYAML := fmt.Sprintf(`organization:
  github_org: acme-core
  osdi_endpoint: %s
`, osdiSrv.URL)
	if err := os.WriteFile(filepath.Join(projectDir, "osdi.yaml"), []byte(osdiYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	var actionSeen string
	var out bytes.Buffer
	err := RunSetup(context.Background(), SetupOptions{
		Dir:            root,
		NoBrowser:      true,
		NonInteractive: true,
		Out:            &out,
		Err:            &out,
		Getenv: func(key string) string {
			switch key {
			case "OSDI_ADMIN_TOKEN":
				return "env-admin-token"
			case "OSDI_ENDPOINT":
				return "http://127.0.0.1:1" // must be ignored for setup endpoint
			default:
				return ""
			}
		},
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
		ManifestTO: 10 * time.Second,
	})
	if err != nil {
		t.Fatalf("RunSetup discovery: %v\n%s", err, out.String())
	}
	if !strings.HasPrefix(actionSeen, "https://github.com/organizations/acme-core/settings/apps/new?state=") {
		t.Fatalf("yaml github_org not used for manifest action: %q", actionSeen)
	}
	cap.mu.Lock()
	defer cap.mu.Unlock()
	if len(cap.auths) == 0 || cap.auths[0] != "Bearer env-admin-token" {
		t.Fatalf("env admin token not used: %#v", cap.auths)
	}
	if cap.payloads[0]["github_app_id"] != "77" {
		t.Fatalf("manifest exchange id not persisted: %#v", cap.payloads[0])
	}
}

func TestRunSetupNonInteractiveMissingInputs(t *testing.T) {
	err := RunSetup(context.Background(), SetupOptions{
		Endpoint:       "",
		Token:          "t",
		NonInteractive: true,
		Out:            io.Discard,
		Err:            io.Discard,
		Getenv:         func(string) string { return "" },
	})
	if err == nil || !strings.Contains(err.Error(), "endpoint") {
		t.Fatalf("expected missing endpoint error, got %v", err)
	}
	err = RunSetup(context.Background(), SetupOptions{
		Endpoint:       "https://example.com",
		Token:          "",
		NonInteractive: true,
		Out:            io.Discard,
		Err:            io.Discard,
		Getenv:         func(string) string { return "" },
	})
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "token") {
		t.Fatalf("expected missing token error, got %v", err)
	}
}

func TestRunSetupInteractivePrompts(t *testing.T) {
	cap := &bootstrapCapture{}
	osdiSrv := newBootstrapServer(t, BootstrapStatus{
		SiteName:  "Prompt Org",
		PublicURL: "https://prompt.example.dev",
	}, cap)
	defer osdiSrv.Close()

	var out bytes.Buffer
	in := strings.NewReader(osdiSrv.URL + "\ninteractive-token\noptional-discord\n")
	err := RunSetup(context.Background(), SetupOptions{
		SkipGitHub: true,
		In:         in,
		Out:        &out,
		Err:        &out,
		Getenv:     func(string) string { return "" },
	})
	if err != nil {
		t.Fatalf("RunSetup interactive: %v\n%s", err, out.String())
	}
	text := out.String()
	if !strings.Contains(text, "OSDI endpoint URL:") || !strings.Contains(text, "Admin token") || !strings.Contains(text, "Discord Bot Token") || !strings.Contains(text, "MESSAGE_CONTENT") {
		t.Fatalf("prompt output missing expected prompts:\n%s", text)
	}
	if strings.Contains(text, "interactive-token") || strings.Contains(text, "optional-discord") {
		t.Fatalf("prompt output leaked secret input:\n%s", text)
	}
	cap.mu.Lock()
	defer cap.mu.Unlock()
	if len(cap.payloads) != 1 || cap.payloads[0]["discord_bot_token"] != "optional-discord" {
		t.Fatalf("interactive payload = %#v", cap.payloads)
	}
}
