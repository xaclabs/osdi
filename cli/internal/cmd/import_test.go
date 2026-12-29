package cmd

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type cliImportCall struct {
	Path string
	Auth string
}

func newImportCLITestServer(t *testing.T) (*httptest.Server, func() []cliImportCall) {
	t.Helper()
	var mu sync.Mutex
	var calls []cliImportCall
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, cliImportCall{Path: r.URL.Path + "?" + r.URL.RawQuery, Auth: r.Header.Get("Authorization")})
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		writeJSON := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		repoDetail := func(name string, archived bool) map[string]any {
			return map[string]any{
				"name": name, "full_name": "acme/" + name, "private": false, "archived": archived,
				"description": name + " repo", "homepage": "https://acme.dev/" + name,
				"topics":     []string{"Go"},
				"has_issues": true, "has_discussions": false, "has_wiki": false, "has_projects": false,
				"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
			}
		}
		switch r.URL.Path {
		case "/orgs/acme":
			writeJSON(map[string]any{"login": "acme", "name": "Acme Inc", "description": "Acme org", "blog": "https://acme.dev"})
		case "/orgs/acme/teams":
			writeJSON([]map[string]any{
				{"slug": "engineering", "name": "Engineering", "description": "Engineering team", "privacy": "closed"},
			})
		case "/orgs/acme/teams/engineering/members":
			if r.URL.Query().Get("role") == "maintainer" {
				writeJSON([]map[string]any{{"login": "alice"}})
			} else {
				writeJSON([]map[string]any{{"login": "bob"}})
			}
		case "/orgs/acme/members":
			if r.URL.Query().Get("role") == "admin" {
				writeJSON([]map[string]any{{"login": "alice"}})
			} else {
				writeJSON([]map[string]any{{"login": "bob"}})
			}
		case "/orgs/acme/repos":
			writeJSON([]map[string]any{
				{"name": "engine", "full_name": "acme/engine", "private": false, "archived": false},
				{"name": "old", "full_name": "acme/old", "private": false, "archived": true},
				{"name": "secret", "full_name": "acme/secret", "private": true, "archived": false},
			})
		case "/repos/acme/engine":
			writeJSON(repoDetail("engine", false))
		case "/repos/acme/old":
			writeJSON(repoDetail("old", true))
		case "/repos/acme/secret":
			writeJSON(repoDetail("secret", false))
		case "/repos/acme/engine/labels", "/repos/acme/old/labels", "/repos/acme/secret/labels":
			writeJSON([]map[string]any{{"name": "bug", "color": "d73a4a", "description": "Broken"}})
		case "/repos/acme/engine/teams":
			writeJSON([]map[string]any{{"slug": "engineering", "permission": "maintain"}})
		case "/repos/acme/old/teams", "/repos/acme/secret/teams":
			writeJSON([]map[string]any{})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, func() []cliImportCall {
		mu.Lock()
		defer mu.Unlock()
		out := make([]cliImportCall, len(calls))
		copy(out, calls)
		return out
	}
}

func TestImportCLI(t *testing.T) {
	srv, calls := newImportCLITestServer(t)
	t.Setenv("GITHUB_API_URL", srv.URL)
	t.Setenv("GH_TOKEN", "")
	t.Setenv("GITHUB_TOKEN", "")

	dir := filepath.Join(t.TempDir(), ".osdi")
	out, _, err := execRoot(t, "import", "acme", "--dir", dir, "--token", "test-token")
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	for _, want := range []string{
		"Imported acme into " + dir,
		"Repos:", "Teams:", "Members:", "Labels:", "Warnings:",
		"osdi validate", "osdi plan", "osdi apply",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("import output missing %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "\x1b") {
		t.Fatalf("import output contains ANSI: %q", out)
	}
	for _, call := range calls() {
		if call.Auth != "Bearer test-token" {
			t.Fatalf("request %s missing bearer token: %q", call.Path, call.Auth)
		}
		if strings.HasPrefix(call.Path, "/repos/acme/secret") || strings.HasPrefix(call.Path, "/repos/acme/old") {
			t.Fatalf("unexpected request %s", call.Path)
		}
	}
	for _, rel := range []string{
		"osdi.yaml", "members.yaml", "groups.yaml", "labels.yaml", "repos/repos.yaml", "sources.yaml",
		".github/workflows/osdi-plan.yml",
	} {
		if _, err := os.Stat(filepath.Join(dir, rel)); err != nil {
			t.Fatalf("missing generated file %s: %v", rel, err)
		}
	}
	osdiYAML, err := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(osdiYAML), "osdi_endpoint: https://acme.osdi.cloud") {
		t.Fatalf("unexpected default endpoint:\n%s", osdiYAML)
	}
	reposYAML, err := os.ReadFile(filepath.Join(dir, "repos/repos.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(reposYAML), "secret") || strings.Contains(string(reposYAML), "  old:") {
		t.Fatalf("private/archived repos must be excluded by default:\n%s", reposYAML)
	}
	if _, _, err := execRoot(t, "validate", "--dir", dir); err != nil {
		t.Fatalf("validate generated dir: %v", err)
	}

	// Existing files require --force.
	if _, _, err := execRoot(t, "import", "acme", "--dir", dir, "--token", "test-token"); err == nil || !strings.Contains(err.Error(), "refusing to overwrite") {
		t.Fatalf("expected overwrite refusal, got %v", err)
	}

	// --include-archived, --endpoint override and --force.
	out, _, err = execRoot(t, "import", "acme", "--dir", dir, "--token", "test-token", "--include-archived", "--endpoint", "https://osdi.example.com/", "--force")
	if err != nil {
		t.Fatalf("forced import: %v", err)
	}
	if !strings.Contains(out, "Repos:    2") {
		t.Fatalf("expected archived repo included:\n%s", out)
	}
	osdiYAML, _ = os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if !strings.Contains(string(osdiYAML), "osdi_endpoint: https://osdi.example.com\n") {
		t.Fatalf("endpoint override not written:\n%s", osdiYAML)
	}
	reposYAML, _ = os.ReadFile(filepath.Join(dir, "repos/repos.yaml"))
	if !strings.Contains(string(reposYAML), "  old:") || !strings.Contains(string(reposYAML), "archived: true") {
		t.Fatalf("archived repo missing after --include-archived:\n%s", reposYAML)
	}
	if strings.Contains(string(reposYAML), "secret") {
		t.Fatalf("private repo leaked with --include-archived:\n%s", reposYAML)
	}
}

func TestImportCLIInvalidOrg(t *testing.T) {
	t.Setenv("GITHUB_API_URL", "http://127.0.0.1:1")
	_, _, err := execRoot(t, "import", "bad org!")
	if err == nil || !strings.Contains(err.Error(), "invalid organization name") {
		t.Fatalf("expected invalid org error, got %v", err)
	}
}
