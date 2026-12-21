package cmd

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestInitNonInteractiveCloudflareFlags(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "demo-org", ".osdi")
	out, _, err := execRoot(t, "init",
		"--org", "demo-org",
		"--display-name", "Demo Org",
		"--deploy", "cloudflare",
		"--domain", "open.demo.dev",
		"--backend", "s3",
		"--dir", dir,
		"--non-interactive",
	)
	if err != nil {
		t.Fatalf("init: %v", err)
	}
	if !strings.Contains(out, "Scaffolded") || !strings.Contains(out, "Next steps:") {
		t.Fatalf("init output unexpected: %q", out)
	}
	for _, rel := range []string{
		".gitignore", "mise.toml", "osdi.yaml", "sources.yaml", "members.yaml", "groups.yaml",
		"labels.yaml", "repos/core.yaml", ".github/workflows/osdi-plan.yml",
		"infra/versions.tf", "infra/main.tf",
		"infra/terraform.tfvars.example",
	} {
		if _, err := os.Stat(filepath.Join(dir, rel)); err != nil {
			t.Fatalf("missing generated file %s: %v", rel, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, ".github/workflows/osdi-push.yml")); !os.IsNotExist(err) {
		t.Fatalf("init should not generate osdi-push.yml: %v", err)
	}
	if _, _, err := execRoot(t, "validate", dir); err != nil {
		t.Fatalf("validate scaffold: %v", err)
	}
}

func TestInitEndpointWithoutDeployDefaultsNone(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".osdi")
	out, _, err := execRoot(t, "init",
		"--org", "demo-org",
		"--endpoint", "https://custom.example.dev",
		"--dir", dir,
		"--non-interactive",
	)
	if err != nil {
		t.Fatalf("init: %v", err)
	}
	if !strings.Contains(out, "Scaffolded") {
		t.Fatalf("init output = %q", out)
	}
	if _, err := os.Stat(filepath.Join(dir, "infra")); !os.IsNotExist(err) {
		t.Fatalf("infra should not exist when endpoint given without deploy: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "osdi_endpoint: https://custom.example.dev") {
		t.Fatalf("osdi.yaml missing custom endpoint:\n%s", data)
	}
	if _, _, err := execRoot(t, "validate", dir); err != nil {
		t.Fatalf("validate scaffold: %v", err)
	}
}

func TestInitRejectsInvalidDeploy(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".osdi")
	_, _, err := execRoot(t, "init", "--org", "demo-org", "--deploy", "heroku", "--dir", dir, "--non-interactive")
	if err == nil || !strings.Contains(err.Error(), "deploy") {
		t.Fatalf("expected invalid deploy error, got %v", err)
	}
}

func TestSetupCommandNonInteractiveMissingToken(t *testing.T) {
	t.Setenv("OSDI_ADMIN_TOKEN", "")
	_, _, err := execRoot(t, "setup", "--endpoint", "https://osdi.example.dev", "--skip-github", "--non-interactive")
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "token") {
		t.Fatalf("expected missing token error, got %v", err)
	}
}

func TestSetupCommandFlagsAndLocalEndpointFlag(t *testing.T) {
	var mu sync.Mutex
	var gotPayload string
	var methods []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/bootstrap" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer cmd-admin-token" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		methods = append(methods, r.Method)
		mu.Unlock()
		if r.Method == http.MethodGet {
			_, _ = io.WriteString(w, `{"site_name":"Command Org","public_url":"https://cmd.example.dev","webhook_url":"https://cmd.example.dev/webhooks/github","orgs":["demo-org"],"github_app_configured":false,"discord_configured":false,"signing_key_ready":true}`)
			return
		}
		data, _ := io.ReadAll(r.Body)
		mu.Lock()
		gotPayload = string(data)
		mu.Unlock()
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	defer srv.Close()

	out, _, err := execRoot(t, "setup",
		"--endpoint", srv.URL,
		"--token", "cmd-admin-token",
		"--skip-github",
		"--discord-token", "cmd-discord-token",
		"--non-interactive",
	)
	if err != nil {
		t.Fatalf("setup: %v\n%s", err, out)
	}
	if !strings.Contains(out, "https://cmd.example.dev/.well-known/osdi-pubkey.json") ||
		!strings.Contains(out, "https://cmd.example.dev/status") {
		t.Fatalf("setup summary unexpected:\n%s", out)
	}
	if strings.Contains(out, "cmd-admin-token") || strings.Contains(out, "cmd-discord-token") {
		t.Fatalf("setup summary leaked secrets:\n%s", out)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(methods) != 2 || methods[0] != http.MethodGet || methods[1] != http.MethodPost {
		t.Fatalf("bootstrap methods = %v", methods)
	}
	if !strings.Contains(gotPayload, `"discord_bot_token":"cmd-discord-token"`) {
		t.Fatalf("POST payload = %q", gotPayload)
	}
	if strings.Contains(gotPayload, "github_app_id") {
		t.Fatalf("skip-github payload should not include github fields: %q", gotPayload)
	}
}
