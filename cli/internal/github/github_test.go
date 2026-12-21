package github

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestResolveAuthTokenPreference(t *testing.T) {
	env := func(vals map[string]string) func(string) string {
		return func(k string) string { return vals[k] }
	}
	ghOK := func() (string, error) { return "gh-tok\n", nil }
	ghFail := func() (string, error) { return "", errors.New("gh not installed") }

	a, err := ResolveAuthTokenWith("flag-tok", env(map[string]string{"GH_TOKEN": "gh-env", "GITHUB_TOKEN": "env-tok"}), ghOK)
	if err != nil || a.Token != "flag-tok" || a.Source != "flag" {
		t.Fatalf("flag token: %+v err=%v", a, err)
	}
	// Explicit environment tokens take precedence over local `gh auth token`.
	a, err = ResolveAuthTokenWith("", env(map[string]string{"GH_TOKEN": "gh-env", "GITHUB_TOKEN": "env-tok"}), ghOK)
	if err != nil || a.Token != "gh-env" || a.Source != "env:GH_TOKEN" {
		t.Fatalf("GH_TOKEN precedence: %+v err=%v", a, err)
	}
	a, err = ResolveAuthTokenWith("", env(map[string]string{"GITHUB_TOKEN": "env-tok"}), ghOK)
	if err != nil || a.Token != "env-tok" || a.Source != "env:GITHUB_TOKEN" {
		t.Fatalf("GITHUB_TOKEN precedence: %+v err=%v", a, err)
	}
	a, err = ResolveAuthTokenWith("", env(nil), ghOK)
	if err != nil || a.Token != "gh-tok" || a.Source != "gh" {
		t.Fatalf("gh token fallback: %+v err=%v", a, err)
	}
	if _, err := ResolveAuthTokenWith("", env(nil), ghFail); err == nil || !strings.Contains(err.Error(), "gh auth login") {
		t.Fatalf("expected helpful missing token error, got %v", err)
	}
}

func TestCheckScopes(t *testing.T) {
	scopeHeader := "read:user"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/user" {
			http.NotFound(w, r)
			return
		}
		if scopeHeader != "" {
			w.Header().Set("X-OAuth-Scopes", scopeHeader)
		}
		_, _ = w.Write([]byte(`{"login":"alice"}`))
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)

	err := c.CheckScopes(context.Background())
	var scopeErr *ScopeError
	if !errors.As(err, &scopeErr) {
		t.Fatalf("expected ScopeError, got %v", err)
	}
	msg := err.Error()
	if !strings.Contains(msg, "admin:org") || !strings.Contains(msg, "repo") {
		t.Fatalf("missing scopes not reported: %s", msg)
	}
	if scopeErr.Hint != "gh auth refresh -s admin:org -s repo" {
		t.Fatalf("hint must list all missing scopes: %q", scopeErr.Hint)
	}
	if !strings.Contains(msg, "gh auth refresh -s admin:org -s repo") {
		t.Fatalf("missing actionable refresh hint: %s", msg)
	}

	// Only repo missing should hint only repo.
	missing, hint := CheckScopesList(map[string]bool{"admin:org": true})
	if len(missing) != 1 || missing[0] != "repo" || hint != "gh auth refresh -s repo" {
		t.Fatalf("partial scope check = %v %q", missing, hint)
	}

	scopeHeader = "admin:org, repo, workflow"
	if err := c.CheckScopes(context.Background()); err != nil {
		t.Fatalf("sufficient scopes returned error: %v", err)
	}
	scopeHeader = ""
	if err := c.CheckScopes(context.Background()); err != nil {
		t.Fatalf("absent scope header should pass: %v", err)
	}
	scopes := ParseScopes("admin:org, repo")
	if !scopes["admin:org"] || !scopes["repo"] {
		t.Fatalf("ParseScopes = %+v", scopes)
	}
}

func TestClientReadLiveStateAndMutations(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	var lastBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		if len(bodyBytes) > 0 {
			_ = json.Unmarshal(bodyBytes, &lastBody)
		}
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[{"id":1,"slug":"sig-runtime","name":"SIG Runtime","privacy":"closed","parent":{"slug":"engineering"}}]`))
		case r.URL.Path == "/orgs/acme/teams/sig-runtime/members":
			role := r.URL.Query().Get("role")
			if role == "maintainer" {
				if r.URL.Query().Get("page") == "2" {
					_, _ = w.Write([]byte(`[{"login":"Bob"}]`))
					return
				}
				w.Header().Set("Link", `<http://`+r.Host+`/orgs/acme/teams/sig-runtime/members?per_page=100&role=maintainer&page=2>; rel="next", <http://`+r.Host+`/orgs/acme/teams/sig-runtime/members?per_page=100&role=maintainer&page=2>; rel="last"`)
				_, _ = w.Write([]byte(`[{"login":"Alice"}]`))
				return
			}
			if role == "member" {
				_, _ = w.Write([]byte(`[{"login":"Alice"},{"login":"Carol"}]`))
				return
			}
			http.Error(w, "missing role", http.StatusBadRequest)
		case r.URL.Path == "/orgs/acme/repos":
			if r.URL.Query().Get("type") != "public" {
				http.Error(w, "expected type=public", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`[
				{"name":"engine","full_name":"Acme/Engine","private":false,"description":"desc","homepage":"https://x","topics":["Go"],"archived":false,"has_issues":true,"has_discussions":false,"has_wiki":false,"has_projects":false,"allow_squash_merge":false,"allow_merge_commit":true,"allow_rebase_merge":false,"delete_branch_on_merge":false},
				{"name":"secret","full_name":"Acme/Secret","private":true,"description":"private","topics":["secret"]}
			]`))
		case r.URL.Path == "/repos/acme/engine":
			_, _ = w.Write([]byte(`{"name":"engine","full_name":"Acme/Engine","private":false,"allow_squash_merge":true,"allow_merge_commit":false,"allow_rebase_merge":true,"delete_branch_on_merge":true,"has_issues":true,"has_discussions":false,"has_wiki":false,"has_projects":false}`))
		case r.URL.Path == "/repos/acme/engine/teams":
			_, _ = w.Write([]byte(`[{"slug":"sig-runtime","permission":"push"}]`))
		case r.URL.Path == "/repos/acme/engine/labels":
			_, _ = w.Write([]byte(`[{"name":"bug","color":"D73A4A","description":"Bug"}]`))
		case r.URL.Path == "/orgs/acme/members":
			if r.URL.Query().Get("role") == "admin" {
				_, _ = w.Write([]byte(`[{"login":"Alice"}]`))
			} else {
				_, _ = w.Write([]byte(`[{"login":"Bob"}]`))
			}
		case r.URL.Path == "/orgs/acme/teams/engineering" && r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"id":99}`))
		default:
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)

	// Default IncludeOrgMember=false must not call /orgs/acme/members.
	state, err := c.ReadLiveState(context.Background(), "Acme", ManagedTargets{
		Repos: []string{"engine"}, Teams: []string{"sig-runtime"},
	})
	if err != nil {
		t.Fatalf("ReadLiveState: %v", err)
	}
	team, ok := state.Teams["sig-runtime"]
	if !ok || team.Privacy != "closed" || team.ParentTeam != "engineering" || team.Members["alice"] != "maintainer" || team.Members["bob"] != "maintainer" || team.Members["carol"] != "member" {
		t.Fatalf("team state = %+v", state.Teams)
	}
	repo, ok := state.Repos["engine"]
	if !ok || !repo.Exists || repo.FullName != "acme/engine" || repo.Teams["sig-runtime"] != "push" ||
		len(repo.Labels) != 1 || repo.Labels[0].Color != "d73a4a" || !repo.Settings.HasIssues {
		t.Fatalf("repo state = %+v", repo)
	}
	// Merge settings must come from GET /repos/{org}/{repo}, not the list.
	if !repo.Settings.AllowSquashMerge || repo.Settings.AllowMergeCommit || !repo.Settings.AllowRebaseMerge || !repo.Settings.DeleteBranchOnMerge {
		t.Fatalf("merge settings not fetched from repo detail: %+v", repo.Settings)
	}
	if _, leaked := state.Repos["secret"]; leaked {
		t.Fatalf("private repo leaked into live state: %+v", state.Repos)
	}
	if len(state.Members) != 0 {
		t.Fatalf("org members must not be fetched when IncludeOrgMember=false: %+v", state.Members)
	}
	mu.Lock()
	for _, call := range calls {
		if strings.Contains(call, "/orgs/acme/members") {
			t.Fatalf("unexpected org members call: %v", calls)
		}
	}
	mu.Unlock()

	// IncludeOrgMember=true fetches admins and members.
	stateWithMembers, err := c.ReadLiveState(context.Background(), "acme", ManagedTargets{IncludeOrgMember: true})
	if err != nil {
		t.Fatalf("ReadLiveState members: %v", err)
	}
	if stateWithMembers.Members["alice"].Role != "owner" || stateWithMembers.Members["bob"].Role != "member" {
		t.Fatalf("members state = %+v", stateWithMembers.Members)
	}

	// Mutation path/body checks.
	if err := c.CreateTeam(context.Background(), "acme", "new-team", "secret", "engineering"); err != nil {
		t.Fatalf("CreateTeam: %v", err)
	}
	if lastBody["name"] != "new-team" || lastBody["privacy"] != "secret" || lastBody["parent_team_id"].(float64) != 99 {
		t.Fatalf("CreateTeam body = %+v", lastBody)
	}
	if err := c.SetOrgMembership(context.Background(), "acme", "alice", "owner"); err != nil {
		t.Fatalf("SetOrgMembership: %v", err)
	}
	if lastBody["role"] != "admin" {
		t.Fatalf("SetOrgMembership role = %+v", lastBody)
	}
	if err := c.SetTopics(context.Background(), "acme", "engine", []string{"Go", "CLI", "go"}); err != nil {
		t.Fatalf("SetTopics: %v", err)
	}
	names, ok := lastBody["names"].([]any)
	if !ok || len(names) != 2 || names[0] != "go" || names[1] != "cli" {
		t.Fatalf("SetTopics body should be normalized lowercase/dedup: %+v", lastBody)
	}
	if err := c.UpdateRepo(context.Background(), "acme", "engine", map[string]any{"description": "x", "archived": true}); err != nil {
		t.Fatalf("UpdateRepo: %v", err)
	}
	if lastBody["description"] != "x" || lastBody["archived"] != true {
		t.Fatalf("UpdateRepo body = %+v", lastBody)
	}
	if err := c.SetRepoTeamPermission(context.Background(), "acme", "engine", "sig-runtime", "maintain"); err != nil {
		t.Fatalf("SetRepoTeamPermission: %v", err)
	}
	if lastBody["permission"] != "maintain" {
		t.Fatalf("SetRepoTeamPermission body = %+v", lastBody)
	}
	if err := c.UpdateLabel(context.Background(), "acme", "engine", "bug", "d73a4a", "desc"); err != nil {
		t.Fatalf("UpdateLabel: %v", err)
	}
	if lastBody["color"] != "d73a4a" || lastBody["description"] != "desc" {
		t.Fatalf("UpdateLabel body = %+v", lastBody)
	}
	if _, hasNewName := lastBody["new_name"]; hasNewName {
		t.Fatalf("UpdateLabel should not send new_name: %+v", lastBody)
	}
}

func TestClientRetriesRateLimit429(t *testing.T) {
	var attempts int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&attempts, 1)
		if n == 1 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"message":"secondary rate limit"}`))
			return
		}
		_, _ = w.Write([]byte(`{"login":"alice"}`))
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	var user struct {
		Login string `json:"login"`
	}
	resp, err := c.do(context.Background(), http.MethodGet, "/user", nil, &user)
	if err != nil {
		t.Fatalf("expected retry to succeed: %v", err)
	}
	if resp.StatusCode != 200 || user.Login != "alice" || atomic.LoadInt32(&attempts) != 2 {
		t.Fatalf("attempts=%d status=%d user=%+v", attempts, resp.StatusCode, user)
	}
}
