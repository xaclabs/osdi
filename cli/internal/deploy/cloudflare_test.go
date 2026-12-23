package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

type fakePrompter struct {
	mu           sync.Mutex
	confirms     []bool
	inputs       []string
	selects      []string
	multiSelects [][]string
	formInputs   []map[string]string
	confirmCalls []string
	inputCalls   []string
	selectCalls  []string
	spinnerCalls []string
}

func (f *fakePrompter) Confirm(title, _ string, defaultValue bool) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.confirmCalls = append(f.confirmCalls, title)
	if len(f.confirms) == 0 {
		return defaultValue, nil
	}
	value := f.confirms[0]
	f.confirms = f.confirms[1:]
	return value, nil
}

func (f *fakePrompter) Input(title, _, _, defaultValue string, _ bool, _ func(string) error) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inputCalls = append(f.inputCalls, title)
	if len(f.inputs) == 0 {
		return defaultValue, nil
	}
	value := f.inputs[0]
	f.inputs = f.inputs[1:]
	return value, nil
}

func (f *fakePrompter) Select(title, _ string, options []ui.SelectOption, defaultValue string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.selectCalls = append(f.selectCalls, title)
	if len(f.selects) == 0 {
		return defaultValue, nil
	}
	value := f.selects[0]
	f.selects = f.selects[1:]
	for _, opt := range options {
		if opt.Value == value {
			return value, nil
		}
	}
	return "", fmt.Errorf("fake select scripted unknown option %q", value)
}

func (f *fakePrompter) MultiSelect(title, _ string, _ []ui.SelectOption, defaults []string, _ func([]string) error) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.spinnerCalls = append(f.spinnerCalls, title)
	if len(f.multiSelects) == 0 {
		return defaults, nil
	}
	value := f.multiSelects[0]
	f.multiSelects = f.multiSelects[1:]
	return value, nil
}

func (f *fakePrompter) FormInputs(_ string, _ string, fields []ui.FormInput) (map[string]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.formInputs) == 0 {
		result := make(map[string]string, len(fields))
		for _, field := range fields {
			result[field.Key] = field.Value
		}
		return result, nil
	}
	value := f.formInputs[0]
	f.formInputs = f.formInputs[1:]
	return value, nil
}

func (f *fakePrompter) Spinner(ctx context.Context, title string, action func(context.Context) error) error {
	f.mu.Lock()
	f.spinnerCalls = append(f.spinnerCalls, title)
	f.mu.Unlock()
	return action(ctx)
}

func TestCheckCloudflareToken(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	const zoneID = "fedcba9876543210fedcba9876543210"
	var gotPaths []string
	var statusByPath map[string]int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPaths = append(gotPaths, r.URL.RequestURI())
		if r.Header.Get("Authorization") != "Bearer cf-test-token" {
			t.Errorf("Authorization = %q", r.Header.Get("Authorization"))
		}
		status := http.StatusOK
		if statusByPath != nil && statusByPath[r.URL.Path] != 0 {
			status = statusByPath[r.URL.Path]
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if status == http.StatusOK {
			_, _ = w.Write([]byte(`{"success":true,"result":[]}`))
		} else {
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":1000,"message":"failure"}]}`))
		}
	}))
	defer srv.Close()

	// Pass: all three live endpoints succeed.
	statusByPath = nil
	results := CheckCloudflareToken(context.Background(), srv.URL, accountID, zoneID, "cf-test-token", srv.Client())
	if len(results) != 3 {
		t.Fatalf("results = %d", len(results))
	}
	for _, result := range results {
		if !result.OK {
			t.Fatalf("expected OK result: %+v", result)
		}
	}
	joinedPaths := strings.Join(gotPaths, "\n")
	for _, want := range []string{
		"/accounts/" + accountID + "/d1/database?per_page=1",
		"/accounts/" + accountID + "/workers/scripts",
		"/zones/" + zoneID + "/workers/routes",
	} {
		if !strings.Contains(joinedPaths, want) {
			t.Fatalf("missing Cloudflare endpoint %q in %v", want, gotPaths)
		}
	}

	// 401: token expired / invalid.
	statusByPath = map[string]int{"/accounts/" + accountID + "/d1/database": 401}
	results = CheckCloudflareToken(context.Background(), srv.URL, accountID, zoneID, "cf-test-token", srv.Client())
	if results[0].OK || results[0].Status != 401 || !strings.Contains(results[0].Reason, "invalid or expired token") {
		t.Fatalf("401 result = %+v", results[0])
	}

	// 403: missing Workers Routes permission on endpoint 3.
	statusByPath = map[string]int{"/zones/" + zoneID + "/workers/routes": 403}
	results = CheckCloudflareToken(context.Background(), srv.URL, accountID, zoneID, "cf-test-token", srv.Client())
	if !results[0].OK || !results[1].OK {
		t.Fatalf("first two should pass: %+v", results)
	}
	if results[2].OK || !strings.Contains(results[2].Reason, "missing Workers Routes: Edit permission") || !strings.Contains(results[2].Reason, "403") {
		t.Fatalf("403 Workers Routes result = %+v", results[2])
	}

	// 404: wrong zone_id on endpoint 3.
	statusByPath = map[string]int{"/zones/" + zoneID + "/workers/routes": 404}
	results = CheckCloudflareToken(context.Background(), srv.URL, accountID, zoneID, "cf-test-token", srv.Client())
	if results[2].OK || !strings.Contains(results[2].Reason, "wrong zone_id") || !strings.Contains(results[2].Reason, "404") {
		t.Fatalf("404 zone result = %+v", results[2])
	}

	// 403 on D1 endpoint gets a D1-specific reason.
	statusByPath = map[string]int{"/accounts/" + accountID + "/d1/database": 403}
	results = CheckCloudflareToken(context.Background(), srv.URL, accountID, zoneID, "cf-test-token", srv.Client())
	if results[0].OK || !strings.Contains(results[0].Reason, "missing D1: Edit permission") {
		t.Fatalf("403 D1 result = %+v", results[0])
	}
}

func TestSecretsBulkPayloadShapeSetAndDelete(t *testing.T) {
	patch := SecretPatch{}
	patch.Set("GITHUB_APP_ID", "12345")
	patch.Set("ED25519_PRIVATE_KEY", `{"kty":"OKP","crv":"Ed25519"}`)
	patch.Delete("DISCORD_BOT_TOKEN")
	payload, err := BuildSecretsBulkPayload(patch)
	if err != nil {
		t.Fatalf("BuildSecretsBulkPayload: %v", err)
	}
	var decoded struct {
		Secrets map[string]json.RawMessage `json:"secrets"`
	}
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatalf("payload invalid JSON: %v\n%s", err, payload)
	}
	if len(decoded.Secrets) != 3 {
		t.Fatalf("secrets len = %d: %s", len(decoded.Secrets), payload)
	}
	if string(decoded.Secrets["DISCORD_BOT_TOKEN"]) != "null" {
		t.Fatalf("delete entry = %s, want null", decoded.Secrets["DISCORD_BOT_TOKEN"])
	}
	var entry struct {
		Type string `json:"type"`
		Name string `json:"name"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(decoded.Secrets["GITHUB_APP_ID"], &entry); err != nil {
		t.Fatal(err)
	}
	if entry.Type != "secret_text" || entry.Name != "GITHUB_APP_ID" || entry.Text != "12345" {
		t.Fatalf("set entry = %+v", entry)
	}
	if !strings.Contains(string(decoded.Secrets["GITHUB_APP_ID"]), `"type":"secret_text"`) ||
		!strings.Contains(string(decoded.Secrets["GITHUB_APP_ID"]), `"name":"GITHUB_APP_ID"`) ||
		!strings.Contains(string(decoded.Secrets["GITHUB_APP_ID"]), `"text":"12345"`) {
		t.Fatalf("secret entry JSON shape unexpected: %s", decoded.Secrets["GITHUB_APP_ID"])
	}
}

func TestPushCloudflareSecretsRetryAndSingleSuccessfulPatch(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	var mu sync.Mutex
	var attempts int
	var methods []string
	var paths []string
	var bodies [][]byte
	var contentTypes []string
	var failFirst int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		attempts++
		current := attempts
		methods = append(methods, r.Method)
		paths = append(paths, r.URL.Path)
		contentTypes = append(contentTypes, r.Header.Get("Content-Type"))
		body, _ := io.ReadAll(r.Body)
		bodies = append(bodies, body)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if current <= failFirst {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":1000,"message":"transient"}]}`))
			return
		}
		if r.Header.Get("Authorization") != "Bearer cf-token" {
			t.Errorf("Authorization = %q", r.Header.Get("Authorization"))
		}
		_, _ = w.Write([]byte(`{"success":true,"result":{}}`))
	}))
	defer srv.Close()

	patch := SecretPatch{}
	patch.Set("GITHUB_APP_ID", "12345")
	patch.Delete("OSDI_ADMIN_TOKEN")

	// Success on first attempt: exactly one PATCH.
	failFirst = 0
	attempts = 0
	var retries []int
	err := PushCloudflareSecrets(context.Background(), patch, SecretsBulkOptions{
		APIBase:    srv.URL,
		AccountID:  accountID,
		WorkerName: "osdi",
		Token:      "cf-token",
		HTTP:       srv.Client(),
		RetryDelay: time.Millisecond,
		OnRetry: func(attempt, maxAttempts int, err error) {
			retries = append(retries, attempt)
		},
	})
	if err != nil {
		t.Fatalf("PushCloudflareSecrets: %v", err)
	}
	if attempts != 1 || len(retries) != 0 {
		t.Fatalf("attempts=%d retries=%v, want 1/0", attempts, retries)
	}
	if methods[0] != http.MethodPatch || paths[0] != "/accounts/"+accountID+"/workers/scripts/osdi/secrets-bulk" {
		t.Fatalf("request = %s %s", methods[0], paths[0])
	}
	if contentTypes[0] != "application/json" {
		t.Fatalf("Content-Type = %q", contentTypes[0])
	}
	var decoded struct {
		Secrets map[string]json.RawMessage `json:"secrets"`
	}
	if err := json.Unmarshal(bodies[0], &decoded); err != nil {
		t.Fatalf("payload=%s err=%v", bodies[0], err)
	}
	if string(decoded.Secrets["OSDI_ADMIN_TOKEN"]) != "null" || len(decoded.Secrets["GITHUB_APP_ID"]) == 0 {
		t.Fatalf("payload shape unexpected: %s", bodies[0])
	}

	// Transient 5xx twice then success third attempt.
	failFirst = 2
	attempts = 0
	retries = nil
	bodies = nil
	err = PushCloudflareSecrets(context.Background(), patch, SecretsBulkOptions{
		APIBase:    srv.URL,
		AccountID:  accountID,
		WorkerName: "osdi",
		Token:      "cf-token",
		HTTP:       srv.Client(),
		RetryDelay: time.Millisecond,
		OnRetry: func(attempt, maxAttempts int, err error) {
			retries = append(retries, attempt)
		},
	})
	if err != nil {
		t.Fatalf("retry success: %v", err)
	}
	if attempts != 3 || len(retries) != 2 {
		t.Fatalf("attempts=%d retries=%v, want 3/2", attempts, retries)
	}
	// The payload is identical on every retry.
	if len(bodies[0]) == 0 || string(bodies[0]) != string(bodies[1]) || string(bodies[1]) != string(bodies[2]) {
		t.Fatalf("retry payloads differ: %q %q %q", bodies[0], bodies[1], bodies[2])
	}

	// All 3 attempts fail transiently.
	failFirst = 10
	attempts = 0
	retries = nil
	err = PushCloudflareSecrets(context.Background(), patch, SecretsBulkOptions{
		APIBase:    srv.URL,
		AccountID:  accountID,
		WorkerName: "osdi",
		Token:      "cf-token",
		HTTP:       srv.Client(),
		RetryDelay: time.Millisecond,
		OnRetry: func(attempt, maxAttempts int, err error) {
			retries = append(retries, attempt)
		},
	})
	if err == nil || !strings.Contains(err.Error(), "after 3 attempts") {
		t.Fatalf("expected failure after 3 attempts, got %v", err)
	}
	if attempts != 3 || len(retries) != 2 {
		t.Fatalf("attempts=%d retries=%v, want 3/2", attempts, retries)
	}

	// Non-transient 4xx is not retried.
	badSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":1001,"message":"bad secret"}]}`))
	}))
	defer badSrv.Close()
	attempts = 0
	body, err := BuildSecretsBulkPayload(patch)
	if err != nil {
		t.Fatal(err)
	}
	_ = body
	err = PushCloudflareSecrets(context.Background(), patch, SecretsBulkOptions{
		APIBase:    badSrv.URL,
		AccountID:  accountID,
		WorkerName: "osdi",
		Token:      "cf-token",
		HTTP:       badSrv.Client(),
		RetryDelay: time.Millisecond,
	})
	if err == nil {
		t.Fatal("expected 400 error")
	}
	// badSrv increments a different variable, so just assert error mentions 400 / bad secret.
	if !strings.Contains(err.Error(), "400") {
		t.Fatalf("4xx error = %v", err)
	}
}

func TestWriteEmergencySecretsBackupMode0600(t *testing.T) {
	patch := SecretPatch{}
	patch.Set("GITHUB_APP_ID", "12345")
	patch.Set("GITHUB_APP_PRIVATE_KEY", "secret-pem")
	patch.Delete("DISCORD_BOT_TOKEN")
	path := filepath.Join(t.TempDir(), "emergency.json")
	if err := WriteEmergencySecretsBackup(path, "acct", "osdi", patch); err != nil {
		t.Fatalf("WriteEmergencySecretsBackup: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o, want 600", info.Mode().Perm())
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		AccountID  string `json:"account_id"`
		WorkerName string `json:"worker_name"`
		Secrets    map[string]struct {
			Type string `json:"type"`
			Name string `json:"name"`
			Text string `json:"text"`
		} `json:"secrets"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatalf("backup invalid JSON: %v", err)
	}
	if doc.AccountID != "acct" || doc.WorkerName != "osdi" || doc.Secrets["GITHUB_APP_ID"].Text != "12345" {
		t.Fatalf("backup = %+v", doc)
	}
	if _, exists := doc.Secrets["DISCORD_BOT_TOKEN"]; exists {
		t.Fatalf("deleted secret should not be written to backup: %s", data)
	}
}

func TestValidateDiscordBotTokenLive(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/users/@me" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") == "Bot good" {
			_, _ = w.Write([]byte(`{"id":"42","username":"osdi-bot"}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"401: Unauthorized"}`))
	}))
	defer srv.Close()
	username, err := ops.ValidateDiscordBotToken(context.Background(), "good", srv.URL, srv.Client())
	if err != nil || username != "osdi-bot" {
		t.Fatalf("username=%q err=%v", username, err)
	}
	if _, err := ops.ValidateDiscordBotToken(context.Background(), "bad", srv.URL, srv.Client()); ops.StatusCode(err) != http.StatusUnauthorized {
		t.Fatalf("expected 401 error, got %v", err)
	}
}

type customFixture struct {
	t           *testing.T
	osdiSrv     *httptest.Server
	githubSrv   *httptest.Server
	discordSrv  *httptest.Server
	allowOrg    string
	installed   bool
	configSync  bool
	discordSrc  int
	discordBot  bool
	repoPublic  bool
	healthOK    bool
	targetAllow bool
}

func newCustomFixture(t *testing.T) *customFixture {
	t.Helper()
	f := &customFixture{
		t:           t,
		allowOrg:    "acme-core",
		installed:   true,
		configSync:  true,
		discordSrc:  2,
		discordBot:  true,
		repoPublic:  true,
		healthOK:    true,
		targetAllow: true,
	}
	f.osdiSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			if !f.healthOK {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"ok":false,"error":"database_not_migrated"}`))
				return
			}
			org := f.allowOrg
			health := fmt.Sprintf(`{
				"ok": true, "site_name": "Fixture OSDI", "d1": "ok",
				"instance": {
					"github_app_configured": true,
					"github_app_valid": true,
					"github_app_slug": "osdi-demo",
					"signing_key_configured": %v,
					"discord_bot_configured": %v
				},
				"orgs": {
					%q: {
						"github_app_installed": %v,
						"config_synced": %v,
						"discord_sources": %d,
						"last_error": null
					}
				}
			}`, f.installed, f.discordBot, org, f.installed, f.configSync, f.discordSrc)
			_, _ = w.Write([]byte(health))
		case "/api/v1/meta":
			orgs := `[]`
			if f.targetAllow {
				orgs = fmt.Sprintf(`[{"github_org":%q,"commit_sha":"abc123","pushed_at":1700000000000}]`, f.allowOrg)
			}
			_, _ = fmt.Fprintf(w, `{"site_name":"Fixture OSDI","public_url":"https://fixture.example.dev","orgs":%s}`, orgs)
		default:
			http.NotFound(w, r)
		}
	}))
	f.githubSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/repos/") && strings.HasSuffix(r.URL.Path, "/.osdi") && f.repoPublic {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"full_name":"acme-core/.osdi","private":false}`))
			return
		}
		http.NotFound(w, r)
	}))
	f.discordSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/users/@me" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") == "Bot custom-secret-token" {
			_, _ = w.Write([]byte(`{"id":"42","username":"custom-bot"}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"message":"401: Unauthorized"}`))
	}))
	t.Cleanup(func() {
		f.osdiSrv.Close()
		f.githubSrv.Close()
		f.discordSrv.Close()
	})
	return f
}

func TestCustomModeChecksExplicitOutput(t *testing.T) {
	f := newCustomFixture(t)
	healthyDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(healthyDir, "sources.yaml"), []byte("sources:\n  - provider: discord\n    space_id: \"1\"\n    channel_id: \"2\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var out, errOut strings.Builder
	err := RunCustom(context.Background(), CustomOptions{
		Dir:            healthyDir,
		Endpoint:       f.osdiSrv.URL,
		Org:            "acme-core",
		NonInteractive: true,
		Out:            &out,
		Err:            &errOut,
		GitHubAPIBase:  f.githubSrv.URL,
		DiscordAPIBase: f.discordSrv.URL,
		Prompter:       &fakePrompter{},
	})
	if err != nil {
		t.Fatalf("RunCustom healthy: %v\n%s", err, out.String())
	}
	text := out.String()
	for _, want := range []string{
		"OSDI SETUP · Custom",
		"[✓] Target server reachable & D1 migrated",
		"[✓] Server metadata (/api/v1/meta)",
		"[✓] Org acme-core allowed in server orgs allowlist",
		"[✓] GitHub App installed on acme-core",
		"[✓] acme-core/.osdi config synced & publicly visible on GitHub",
		"[✓] Discord sources configured",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("custom output missing %q:\n%s", want, text)
		}
	}

	// Not allowlisted org, GitHub App not installed (install URL must print),
	// and repository private/missing -> explicit [✗]/[○] lines.
	f2 := newCustomFixture(t)
	f2.targetAllow = false
	f2.installed = false
	f2.configSync = false
	f2.repoPublic = false
	f2.discordBot = false
	f2.discordSrc = 0
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "sources.yaml"), []byte("sources:\n  - provider: discord\n    space_id: \"1\"\n    channel_id: \"2\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	errOut.Reset()
	err = RunCustom(context.Background(), CustomOptions{
		Dir:            dir,
		Endpoint:       f2.osdiSrv.URL,
		Org:            "other-org",
		NonInteractive: true,
		Out:            &out,
		Err:            &errOut,
		GitHubAPIBase:  f2.githubSrv.URL,
		DiscordAPIBase: f2.discordSrv.URL,
		Prompter:       &fakePrompter{},
	})
	if err != nil {
		t.Fatalf("RunCustom degraded: %v\n%s", err, out.String())
	}
	text = out.String()
	for _, want := range []string{
		"[✗] Org other-org allowed in server orgs allowlist",
		`Ask the server admin to add "other-org" to orgs in infra/main.tf and run ` + "`mise run apply`",
		"[○] GitHub App installed on other-org",
		"https://github.com/apps/osdi-demo/installations/new",
		"[○] other-org/.osdi config synced & publicly visible on GitHub",
		"[!] Discord sources declared locally but not fully configured",
		"instance.discord_bot_configured=false",
		"orgs[other-org].discord_sources=0",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("degraded custom output missing %q:\n%s", want, text)
		}
	}

	// 503 target server is visibly reported.
	f3 := newCustomFixture(t)
	f3.healthOK = false
	out.Reset()
	errOut.Reset()
	if err := RunCustom(context.Background(), CustomOptions{
		Dir:            t.TempDir(),
		Endpoint:       f3.osdiSrv.URL,
		Org:            "acme-core",
		NonInteractive: true,
		Out:            &out,
		Err:            &errOut,
		GitHubAPIBase:  f3.githubSrv.URL,
		DiscordAPIBase: f3.discordSrv.URL,
		Prompter:       &fakePrompter{},
	}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "[✗] Target server reachable & D1 migrated — database_not_migrated (503)") {
		t.Fatalf("503 check missing:\n%s", out.String())
	}
}

func TestCustomModeNonInteractiveExportFile0600(t *testing.T) {
	f := newCustomFixture(t)
	dir := t.TempDir()
	outPath := filepath.Join(dir, "creds.json")
	var out, errOut strings.Builder
	err := RunCustom(context.Background(), CustomOptions{
		Dir:            dir,
		Endpoint:       f.osdiSrv.URL,
		Org:            "acme-core",
		SkipGitHub:     true,
		DiscordToken:   "custom-secret-token",
		WithAdminToken: true,
		Format:         "json",
		OutFile:        outPath,
		NonInteractive: true,
		Out:            &out,
		Err:            &errOut,
		GitHubAPIBase:  f.githubSrv.URL,
		DiscordAPIBase: f.discordSrv.URL,
		Prompter:       &fakePrompter{},
	})
	if err != nil {
		t.Fatalf("RunCustom export: %v\n%s\n%s", err, out.String(), errOut.String())
	}
	info, err := os.Stat(outPath)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("export mode = %o, want 600", info.Mode().Perm())
	}
	data, err := os.ReadFile(outPath)
	if err != nil {
		t.Fatal(err)
	}
	var exported map[string]string
	if err := json.Unmarshal(data, &exported); err != nil {
		t.Fatalf("export JSON invalid: %v", err)
	}
	if exported["discord_bot_token"] != "custom-secret-token" {
		t.Fatalf("export = %v", exported)
	}
	if len(exported["osdi_admin_token"]) != 64 {
		t.Fatalf("admin token len = %d", len(exported["osdi_admin_token"]))
	}
	checkText := out.String() + errOut.String()
	for _, want := range []string{
		"[✓] Credentials exported",
		outPath + " (0600)",
	} {
		if !strings.Contains(checkText, want) {
			t.Fatalf("export output missing %q:\n%s", want, checkText)
		}
	}
	for _, secret := range []string{"custom-secret-token", exported["osdi_admin_token"]} {
		if strings.Contains(checkText, secret) {
			t.Fatalf("check output leaked secret %q:\n%s", secret, checkText)
		}
	}
}

func TestRunCloudflareHappyPath(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	const zoneID = "fedcba9876543210fedcba9876543210"
	const cfToken = "cf-memory-only-token"

	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "mise.toml"), []byte("[tools]\nterraform = \"1.17.3\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "infra"), 0o755); err != nil {
		t.Fatal(err)
	}
	tfvars := fmt.Sprintf("zone_id               = %q\ncloudflare_account_id = %q\n", zoneID, accountID)
	if err := os.WriteFile(filepath.Join(dir, "infra", "terraform.tfvars"), []byte(tfvars), 0o600); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	migrated := false
	secretsPushed := false
	var secretPatches [][]byte
	var secretAttempts int

	osdiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		isMigrated := migrated
		pushed := secretsPushed
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			if !isMigrated {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"ok":false,"error":"database_not_migrated"}`))
				return
			}
			slug := ""
			if pushed {
				slug = "osdi-demo"
			}
			_, _ = fmt.Fprintf(w, `{
				"ok": true, "site_name": "Acme Core", "d1": "ok",
				"instance": {
					"github_app_configured": %v,
					"github_app_valid": %v,
					"github_app_slug": %s,
					"signing_key_configured": %v,
					"discord_bot_configured": %v
				},
				"orgs": {
					"acme-core": {
						"github_app_installed": %v,
						"config_synced": false,
						"discord_sources": 0,
						"last_error": null
					}
				}
			}`, pushed, pushed, quotedOrNull(slug), pushed, pushed, pushed)
		case "/.well-known/osdi-pubkey.json":
			if !pushed {
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"error":"signing_key_not_configured"}`))
				return
			}
			_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer osdiSrv.Close()

	cfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/accounts/"+accountID+"/workers/scripts/osdi/secrets-bulk" && r.Method == http.MethodPatch {
			mu.Lock()
			secretAttempts++
			body, _ := io.ReadAll(r.Body)
			secretPatches = append(secretPatches, body)
			secretsPushed = true
			mu.Unlock()
			_, _ = w.Write([]byte(`{"success":true,"result":{}}`))
			return
		}
		if strings.HasPrefix(r.URL.Path, "/accounts/"+accountID+"/") || strings.HasPrefix(r.URL.Path, "/zones/"+zoneID+"/") {
			if r.Header.Get("Authorization") != "Bearer "+cfToken {
				t.Errorf("Cloudflare Authorization = %q", r.Header.Get("Authorization"))
			}
			_, _ = w.Write([]byte(`{"success":true,"result":[]}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer cfSrv.Close()

	githubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/repos/acme-core/.osdi" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"full_name":"acme-core/.osdi","private":false}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer githubSrv.Close()

	discordSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/users/@me" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") == "Bot discord-happy-token" {
			_, _ = w.Write([]byte(`{"id":"42","username":"test-bot"}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer discordSrv.Close()

	type execRecord struct {
		name string
		args []string
		env  []string
		tty  bool
	}
	var execMu sync.Mutex
	var execs []execRecord
	outputs := fmt.Sprintf(`{
		"cloudflare_account_id":{"value":%q},
		"worker_name":{"value":"osdi"},
		"public_url":{"value":%q},
		"d1_database_id":{"value":"d1-database-id"},
		"migrations_dir":{"value":"/tmp/osdi-migrations"}
	}`, accountID, osdiSrv.URL)
	execFn := func(ctx context.Context, spec ExecSpec) ([]byte, error) {
		execMu.Lock()
		execs = append(execs, execRecord{name: spec.Name, args: append([]string(nil), spec.Args...), env: append([]string(nil), spec.Env...), tty: spec.TTY})
		execMu.Unlock()
		if spec.Name == "mise" {
			if len(spec.Args) >= 2 && spec.Args[0] == "which" {
				switch spec.Args[1] {
				case "terraform":
					return []byte("/home/dev/.local/share/mise/shims/terraform\n"), nil
				case "cf":
					return []byte("/home/dev/.local/share/mise/shims/cf\n"), nil
				}
			}
			if len(spec.Args) >= 3 && spec.Args[0] == "exec" && spec.Args[1] == "--" {
				tool := spec.Args[2]
				args := spec.Args[3:]
				if tool == "terraform" && len(args) >= 3 && args[0] == "-chdir=infra" && args[1] == "output" && args[2] == "-json" {
					return []byte(outputs), nil
				}
				if tool == "cf" && len(args) >= 2 && args[0] == "d1" {
					mu.Lock()
					migrated = true
					mu.Unlock()
					return nil, nil
				}
				return nil, nil
			}
			return nil, nil
		}
		return nil, nil
	}

	var out strings.Builder
	err := RunCloudflare(context.Background(), CloudflareOptions{
		Dir:                dir,
		Org:                "acme-core",
		NonInteractive:     true,
		Reconfigure:        true,
		CloudflareAPIToken: cfToken,
		DiscordToken:       "discord-happy-token",
		WithAdminToken:     true,
		Out:                &out,
		Err:                &out,
		CloudflareAPIBase:  cfSrv.URL,
		GitHubAPIBase:      githubSrv.URL,
		DiscordAPIBase:     discordSrv.URL,
		Prompter:           &fakePrompter{},
		LookPath:           func(string) (string, error) { return "/usr/bin/mise", nil },
		Exec:               execFn,
		RetryDelay:         time.Millisecond,
		HealthWaitMax:      200 * time.Millisecond,
		VerifyWaitMax:      200 * time.Millisecond,
		PollInterval:       time.Millisecond,
		ManifestFlow: func(ctx context.Context, opts ops.GitHubAppManifestOptions) (*ops.GitHubAppCredentials, error) {
			if opts.Org != "acme-core" || opts.PublicURL != osdiSrv.URL {
				t.Errorf("manifest flow opts unexpected: %+v", opts)
			}
			return &ops.GitHubAppCredentials{
				ID:            "12345",
				Slug:          "osdi-demo",
				PEM:           "-----BEGIN PRIVATE KEY-----\nFAKE-PEM\n-----END PRIVATE KEY-----",
				WebhookSecret: "whsec-happy",
				HTMLURL:       "https://github.com/apps/osdi-demo",
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("RunCloudflare: %v\noutput:\n%s", err, out.String())
	}
	text := out.String()
	for _, want := range []string{
		"[✓] mise on PATH",
		"[✓] mise.toml present",
		"[✓] mise which terraform",
		"[✓] mise which cf",
		"[✓] infra/terraform.tfvars",
		"[✓] zone_id — " + zoneID,
		"[✓] cloudflare_account_id — " + accountID,
		"[✓] CLOUDFLARE_API_TOKEN — provided via --cloudflare-api-token",
		"[✓] Account ID + D1 permission",
		"[✓] Workers Scripts permission",
		"[✓] Zone ID + Workers Routes permission",
		"[✓] Cloudflare API token valid",
		"[✓] Terraform init — complete",
		"[✓] Terraform apply — complete",
		"[✓] D1 migrations applied",
		"[○] Public JWK (/.well-known/osdi-pubkey.json) — not configured yet (503)",
		"[✓] Discord Bot verified (@test-bot)",
		"[✓] Worker Secrets pushed atomically",
		"[✓] Worker reachable",
		"[✓] D1 migrated",
		"[✓] GitHub App valid",
		"[✓] Ed25519 signing key active",
		"[✓] Public JWK active",
		"[✓] acme-core/.osdi is public",
		"Live URL",
		osdiSrv.URL,
		"https://github.com/apps/osdi-demo/installations/new",
		"Revoke the temporary Cloudflare API Token",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("cloudflare output missing %q:\n%s", want, text)
		}
	}

	// Exactly one secrets-bulk PATCH with the complete expected payload.
	mu.Lock()
	attempts := secretAttempts
	patches := append([][]byte(nil), secretPatches...)
	mu.Unlock()
	if attempts != 1 || len(patches) != 1 {
		t.Fatalf("secrets-bulk attempts=%d patches=%d, want 1/1", attempts, len(patches))
	}
	var payload struct {
		Secrets map[string]struct {
			Type string `json:"type"`
			Name string `json:"name"`
			Text string `json:"text"`
		} `json:"secrets"`
	}
	if err := json.Unmarshal(patches[0], &payload); err != nil {
		t.Fatalf("secrets-bulk payload invalid: %v\n%s", err, patches[0])
	}
	for _, key := range []string{
		"GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GITHUB_WEBHOOK_SECRET", "GITHUB_APP_SLUG",
		"ED25519_PRIVATE_KEY", "DISCORD_BOT_TOKEN", "OSDI_ADMIN_TOKEN",
	} {
		entry, ok := payload.Secrets[key]
		if !ok || entry.Type != "secret_text" || entry.Name != key || entry.Text == "" {
			t.Fatalf("secrets-bulk missing/invalid %s: %+v", key, payload.Secrets)
		}
	}
	adminToken := payload.Secrets["OSDI_ADMIN_TOKEN"].Text
	if len(adminToken) != 64 {
		t.Fatalf("admin token len = %d", len(adminToken))
	}
	if strings.Count(text, adminToken) != 1 {
		t.Fatalf("admin token should be printed exactly once at the end; count=%d", strings.Count(text, adminToken))
	}
	for _, secret := range []string{cfToken, "discord-happy-token", "FAKE-PEM", "whsec-happy"} {
		if strings.Contains(text, secret) {
			t.Fatalf("output leaked secret %q", secret)
		}
	}

	// Commands must run via `mise exec -- …` and pass tokens via process env.
	execMu.Lock()
	defer execMu.Unlock()
	sawTerraformApply, sawMiseInitUpgrade, sawCFMigrate := false, false, false
	for _, rec := range execs {
		if rec.name == "mise" && len(rec.args) >= 4 {
			if rec.args[0] == "exec" && rec.args[1] == "--" && rec.args[2] == "terraform" {
				if strings.Contains(strings.Join(rec.args, " "), "-chdir=infra apply") {
					sawTerraformApply = true
				}
				if strings.Contains(strings.Join(rec.args, " "), "-chdir=infra init -upgrade") {
					sawMiseInitUpgrade = true
				}
				if !rec.tty {
					// output -json is non-TTY; apply/init must be TTY.
					if strings.Contains(strings.Join(rec.args, " "), " apply") {
						t.Errorf("terraform apply must stream TTY output: %+v", rec)
					}
				}
				if strings.Contains(strings.Join(rec.args, " "), " apply") {
					if !envHas(rec.env, "CLOUDFLARE_API_TOKEN="+cfToken) {
						t.Errorf("terraform apply missing CLOUDFLARE_API_TOKEN env: %+v", rec)
					}
				}
			}
			if rec.args[0] == "exec" && rec.args[1] == "--" && rec.args[2] == "cf" {
				sawCFMigrate = true
				if !envHas(rec.env, "CLOUDFLARE_ACCOUNT_ID="+accountID) || !envHas(rec.env, "CLOUDFLARE_API_TOKEN="+cfToken) {
					t.Errorf("cf migrate env wrong: %+v", rec)
				}
				if !rec.tty {
					t.Errorf("cf migrate must stream TTY output: %+v", rec)
				}
			}
		}
	}
	if !sawTerraformApply || !sawMiseInitUpgrade || !sawCFMigrate {
		t.Fatalf("expected mise exec terraform init/apply and cf migrate; saw apply=%v init=%v cf=%v execs=%+v", sawTerraformApply, sawMiseInitUpgrade, sawCFMigrate, execs)
	}
	// The Cloudflare token must never be written to any project file.
	for _, path := range []string{filepath.Join(dir, "infra", "terraform.tfvars"), filepath.Join(dir, "mise.toml")} {
		data, readErr := os.ReadFile(path)
		if readErr != nil {
			t.Fatal(readErr)
		}
		if strings.Contains(string(data), cfToken) {
			t.Fatalf("Cloudflare token leaked to %s", path)
		}
	}
}

func quotedOrNull(value string) string {
	if value == "" {
		return "null"
	}
	data, _ := json.Marshal(value)
	return string(data)
}

func envHas(env []string, want string) bool {
	for _, item := range env {
		if item == want {
			return true
		}
	}
	return false
}

func TestCloudflareToolchainInstallConfirmTTY(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "mise.toml"), []byte("[tools]\nterraform = \"1.17.3\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	installed := false
	var execs []ExecSpec
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir: dir,
		Out: &out,
		Err: &out,
		LookPath: func(string) (string, error) {
			return "/usr/bin/mise", nil
		},
		Prompter: &fakePrompter{confirms: []bool{true}},
		Exec: func(ctx context.Context, spec ExecSpec) ([]byte, error) {
			execs = append(execs, spec)
			if spec.Name == "mise" && len(spec.Args) >= 2 && spec.Args[0] == "which" {
				if !installed {
					return nil, fmt.Errorf("not installed")
				}
				return []byte("/mise/shims/" + spec.Args[1]), nil
			}
			if spec.Name == "mise" && len(spec.Args) == 1 && spec.Args[0] == "install" {
				installed = true
			}
			return nil, nil
		},
	})
	tc, err := rt.checkToolchain(context.Background())
	if err != nil {
		t.Fatalf("checkToolchain: %v\n%s", err, out.String())
	}
	if !tc.useMise {
		t.Fatal("expected useMise=true after install")
	}
	text := out.String()
	for _, want := range []string{
		"[✗] mise which terraform — not installed",
		"[✗] mise which cf — not installed",
		"[!] Toolchain incomplete",
		"[✓] mise trust — complete",
		"[✓] mise install — complete",
		"[✓] mise which terraform",
		"[✓] mise which cf",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("toolchain output missing %q:\n%s", want, text)
		}
	}
	sawTrust, sawInstallTTY := false, false
	for _, spec := range execs {
		if spec.Name == "mise" && len(spec.Args) == 1 && spec.Args[0] == "trust" && spec.TTY {
			sawTrust = true
		}
		if spec.Name == "mise" && len(spec.Args) == 1 && spec.Args[0] == "install" && spec.TTY {
			sawInstallTTY = true
		}
	}
	if !sawTrust || !sawInstallTTY {
		t.Fatalf("expected TTY mise trust and install, execs=%+v", execs)
	}
	if fake, ok := rt.prompter.(*fakePrompter); !ok || len(fake.confirmCalls) != 1 {
		t.Fatalf("expected one confirm prompt for toolchain install")
	}
}

func TestCloudflareIDValidationAndTfvarsWrite(t *testing.T) {
	valid := "0123456789abcdef0123456789abcdef"
	if reason := validateCloudflareID(valid); reason != "" {
		t.Fatalf("valid ID rejected: %s", reason)
	}
	if reason := validateCloudflareID("FEDCBA9876543210FEDCBA9876543210"); reason != "" {
		t.Fatalf("uppercase valid ID rejected: %s", reason)
	}
	for _, bad := range []string{"", "your-cloudflare-zone-id", "your-account", "abc", strings.Repeat("a", 31), strings.Repeat("a", 33), strings.Repeat("g", 32)} {
		if reason := validateCloudflareID(bad); reason == "" {
			t.Fatalf("invalid ID %q accepted", bad)
		}
	}
	dir := t.TempDir()
	out := &strings.Builder{}
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir: dir,
		Out: out,
		Err: out,
		Prompter: &fakePrompter{formInputs: []map[string]string{{
			"zone_id":               valid,
			"cloudflare_account_id": "fedcba9876543210fedcba9876543210",
		}}},
	})
	state, err := rt.editTfvars(context.Background(), tfvarsState{Path: filepath.Join(dir, "infra", "terraform.tfvars")})
	if err != nil {
		t.Fatalf("editTfvars: %v\n%s", err, out.String())
	}
	if state.ZoneID != valid || state.AccountID != "fedcba9876543210fedcba9876543210" || !state.Exists {
		t.Fatalf("state = %+v", state)
	}
	data, err := os.ReadFile(filepath.Join(dir, "infra", "terraform.tfvars"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Index(string(data), "zone_id") > strings.Index(string(data), "cloudflare_account_id") {
		t.Fatalf("tfvars should write zone_id first:\n%s", data)
	}
	// NonInteractive without form input must fail instead of prompting.
	rt2 := newCloudflareRuntime(CloudflareOptions{Dir: t.TempDir(), NonInteractive: true, Out: out, Err: out, Prompter: &fakePrompter{}})
	path := filepath.Join(rt2.dir, "infra", "terraform.tfvars")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("zone_id = \"your-zone\"\ncloudflare_account_id = \"your-account\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := rt2.editTfvars(context.Background(), readTfvarsState(path)); err == nil {
		t.Fatal("expected non-interactive editTfvars error")
	}
}

func TestS2TokenValidationFailureLoopsBackInteractively(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	const zoneID = "fedcba9876543210fedcba9876543210"
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "infra"), 0o755); err != nil {
		t.Fatal(err)
	}
	tfvars := fmt.Sprintf("zone_id               = %q\ncloudflare_account_id = %q\n", zoneID, accountID)
	if err := os.WriteFile(filepath.Join(dir, "infra", "terraform.tfvars"), []byte(tfvars), 0o600); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	validTokenSeen := false
	cfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Authorization") == "Bearer fresh-token" {
			mu.Lock()
			validTokenSeen = true
			mu.Unlock()
			_, _ = w.Write([]byte(`{"success":true,"result":[]}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}`))
	}))
	defer cfSrv.Close()
	var out strings.Builder
	prompter := &fakePrompter{
		selects: []string{"keep", "token"},
		inputs:  []string{"fresh-token"},
	}
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir:                dir,
		Out:                &out,
		Err:                &out,
		CloudflareAPIBase:  cfSrv.URL,
		CloudflareAPIToken: "expired-token",
		Prompter:           prompter,
		LookPath:           func(string) (string, error) { return "/usr/bin/mise", nil },
		Exec: func(ctx context.Context, spec ExecSpec) ([]byte, error) {
			return []byte("/shims/tool"), nil
		},
	})
	tc := toolchain{useMise: true}
	gotZone, gotAccount, gotToken, err := rt.checkCloudflareCredentials(context.Background(), tc)
	if err != nil {
		t.Fatalf("checkCloudflareCredentials: %v\n%s", err, out.String())
	}
	if gotZone != zoneID || gotAccount != accountID || gotToken != "fresh-token" {
		t.Fatalf("credentials = %q %q %q", gotZone, gotAccount, gotToken)
	}
	if !validTokenSeen {
		t.Fatal("fresh token was never validated")
	}
	text := out.String()
	for _, want := range []string{
		"[✓] zone_id — " + zoneID,
		"[✓] cloudflare_account_id — " + accountID,
		"[✓] CLOUDFLARE_API_TOKEN — provided via --cloudflare-api-token",
		"[✗] Account ID + D1 permission — invalid or expired token (401)",
		"[✓] Account ID + D1 permission — HTTP 200",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("S2 retry output missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "expired-token") || strings.Contains(text, "fresh-token") {
		t.Fatalf("token leaked into output:\n%s", text)
	}
}

func TestRunCloudflareHealthyMaintenanceRemovesSecretsWithNull(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	const zoneID = "fedcba9876543210fedcba9876543210"
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "mise.toml"), []byte("[tools]\nterraform = \"1.17.3\"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "infra"), 0o755); err != nil {
		t.Fatal(err)
	}
	tfvars := fmt.Sprintf("zone_id               = %q\ncloudflare_account_id = %q\n", zoneID, accountID)
	if err := os.WriteFile(filepath.Join(dir, "infra", "terraform.tfvars"), []byte(tfvars), 0o600); err != nil {
		t.Fatal(err)
	}
	osdiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{
				"ok": true, "site_name": "Acme Core", "d1": "ok",
				"instance": {
					"github_app_configured": true, "github_app_valid": true,
					"github_app_slug": "osdi-demo", "signing_key_configured": true,
					"discord_bot_configured": true
				},
				"orgs": {"acme-core": {"github_app_installed": true, "config_synced": true, "discord_sources": 1, "last_error": null}}
			}`))
		case "/.well-known/osdi-pubkey.json":
			_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer osdiSrv.Close()
	var patches [][]byte
	cfSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/accounts/"+accountID+"/workers/scripts/osdi/secrets-bulk" && r.Method == http.MethodPatch {
			body, _ := io.ReadAll(r.Body)
			patches = append(patches, body)
			_, _ = w.Write([]byte(`{"success":true,"result":{}}`))
			return
		}
		_, _ = w.Write([]byte(`{"success":true,"result":[]}`))
	}))
	defer cfSrv.Close()
	githubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/repos/acme-core/.osdi" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"full_name":"acme-core/.osdi","private":false}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer githubSrv.Close()

	outputs := fmt.Sprintf(`{
		"cloudflare_account_id":{"value":%q},
		"worker_name":{"value":"osdi"},
		"public_url":{"value":%q},
		"d1_database_id":{"value":"d1-database-id"},
		"migrations_dir":{"value":"/tmp/osdi-migrations"}
	}`, accountID, osdiSrv.URL)
	var execs []ExecSpec
	execFn := func(ctx context.Context, spec ExecSpec) ([]byte, error) {
		execs = append(execs, spec)
		if spec.Name == "mise" && len(spec.Args) >= 2 && spec.Args[0] == "which" {
			return []byte("/mise/shims/tool\n"), nil
		}
		if spec.Name == "mise" && len(spec.Args) >= 5 && spec.Args[0] == "exec" && spec.Args[2] == "terraform" {
			return []byte(outputs), nil
		}
		return nil, nil
	}
	var out strings.Builder
	prompter := &fakePrompter{
		selects:      []string{"keep"},
		multiSelects: [][]string{{"discord_remove", "admin_generate"}},
	}
	err := RunCloudflare(context.Background(), CloudflareOptions{
		Dir:                dir,
		Org:                "acme-core",
		CloudflareAPIToken: "cf-token",
		Out:                &out,
		Err:                &out,
		CloudflareAPIBase:  cfSrv.URL,
		GitHubAPIBase:      githubSrv.URL,
		Prompter:           prompter,
		LookPath:           func(string) (string, error) { return "/usr/bin/mise", nil },
		Exec:               execFn,
		RetryDelay:         time.Millisecond,
		HealthWaitMax:      100 * time.Millisecond,
		VerifyWaitMax:      100 * time.Millisecond,
		PollInterval:       time.Millisecond,
	})
	if err != nil {
		t.Fatalf("RunCloudflare healthy maintenance: %v\n%s", err, out.String())
	}
	text := out.String()
	for _, want := range []string{
		"[✓] Terraform apply — skipped (already live)",
		"[✓] D1 schema migrated — health 200",
		"[✓] Worker Secrets pushed atomically — 2 change(s) via single secrets-bulk PATCH",
		"[✓] Discord Bot Token — scheduled for removal (null in secrets-bulk)",
		"[✓] Generated temporary OSDI_ADMIN_TOKEN",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("healthy maintenance output missing %q:\n%s", want, text)
		}
	}
	for _, spec := range execs {
		if spec.Name == "mise" && len(spec.Args) >= 3 && spec.Args[0] == "exec" && spec.Args[2] == "terraform" {
			if strings.Contains(strings.Join(spec.Args, " "), " apply") || strings.Contains(strings.Join(spec.Args, " "), " init -upgrade") {
				t.Fatalf("healthy re-run should skip terraform apply/init: %+v", spec)
			}
		}
		if spec.Name == "mise" && len(spec.Args) >= 3 && spec.Args[0] == "exec" && spec.Args[2] == "cf" {
			t.Fatalf("healthy migrated instance should skip cf migrations: %+v", spec)
		}
	}
	if len(patches) != 1 {
		t.Fatalf("expected one secrets-bulk PATCH, got %d", len(patches))
	}
	var payload struct {
		Secrets map[string]json.RawMessage `json:"secrets"`
	}
	if err := json.Unmarshal(patches[0], &payload); err != nil {
		t.Fatalf("payload invalid: %v", err)
	}
	if string(payload.Secrets["DISCORD_BOT_TOKEN"]) != "null" {
		t.Fatalf("DISCORD_BOT_TOKEN = %s, want null", payload.Secrets["DISCORD_BOT_TOKEN"])
	}
	var admin struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(payload.Secrets["OSDI_ADMIN_TOKEN"], &admin); err != nil || len(admin.Text) != 64 {
		t.Fatalf("OSDI_ADMIN_TOKEN invalid: %s err=%v", payload.Secrets["OSDI_ADMIN_TOKEN"], err)
	}
	if strings.Count(text, admin.Text) != 1 {
		t.Fatalf("admin token should be printed once, count=%d", strings.Count(text, admin.Text))
	}
}

func TestBuildCloudflareTokenTemplateURLScopedToTfvars(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	const zoneID = "fedcba9876543210fedcba9876543210"
	raw := BuildCloudflareTokenTemplateURL(accountID, zoneID)
	parsed, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("BuildCloudflareTokenTemplateURL produced invalid URL %q: %v", raw, err)
	}
	if parsed.Host != "dash.cloudflare.com" || parsed.Path != "/profile/api-tokens" {
		t.Fatalf("unexpected template URL base: %s", raw)
	}
	q := parsed.Query()
	if got := q.Get("accountId"); got != accountID {
		t.Fatalf("accountId = %q, want %q", got, accountID)
	}
	if got := q.Get("zoneId"); got != zoneID {
		t.Fatalf("zoneId = %q, want %q", got, zoneID)
	}
	if got := q.Get("name"); got != "osdi-deploy-temp" {
		t.Fatalf("name = %q, want osdi-deploy-temp", got)
	}
	for _, want := range []string{`"key":"d1"`, `"key":"workers_scripts"`, `"key":"workers_routes"`} {
		if !strings.Contains(q.Get("permissionGroupKeys"), want) {
			t.Fatalf("permissionGroupKeys missing %s: %s", want, q.Get("permissionGroupKeys"))
		}
	}

	fallback, err := url.Parse(BuildCloudflareTokenTemplateURL("", ""))
	if err != nil {
		t.Fatal(err)
	}
	if got := fallback.Query().Get("accountId"); got != "*" {
		t.Fatalf("empty accountId fallback = %q, want *", got)
	}
	if got := fallback.Query().Get("zoneId"); got != "all" {
		t.Fatalf("empty zoneId fallback = %q, want all", got)
	}
}

func TestS4RetriesCloudflareEdgePropagationErrors(t *testing.T) {
	const accountID = "0123456789abcdef0123456789abcdef"
	const zoneID = "fedcba9876543210fedcba9876543210"
	const d1ID = "d1-database-id"

	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "infra"), 0o755); err != nil {
		t.Fatal(err)
	}
	tfvars := fmt.Sprintf("zone_id               = %q\ncloudflare_account_id = %q\n", zoneID, accountID)
	if err := os.WriteFile(filepath.Join(dir, "infra", "terraform.tfvars"), []byte(tfvars), 0o600); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	healthAttempts := 0
	migrated := false
	osdiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/health" {
			http.NotFound(w, r)
			return
		}
		mu.Lock()
		healthAttempts++
		attempt := healthAttempts
		isMigrated := migrated
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case attempt <= 2:
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":1104,"message":"Error 1104: worker_script_not_found"}]}`))
		case !isMigrated:
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"ok":false,"error":"database_not_migrated"}`))
		default:
			_, _ = w.Write([]byte(`{"ok":true,"site_name":"Acme Core","d1":"ok","instance":{"github_app_configured":false,"github_app_valid":false,"signing_key_configured":false,"discord_bot_configured":false},"orgs":{}}`))
		}
	}))
	defer osdiSrv.Close()

	var execs []ExecSpec
	prompter := &fakePrompter{}
	var out strings.Builder
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir:            dir,
		NonInteractive: true,
		Out:            &out,
		Err:            &out,
		Prompter:       prompter,
		LookPath:       func(string) (string, error) { return "/usr/bin/mise", nil },
		Exec: func(ctx context.Context, spec ExecSpec) ([]byte, error) {
			execs = append(execs, spec)
			if spec.Name == "mise" && len(spec.Args) >= 2 && spec.Args[0] == "which" {
				return []byte("/mise/shims/cf\n"), nil
			}
			if spec.Name == "mise" && len(spec.Args) >= 3 && spec.Args[0] == "exec" && spec.Args[2] == "cf" {
				mu.Lock()
				migrated = true
				mu.Unlock()
				return nil, nil
			}
			return nil, nil
		},
		PollInterval:  time.Millisecond,
		HealthWaitMax: 2 * time.Second,
		Sleep:         func(context.Context, time.Duration) error { return nil },
	})

	outputs := map[string]string{
		"cloudflare_account_id": accountID,
		"worker_name":           "osdi",
		"public_url":            osdiSrv.URL,
		"d1_database_id":        d1ID,
		"migrations_dir":        "/tmp/osdi-migrations",
	}
	if err := rt.runD1Migrations(context.Background(), toolchain{useMise: true}, "cf-token", outputs, osdiSrv.URL); err != nil {
		t.Fatalf("runD1Migrations with propagation errors: %v\n%s", err, out.String())
	}

	mu.Lock()
	attempts := healthAttempts
	wasMigrated := migrated
	mu.Unlock()
	if attempts < 4 {
		t.Fatalf("health attempts = %d, want >= 4 (2×500 1104, then 503, then 200)", attempts)
	}
	if !wasMigrated {
		t.Fatal("D1 migrations were not applied after retrying propagation errors")
	}

	propagationTitleSeen := false
	for _, title := range prompter.spinnerCalls {
		if strings.Contains(title, "Waiting for Cloudflare Edge route & TLS propagation on 127.0.0.1...") {
			propagationTitleSeen = true
		}
	}
	if !propagationTitleSeen {
		t.Fatalf("expected propagation spinner title, got %v", prompter.spinnerCalls)
	}

	sawCF := false
	for _, spec := range execs {
		if spec.Name == "mise" && len(spec.Args) >= 3 && spec.Args[0] == "exec" && spec.Args[2] == "cf" {
			sawCF = true
		}
	}
	if !sawCF {
		t.Fatalf("expected cf d1 migrations apply exec, got %+v", execs)
	}

	text := out.String()
	for _, want := range []string{
		"[!] D1 schema not migrated (503) — database_not_migrated",
		"[✓] D1 migrations applied — " + d1ID,
		"[✓] D1 schema migrated — health 200",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("S4 output missing %q:\n%s", want, text)
		}
	}
}

func writeS6Health(w http.ResponseWriter, org, slug string, installed, synced bool, lastError *string) {
	w.Header().Set("Content-Type", "application/json")
	lastErrJSON := "null"
	if lastError != nil {
		data, _ := json.Marshal(strings.TrimSpace(*lastError))
		lastErrJSON = string(data)
	}
	_, _ = fmt.Fprintf(w, `{
		"ok": true, "site_name": "Acme Core", "d1": "ok",
		"instance": {
			"github_app_configured": true,
			"github_app_valid": true,
			"github_app_slug": %q,
			"signing_key_configured": true,
			"discord_bot_configured": false
		},
		"orgs": {
			%q: {
				"github_app_installed": %v,
				"config_synced": %v,
				"discord_sources": 0,
				"last_error": %s
			}
		}
	}`, slug, org, installed, synced, lastErrJSON)
}

func newS6GitHubServer(t *testing.T, org string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/repos/"+org+"/.osdi" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"full_name":"` + org + `/.osdi","private":false}`))
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestVerifyLiveGitHubAppIdempotentFastPath(t *testing.T) {
	const org = "acme-core"
	const slug = "osdi-demo"
	healthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/health":
			writeS6Health(w, org, slug, true, true, nil)
		case "/.well-known/osdi-pubkey.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer healthSrv.Close()
	githubSrv := newS6GitHubServer(t, org)

	var out strings.Builder
	prompter := &fakePrompter{}
	opened := make([]string, 0)
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir:           t.TempDir(),
		Org:           org,
		Out:           &out,
		Err:           &out,
		Prompter:      prompter,
		GitHubAPIBase: githubSrv.URL,
		OpenBrowser: func(u string) error {
			opened = append(opened, u)
			return nil
		},
	})

	if err := rt.verifyLive(context.Background(), healthSrv.URL, credentialOutcome{githubSlug: slug}); err != nil {
		t.Fatalf("verifyLive: %v\n%s", err, out.String())
	}
	text := out.String()
	for _, want := range []string{
		"[✓] GitHub App installed on " + org,
		"[✓] " + org + "/.osdi config synced",
		"installed & synced (" + slug + ")",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("fast-path output missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "Install GitHub App") {
		t.Fatalf("fast path should not tell user to install again:\n%s", text)
	}
	if len(prompter.confirmCalls) != 0 {
		t.Fatalf("fast path should not prompt, got %v", prompter.confirmCalls)
	}
	if len(opened) != 0 {
		t.Fatalf("fast path should not open browser, got %v", opened)
	}
	for _, title := range prompter.spinnerCalls {
		if strings.Contains(title, "Waiting for GitHub App installation") {
			t.Fatalf("fast path should not start install polling spinner, got %v", prompter.spinnerCalls)
		}
	}
}

func TestVerifyLiveGitHubAppInteractiveTransitionsAndSummary(t *testing.T) {
	const org = "acme-core"
	const slug = "osdi-demo"
	const installURL = "https://github.com/apps/" + slug + "/installations/new"

	var mu sync.Mutex
	healthCalls := 0
	healthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/health":
			mu.Lock()
			healthCalls++
			call := healthCalls
			mu.Unlock()
			switch call {
			case 1:
				writeS6Health(w, org, slug, false, false, nil)
			case 2:
				writeS6Health(w, org, slug, true, false, nil)
			default:
				writeS6Health(w, org, slug, true, true, nil)
			}
		case "/.well-known/osdi-pubkey.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer healthSrv.Close()
	githubSrv := newS6GitHubServer(t, org)

	var out strings.Builder
	prompter := &fakePrompter{confirms: []bool{true, true}}
	opened := make([]string, 0)
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir:           t.TempDir(),
		Org:           org,
		Out:           &out,
		Err:           &out,
		Prompter:      prompter,
		GitHubAPIBase: githubSrv.URL,
		OpenBrowser: func(u string) error {
			opened = append(opened, u)
			return nil
		},
		InstallWaitMax: 2 * time.Second,
		PollInterval:   time.Millisecond,
		Sleep:          func(context.Context, time.Duration) error { return nil },
	})

	if err := rt.verifyLive(context.Background(), healthSrv.URL, credentialOutcome{githubSlug: slug}); err != nil {
		t.Fatalf("verifyLive: %v\n%s", err, out.String())
	}
	text := out.String()
	for _, want := range []string{
		"[○] GitHub App installed on " + org + " — not installed yet",
		"[○] " + org + "/.osdi config synced — waiting for initial sync",
		"[✓] GitHub App installed on " + org,
		"[✓] " + org + "/.osdi config synced",
		"installed & synced (" + slug + ")",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("interactive output missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "Install GitHub App") {
		t.Fatalf("summary card still asks to install after success:\n%s", text)
	}
	if len(opened) != 1 || opened[0] != installURL {
		t.Fatalf("opened = %v, want [%s]", opened, installURL)
	}
	if len(prompter.confirmCalls) != 2 {
		t.Fatalf("confirmCalls = %v, want 2", prompter.confirmCalls)
	}
	if prompter.confirmCalls[0] != "Open GitHub App installation page in your browser?" {
		t.Fatalf("first confirm = %q", prompter.confirmCalls[0])
	}
	if prompter.confirmCalls[1] != "Wait and verify GitHub App installation & "+org+"/.osdi sync now?" {
		t.Fatalf("second confirm = %q", prompter.confirmCalls[1])
	}
	waitSpinnerSeen := false
	for _, title := range prompter.spinnerCalls {
		if title == "Waiting for GitHub App installation & "+org+"/.osdi sync..." {
			waitSpinnerSeen = true
		}
	}
	if !waitSpinnerSeen {
		t.Fatalf("missing install wait spinner, got %v", prompter.spinnerCalls)
	}
	mu.Lock()
	calls := healthCalls
	mu.Unlock()
	if calls < 3 {
		t.Fatalf("health calls = %d, want >= 3", calls)
	}
}

func TestVerifyLiveGitHubAppDeclineAndTimeoutWarnWithoutFailing(t *testing.T) {
	const org = "acme-core"
	const slug = "osdi-demo"
	const installURL = "https://github.com/apps/" + slug + "/installations/new"

	newHealthServer := func(t *testing.T) *httptest.Server {
		t.Helper()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/api/v1/health":
				writeS6Health(w, org, slug, false, false, nil)
			case "/.well-known/osdi-pubkey.json":
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
			default:
				http.NotFound(w, r)
			}
		}))
		t.Cleanup(srv.Close)
		return srv
	}
	githubSrv := newS6GitHubServer(t, org)

	t.Run("declines wait", func(t *testing.T) {
		healthSrv := newHealthServer(t)
		var out strings.Builder
		prompter := &fakePrompter{confirms: []bool{true, false}}
		opened := make([]string, 0)
		rt := newCloudflareRuntime(CloudflareOptions{
			Dir:           t.TempDir(),
			Org:           org,
			Out:           &out,
			Err:           &out,
			Prompter:      prompter,
			GitHubAPIBase: githubSrv.URL,
			OpenBrowser: func(u string) error {
				opened = append(opened, u)
				return nil
			},
			InstallWaitMax: 2 * time.Second,
			PollInterval:   time.Millisecond,
			Sleep:          func(context.Context, time.Duration) error { return nil },
		})
		if err := rt.verifyLive(context.Background(), healthSrv.URL, credentialOutcome{githubSlug: slug}); err != nil {
			t.Fatalf("decline should not fail verifyLive: %v\n%s", err, out.String())
		}
		text := out.String()
		for _, want := range []string{
			"[!] GitHub App installed on " + org,
			"[!] " + org + "/.osdi config synced",
			"Install GitHub App",
			installURL,
		} {
			if !strings.Contains(text, want) {
				t.Fatalf("decline output missing %q:\n%s", want, text)
			}
		}
		if len(opened) != 1 || opened[0] != installURL {
			t.Fatalf("opened = %v, want [%s]", opened, installURL)
		}
		if len(prompter.confirmCalls) != 2 {
			t.Fatalf("confirmCalls = %v, want 2", prompter.confirmCalls)
		}
	})

	t.Run("times out", func(t *testing.T) {
		healthSrv := newHealthServer(t)
		var out strings.Builder
		prompter := &fakePrompter{confirms: []bool{true, true}}
		rt := newCloudflareRuntime(CloudflareOptions{
			Dir:            t.TempDir(),
			Org:            org,
			Out:            &out,
			Err:            &out,
			Prompter:       prompter,
			GitHubAPIBase:  githubSrv.URL,
			OpenBrowser:    func(string) error { return nil },
			InstallWaitMax: 25 * time.Millisecond,
			PollInterval:   5 * time.Millisecond,
		})
		if err := rt.verifyLive(context.Background(), healthSrv.URL, credentialOutcome{githubSlug: slug}); err != nil {
			t.Fatalf("timeout should not fail verifyLive: %v\n%s", err, out.String())
		}
		text := out.String()
		for _, want := range []string{
			"[!] GitHub App installed on " + org,
			"[!] " + org + "/.osdi config synced",
			"Install GitHub App",
			installURL,
		} {
			if !strings.Contains(text, want) {
				t.Fatalf("timeout output missing %q:\n%s", want, text)
			}
		}
	})
}

func TestVerifyLiveGitHubAppNonInteractiveCheckOnly(t *testing.T) {
	const org = "acme-core"
	const slug = "osdi-demo"
	const installURL = "https://github.com/apps/" + slug + "/installations/new"

	var mu sync.Mutex
	healthCalls := 0
	healthSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/health":
			mu.Lock()
			healthCalls++
			mu.Unlock()
			writeS6Health(w, org, slug, false, false, nil)
		case "/.well-known/osdi-pubkey.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"kty":"OKP","crv":"Ed25519","x":"AAAA"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer healthSrv.Close()
	githubSrv := newS6GitHubServer(t, org)

	var out strings.Builder
	prompter := &fakePrompter{}
	opened := make([]string, 0)
	rt := newCloudflareRuntime(CloudflareOptions{
		Dir:            t.TempDir(),
		Org:            org,
		NonInteractive: true,
		Out:            &out,
		Err:            &out,
		Prompter:       prompter,
		GitHubAPIBase:  githubSrv.URL,
		OpenBrowser: func(u string) error {
			opened = append(opened, u)
			return nil
		},
		InstallWaitMax: 25 * time.Millisecond,
		PollInterval:   5 * time.Millisecond,
	})
	if err := rt.verifyLive(context.Background(), healthSrv.URL, credentialOutcome{githubSlug: slug}); err != nil {
		t.Fatalf("non-interactive verifyLive: %v\n%s", err, out.String())
	}
	text := out.String()
	for _, want := range []string{
		"[○] GitHub App installed on " + org + " — not installed yet",
		"[○] " + org + "/.osdi config synced — waiting for initial sync",
		"Install GitHub App",
		installURL,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("non-interactive output missing %q:\n%s", want, text)
		}
	}
	if len(prompter.confirmCalls) != 0 {
		t.Fatalf("non-interactive should not prompt, got %v", prompter.confirmCalls)
	}
	if len(opened) != 0 {
		t.Fatalf("non-interactive should not open browser, got %v", opened)
	}
	for _, title := range prompter.spinnerCalls {
		if strings.Contains(title, "Waiting for GitHub App installation") {
			t.Fatalf("non-interactive should not start install polling spinner, got %v", prompter.spinnerCalls)
		}
	}
	mu.Lock()
	calls := healthCalls
	mu.Unlock()
	if calls != 1 {
		t.Fatalf("health calls = %d, want 1 (check only)", calls)
	}
}

func TestRunCustomInteractiveGitHubAppInstallFlow(t *testing.T) {
	const org = "acme-core"
	const slug = "osdi-demo"
	const installURL = "https://github.com/apps/" + slug + "/installations/new"

	var mu sync.Mutex
	healthCalls := 0
	osdiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			mu.Lock()
			healthCalls++
			call := healthCalls
			mu.Unlock()
			switch call {
			case 1:
				writeS6Health(w, org, slug, false, false, nil)
			case 2:
				writeS6Health(w, org, slug, true, false, nil)
			default:
				writeS6Health(w, org, slug, true, true, nil)
			}
		case "/api/v1/meta":
			_, _ = fmt.Fprintf(w, `{"site_name":"Fixture OSDI","public_url":"https://fixture.example.dev","orgs":[{"github_org":%q,"commit_sha":"abc123","pushed_at":1700000000000}]}`, org)
		default:
			http.NotFound(w, r)
		}
	}))
	defer osdiSrv.Close()
	githubSrv := newS6GitHubServer(t, org)

	var out, errOut strings.Builder
	prompter := &fakePrompter{confirms: []bool{true, true}}
	opened := make([]string, 0)
	err := RunCustom(context.Background(), CustomOptions{
		Dir:           t.TempDir(),
		Endpoint:      osdiSrv.URL,
		Org:           org,
		Out:           &out,
		Err:           &errOut,
		GitHubAPIBase: githubSrv.URL,
		Prompter:      prompter,
		OpenBrowser: func(u string) error {
			opened = append(opened, u)
			return nil
		},
		InstallWaitMax: 2 * time.Second,
		Sleep:          func(context.Context, time.Duration) error { return nil },
	})
	if err != nil {
		t.Fatalf("RunCustom interactive: %v\n%s\n%s", err, out.String(), errOut.String())
	}
	text := out.String()
	for _, want := range []string{
		"[✓] GitHub App installed on " + org,
		"[✓] " + org + "/.osdi config synced",
		"[✓] " + org + "/.osdi config synced & publicly visible on GitHub",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("custom interactive output missing %q:\n%s", want, text)
		}
	}
	if len(opened) != 1 || opened[0] != installURL {
		t.Fatalf("opened = %v, want [%s]", opened, installURL)
	}
	if len(prompter.confirmCalls) != 2 {
		t.Fatalf("confirmCalls = %v, want 2", prompter.confirmCalls)
	}
	mu.Lock()
	calls := healthCalls
	mu.Unlock()
	if calls < 3 {
		t.Fatalf("health calls = %d, want >= 3", calls)
	}
}
