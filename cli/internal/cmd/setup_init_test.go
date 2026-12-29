package cmd

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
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
	if !strings.Contains(out, "osdi setup") || !strings.Contains(out, "2. ") {
		t.Fatalf("next steps should be a crisp 2-step handoff to osdi setup: %q", out)
	}
	if strings.Contains(out, "3. ") {
		t.Fatalf("next steps should not contain old long list: %q", out)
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

func TestInitDefaultsV020LocalBackend(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "demo-org", ".osdi")
	out, _, err := execRoot(t, "init",
		"--org", "demo-org",
		"--deploy", "cloudflare",
		"--dir", dir,
		"--non-interactive",
	)
	if err != nil {
		t.Fatalf("init: %v", err)
	}
	if !strings.Contains(out, "Scaffolded") {
		t.Fatalf("init output = %q", out)
	}
	osdiYAML, err := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(osdiYAML), "osdi_endpoint: https://contrib.demo-org.dev") {
		t.Fatalf("default domain should be contrib.<org>.dev:\n%s", osdiYAML)
	}
	mainTF, err := os.ReadFile(filepath.Join(dir, "infra/main.tf"))
	if err != nil {
		t.Fatal(err)
	}
	mainText := string(mainTF)
	if !strings.Contains(mainText, "osdi-cloudflare-v0.3.1.zip") ||
		strings.Contains(mainText, "admin_token") ||
		!strings.Contains(mainText, `output "worker_name"`) {
		t.Fatalf("main.tf unexpected:\n%s", mainText)
	}
	zoneIdx := strings.Index(mainText, `variable "zone_id"`)
	acctIdx := strings.Index(mainText, `variable "cloudflare_account_id"`)
	if zoneIdx < 0 || acctIdx < 0 || zoneIdx > acctIdx {
		t.Fatalf("zone_id variable should come before cloudflare_account_id:\n%s", mainText)
	}
	versions, err := os.ReadFile(filepath.Join(dir, "infra/versions.tf"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(versions), "hashicorp/random") || strings.Contains(string(versions), `backend "s3"`) || strings.Contains(string(versions), "cloud {") {
		t.Fatalf("versions.tf should use clean local default:\n%s", versions)
	}
	mise, err := os.ReadFile(filepath.Join(dir, "mise.toml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(mise), "[tasks.setup]") || !strings.Contains(string(mise), "terraform -chdir=infra init -upgrade && terraform -chdir=infra apply") {
		t.Fatalf("mise.toml unexpected:\n%s", mise)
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

func TestInitDefaultsToOSDICloud(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "demo-org", ".osdi")
	out, _, err := execRoot(t, "init", "demo-org", "--dir", dir, "--non-interactive")
	if err != nil {
		t.Fatalf("init: %v", err)
	}
	if !strings.Contains(out, "Scaffolded") || !strings.Contains(out, "(9 files)") {
		t.Fatalf("default init should scaffold 9 YAML-only files: %q", out)
	}
	if !strings.Contains(out, "Next steps:") ||
		!strings.Contains(out, "OSDI Cloud") ||
		!strings.Contains(out, "https://app.osdi.cloud") ||
		!strings.Contains(out, "zero repository secrets required") {
		t.Fatalf("default next steps should point to OSDI Cloud with zero secrets: %q", out)
	}
	if strings.Contains(out, "osdi setup") {
		t.Fatalf("OSDI Cloud next steps must not tell the user to run osdi setup: %q", out)
	}
	if _, err := os.Stat(filepath.Join(dir, "infra")); !os.IsNotExist(err) {
		t.Fatalf("infra should not exist by default: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "osdi_endpoint: https://demo-org.osdi.cloud") {
		t.Fatalf("default endpoint should be OSDI Cloud:\n%s", data)
	}
	planYML, err := os.ReadFile(filepath.Join(dir, ".github/workflows/osdi-plan.yml"))
	if err != nil {
		t.Fatal(err)
	}
	planText := string(planYML)
	if !strings.Contains(planText, `run_plan: "true"`) || !strings.Contains(planText, `plan_mode: "config-diff"`) {
		t.Fatalf("default workflow should plan in zero-secret config-diff mode:\n%s", planText)
	}
	for _, line := range strings.Split(planText, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.Contains(trimmed, "secrets.") {
			t.Fatalf("default workflow must be zero-secret, found: %q", line)
		}
		if strings.Contains(trimmed, "head.repo.full_name") {
			t.Fatalf("default plan job must run on all PRs without a head-repo filter: %q", line)
		}
		if trimmed == "live-plan:" {
			t.Fatalf("optional live plan job must be commented out by default:\n%s", planText)
		}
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

func TestSetupCommandRequiresExplicitModeNonInteractive(t *testing.T) {
	// Even inside a directory containing osdi.yaml, mode is never guessed.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte("organization:\n  github_org: demo-org\n  osdi_endpoint: https://osdi.example.dev\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, err := execRoot(t, "setup", "--dir", dir, "--non-interactive")
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "mode") {
		t.Fatalf("expected explicit --mode error, got %v", err)
	}
	_, _, err = execRoot(t, "setup", "--mode", "nonsense", "--non-interactive")
	if err == nil || !strings.Contains(err.Error(), "mode") {
		t.Fatalf("expected invalid --mode error, got %v", err)
	}
}

func TestSetupCommandCloudComingSoon(t *testing.T) {
	out, _, err := execRoot(t, "setup", "--mode", "cloud", "--non-interactive")
	if err != nil {
		t.Fatalf("setup cloud: %v", err)
	}
	if !strings.Contains(out, "Coming soon") || !strings.Contains(out, "OSDI Cloud") {
		t.Fatalf("cloud output unexpected: %q", out)
	}
}

func TestSetupCommandCustomNonInteractiveJSONExport(t *testing.T) {
	dir := t.TempDir()
	var sawHealth, sawMeta bool
	osdiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			sawHealth = true
			_, _ = io.WriteString(w, `{
				"ok": true, "site_name": "Command Org", "d1": "ok",
				"instance": {
					"github_app_configured": true, "github_app_valid": true,
					"github_app_slug": "osdi-demo", "signing_key_configured": true,
					"discord_bot_configured": false
				},
				"orgs": {
					"demo-org": {
						"github_app_installed": true, "config_synced": true,
						"discord_sources": 1, "last_error": null
					}
				}
			}`)
		case "/api/v1/meta":
			sawMeta = true
			_, _ = io.WriteString(w, `{"site_name":"Command Org","public_url":"https://cmd.example.dev","orgs":[{"github_org":"demo-org","commit_sha":"abc123","pushed_at":1700000000000}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer osdiSrv.Close()

	githubSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/repos/demo-org/.osdi" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"full_name":"demo-org/.osdi","private":false}`)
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
		if r.Header.Get("Authorization") != "Bot cmd-discord-secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = io.WriteString(w, `{"id":"1","username":"cmd-bot"}`)
	}))
	defer discordSrv.Close()

	t.Setenv("GITHUB_API_URL", githubSrv.URL)
	t.Setenv("DISCORD_API_BASE", discordSrv.URL)
	out, errOut, err := execRoot(t, "setup",
		"--mode", "custom",
		"--dir", dir,
		"--endpoint", osdiSrv.URL,
		"--org", "demo-org",
		"--skip-github",
		"--discord-token", "cmd-discord-secret",
		"--with-admin-token",
		"--format", "json",
		"--non-interactive",
	)
	if err != nil {
		t.Fatalf("setup custom: %v\nstdout:\n%s\nstderr:\n%s", err, out, errOut)
	}
	if !sawHealth || !sawMeta {
		t.Fatalf("expected health and meta probes: health=%v meta=%v", sawHealth, sawMeta)
	}
	var exported map[string]string
	if err := json.Unmarshal([]byte(out), &exported); err != nil {
		t.Fatalf("stdout is not clean JSON: %v\nstdout:\n%s\nstderr:\n%s", err, out, errOut)
	}
	if exported["discord_bot_token"] != "cmd-discord-secret" {
		t.Fatalf("exported discord token mismatch: %v", exported)
	}
	adminToken := exported["osdi_admin_token"]
	if len(adminToken) != 64 {
		t.Fatalf("exported admin token len=%d", len(adminToken))
	}
	for _, want := range []string{
		"[✓] Target server reachable & D1 migrated",
		"[✓] Org demo-org allowed in server orgs allowlist",
		"[✓] GitHub App installed on demo-org",
		"[✓] demo-org/.osdi config synced & publicly visible on GitHub",
		"[✓] Discord Bot verified",
	} {
		if !strings.Contains(errOut, want) {
			t.Fatalf("stderr check output missing %q:\n%s", want, errOut)
		}
	}
	if strings.Contains(out, "[✓]") || strings.Contains(out, "OSDI SETUP") {
		t.Fatalf("check output leaked into JSON stdout:\n%s", out)
	}
	for _, secret := range []string{"cmd-discord-secret", adminToken} {
		if strings.Contains(errOut, secret) {
			t.Fatalf("stderr leaked secret %q:\n%s", secret, errOut)
		}
	}
}
