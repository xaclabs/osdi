package ops

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
)

type recordedRequest struct {
	Path string
	Auth string
}

type mockImportGitHub struct {
	mu       sync.Mutex
	requests []recordedRequest
	teams403 bool
}

func (m *mockImportGitHub) record(r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.requests = append(m.requests, recordedRequest{
		Path: r.URL.Path + "?" + r.URL.RawQuery,
		Auth: r.Header.Get("Authorization"),
	})
}

func (m *mockImportGitHub) calls() []recordedRequest {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]recordedRequest, len(m.requests))
	copy(out, m.requests)
	return out
}

func (m *mockImportGitHub) hasCall(prefix string) bool {
	for _, call := range m.calls() {
		if strings.HasPrefix(call.Path, prefix) {
			return true
		}
	}
	return false
}

func newMockImportGitHub(t *testing.T) (*httptest.Server, *mockImportGitHub) {
	t.Helper()
	state := &mockImportGitHub{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state.record(r)
		w.Header().Set("Content-Type", "application/json")
		writeJSON := func(v any) {
			_ = json.NewEncoder(w).Encode(v)
		}
		if state.teams403 && strings.HasPrefix(r.URL.Path, "/orgs/acme/teams") {
			w.WriteHeader(http.StatusForbidden)
			writeJSON(map[string]any{"message": "Resource not accessible by integration"})
			return
		}
		switch r.URL.Path {
		case "/orgs/acme":
			writeJSON(map[string]any{
				"login":       "acme",
				"name":        "Acme Inc",
				"description": "Open source infrastructure",
				"blog":        "https://acme.dev",
			})
		case "/orgs/acme/teams":
			writeJSON([]map[string]any{
				{"slug": "engineering", "name": "Engineering", "description": "Engineering team", "privacy": "closed"},
				{"slug": "sig-runtime", "name": "Runtime SIG", "description": "Runtime and scheduler", "privacy": "secret", "parent": map[string]any{"slug": "engineering"}},
			})
		case "/orgs/acme/teams/engineering/members":
			if r.URL.Query().Get("role") == "maintainer" {
				writeJSON([]map[string]any{{"login": "alice"}, {"login": "team-only"}})
			} else {
				writeJSON([]map[string]any{{"login": "bob"}})
			}
		case "/orgs/acme/teams/sig-runtime/members":
			if r.URL.Query().Get("role") == "maintainer" {
				writeJSON([]map[string]any{{"login": "bob"}})
			} else {
				writeJSON([]map[string]any{{"login": "carol"}})
			}
		case "/orgs/acme/members":
			if r.URL.Query().Get("role") == "admin" {
				writeJSON([]map[string]any{{"login": "alice"}})
			} else {
				writeJSON([]map[string]any{{"login": "bob"}, {"login": "carol"}})
			}
		case "/orgs/acme/repos":
			if r.URL.Query().Get("type") != "public" {
				http.Error(w, "expected type=public", http.StatusBadRequest)
				return
			}
			writeJSON([]map[string]any{
				{"name": "engine", "full_name": "acme/engine", "private": false, "archived": false},
				{"name": "cli", "full_name": "acme/cli", "private": false, "archived": false},
				{"name": "docs", "full_name": "acme/docs", "private": false, "archived": false},
				{"name": "archived-old", "full_name": "acme/archived-old", "private": false, "archived": true},
				{"name": ".osdi", "full_name": "acme/.osdi", "private": false, "archived": false},
				{"name": "secret", "full_name": "acme/secret", "private": true, "archived": false},
			})
		case "/repos/acme/engine":
			writeJSON(mockRepoDetail("engine", false, map[string]bool{"has_wiki": false, "allow_merge_commit": false}))
		case "/repos/acme/cli":
			writeJSON(mockRepoDetail("cli", false, map[string]bool{"has_wiki": true, "allow_merge_commit": true}))
		case "/repos/acme/docs":
			writeJSON(mockRepoDetail("docs", false, map[string]bool{"has_wiki": false, "allow_merge_commit": false}))
		case "/repos/acme/archived-old":
			writeJSON(mockRepoDetail("archived-old", true, map[string]bool{}))
		case "/repos/acme/.osdi":
			writeJSON(mockRepoDetail(".osdi", false, map[string]bool{}))
		case "/repos/acme/secret":
			writeJSON(mockRepoDetail("secret", false, map[string]bool{}))
		case "/repos/acme/engine/labels":
			writeJSON([]map[string]any{
				{"name": "bug", "color": "D73A4A", "description": "Something isn't working"},
				{"name": "enhancement", "color": "a2eeef", "description": "New feature or request"},
				{"name": "sig/runtime", "color": "1d76db", "description": "Runtime triage"},
				{"name": "broken", "color": "zzzzzz", "description": "Invalid color"},
			})
		case "/repos/acme/cli/labels":
			writeJSON([]map[string]any{
				{"name": "bug", "color": "d73a4a", "description": "Something isn't working"},
				{"name": "enhancement", "color": "a2eeef", "description": "New feature or request"},
				{"name": "cli-only", "color": "0e8a16", "description": "CLI specific"},
			})
		case "/repos/acme/docs/labels":
			writeJSON([]map[string]any{})
		case "/repos/acme/archived-old/labels", "/repos/acme/.osdi/labels", "/repos/acme/secret/labels":
			writeJSON([]map[string]any{{"name": "bug", "color": "d73a4a", "description": "Something isn't working"}})
		case "/repos/acme/engine/teams":
			writeJSON([]map[string]any{
				{"slug": "sig-runtime", "permission": "maintain"},
				{"slug": "undeclared-team", "permission": "push"},
			})
		case "/repos/acme/cli/teams":
			writeJSON([]map[string]any{{"slug": "engineering", "permission": "write"}})
		case "/repos/acme/docs/teams":
			writeJSON([]map[string]any{})
		case "/repos/acme/archived-old/teams", "/repos/acme/.osdi/teams", "/repos/acme/secret/teams":
			writeJSON([]map[string]any{})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, state
}

func mockRepoDetail(name string, archived bool, overrides map[string]bool) map[string]any {
	settings := map[string]bool{
		"has_issues":             true,
		"has_discussions":        false,
		"has_wiki":               false,
		"has_projects":           false,
		"allow_squash_merge":     true,
		"allow_merge_commit":     false,
		"allow_rebase_merge":     true,
		"delete_branch_on_merge": true,
	}
	for k, v := range overrides {
		settings[k] = v
	}
	topics := []string{"Go", " runtime ", "go"}
	if name == "cli" {
		topics = []string{"CLI", "go"}
	}
	if name == "archived-old" {
		topics = []string{}
	}
	return map[string]any{
		"name":                   name,
		"full_name":              "acme/" + name,
		"private":                false,
		"description":            name + " repository",
		"homepage":               "https://acme.dev/" + name,
		"topics":                 topics,
		"archived":               archived,
		"has_issues":             settings["has_issues"],
		"has_discussions":        settings["has_discussions"],
		"has_wiki":               settings["has_wiki"],
		"has_projects":           settings["has_projects"],
		"allow_squash_merge":     settings["allow_squash_merge"],
		"allow_merge_commit":     settings["allow_merge_commit"],
		"allow_rebase_merge":     settings["allow_rebase_merge"],
		"delete_branch_on_merge": settings["delete_branch_on_merge"],
	}
}

func readTestFile(t *testing.T, dir, rel string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, rel))
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	return string(data)
}

func sectionOf(content, start, end string) string {
	idx := strings.Index(content, start)
	if idx < 0 {
		return ""
	}
	rest := content[idx:]
	if end != "" {
		if next := strings.Index(rest[len(start):], end); next >= 0 {
			return rest[:len(start)+next]
		}
	}
	return rest
}

func TestImportOrgFullFlow(t *testing.T) {
	srv, mock := newMockImportGitHub(t)
	client := github.NewClient("test-token", srv.URL)
	dir := filepath.Join(t.TempDir(), ".osdi")

	result, err := ImportOrg(context.Background(), client, ImportOptions{Org: "Acme", Dir: dir})
	if err != nil {
		t.Fatalf("ImportOrg: %v", err)
	}
	if result.Repos != 3 || result.Teams != 2 || result.Members != 4 || result.Labels != 4 {
		t.Fatalf("unexpected result counts: %+v", result)
	}
	if len(result.Warnings) != 1 || !strings.Contains(result.Warnings[0], "invalid color") {
		t.Fatalf("expected one invalid-label warning, got %v", result.Warnings)
	}
	for _, call := range mock.calls() {
		if call.Auth != "Bearer test-token" {
			t.Fatalf("request %s missing bearer token: %q", call.Path, call.Auth)
		}
	}
	for _, forbidden := range []string{"/repos/acme/secret", "/repos/acme/.osdi", "/repos/acme/archived-old"} {
		if mock.hasCall(forbidden) {
			t.Fatalf("unexpected request to %s", forbidden)
		}
	}
	if !mock.hasCall("/orgs/acme/repos?") || !strings.Contains(strings.Join(paths(mock.calls()), "\n"), "type=public") {
		t.Fatalf("repository listing must request type=public: %v", paths(mock.calls()))
	}

	// Every generated config YAML starts with the schema directive.
	for _, rel := range []string{
		"osdi.yaml", "members.yaml", "groups.yaml", "labels.yaml", "repos/repos.yaml", "sources.yaml",
	} {
		content := readTestFile(t, dir, rel)
		if !strings.HasPrefix(content, schemaDirective+"\n") {
			t.Fatalf("%s missing schema directive:\n%s", rel, content)
		}
	}

	osdiYAML := readTestFile(t, dir, "osdi.yaml")
	for _, want := range []string{
		"github_org: acme",
		"display_name: Acme Inc",
		"description: Open source infrastructure",
		"website: https://acme.dev",
		"osdi_endpoint: https://acme.osdi.cloud",
		"manage_org_members: false",
		"prune_unmanaged_labels: false",
		"- standard",
	} {
		if !strings.Contains(osdiYAML, want) {
			t.Fatalf("osdi.yaml missing %q:\n%s", want, osdiYAML)
		}
	}

	membersYAML := readTestFile(t, dir, "members.yaml")
	for _, want := range []string{
		"alice:", "github: alice", "org_role: owner",
		"bob:", "github: bob", "org_role: member",
		"carol:", "github: carol",
		"team-only:", "github: team-only",
	} {
		if !strings.Contains(membersYAML, want) {
			t.Fatalf("members.yaml missing %q:\n%s", want, membersYAML)
		}
	}
	if strings.Index(membersYAML, "  alice:") > strings.Index(membersYAML, "  bob:") {
		t.Fatalf("members.yaml not sorted by key:\n%s", membersYAML)
	}

	groupsYAML := readTestFile(t, dir, "groups.yaml")
	for _, want := range []string{
		"engineering:",
		"slug: engineering",
		"sig-runtime:",
		"slug: sig-runtime",
		"privacy: secret",
		"parent_team: engineering",
		"- team-only",
	} {
		if !strings.Contains(groupsYAML, want) {
			t.Fatalf("groups.yaml missing %q:\n%s", want, groupsYAML)
		}
	}

	labelsYAML := readTestFile(t, dir, "labels.yaml")
	if !strings.Contains(labelsYAML, "standard:") ||
		!strings.Contains(labelsYAML, "bug:") ||
		!strings.Contains(labelsYAML, `color: "d73a4a"`) ||
		!strings.Contains(labelsYAML, "enhancement:") {
		t.Fatalf("labels.yaml missing common labels:\n%s", labelsYAML)
	}
	if strings.Contains(labelsYAML, "sig/runtime") || strings.Contains(labelsYAML, "broken") {
		t.Fatalf("labels.yaml should not contain repo-specific or invalid labels:\n%s", labelsYAML)
	}

	reposYAML := readTestFile(t, dir, "repos/repos.yaml")
	for _, want := range []string{
		"  cli:",
		"  docs:",
		"  engine:",
		"description: engine repository",
		"topics:\n      - go\n      - runtime",
		"sig/runtime:",
		"cli-only:",
		"sig-runtime: maintain",
		"engineering: push",
		"has_wiki: true",
		"allow_merge_commit: true",
	} {
		if !strings.Contains(reposYAML, want) {
			t.Fatalf("repos/repos.yaml missing %q:\n%s", want, reposYAML)
		}
	}
	for _, forbidden := range []string{"archived-old", "secret:", "  .osdi:", "undeclared-team"} {
		if strings.Contains(reposYAML, forbidden) {
			t.Fatalf("repos/repos.yaml must not contain %q:\n%s", forbidden, reposYAML)
		}
	}
	engineSection := sectionOf(reposYAML, "  engine:", "")
	if strings.Contains(engineSection, "has_issues:") || strings.Contains(engineSection, "has_wiki:") {
		t.Fatalf("engine should inherit repo_defaults without boolean diffs:\n%s", engineSection)
	}
	cliSection := sectionOf(reposYAML, "  cli:", "\n  docs:")
	if !strings.Contains(cliSection, "has_wiki: true") || !strings.Contains(cliSection, "allow_merge_commit: true") {
		t.Fatalf("cli should emit only differing booleans:\n%s", cliSection)
	}

	if !strings.Contains(readTestFile(t, dir, "sources.yaml"), "# sources:") {
		t.Fatalf("sources.yaml should be a commented starter template")
	}
	workflow := readTestFile(t, dir, ".github/workflows/osdi-plan.yml")
	if !strings.Contains(workflow, "xaclabs/osdi/actions/osdi-plan@v1") ||
		!strings.Contains(workflow, `run_plan: "true"`) ||
		!strings.Contains(workflow, `plan_mode: "config-diff"`) {
		t.Fatalf("workflow does not match osdi init zero-secret plan default:\n%s", workflow)
	}
	for _, line := range strings.Split(workflow, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.Contains(trimmed, "secrets.") {
			t.Fatalf("imported workflow must be zero-secret in active job, found: %q", line)
		}
	}

	// Self-validation must always succeed with zero diagnostics.
	ir, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CompiledAt: osdiconfig.CompileOptions{}.CompiledAt})
	if err != nil {
		t.Fatalf("generated output failed to compile: %v", err)
	}
	if ir.GitHubOrg != "acme" || ir.Organization.DisplayName != "Acme Inc" {
		t.Fatalf("unexpected IR org: %+v", ir.Organization)
	}
	if len(ir.Repos) != 3 || len(ir.Groups) != 2 || len(ir.Members) != 4 {
		t.Fatalf("unexpected IR counts: repos=%d groups=%d members=%d", len(ir.Repos), len(ir.Groups), len(ir.Members))
	}
	repoByName := map[string]osdiconfig.Repo{}
	for _, repo := range ir.Repos {
		repoByName[repo.Name] = repo
	}
	engine := repoByName["engine"]
	if len(engine.Labels) != 3 || len(engine.TeamPermissions) != 1 || engine.TeamPermissions["sig-runtime"] != "maintain" {
		t.Fatalf("unexpected engine IR: %+v", engine)
	}
	cli := repoByName["cli"]
	if !cli.Settings.HasWiki || !cli.Settings.AllowMergeCommit || cli.Settings.HasIssues != true {
		t.Fatalf("unexpected cli settings: %+v", cli.Settings)
	}
	if len(cli.Labels) != 3 || cli.TeamPermissions["engineering"] != "push" {
		t.Fatalf("unexpected cli labels/perms: %+v", cli)
	}
	groupByKey := map[string]osdiconfig.Group{}
	for _, group := range ir.Groups {
		groupByKey[group.Key] = group
	}
	engineering := groupByKey["engineering"]
	if len(engineering.Leads) != 2 || engineering.Leads[0] != "alice" || engineering.Leads[1] != "team-only" {
		t.Fatalf("unexpected engineering leads: %+v", engineering)
	}
	sig := groupByKey["sig-runtime"]
	if sig.GitHubTeam == nil || sig.GitHubTeam.Privacy != "secret" || sig.GitHubTeam.ParentTeam != "engineering" {
		t.Fatalf("unexpected sig-runtime team: %+v", sig.GitHubTeam)
	}
}

func paths(calls []recordedRequest) []string {
	out := make([]string, 0, len(calls))
	for _, call := range calls {
		out = append(out, call.Path)
	}
	return out
}

func TestImportOrgIncludeArchivedForceAndEndpointOverride(t *testing.T) {
	srv, mock := newMockImportGitHub(t)
	client := github.NewClient("test-token", srv.URL)
	dir := filepath.Join(t.TempDir(), ".osdi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte("existing: true\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	_, err := ImportOrg(context.Background(), client, ImportOptions{Org: "acme", Dir: dir})
	if err == nil || !strings.Contains(err.Error(), "refusing to overwrite") {
		t.Fatalf("expected overwrite refusal, got %v", err)
	}
	if len(mock.calls()) != 0 {
		t.Fatalf("overwrite refusal should happen before GitHub calls: %v", paths(mock.calls()))
	}

	result, err := ImportOrg(context.Background(), client, ImportOptions{
		Org:             "acme",
		Dir:             dir,
		Endpoint:        "https://osdi.example.com/",
		IncludeArchived: true,
		Force:           true,
	})
	if err != nil {
		t.Fatalf("force import: %v", err)
	}
	if result.Repos != 4 {
		t.Fatalf("expected archived repo included, repos=%d", result.Repos)
	}
	for _, required := range []string{"/repos/acme/archived-old", "/repos/acme/archived-old/labels", "/repos/acme/archived-old/teams"} {
		if !mock.hasCall(required) {
			t.Fatalf("expected request to %s with --include-archived", required)
		}
	}
	osdiYAML := readTestFile(t, dir, "osdi.yaml")
	if !strings.Contains(osdiYAML, "osdi_endpoint: https://osdi.example.com\n") || strings.Contains(osdiYAML, "existing: true") {
		t.Fatalf("unexpected osdi.yaml after force overwrite:\n%s", osdiYAML)
	}
	reposYAML := readTestFile(t, dir, "repos/repos.yaml")
	if !strings.Contains(reposYAML, "  archived-old:") || !strings.Contains(reposYAML, "archived: true") {
		t.Fatalf("archived repo should be emitted with archived: true:\n%s", reposYAML)
	}
	ir, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{})
	if err != nil {
		t.Fatalf("generated output failed to compile: %v", err)
	}
	foundArchived := false
	for _, repo := range ir.Repos {
		if repo.Name == "archived-old" && repo.Archived {
			foundArchived = true
		}
	}
	if !foundArchived {
		t.Fatalf("compiled IR missing archived-old: %+v", ir.Repos)
	}
}

func TestImportOrgGracefulDegradationForForbiddenScopes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		writeJSON := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		switch r.URL.Path {
		case "/orgs/acme":
			writeJSON(map[string]any{"login": "acme", "name": "Acme", "description": "", "blog": ""})
		case "/orgs/acme/teams":
			w.WriteHeader(http.StatusForbidden)
			writeJSON(map[string]any{"message": "Resource not accessible by integration"})
		case "/orgs/acme/members":
			w.WriteHeader(http.StatusForbidden)
			writeJSON(map[string]any{"message": "Must have admin rights to Repository."})
		case "/orgs/acme/repos":
			writeJSON([]map[string]any{{"name": "engine", "full_name": "acme/engine", "private": false, "archived": false}})
		case "/repos/acme/engine":
			writeJSON(map[string]any{
				"name": "engine", "full_name": "acme/engine", "description": "Engine", "archived": false,
				"has_issues": true, "has_discussions": false, "has_wiki": false, "has_projects": false,
				"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
			})
		case "/repos/acme/engine/labels":
			writeJSON([]map[string]any{})
		case "/repos/acme/engine/teams":
			w.WriteHeader(http.StatusForbidden)
			writeJSON(map[string]any{"message": "Resource not accessible by integration"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dir := filepath.Join(t.TempDir(), ".osdi")
	client := github.NewClient("test-token", srv.URL)
	result, err := ImportOrg(context.Background(), client, ImportOptions{Org: "acme", Dir: dir})
	if err != nil {
		t.Fatalf("ImportOrg should degrade gracefully: %v", err)
	}
	if result.Repos != 1 || result.Teams != 0 || result.Members != 0 || result.Labels != 0 {
		t.Fatalf("unexpected counts: %+v", result)
	}
	if len(result.Warnings) < 4 {
		t.Fatalf("expected warnings for teams, repo perms, owners and members: %v", result.Warnings)
	}
	joined := strings.Join(result.Warnings, "\n")
	for _, want := range []string{"teams unavailable", "team permissions unavailable", "owners unavailable", "members unavailable"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected warning %q in:\n%s", want, joined)
		}
	}
	if got := readTestFile(t, dir, "members.yaml"); !strings.Contains(got, "members: {}") {
		t.Fatalf("expected empty members map:\n%s", got)
	}
	if got := readTestFile(t, dir, "groups.yaml"); !strings.Contains(got, "groups: {}") {
		t.Fatalf("expected empty groups map:\n%s", got)
	}
	if got := readTestFile(t, dir, "labels.yaml"); !strings.Contains(got, "standard: {}") {
		t.Fatalf("expected empty standard label set:\n%s", got)
	}
	if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{}); err != nil {
		t.Fatalf("degraded output must compile: %v", err)
	}
}

func newMajorityAndLabelsServer(t *testing.T) (*httptest.Server, *mockImportGitHub) {
	t.Helper()
	state := &mockImportGitHub{}
	repoDetails := map[string]map[string]any{
		"a": {
			"name": "a", "full_name": "acme/a", "description": "Repo A", "archived": false,
			"has_issues": true, "has_discussions": false, "has_wiki": true, "has_projects": false,
			"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
		},
		"b": {
			"name": "b", "full_name": "acme/b", "description": "Repo B", "archived": false,
			"has_issues": true, "has_discussions": true, "has_wiki": true, "has_projects": false,
			"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
		},
		"c": {
			"name": "c", "full_name": "acme/c", "description": "Repo C", "archived": false,
			"has_issues": true, "has_discussions": false, "has_wiki": false, "has_projects": false,
			"allow_squash_merge": true, "allow_merge_commit": true, "allow_rebase_merge": true, "delete_branch_on_merge": true,
		},
	}
	labels := map[string][]map[string]any{
		"a": {
			{"name": "bug", "color": "d73a4a", "description": "Broken"},
			{"name": "shared", "color": "1d76db", "description": "Shared across two"},
			{"name": "only-a", "color": "0e8a16", "description": "Only A"},
		},
		"b": {
			{"name": "bug", "color": "d73a4a", "description": "Broken"},
			{"name": "shared", "color": "1d76db", "description": "Shared across two"},
		},
		"c": {
			{"name": "bug", "color": "d73a4a", "description": "Broken"},
			{"name": "unique-c", "color": "fbca04", "description": "Only C"},
		},
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state.record(r)
		w.Header().Set("Content-Type", "application/json")
		writeJSON := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		switch r.URL.Path {
		case "/orgs/acme":
			writeJSON(map[string]any{"login": "acme", "name": "Acme", "description": "Acme org", "blog": ""})
		case "/orgs/acme/teams":
			writeJSON([]map[string]any{})
		case "/orgs/acme/members":
			writeJSON([]map[string]any{})
		case "/orgs/acme/repos":
			writeJSON([]map[string]any{
				{"name": "a", "full_name": "acme/a", "private": false, "archived": false},
				{"name": "b", "full_name": "acme/b", "private": false, "archived": false},
				{"name": "c", "full_name": "acme/c", "private": false, "archived": false},
			})
		case "/repos/acme/a", "/repos/acme/b", "/repos/acme/c":
			name := strings.TrimPrefix(r.URL.Path, "/repos/acme/")
			writeJSON(repoDetails[name])
		case "/repos/acme/a/labels", "/repos/acme/b/labels", "/repos/acme/c/labels":
			name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/repos/acme/"), "/labels")
			writeJSON(labels[name])
		case "/repos/acme/a/teams", "/repos/acme/b/teams", "/repos/acme/c/teams":
			writeJSON([]map[string]any{})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, state
}

func TestImportOrgMajorityVoteAndCommonLabels(t *testing.T) {
	srv, _ := newMajorityAndLabelsServer(t)
	dir := filepath.Join(t.TempDir(), ".osdi")
	result, err := ImportOrg(context.Background(), github.NewClient("test-token", srv.URL), ImportOptions{Org: "acme", Dir: dir})
	if err != nil {
		t.Fatalf("ImportOrg: %v", err)
	}
	if result.Repos != 3 || result.Labels != 4 {
		t.Fatalf("unexpected result: %+v", result)
	}

	osdiYAML := readTestFile(t, dir, "osdi.yaml")
	for _, want := range []string{
		"has_wiki: true",            // 2 of 3
		"has_discussions: false",    // 1 of 3
		"allow_merge_commit: false", // 1 of 3
	} {
		if !strings.Contains(osdiYAML, want) {
			t.Fatalf("osdi.yaml missing majority default %q:\n%s", want, osdiYAML)
		}
	}

	reposYAML := readTestFile(t, dir, "repos/repos.yaml")
	aSection := sectionOf(reposYAML, "  a:", "\n  b:")
	bSection := sectionOf(reposYAML, "  b:", "\n  c:")
	cSection := sectionOf(reposYAML, "  c:", "")
	for _, field := range []string{"has_issues", "has_discussions", "has_wiki", "has_projects", "allow_squash_merge", "allow_merge_commit", "allow_rebase_merge", "delete_branch_on_merge"} {
		if strings.Contains(aSection, field+":") {
			t.Fatalf("repo a should emit no boolean diffs (has %s):\n%s", field, aSection)
		}
	}
	if !strings.Contains(bSection, "has_discussions: true") || strings.Contains(bSection, "has_wiki:") || strings.Contains(bSection, "allow_merge_commit:") {
		t.Fatalf("repo b should emit only has_discussions diff:\n%s", bSection)
	}
	if !strings.Contains(cSection, "has_wiki: false") || !strings.Contains(cSection, "allow_merge_commit: true") || strings.Contains(cSection, "has_discussions:") {
		t.Fatalf("repo c should emit only has_wiki and allow_merge_commit diffs:\n%s", cSection)
	}

	labelsYAML := readTestFile(t, dir, "labels.yaml")
	for _, want := range []string{"bug:", "shared:"} {
		if !strings.Contains(labelsYAML, want) {
			t.Fatalf("labels.yaml missing common label %q:\n%s", want, labelsYAML)
		}
	}
	for _, unwanted := range []string{"only-a", "unique-c"} {
		if strings.Contains(labelsYAML, unwanted) {
			t.Fatalf("labels.yaml must not include repo-specific %q:\n%s", unwanted, labelsYAML)
		}
	}
	if !strings.Contains(aSection, "only-a:") || strings.Contains(aSection, "bug:") || strings.Contains(aSection, "shared:") {
		t.Fatalf("repo a should only emit specific label only-a:\n%s", aSection)
	}
	if !strings.Contains(cSection, "unique-c:") || strings.Contains(cSection, "bug:") {
		t.Fatalf("repo c should only emit specific label unique-c:\n%s", cSection)
	}

	ir, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{})
	if err != nil {
		t.Fatalf("generated output failed to compile: %v", err)
	}
	if !ir.Repos[0].Settings.HasWiki || ir.Repos[0].Settings.HasDiscussions || ir.Repos[0].Settings.AllowMergeCommit {
		t.Fatalf("unexpected majority defaults applied to repo a: %+v", ir.Repos[0].Settings)
	}
	if !ir.Repos[2].Settings.AllowMergeCommit || ir.Repos[2].Settings.HasWiki {
		t.Fatalf("unexpected overrides applied to repo c: %+v", ir.Repos[2].Settings)
	}
}

func TestExtractImportLabelsSingleRepoPutsAllLabelsInStandard(t *testing.T) {
	repos := []importRepoData{{
		Name: "only",
		Labels: []importLabelDef{
			{Name: "bug", Color: "d73a4a", Description: "Broken"},
			{Name: "docs", Color: "0075ca", Description: "Documentation"},
		},
	}}
	gen := &generatedImport{Warnings: []string{}}
	common, out := extractImportLabels(repos, gen)
	if len(common) != 2 || len(out) != 1 || len(out[0].specificLabels) != 0 {
		t.Fatalf("single repo should promote all labels to standard: common=%v specific=%v", common, out[0].specificLabels)
	}
	if len(gen.Warnings) != 0 {
		t.Fatalf("unexpected warnings: %v", gen.Warnings)
	}
}

func TestImportOrgEmptyOrganization(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		writeJSON := func(v any) { _ = json.NewEncoder(w).Encode(v) }
		switch r.URL.Path {
		case "/orgs/acme":
			writeJSON(map[string]any{"login": "acme", "name": "", "description": "", "blog": ""})
		case "/orgs/acme/teams", "/orgs/acme/members", "/orgs/acme/repos":
			writeJSON([]map[string]any{})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	dir := filepath.Join(t.TempDir(), ".osdi")
	result, err := ImportOrg(context.Background(), github.NewClient("token", srv.URL), ImportOptions{Org: "acme", Dir: dir})
	if err != nil {
		t.Fatalf("ImportOrg empty org: %v", err)
	}
	if result.Repos != 0 || result.Teams != 0 || result.Members != 0 || result.Labels != 0 {
		t.Fatalf("unexpected counts for empty org: %+v", result)
	}
	if got := readTestFile(t, dir, "repos/repos.yaml"); !strings.Contains(got, "repos: {}") {
		t.Fatalf("expected empty repos map:\n%s", got)
	}
	osdiYAML := readTestFile(t, dir, "osdi.yaml")
	if !strings.Contains(osdiYAML, "display_name: acme") || !strings.Contains(osdiYAML, "website: https://github.com/acme") {
		t.Fatalf("unexpected fallback metadata:\n%s", osdiYAML)
	}
	if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{}); err != nil {
		t.Fatalf("empty org output must compile: %v", err)
	}
}

func TestImportOrgRejectsInvalidInputs(t *testing.T) {
	client := github.NewClient("token", "http://127.0.0.1:1")
	if _, err := ImportOrg(context.Background(), client, ImportOptions{Org: "bad org!"}); err == nil {
		t.Fatal("expected invalid org error")
	}
	if _, err := ImportOrg(context.Background(), nil, ImportOptions{Org: "acme"}); err == nil {
		t.Fatal("expected nil client error")
	}
}

func TestSanitizeImportKey(t *testing.T) {
	cases := map[string]string{
		"Alice":       "alice",
		"sig_runtime": "sig-runtime",
		"team.name":   "team-name",
		"---":         "",
		"a  b":        "a-b",
	}
	for input, want := range cases {
		if got := sanitizeImportKey(input); got != want {
			t.Fatalf("sanitizeImportKey(%q) = %q, want %q", input, got, want)
		}
	}
}
