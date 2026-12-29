package cmd

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func execRoot(t *testing.T, args ...string) (string, string, error) {
	return execRootInput(t, "", args...)
}

func execRootInput(t *testing.T, input string, args ...string) (string, string, error) {
	t.Helper()
	root := NewRootCmd()
	var out, errBuf bytes.Buffer
	root.SetOut(&out)
	root.SetErr(&errBuf)
	root.SetIn(strings.NewReader(input))
	root.SetArgs(args)
	err := root.Execute()
	return out.String(), errBuf.String(), err
}

func TestQueryCommandsMachineModeAndFlags(t *testing.T) {
	var mu sync.Mutex
	queries := []string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.Path+"?"+r.URL.RawQuery)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/threads":
			_, _ = w.Write([]byte(`{"threads":[{"uri":"gh:acme-core/engine#1","kind":"issue","github_org":"acme-core","repo_full_name":"acme-core/engine","number":1,"title":"Scheduler panic","state":"open","author_handle":"alice","labels":["bug"],"comment_count":2,"url":"https://github.com/acme-core/engine/issues/1","created_at":1700000000000,"updated_at":1700000001000}],"total":1,"query":{"q":null,"org":null,"repo":null,"kind":null,"state":null,"label":null,"author":null,"since":null},"limit":50,"offset":0}`))
		case "/api/v1/context":
			_, _ = w.Write([]byte(`{"thread":{"uri":"gh:acme-core/engine#1","kind":"issue","github_org":"acme-core","repo_full_name":"acme-core/engine","external_id":"1","number":1,"title":"Scheduler panic","body":"Long body text that will be truncated by max chars guard","state":"open","author_handle":"alice","labels":["bug"],"comment_count":1,"url":"https://github.com/acme-core/engine/issues/1","created_at":1700000000000,"updated_at":1700000001000},"comments":[{"id":"c1","thread_uri":"gh:acme-core/engine#1","kind":"comment","author_handle":"bob","body":"Looking into it","created_at":1700000002000,"updated_at":1700000002000}],"links":{"outbound":[{"from_uri":"gh:acme-core/engine#2","to_uri":"gh:acme-core/engine#1","relation":"fixes","detected_at":1}],"inbound":[]},"responsible_groups":[{"key":"sig-runtime","kind":"sig","description":"Runtime","leads":["alice"],"members":["bob"]}]}`))
		case "/api/v1/triage":
			_, _ = w.Write([]byte(`{"generated_at":1,"unanswered_community":[{"uri":"discord:9","kind":"discord_post","title":"Help","state":"open","author_handle":"u1"}],"unlabeled_issues":[],"pending_reviews":[]}`))
		case "/api/v1/orgs/acme-core":
			_, _ = w.Write([]byte(`{"github_org":"acme-core","commit_sha":"abc123","pushed_at":1,"organization":{"display_name":"Acme Core","description":"Core runtime"},"members":[{"key":"alice","name":"Alice Chen","github_login":"alice-gh","identities":{"discord":"987"},"org_role":"owner"}],"groups":[{"key":"sig-runtime","kind":"sig","description":"Runtime","leads":["alice-gh"],"members":["bob-gh"]}],"repos":[{"name":"engine","full_name":"acme-core/engine","description":"Core engine","owner_groups":["sig-runtime"],"team_permissions":{"sig-runtime":"maintain"}}],"sources":[],"labels":[]}`))
		case "/api/v1/contributors/alice":
			_, _ = w.Write([]byte(`{"login":"alice","found":true,"avatar_url":"https://avatars.example/alice","is_bot":false,"first_seen_at":1,"last_active_at":2,"totals":{"prs_opened":4,"prs_merged":7,"prs_reviewed":3,"issues_opened":2,"discussions_opened":1,"discussions_answered":1,"total_additions":10,"total_deletions":5},"orgs":[{"github_login":"alice","github_org":"acme-core","is_bot":false,"avatar_url":null,"prs_opened":4,"prs_merged":7,"prs_reviewed":3,"issues_opened":2,"discussions_opened":1,"discussions_answered":1,"total_additions":10,"total_deletions":5,"first_seen_at":1,"last_active_at":2,"updated_at":2,"role":"owner"}],"roles":[{"github_org":"acme-core","key":"alice","name":"Alice","org_role":"owner","bio":"Lead","identities":{}}],"recent":{"threads":[],"comments":[],"merged_prs":[]}}`))
		case "/api/v1/contributors":
			_, _ = w.Write([]byte(`{"contributors":[{"github_login":"alice","is_bot":false,"avatar_url":null,"prs_opened":4,"prs_merged":7,"prs_reviewed":3,"issues_opened":2,"discussions_opened":1,"discussions_answered":1,"total_additions":10,"total_deletions":5,"first_seen_at":1,"last_active_at":2,"orgs":["acme-core"]}],"total":1,"limit":20,"offset":0,"org":"acme-core","include_bots":false}`))
		case "/api/v1/events":
			_, _ = w.Write([]byte(`{"enabled":true,"events":[{"id":"e1","source":"osdi","github_org":"acme-core","event_type":"config.pushed","summary":"pushed config","occurred_at":1700000000000}]}`))
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{"ok":true,"generated_at":1700000000000,"site_name":"Acme","events_mode":"governance","d1":"ok","webhook_last_received_at":null,"org_configs":[],"sync_tasks":[],"errors":[]}`))
		case "/api/v1/meta":
			_, _ = w.Write([]byte(`{"site_name":"Acme","person":"x","orgs":[{"github_org":"acme-core"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	out, _, err := execRoot(t, "search", "scheduler", "--endpoint", srv.URL, "--org", "acme-core", "--since", "14d", "--source", "issue,discord", "--offset", "5")
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if strings.Contains(out, "\x1b") || !strings.Contains(out, "gh:acme-core/engine#1") || !strings.Contains(out, "Scheduler panic") {
		t.Fatalf("unexpected search output: %q", out)
	}
	mu.Lock()
	foundSearch := false
	for _, q := range queries {
		if strings.HasPrefix(q, "/api/v1/threads?") {
			foundSearch = true
			if !strings.Contains(q, "q=scheduler") || !strings.Contains(q, "org=acme-core") || !strings.Contains(q, "kind=issue%2Cdiscord_post") || !strings.Contains(q, "since=") || !strings.Contains(q, "offset=5") {
				t.Fatalf("search query params wrong: %q", q)
			}
		}
	}
	mu.Unlock()
	if !foundSearch {
		t.Fatal("search did not call /api/v1/threads")
	}

	// --max-chars must not corrupt JSON output.
	out, _, err = execRoot(t, "search", "scheduler", "--endpoint", srv.URL, "--format", "json", "--max-chars", "20")
	if err != nil {
		t.Fatalf("search json: %v", err)
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(out), &parsed); err != nil {
		t.Fatalf("search json invalid with max-chars: %v\n%s", err, out)
	}
	if strings.Contains(out, "\x1b") {
		t.Fatalf("json output contains ANSI")
	}

	out, _, err = execRoot(t, "context", "gh:acme-core/engine#1", "--endpoint", srv.URL, "--max-chars", "120")
	if err != nil {
		t.Fatalf("context: %v", err)
	}
	if len([]rune(out)) > 120 || !strings.Contains(out, "[truncated]") {
		t.Fatalf("context max-chars not enforced: len=%d out=%q", len([]rune(out)), out)
	}
	if strings.Contains(out, "\x1b") {
		t.Fatalf("context machine output contains ANSI")
	}

	out, _, err = execRoot(t, "context", "gh:acme-core/engine#1", "--endpoint", srv.URL, "--format", "md")
	if err != nil {
		t.Fatalf("context md: %v", err)
	}
	for _, want := range []string{"## Thread", "## Links (1)", "fixes", "## Responsible group", "sig-runtime", "## Comments (1)", "Looking into it"} {
		if !strings.Contains(out, want) {
			t.Fatalf("context md missing %q:\n%s", want, out)
		}
	}

	out, _, err = execRoot(t, "triage", "--endpoint", srv.URL, "--org", "acme-core", "--unanswered")
	if err != nil || !strings.Contains(out, "Unanswered community threads") || !strings.Contains(out, "discord:9") {
		t.Fatalf("triage err=%v out=%q", err, out)
	}

	// Triage supports --repo.
	_, _, err = execRoot(t, "triage", "--endpoint", srv.URL, "--org", "acme-core", "--repo", "engine")
	if err != nil {
		t.Fatalf("triage repo: %v", err)
	}
	mu.Lock()
	foundTriageRepo := false
	for _, q := range queries {
		if strings.HasPrefix(q, "/api/v1/triage?") && strings.Contains(q, "repo=engine") {
			foundTriageRepo = true
		}
	}
	mu.Unlock()
	if !foundTriageRepo {
		t.Fatal("triage --repo not forwarded")
	}

	_, _, err = execRoot(t, "issues", "--endpoint", srv.URL, "--org", "acme-core", "--repo", "engine", "--state", "open", "--offset", "2")
	if err != nil {
		t.Fatalf("issues: %v", err)
	}
	mu.Lock()
	foundIssues := false
	for _, q := range queries {
		if strings.Contains(q, "/api/v1/threads?") && strings.Contains(q, "kind=issue") && strings.Contains(q, "repo=engine") && strings.Contains(q, "state=open") && strings.Contains(q, "offset=2") {
			foundIssues = true
		}
	}
	mu.Unlock()
	if !foundIssues {
		t.Fatalf("issues flags not forwarded; queries=%v", queries)
	}

	out, _, err = execRoot(t, "org", "info", "--endpoint", srv.URL, "--org", "acme-core")
	if err != nil || !strings.Contains(out, "Organization: acme-core") || !strings.Contains(out, "Acme Core") {
		t.Fatalf("org info err=%v out=%q", err, out)
	}
	out, _, err = execRoot(t, "org", "members", "--endpoint", srv.URL, "--org", "acme-core")
	if err != nil || !strings.Contains(out, "alice-gh") || !strings.Contains(out, "discord=987") {
		t.Fatalf("org members err=%v out=%q", err, out)
	}
	out, _, err = execRoot(t, "org", "groups", "--endpoint", srv.URL, "--org", "acme-core")
	if err != nil || !strings.Contains(out, "sig-runtime") || !strings.Contains(out, "alice-gh") {
		t.Fatalf("org groups err=%v out=%q", err, out)
	}
	out, _, err = execRoot(t, "org", "owns", "engine", "--endpoint", srv.URL, "--org", "acme-core")
	if err != nil || !strings.Contains(out, "owners") || !strings.Contains(out, "sig-runtime") {
		t.Fatalf("org owns err=%v out=%q", err, out)
	}
	out, _, err = execRoot(t, "org", "whois", "987", "--endpoint", srv.URL, "--org", "acme-core")
	if err != nil || !strings.Contains(out, "Alice Chen") || !strings.Contains(out, "discord: 987") {
		t.Fatalf("org whois by identity err=%v out=%q", err, out)
	}

	out, _, err = execRoot(t, "contributor", "alice", "--endpoint", srv.URL, "--org", "acme-core")
	if err != nil || !strings.Contains(out, "prs_merged: 7") || !strings.Contains(out, "owner") {
		t.Fatalf("contributor err=%v out=%q", err, out)
	}

	out, _, err = execRoot(t, "contributors", "--endpoint", srv.URL, "--org", "acme-core", "--q", "ali", "--include-bots", "--limit", "5", "--offset", "2", "--format", "json")
	if err != nil {
		t.Fatalf("contributors: %v", err)
	}
	var contribPayload map[string]any
	if err := json.Unmarshal([]byte(out), &contribPayload); err != nil {
		t.Fatalf("contributors json: %v\n%s", err, out)
	}
	mu.Lock()
	foundContrib := false
	for _, q := range queries {
		if strings.HasPrefix(q, "/api/v1/contributors?") {
			foundContrib = true
			for _, want := range []string{"org=acme-core", "q=ali", "include_bots=true", "limit=5", "offset=2"} {
				if !strings.Contains(q, want) {
					t.Fatalf("contributors query %q missing %q", q, want)
				}
			}
		}
	}
	mu.Unlock()
	if !foundContrib {
		t.Fatal("contributors command did not call /api/v1/contributors")
	}

	out, _, err = execRoot(t, "events", "--endpoint", srv.URL, "--org", "acme-core", "--since", "24h")
	if err != nil || !strings.Contains(out, "config.pushed") {
		t.Fatalf("events err=%v out=%q", err, out)
	}

	out, _, err = execRoot(t, "health", "--endpoint", srv.URL)
	if err != nil || !strings.Contains(out, "ok: true") || !strings.Contains(out, "d1: ok") {
		t.Fatalf("health err=%v out=%q", err, out)
	}

	out, _, err = execRoot(t, "llm-guide")
	if err != nil || strings.Contains(out, "\x1b") || !strings.Contains(out, "gh:<org>/<repo>#<number>") {
		t.Fatalf("llm-guide err=%v out=%q", err, out)
	}

	_, _, err = execRoot(t, "search", "x", "--endpoint", "")
	if err == nil || !strings.Contains(err.Error(), "OSDI_ENDPOINT") {
		t.Fatalf("expected endpoint error, got %v", err)
	}
}

func TestJSONLListCommandsAndEndpointDiscovery(t *testing.T) {
	var mu sync.Mutex
	var queries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.Path+"?"+r.URL.RawQuery)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/threads":
			_, _ = w.Write([]byte(`{"threads":[
				{"uri":"gh:acme/engine#1","kind":"issue","title":"One","labels":[]},
				{"uri":"gh:acme/engine#2","kind":"issue","title":"Two","labels":[]}
			],"total":2,"query":{},"limit":50,"offset":0}`))
		case "/api/v1/events":
			_, _ = w.Write([]byte(`{"enabled":true,"events":[
				{"id":"e1","source":"osdi","github_org":"acme","event_type":"config.pushed","summary":"one"},
				{"id":"e2","source":"osdi","github_org":"acme","event_type":"config.pushed","summary":"two"}
			]}`))
		case "/api/v1/contributors":
			_, _ = w.Write([]byte(`{"contributors":[
				{"github_login":"alice","prs_merged":1},
				{"github_login":"bob","prs_merged":2}
			],"total":2,"limit":20,"offset":0,"org":null,"include_bots":false}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	for _, args := range [][]string{
		{"search", "x", "--endpoint", srv.URL, "--format", "jsonl"},
		{"issues", "--endpoint", srv.URL, "--format", "jsonl"},
		{"events", "--endpoint", srv.URL, "--format", "jsonl"},
		{"contributors", "--endpoint", srv.URL, "--format", "jsonl"},
	} {
		out, _, err := execRoot(t, args...)
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		lines := strings.Split(strings.TrimSpace(out), "\n")
		if len(lines) != 2 {
			t.Fatalf("%v jsonl expected 2 lines, got %d: %q", args, len(lines), out)
		}
		for _, line := range lines {
			var obj map[string]any
			if err := json.Unmarshal([]byte(line), &obj); err != nil {
				t.Fatalf("%v jsonl line invalid: %q: %v", args, line, err)
			}
		}
	}

	// Endpoint auto-discovery from osdi.yaml in the current directory.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte(`organization:
  github_org: acme
  osdi_endpoint: "`+srv.URL+`"
`), 0o644); err != nil {
		t.Fatal(err)
	}
	old, _ := os.Getwd()
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(old) }()
	t.Setenv("OSDI_ENDPOINT", "")
	out, _, err := execRoot(t, "search", "discover")
	if err != nil || !strings.Contains(out, "gh:acme/engine#1") {
		t.Fatalf("endpoint discovery failed: err=%v out=%q", err, out)
	}
}

func TestContextServerShapeMarkdownAllGroups(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/context" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
          "thread":{"uri":"gh:acme-core/engine#42","kind":"issue","github_org":"acme-core","repo_full_name":"acme-core/engine","number":42,"title":"Scheduler panic","body":"Body","state":"open","author_handle":"alice-gh","labels":["bug"],"comment_count":0,"url":"https://github.com/acme-core/engine/issues/42","created_at":1700000000000,"updated_at":1700000001000},
          "comments":[],
          "links":{"outbound":[{"from_uri":"gh:acme-core/engine#42","to_uri":"gh:acme-core/engine#43","relation":"mentions","detected_at":1700000003000}],"inbound":[{"from_uri":"gh:acme-core/engine#41","to_uri":"gh:acme-core/engine#42","relation":"fixes","detected_at":1700000004000}]},
          "responsible_groups":[
            {"key":"sig-runtime","kind":"sig","description":"Core runtime","leads":["alice-gh"],"members":["bob-gh"]},
            {"key":"sig-dx","kind":"sig","description":"Developer experience","leads":["carol-gh"],"members":[]}
          ]
        }`))
	}))
	defer srv.Close()
	out, _, err := execRoot(t, "context", "gh:acme-core/engine#42", "--endpoint", srv.URL, "--format", "md")
	if err != nil {
		t.Fatalf("context server shape: %v", err)
	}
	for _, want := range []string{
		"## Links (2)", "mentions", "fixes", "## Responsible groups",
		"sig-runtime", "sig-dx", "Core runtime", "Developer experience",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("context markdown missing %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "\x1b") {
		t.Fatalf("context markdown contains ANSI: %q", out)
	}
}

func TestPlanDetailedExitCodeAndMarkdown(t *testing.T) {
	var mu sync.Mutex
	description := "old description"
	userCalls := 0
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		desc := description
		mu.Unlock()
		repoJSON := map[string]any{
			"name": "core", "full_name": "acme/core", "private": false, "description": desc, "homepage": "",
			"topics": []string{}, "archived": false,
			"has_issues": true, "has_discussions": false, "has_wiki": false, "has_projects": false,
			"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
		}
		switch r.URL.Path {
		case "/user":
			mu.Lock()
			userCalls++
			mu.Unlock()
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"message":"plan must not call /user"}`))
		case "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[]`))
		case "/orgs/acme/repos":
			if r.URL.Query().Get("type") != "public" {
				http.Error(w, "expected type=public", http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{repoJSON})
		case "/repos/acme/core":
			_ = json.NewEncoder(w).Encode(repoJSON)
		case "/repos/acme/core/teams":
			_, _ = w.Write([]byte(`[]`))
		case "/repos/acme/core/labels":
			_, _ = w.Write([]byte(`[]`))
		case "/orgs/acme/members":
			_, _ = w.Write([]byte(`[]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ghSrv.Close()
	t.Setenv("GITHUB_API_URL", ghSrv.URL)

	dir := filepath.Join(t.TempDir(), ".osdi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	osdiYAML := `organization:
  github_org: acme
repos:
  core:
    description: new description
`
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte(osdiYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	out, _, err := execRoot(t, "plan", "--dir", dir, "--format", "md", "--detailed-exitcode", "--token", "test-token")
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	if LastExitCode() != 2 {
		t.Fatalf("plan drift exit code = %d, want 2", LastExitCode())
	}
	if strings.Contains(out, "\x1b") {
		t.Fatalf("plan --format md contains ANSI: %q", out)
	}
	for _, want := range []string{"## OSDI Plan: acme", "[SAFE]", "update repository description", "old description", "new description"} {
		if !strings.Contains(out, want) {
			t.Fatalf("plan markdown missing %q:\n%s", want, out)
		}
	}
	if userCalls != 0 {
		t.Fatalf("read-only osdi plan must not call /user: %d calls", userCalls)
	}

	// --format jsonl emits one action object per line.
	out, _, err = execRoot(t, "plan", "--dir", dir, "--format", "jsonl", "--token", "test-token")
	if err != nil {
		t.Fatalf("plan jsonl: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 1 {
		t.Fatalf("plan jsonl expected 1 action line, got %q", out)
	}
	var action map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &action); err != nil {
		t.Fatalf("plan jsonl invalid: %v", err)
	}
	if action["op"] != "update_repo_field" {
		t.Fatalf("plan jsonl action = %+v", action)
	}

	// No drift -> exit code 0 and "No changes detected".
	mu.Lock()
	description = "new description"
	mu.Unlock()
	out, _, err = execRoot(t, "plan", "--dir", dir, "--format", "md", "--detailed-exitcode", "--token", "test-token")
	if err != nil {
		t.Fatalf("plan no drift: %v", err)
	}
	if LastExitCode() != 0 {
		t.Fatalf("no-drift exit code = %d, want 0", LastExitCode())
	}
	if !strings.Contains(out, "No changes detected") {
		t.Fatalf("expected no changes message: %s", out)
	}

	// Default non-TTY plan output is ANSI-free Markdown.
	out, _, err = execRoot(t, "plan", "--dir", dir, "--token", "test-token")
	if err != nil {
		t.Fatalf("plan default: %v", err)
	}
	if strings.Contains(out, "\x1b") || !strings.Contains(out, "## OSDI Plan: acme") {
		t.Fatalf("default non-TTY plan should be Markdown: %q", out)
	}
}

func TestApplyCommandSafeConfirmationAndAbort(t *testing.T) {
	var mu sync.Mutex
	description := "old description"
	patches := []map[string]any{}
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		desc := description
		mu.Unlock()
		repoJSON := map[string]any{
			"name": "core", "full_name": "acme/core", "private": false, "description": desc, "homepage": "",
			"topics": []string{}, "archived": false,
			"has_issues": true, "has_discussions": false, "has_wiki": false, "has_projects": false,
			"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
		}
		switch {
		case r.URL.Path == "/user":
			w.Header().Set("X-OAuth-Scopes", "admin:org, repo")
			_, _ = w.Write([]byte(`{"login":"tester"}`))
		case r.URL.Path == "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/orgs/acme/repos":
			_ = json.NewEncoder(w).Encode([]map[string]any{repoJSON})
		case r.URL.Path == "/repos/acme/core" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(repoJSON)
		case r.URL.Path == "/repos/acme/core/teams":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/repos/acme/core/labels":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/repos/acme/core" && r.Method == http.MethodPatch:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			patches = append(patches, body)
			mu.Unlock()
			_, _ = w.Write([]byte(`{}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ghSrv.Close()
	t.Setenv("GITHUB_API_URL", ghSrv.URL)

	dir := filepath.Join(t.TempDir(), ".osdi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	yamlText := `organization:
  github_org: acme
repos:
  core:
    description: new description
`
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte(yamlText), 0o644); err != nil {
		t.Fatal(err)
	}

	// Safe apply with piped "y\n" confirmation succeeds.
	out, _, err := execRootInput(t, "y\n", "apply", "--dir", dir, "--token", "test-token")
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	if !strings.Contains(out, "Applied 1 change(s)") {
		t.Fatalf("apply output = %q", out)
	}
	mu.Lock()
	if len(patches) != 1 || patches[0]["description"] != "new description" {
		t.Fatalf("PATCH calls = %+v", patches)
	}
	mu.Unlock()

	// EOF abort exits non-zero and performs no writes.
	patches = nil
	out, _, err = execRootInput(t, "", "apply", "--dir", dir, "--token", "test-token")
	if err == nil {
		t.Fatalf("expected non-nil error on EOF abort; out=%q", out)
	}
	if !strings.Contains(err.Error(), "aborted") && !strings.Contains(err.Error(), "EOF") {
		t.Fatalf("unexpected abort error: %v", err)
	}
	mu.Lock()
	if len(patches) != 0 {
		t.Fatalf("aborted apply must not PATCH: %+v", patches)
	}
	mu.Unlock()

	// Destructive plan with piped stdin is rejected (no TTY bypass).
	destructiveDir := filepath.Join(t.TempDir(), ".osdi")
	if err := os.MkdirAll(destructiveDir, 0o755); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	description = "old description"
	mu.Unlock()
	if err := os.WriteFile(filepath.Join(destructiveDir, "osdi.yaml"), []byte(`organization:
  github_org: acme
repos:
  core:
    description: old description
    archived: true
`), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, err = execRootInput(t, "acme\n", "apply", "--dir", destructiveDir, "--token", "test-token")
	if err == nil || !strings.Contains(err.Error(), "TTY") {
		t.Fatalf("expected destructive piped apply rejection, got %v", err)
	}
}

func TestRemovedCompileAndConfigCommands(t *testing.T) {
	for _, args := range [][]string{{"compile", "--help"}, {"config", "--help"}, {"config", "push", "--help"}} {
		_, _, err := execRoot(t, args...)
		if err == nil {
			t.Fatalf("expected %v to be removed from the command tree", args)
		}
		if !strings.Contains(strings.ToLower(err.Error()), "unknown command") {
			t.Fatalf("expected unknown command error for %v, got %v", args, err)
		}
	}
}

func TestBackfillUsesOSDIOrgEnv(t *testing.T) {
	t.Setenv("OSDI_ORG", "acme-core")
	t.Setenv("OSDI_ADMIN_TOKEN", "")
	t.Setenv("ACTIONS_ID_TOKEN_REQUEST_URL", "")
	t.Setenv("ACTIONS_ID_TOKEN_REQUEST_TOKEN", "")
	t.Setenv("OSDI_ENDPOINT", "http://127.0.0.1:1")
	_, _, err := execRoot(t, "backfill")
	if err == nil {
		t.Fatal("expected error without admin token")
	}
	if strings.Contains(err.Error(), "OSDI_ORG is required") || strings.Contains(err.Error(), "--org is required") {
		t.Fatalf("OSDI_ORG env should satisfy org requirement: %v", err)
	}
}

func TestRootCommandGroups(t *testing.T) {
	root := NewRootCmd()
	wantGroups := map[string]string{
		"governance": "Governance",
		"query":      "Query & AI",
		"ops":        "Operations",
	}
	groups := root.Groups()
	if len(groups) != len(wantGroups) {
		t.Fatalf("root groups = %d, want %d", len(groups), len(wantGroups))
	}
	validGroups := make(map[string]bool, len(groups))
	for _, group := range groups {
		if group == nil {
			t.Fatal("root contains nil group")
		}
		if title, ok := wantGroups[group.ID]; !ok || title != group.Title {
			t.Fatalf("unexpected group %q with title %q", group.ID, group.Title)
		}
		validGroups[group.ID] = true
	}

	root.InitDefaultHelpCmd()
	root.InitDefaultCompletionCmd()
	checked := 0
	for _, command := range root.Commands() {
		if command.Hidden || command.Name() == "help" || command.Name() == "completion" || strings.HasPrefix(command.Name(), "__") {
			continue
		}
		checked++
		if !validGroups[command.GroupID] {
			t.Errorf("command %q has invalid GroupID %q", command.Name(), command.GroupID)
		}
	}
	if checked == 0 {
		t.Fatal("no visible non-builtin subcommands found")
	}
}

func TestInitCLI(t *testing.T) {
	cwd := t.TempDir()
	old, _ := os.Getwd()
	if err := os.Chdir(cwd); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.Chdir(old) }()

	out, _, err := execRoot(t, "init", "acme-core")
	if err != nil {
		t.Fatalf("init: %v", err)
	}
	target := filepath.Join(cwd, "acme-core", ".osdi")
	if !strings.Contains(out, "Scaffolded") ||
		!strings.Contains(out, "OSDI Cloud") ||
		!strings.Contains(out, "https://app.osdi.cloud") ||
		strings.Contains(out, "osdi setup") ||
		strings.Contains(out, "osdi config push") {
		t.Fatalf("init output = %q", out)
	}
	if _, err := os.Stat(filepath.Join(target, "osdi.yaml")); err != nil {
		t.Fatalf("init did not create files: %v", err)
	}
	if _, err := os.Stat(filepath.Join(target, ".github/workflows/osdi-push.yml")); !os.IsNotExist(err) {
		t.Fatalf("init should not create osdi-push workflow: %v", err)
	}
	if _, _, err := execRoot(t, "validate", "--dir", target); err != nil {
		t.Fatalf("validate scaffold: %v", err)
	}
}

func TestPlanApplyTargetOnlySafeAndProgress(t *testing.T) {
	var mu sync.Mutex
	failOther := false
	coreDesc := "old core"
	otherDesc := "old other"
	corePatches := []map[string]any{}
	otherPatches := []map[string]any{}
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		cd, od, fail := coreDesc, otherDesc, failOther
		mu.Unlock()
		repoJSON := func(name, desc string) map[string]any {
			return map[string]any{
				"name": name, "full_name": "acme/" + name, "private": false, "description": desc, "homepage": "",
				"topics": []string{}, "archived": false,
				"has_issues": true, "has_discussions": false, "has_wiki": false, "has_projects": false,
				"allow_squash_merge": true, "allow_merge_commit": false, "allow_rebase_merge": true, "delete_branch_on_merge": true,
			}
		}
		switch {
		case r.URL.Path == "/user":
			w.Header().Set("X-OAuth-Scopes", "admin:org, repo")
			_, _ = w.Write([]byte(`{"login":"tester"}`))
		case r.URL.Path == "/orgs/acme" && r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"login":"acme","name":"acme","description":"","blog":""}`))
		case r.URL.Path == "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/orgs/acme/repos":
			_ = json.NewEncoder(w).Encode([]map[string]any{repoJSON("core", cd), repoJSON("other", od)})
		case r.URL.Path == "/repos/acme/core" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(repoJSON("core", cd))
		case r.URL.Path == "/repos/acme/other" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(repoJSON("other", od))
		case r.URL.Path == "/repos/acme/core/teams" || r.URL.Path == "/repos/acme/other/teams":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/repos/acme/core/labels" || r.URL.Path == "/repos/acme/other/labels":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/repos/acme/core/rulesets" || r.URL.Path == "/repos/acme/other/rulesets":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/repos/acme/core" && r.Method == http.MethodPatch:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			corePatches = append(corePatches, body)
			mu.Unlock()
			_, _ = w.Write([]byte(`{}`))
		case r.URL.Path == "/repos/acme/other" && r.Method == http.MethodPatch:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			otherPatches = append(otherPatches, body)
			mu.Unlock()
			if fail {
				http.Error(w, `{"message":"boom"}`, http.StatusUnprocessableEntity)
				return
			}
			_, _ = w.Write([]byte(`{}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ghSrv.Close()
	t.Setenv("GITHUB_API_URL", ghSrv.URL)

	dir := filepath.Join(t.TempDir(), ".osdi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	yamlText := `organization:
  github_org: acme
repos:
  core:
    description: new core
    archived: true
  other:
    description: new other
`
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte(yamlText), 0o644); err != nil {
		t.Fatal(err)
	}

	// --target repo:core filters plan to repo-scoped actions for core only.
	out, _, err := execRoot(t, "plan", "--dir", dir, "--format", "jsonl", "--target", "repo:core", "--token", "test-token")
	if err != nil {
		t.Fatalf("plan --target: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 2 {
		t.Fatalf("plan --target expected 2 actions (description + archive), got %q", out)
	}
	for _, line := range lines {
		if !strings.Contains(line, "acme/core") {
			t.Fatalf("plan --target leaked non-core action: %s", line)
		}
	}
	// Unknown/malformed target syntax fails cleanly.
	if _, _, err := execRoot(t, "plan", "--dir", dir, "--target", "bogus:nope", "--token", "test-token"); err == nil {
		t.Fatal("expected invalid target error")
	}

	// --only-safe skips the destructive archive action and prints progress.
	out, _, err = execRootInput(t, "y\n", "apply", "--dir", dir, "--only-safe", "--token", "test-token")
	if err != nil {
		t.Fatalf("apply --only-safe: %v", err)
	}
	if !strings.Contains(out, "Skipping 1 non-safe action(s)") {
		t.Fatalf("missing skipped non-safe notice:\n%s", out)
	}
	for _, want := range []string{
		"[1/2] ✓ [SAFE] repo_setting acme/core — update repository description",
		"[2/2] ✓ [SAFE] repo_setting acme/other — update repository description",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("apply progress missing %q:\n%s", want, out)
		}
	}
	mu.Lock()
	if len(corePatches) != 1 || corePatches[0]["description"] != "new core" || corePatches[0]["archived"] != nil {
		t.Fatalf("core patches = %+v", corePatches)
	}
	if len(otherPatches) != 1 || otherPatches[0]["description"] != "new other" {
		t.Fatalf("other patches = %+v", otherPatches)
	}
	corePatches = nil
	otherPatches = nil
	failOther = true
	mu.Unlock()

	// Failure progress line makes partial progress explicit.
	if _, _, err = execRootInput(t, "y\n", "apply", "--dir", dir, "--only-safe", "--target", "repo:core", "--token", "test-token"); err != nil {
		t.Fatalf("apply --target core before reset: %v", err)
	}
	mu.Lock()
	corePatches = nil
	otherPatches = nil
	mu.Unlock()
	out, _, err = execRootInput(t, "y\n", "apply", "--dir", dir, "--only-safe", "--token", "test-token")
	if err == nil {
		t.Fatal("expected failure on other repo")
	}
	if !strings.Contains(out, "[2/2] ✗ [SAFE] repo_setting acme/other — update repository description:") {
		t.Fatalf("failure progress line missing:\n%s", out)
	}
	if !strings.Contains(out, "Applied 1 change(s) before failure.") {
		t.Fatalf("missing partial applied summary:\n%s", out)
	}
}

func runGitTest(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func TestPlanOfflineConfigDiffFlagValidation(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".osdi")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "osdi.yaml"), []byte(`organization:
  github_org: acme
`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GH_TOKEN", "")
	t.Setenv("GITHUB_TOKEN", "")

	_, _, err := execRoot(t, "plan", "--dir", dir, "--refresh=false")
	if err == nil || !strings.Contains(err.Error(), "--refresh=false requires --base <git-ref-or-dir>") {
		t.Fatalf("expected missing --base validation error, got %v", err)
	}
	_, _, err = execRoot(t, "plan", "--dir", dir, "--base", dir)
	if err == nil || !strings.Contains(err.Error(), "--base can only be used with --refresh=false") {
		t.Fatalf("expected --base with --refresh=true validation error, got %v", err)
	}
	_, _, err = execRoot(t, "plan", "--dir", dir, "--refresh=true", "--base", dir)
	if err == nil || !strings.Contains(err.Error(), "--base can only be used with --refresh=false") {
		t.Fatalf("expected explicit --refresh=true validation error, got %v", err)
	}
}

func TestPlanOfflineConfigDiffBaseDirectory(t *testing.T) {
	var mu sync.Mutex
	networkCalls := 0
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		networkCalls++
		mu.Unlock()
		http.Error(w, "offline plan must not call GitHub", http.StatusInternalServerError)
	}))
	defer ghSrv.Close()
	t.Setenv("GITHUB_API_URL", ghSrv.URL)
	t.Setenv("GH_TOKEN", "")
	t.Setenv("GITHUB_TOKEN", "")

	root := t.TempDir()
	baseDir := filepath.Join(root, "base")
	headDir := filepath.Join(root, "head")
	for _, d := range []string{baseDir, headDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	baseYAML := `organization:
  github_org: acme
  display_name: Acme
  repo_defaults:
    label_sets: [standard]
    has_issues: true
    allow_squash_merge: true
label_sets:
  standard:
    bug:
      color: d73a4a
      description: Old bug
repos:
  core:
    description: old core
    homepage: https://acme.dev
`
	headYAML := `organization:
  github_org: acme
  display_name: Acme
  repo_defaults:
    label_sets: [standard]
    has_issues: true
    allow_squash_merge: false
    rulesets:
      main:
        target: branch
        enforcement: active
        include: ["~DEFAULT_BRANCH"]
        rules:
          deletion: true
          non_fast_forward: true
label_sets:
  standard:
    bug:
      color: d73a4a
      description: New bug
    enhancement:
      color: a2eeef
      description: Feature
repos:
  core:
    description: new core
    homepage: https://acme.dev
  cli:
    description: cli repo
`
	if err := os.WriteFile(filepath.Join(baseDir, "osdi.yaml"), []byte(baseYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(headDir, "osdi.yaml"), []byte(headYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	out, _, err := execRoot(t, "plan", "--dir", headDir, "--format", "jsonl", "--refresh=false", "--base", baseDir, "--detailed-exitcode")
	if err != nil {
		t.Fatalf("offline plan dir base: %v", err)
	}
	if LastExitCode() != 2 {
		t.Fatalf("offline drift exit code = %d, want 2", LastExitCode())
	}
	actions := parseJSONLObjects(t, out)
	type actionKey struct{ resource, op, key, target string }
	wantActions := []actionKey{
		{"repo_setting", "update_repo_field", "description", "acme/core"},
		{"repo_setting", "update_repo_setting", "allow_squash_merge", "acme/core"},
		{"repo_label", "update_repo_label", "bug", "acme/core"},
		{"repo_label", "create_repo_label", "enhancement", "acme/core"},
		{"repo_ruleset", "create_repo_ruleset", "main", "acme/core"},
		{"repo", "create_repo", "cli", "acme/cli"},
	}
	for _, want := range wantActions {
		if !hasJSONLAction(actions, want.resource, want.op, want.key, want.target) {
			t.Fatalf("offline plan missing %+v in:\n%s", want, out)
		}
	}
	// repo_defaults ruleset and label set expand to the newly declared repo too.
	if !hasJSONLAction(actions, "repo_ruleset", "create_repo_ruleset", "main", "acme/cli") {
		t.Fatalf("offline plan did not expand repo_defaults ruleset to cli repo:\n%s", out)
	}
	if !hasJSONLAction(actions, "repo_label", "create_repo_label", "bug", "acme/cli") {
		t.Fatalf("offline plan did not expand label_sets to cli repo:\n%s", out)
	}

	// --target filters offline semantic diff actions.
	out, _, err = execRoot(t, "plan", "--dir", headDir, "--format", "jsonl", "--refresh=false", "--base", baseDir, "--target", "repo:core")
	if err != nil {
		t.Fatalf("offline plan --target repo:core: %v", err)
	}
	filtered := parseJSONLObjects(t, out)
	if len(filtered) == 0 {
		t.Fatalf("expected filtered actions for core")
	}
	for _, action := range filtered {
		if action["target"] != "acme/core" {
			t.Fatalf("--target repo:core leaked action: %+v", action)
		}
	}
	out, _, err = execRoot(t, "plan", "--dir", headDir, "--format", "jsonl", "--refresh=false", "--base", baseDir, "--target", "repo_ruleset")
	if err != nil {
		t.Fatalf("offline plan --target repo_ruleset: %v", err)
	}
	filtered = parseJSONLObjects(t, out)
	if len(filtered) != 2 {
		t.Fatalf("--target repo_ruleset expected 2 actions, got %+v", filtered)
	}

	// Same base and head -> no changes and exit code 0.
	out, _, err = execRoot(t, "plan", "--dir", headDir, "--format", "md", "--refresh=false", "--base", headDir, "--detailed-exitcode")
	if err != nil {
		t.Fatalf("offline plan no diff: %v", err)
	}
	if LastExitCode() != 0 {
		t.Fatalf("offline no-drift exit code = %d, want 0", LastExitCode())
	}
	if !strings.Contains(out, "No changes detected") {
		t.Fatalf("expected no changes output: %s", out)
	}

	mu.Lock()
	defer mu.Unlock()
	if networkCalls != 0 {
		t.Fatalf("offline plan made %d GitHub network call(s)", networkCalls)
	}
}

func TestPlanOfflineConfigDiffBaseGitRef(t *testing.T) {
	var mu sync.Mutex
	networkCalls := 0
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		networkCalls++
		mu.Unlock()
		http.Error(w, "offline plan must not call GitHub", http.StatusInternalServerError)
	}))
	defer ghSrv.Close()
	t.Setenv("GITHUB_API_URL", ghSrv.URL)
	t.Setenv("GH_TOKEN", "")
	t.Setenv("GITHUB_TOKEN", "")

	repoDir := t.TempDir()
	runGitTest(t, repoDir, "init", "-q")
	runGitTest(t, repoDir, "config", "user.email", "test@example.com")
	runGitTest(t, repoDir, "config", "user.name", "Test")
	runGitTest(t, repoDir, "commit", "-q", "--allow-empty", "-m", "empty")
	runGitTest(t, repoDir, "tag", "empty-ref")

	osdiDir := filepath.Join(repoDir, "acme", ".osdi")
	if err := os.MkdirAll(osdiDir, 0o755); err != nil {
		t.Fatal(err)
	}
	baseYAML := `organization:
  github_org: acme
  repo_defaults:
    allow_squash_merge: true
repos:
  core:
    description: old core
`
	if err := os.WriteFile(filepath.Join(osdiDir, "osdi.yaml"), []byte(baseYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	runGitTest(t, repoDir, "add", ".")
	runGitTest(t, repoDir, "commit", "-q", "-m", "base config")
	runGitTest(t, repoDir, "tag", "base-ref")

	headYAML := `organization:
  github_org: acme
  repo_defaults:
    allow_squash_merge: false
repos:
  core:
    description: new core
`
	if err := os.WriteFile(filepath.Join(osdiDir, "osdi.yaml"), []byte(headYAML), 0o644); err != nil {
		t.Fatal(err)
	}

	out, _, err := execRoot(t, "plan", "--dir", osdiDir, "--format", "jsonl", "--refresh=false", "--base", "base-ref", "--detailed-exitcode")
	if err != nil {
		t.Fatalf("offline plan git ref: %v", err)
	}
	if LastExitCode() != 2 {
		t.Fatalf("offline git-ref drift exit code = %d, want 2", LastExitCode())
	}
	actions := parseJSONLObjects(t, out)
	if !hasJSONLAction(actions, "repo_setting", "update_repo_field", "description", "acme/core") {
		t.Fatalf("offline git-ref plan missing description update:\n%s", out)
	}
	if !hasJSONLAction(actions, "repo_setting", "update_repo_setting", "allow_squash_merge", "acme/core") {
		t.Fatalf("offline git-ref plan missing setting update:\n%s", out)
	}

	// Base ref that predates the .osdi directory is treated as an empty base with a warning.
	out, _, err = execRoot(t, "plan", "--dir", osdiDir, "--format", "json", "--refresh=false", "--base", "empty-ref")
	if err != nil {
		t.Fatalf("offline plan empty base ref: %v", err)
	}
	var planPayload struct {
		Warnings []string `json:"warnings"`
		Actions  []struct {
			Resource string `json:"resource"`
			Op       string `json:"op"`
			Key      string `json:"key"`
		} `json:"actions"`
	}
	if err := json.Unmarshal([]byte(out), &planPayload); err != nil {
		t.Fatalf("parse plan json: %v\n%s", err, out)
	}
	if !strings.Contains(strings.Join(planPayload.Warnings, " | "), "no OSDI YAML files") {
		t.Fatalf("expected informative empty-base warning, got %+v", planPayload.Warnings)
	}
	foundCreate := false
	for _, a := range planPayload.Actions {
		if a.Resource == "repo" && a.Op == "create_repo" && a.Key == "core" {
			foundCreate = true
		}
	}
	if !foundCreate {
		t.Fatalf("empty base should treat declared repo as new: %+v", planPayload.Actions)
	}

	// Missing git ref errors clearly.
	_, _, err = execRoot(t, "plan", "--dir", osdiDir, "--token", "", "--refresh=false", "--base", "does-not-exist-ref")
	if err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("expected missing base ref error, got %v", err)
	}

	mu.Lock()
	defer mu.Unlock()
	if networkCalls != 0 {
		t.Fatalf("offline git-ref plan made %d GitHub network call(s)", networkCalls)
	}
}

func parseJSONLObjects(t *testing.T, out string) []map[string]any {
	t.Helper()
	var objects []map[string]any
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var obj map[string]any
		if err := json.Unmarshal([]byte(line), &obj); err != nil {
			t.Fatalf("invalid jsonl line %q: %v", line, err)
		}
		objects = append(objects, obj)
	}
	return objects
}

func hasJSONLAction(actions []map[string]any, resource, op, key, target string) bool {
	for _, action := range actions {
		gotKey, _ := action["key"].(string)
		if action["resource"] == resource && action["op"] == op && (key == "" || gotKey == key) && action["target"] == target {
			return true
		}
	}
	return false
}
