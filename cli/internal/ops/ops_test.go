package ops

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

func TestScaffoldFilesAndCompile(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "acme-core", ".osdi")
	created, err := Scaffold("Acme-Core", dir, false)
	if err != nil {
		t.Fatalf("Scaffold: %v", err)
	}
	if len(created) != 9 {
		t.Fatalf("created %d files: %v", len(created), created)
	}
	for _, rel := range []string{
		".gitignore", "mise.toml", "osdi.yaml", "sources.yaml", "members.yaml", "groups.yaml", "labels.yaml",
		"repos/core.yaml", ".github/workflows/osdi-plan.yml",
	} {
		data, err := os.ReadFile(filepath.Join(dir, rel))
		if err != nil {
			t.Fatalf("missing scaffold file %s: %v", rel, err)
		}
		if strings.TrimSpace(string(data)) == "" {
			t.Fatalf("empty scaffold file %s", rel)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, ".github/workflows/osdi-push.yml")); !os.IsNotExist(err) {
		t.Fatalf("osdi-push workflow should not be scaffolded, stat err=%v", err)
	}
	planYML, _ := os.ReadFile(filepath.Join(dir, ".github/workflows/osdi-plan.yml"))
	planText := string(planYML)
	if !strings.Contains(planText, "xaclabs/osdi/actions/osdi-plan@v1") {
		t.Fatalf("plan workflow should use the v1 xaclabs osdi-plan action:\n%s", planYML)
	}
	if !strings.Contains(planText, `run_plan: "true"`) {
		t.Fatalf("default plan job should run with run_plan=true:\n%s", planYML)
	}
	if !strings.Contains(planText, `plan_mode: "config-diff"`) {
		t.Fatalf("default plan job should use zero-secret config-diff mode:\n%s", planYML)
	}
	if !strings.Contains(planText, "version: latest") {
		t.Fatalf("default plan job should use version latest:\n%s", planYML)
	}
	if !strings.Contains(planText, "pull-requests: write") {
		t.Fatalf("default plan job should request pull-requests write for sticky comments:\n%s", planYML)
	}
	if !strings.Contains(planText, "#         plan_mode: \"live\"") || !strings.Contains(planText, "#         plan_token: ${{ secrets.OSDI_PLAN_TOKEN }}") {
		t.Fatalf("optional live plan job should document plan_mode live and the OSDI_PLAN_TOKEN secret in comments:\n%s", planYML)
	}
	if strings.Contains(planText, "plan_token: ${{ github.token }}") || strings.Contains(planText, "plan_token: ${{ secrets.GITHUB_TOKEN }}") || strings.Contains(planText, "GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}") {
		t.Fatalf("plan workflow must not pass repo-scoped GITHUB_TOKEN as org plan token:\n%s", planYML)
	}
	if !strings.Contains(planText, `go-version: "1.26"`) {
		t.Fatalf("source fallback should target Go 1.26:\n%s", planYML)
	}
	for _, line := range strings.Split(planText, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.Contains(trimmed, "secrets.") {
			t.Fatalf("default workflow must pass with zero GitHub Secrets, found: %q", line)
		}
		if strings.Contains(trimmed, "head.repo.full_name") {
			t.Fatalf("default plan job must run on all PRs without a head-repo filter: %q", line)
		}
		if trimmed == "live-plan:" {
			t.Fatalf("optional live plan job must be commented out by default:\n%s", planYML)
		}
	}
	gitignore, _ := os.ReadFile(filepath.Join(dir, ".gitignore"))
	if strings.Contains(string(gitignore), "manifest.ir.json") {
		t.Fatalf(".gitignore should not mention manifest.ir.json:\n%s", gitignore)
	}
	// Scaffolded YAML must compile cleanly.
	ir, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CommitSHA: "abc", CompiledAt: osdiconfig.CompileOptions{}.CompiledAt})
	if err == nil && ir == nil {
		t.Fatal("expected IR")
	}
	if err != nil {
		t.Fatalf("scaffold YAML failed to compile: %v", err)
	}
	if ir.GitHubOrg != "acme-core" || len(ir.Repos) != 1 || len(ir.Groups) != 1 || len(ir.Members) != 1 {
		t.Fatalf("unexpected scaffold IR: %+v", ir)
	}
	// Refuses to overwrite without force.
	if _, err := Scaffold("acme-core", dir, false); err == nil {
		t.Fatal("expected overwrite refusal")
	}
	if _, err := Scaffold("acme-core", dir, true); err != nil {
		t.Fatalf("force overwrite failed: %v", err)
	}
	if _, err := Scaffold("bad org!", dir, true); err == nil {
		t.Fatal("expected invalid org error")
	}
}

func TestResolveAdminTokenPrecedence(t *testing.T) {
	env := func(vals map[string]string) func(string) string {
		return func(k string) string { return vals[k] }
	}
	tok, src, err := ResolveAdminToken(context.Background(), AdminTokenOptions{FlagToken: "flag-tok", Getenv: env(nil)})
	if err != nil || tok != "flag-tok" || src != "flag" {
		t.Fatalf("flag token: tok=%q src=%q err=%v", tok, src, err)
	}
	tok, src, err = ResolveAdminToken(context.Background(), AdminTokenOptions{Getenv: env(map[string]string{"OSDI_ADMIN_TOKEN": "env-tok"})})
	if err != nil || tok != "env-tok" || src != "env:OSDI_ADMIN_TOKEN" {
		t.Fatalf("env token: tok=%q src=%q err=%v", tok, src, err)
	}
	// Env preference mode.
	tok, src, err = ResolveAdminToken(context.Background(), AdminTokenOptions{
		PreferEnvToken: true,
		Getenv:         env(map[string]string{"OSDI_ADMIN_TOKEN": "env-tok"}),
	})
	if err != nil || tok != "env-tok" || src != "env:OSDI_ADMIN_TOKEN" {
		t.Fatalf("prefer env: tok=%q src=%q err=%v", tok, src, err)
	}
	if _, _, err := ResolveAdminToken(context.Background(), AdminTokenOptions{Getenv: env(nil)}); err == nil {
		t.Fatal("expected missing token error")
	}
}

func TestLLMGuide(t *testing.T) {
	guide := LLMGuide()
	for _, want := range []string{
		"OSDI CLI", "gh:<org>/<repo>#<number>", "discord:<thread_id>",
		"--max-chars", "--format md|json|jsonl", "osdi search", "osdi context",
		"osdi triage", "osdi org", "osdi llm-guide", "OSDI_ENDPOINT",
		"osdi validate", "osdi plan", "osdi apply", "auto-synced",
	} {
		if !strings.Contains(guide, want) {
			t.Fatalf("llm guide missing %q", want)
		}
	}
	for _, unwanted := range []string{"osdi compile", "manifest.ir.json", "osdi config push"} {
		if strings.Contains(guide, unwanted) {
			t.Fatalf("llm guide should not mention %q:\n%s", unwanted, guide)
		}
	}
}
