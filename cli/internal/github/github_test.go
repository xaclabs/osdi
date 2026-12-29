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

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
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
		case r.URL.Path == "/orgs/acme" && r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`{"login":"acme","name":"Acme Org","description":"desc","blog":"https://acme.dev"}`))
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
		case r.URL.Path == "/repos/acme/engine/rulesets":
			_, _ = w.Write([]byte(`[]`))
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
	if err := c.CreateTeam(context.Background(), "acme", "new-team", "secret", "engineering", "New team"); err != nil {
		t.Fatalf("CreateTeam: %v", err)
	}
	if lastBody["name"] != "new-team" || lastBody["privacy"] != "secret" || lastBody["parent_team_id"].(float64) != 99 || lastBody["description"] != "New team" {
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

func TestClientReadLiveStateOrgProfileTeamDescriptionAndRulesets(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/orgs/acme":
			_, _ = w.Write([]byte(`{"login":"acme","name":"Acme Org","description":"Org desc","blog":"https://acme.dev"}`))
		case "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[{"id":1,"slug":"sig-runtime","name":"SIG Runtime","description":"Runtime team","privacy":"closed"}]`))
		case "/orgs/acme/teams/sig-runtime/members":
			_, _ = w.Write([]byte(`[]`))
		case "/orgs/acme/repos":
			_, _ = w.Write([]byte(`[{"name":"engine","full_name":"acme/engine","private":false,"has_issues":true}]`))
		case "/repos/acme/engine":
			_, _ = w.Write([]byte(`{"name":"engine","full_name":"acme/engine","private":false,"has_issues":true}`))
		case "/repos/acme/engine/teams":
			_, _ = w.Write([]byte(`[]`))
		case "/repos/acme/engine/labels":
			_, _ = w.Write([]byte(`[]`))
		case "/repos/acme/engine/rulesets":
			_, _ = w.Write([]byte(`[
				{"id":1,"name":"main","target":"branch","enforcement":"active"},
				{"id":2,"name":"legacy","target":"tag","enforcement":"disabled"}
			]`))
		case "/repos/acme/engine/rulesets/1":
			_, _ = w.Write([]byte(`{
				"id":1,"name":"main","target":"branch","enforcement":"active",
				"conditions":{"ref_name":{"include":["refs/heads/main","~DEFAULT_BRANCH"],"exclude":["refs/heads/tmp"]}},
				"bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"}],
				"rules":[
					{"type":"deletion"},
					{"type":"non_fast_forward"},
					{"type":"required_linear_history"},
					{"type":"required_signatures"},
					{"type":"pull_request","parameters":{"required_approving_review_count":2,"dismiss_stale_reviews_on_push":true,"require_code_owner_review":true,"require_last_push_approval":true,"required_review_thread_resolution":true}},
					{"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":true,"required_status_checks":[{"context":"test"},{"context":"build"}]}}
				]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	state, err := c.ReadLiveState(context.Background(), "acme", ManagedTargets{
		Repos: []string{"engine"}, Teams: []string{"sig-runtime"},
		RepoRulesets: map[string][]string{"engine": {"main"}},
	})
	if err != nil {
		t.Fatalf("ReadLiveState: %v", err)
	}
	if state.OrgProfile.Name != "Acme Org" || state.OrgProfile.Description != "Org desc" || state.OrgProfile.Blog != "https://acme.dev" {
		t.Fatalf("org profile = %+v", state.OrgProfile)
	}
	if state.OrgProfileUnavailable {
		t.Fatalf("org profile should be available")
	}
	if state.Teams["sig-runtime"].Description != "Runtime team" {
		t.Fatalf("team description = %+v", state.Teams["sig-runtime"])
	}
	repo := state.Repos["engine"]
	if repo.RulesetsUnavailable {
		t.Fatalf("rulesets should be available")
	}
	main, ok := repo.Rulesets["main"]
	if !ok || main.ID != 1 {
		t.Fatalf("main ruleset = %+v", repo.Rulesets)
	}
	rs := main.Ruleset
	if rs.Target != "branch" || rs.Enforcement != "active" || len(rs.Include) != 2 || rs.Include[0] != "refs/heads/main" || rs.Include[1] != "~DEFAULT_BRANCH" || rs.Exclude[0] != "refs/heads/tmp" {
		t.Fatalf("parsed ruleset fields wrong: %+v", rs)
	}
	if !rs.Rules.Deletion || !rs.Rules.NonFastForward || !rs.Rules.RequiredLinearHistory || !rs.Rules.RequiredSignatures {
		t.Fatalf("parsed boolean rules wrong: %+v", rs.Rules)
	}
	if rs.Rules.PullRequest == nil || rs.Rules.PullRequest.RequiredApprovingReviewCount != 2 || !rs.Rules.PullRequest.DismissStaleReviewsOnPush || !rs.Rules.PullRequest.RequireCodeOwnerReview || !rs.Rules.PullRequest.RequireLastPushApproval || !rs.Rules.PullRequest.RequiredReviewThreadResolution {
		t.Fatalf("parsed pull_request rule wrong: %+v", rs.Rules.PullRequest)
	}
	if rs.Rules.RequiredStatusChecks == nil || !rs.Rules.RequiredStatusChecks.StrictRequiredStatusChecksPolicy || strings.Join(rs.Rules.RequiredStatusChecks.Checks, ",") != "build,test" {
		t.Fatalf("parsed status checks wrong: %+v", rs.Rules.RequiredStatusChecks)
	}
	if len(rs.BypassActors) != 1 || rs.BypassActors[0].ActorType != "RepositoryRole" || rs.BypassActors[0].ActorID != 5 {
		t.Fatalf("parsed bypass actors wrong: %+v", rs.BypassActors)
	}
	if legacy, ok := repo.Rulesets["legacy"]; !ok || legacy.ID != 2 || legacy.Ruleset.Enforcement != "disabled" {
		t.Fatalf("unmanaged summary ruleset = %+v", repo.Rulesets)
	}
}

func TestClientReadLiveStateRulesetsForbiddenAndOrgProfileNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/orgs/acme":
			http.Error(w, `{"message":"Not Found"}`, http.StatusNotFound)
		case "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[]`))
		case "/orgs/acme/repos":
			_, _ = w.Write([]byte(`[{"name":"engine","full_name":"acme/engine","private":false}]`))
		case "/repos/acme/engine":
			_, _ = w.Write([]byte(`{"name":"engine","full_name":"acme/engine","private":false}`))
		case "/repos/acme/engine/teams", "/repos/acme/engine/labels":
			_, _ = w.Write([]byte(`[]`))
		case "/repos/acme/engine/rulesets":
			http.Error(w, `{"message":"Forbidden"}`, http.StatusForbidden)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	state, err := c.ReadLiveState(context.Background(), "acme", ManagedTargets{Repos: []string{"engine"}})
	if err != nil {
		t.Fatalf("403/404 must not fail ReadLiveState: %v", err)
	}
	if !state.Repos["engine"].RulesetsUnavailable {
		t.Fatalf("rulesets should be marked unavailable: %+v", state.Repos["engine"])
	}
	if len(state.Warnings) < 2 {
		t.Fatalf("expected warnings for org profile and rulesets, got %+v", state.Warnings)
	}
	joined := strings.Join(state.Warnings, " | ")
	if !strings.Contains(joined, "organization profile") || !strings.Contains(joined, "rulesets") {
		t.Fatalf("warnings missing details: %s", joined)
	}
}

func TestClientRulesetAndOrgProfileMutationPayloads(t *testing.T) {
	var mu sync.Mutex
	type call struct {
		method string
		path   string
		body   map[string]any
	}
	var calls []call
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		raw, _ := io.ReadAll(r.Body)
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &body)
		}
		mu.Lock()
		calls = append(calls, call{method: r.Method, path: r.URL.Path, body: body})
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	rs := osdiconfig.RepoRuleset{
		Name:        "main",
		Target:      "branch",
		Enforcement: "active",
		Include:     []string{"~DEFAULT_BRANCH"},
		Exclude:     []string{"refs/heads/tmp"},
		BypassActors: []osdiconfig.RulesetBypassActor{
			{ActorType: "Team", ActorID: 42, BypassMode: "pull_request"},
			{ActorType: "OrganizationAdmin", BypassMode: "always"},
		},
		Rules: osdiconfig.RulesetRules{
			Deletion:              true,
			NonFastForward:        true,
			RequiredLinearHistory: true,
			RequiredSignatures:    true,
			PullRequest: &osdiconfig.RulesetPullRequest{
				RequiredApprovingReviewCount:   2,
				DismissStaleReviewsOnPush:      true,
				RequireCodeOwnerReview:         true,
				RequireLastPushApproval:        true,
				RequiredReviewThreadResolution: true,
			},
			RequiredStatusChecks: &osdiconfig.RulesetStatusChecks{
				StrictRequiredStatusChecksPolicy: true,
				Checks:                           []string{"build", "test"},
			},
		},
	}
	if err := c.CreateRepoRuleset(context.Background(), "acme", "engine", rs); err != nil {
		t.Fatalf("CreateRepoRuleset: %v", err)
	}
	if err := c.UpdateRepoRuleset(context.Background(), "acme", "engine", 77, rs); err != nil {
		t.Fatalf("UpdateRepoRuleset: %v", err)
	}
	if err := c.UpdateOrgProfile(context.Background(), "acme", map[string]any{"name": "Acme", "blog": "https://acme.dev"}); err != nil {
		t.Fatalf("UpdateOrgProfile: %v", err)
	}
	if err := c.UpdateTeam(context.Background(), "acme", "sig-runtime", "secret", "", false, "Runtime team"); err != nil {
		t.Fatalf("UpdateTeam: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 4 {
		t.Fatalf("calls = %+v", calls)
	}
	if calls[0].method != http.MethodPost || calls[0].path != "/repos/acme/engine/rulesets" {
		t.Fatalf("create ruleset call = %+v", calls[0])
	}
	if calls[1].method != http.MethodPut || calls[1].path != "/repos/acme/engine/rulesets/77" {
		t.Fatalf("update ruleset call = %+v", calls[1])
	}
	body := calls[0].body
	if body["name"] != "main" || body["target"] != "branch" || body["enforcement"] != "active" {
		t.Fatalf("ruleset payload basics = %+v", body)
	}
	conditions := body["conditions"].(map[string]any)
	refName := conditions["ref_name"].(map[string]any)
	if inc := refName["include"].([]any); len(inc) != 1 || inc[0] != "~DEFAULT_BRANCH" {
		t.Fatalf("conditions include = %+v", refName)
	}
	actors := body["bypass_actors"].([]any)
	if len(actors) != 2 {
		t.Fatalf("bypass actors = %+v", actors)
	}
	firstActor := actors[0].(map[string]any)
	if firstActor["actor_type"] != "OrganizationAdmin" || firstActor["bypass_mode"] != "always" {
		t.Fatalf("actor canonical sort = %+v", actors)
	}
	secondActor := actors[1].(map[string]any)
	if secondActor["actor_type"] != "Team" || secondActor["actor_id"].(float64) != 42 || secondActor["bypass_mode"] != "pull_request" {
		t.Fatalf("team actor = %+v", secondActor)
	}
	rules := body["rules"].([]any)
	types := make([]string, 0, len(rules))
	byType := map[string]map[string]any{}
	for _, item := range rules {
		rule := item.(map[string]any)
		types = append(types, rule["type"].(string))
		byType[rule["type"].(string)] = rule
	}
	wantTypes := []string{"deletion", "non_fast_forward", "required_linear_history", "required_signatures", "pull_request", "required_status_checks"}
	if strings.Join(types, ",") != strings.Join(wantTypes, ",") {
		t.Fatalf("rule types = %v", types)
	}
	prParams := byType["pull_request"]["parameters"].(map[string]any)
	if prParams["required_approving_review_count"].(float64) != 2 || prParams["dismiss_stale_reviews_on_push"] != true || prParams["require_last_push_approval"] != true {
		t.Fatalf("pull_request parameters = %+v", prParams)
	}
	scParams := byType["required_status_checks"]["parameters"].(map[string]any)
	if scParams["strict_required_status_checks_policy"] != true {
		t.Fatalf("status checks strict = %+v", scParams)
	}
	checks := scParams["required_status_checks"].([]any)
	if len(checks) != 2 || checks[0].(map[string]any)["context"] != "build" || checks[1].(map[string]any)["context"] != "test" {
		t.Fatalf("status check contexts = %+v", checks)
	}
	if calls[2].method != http.MethodPatch || calls[2].path != "/orgs/acme" || calls[2].body["name"] != "Acme" || calls[2].body["blog"] != "https://acme.dev" {
		t.Fatalf("org profile call = %+v", calls[2])
	}
	if calls[3].method != http.MethodPatch || calls[3].path != "/orgs/acme/teams/sig-runtime" || calls[3].body["description"] != "Runtime team" || calls[3].body["privacy"] != "secret" {
		t.Fatalf("update team call = %+v", calls[3])
	}
}

func TestClientReadLiveStateOmittedMergeSettings(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/orgs/acme":
			_, _ = w.Write([]byte(`{"login":"acme","name":"Acme","description":"","blog":""}`))
		case "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[]`))
		case "/orgs/acme/repos":
			_, _ = w.Write([]byte(`[{"name":"engine","full_name":"acme/engine","private":false,"has_issues":true}]`))
		case "/repos/acme/engine":
			// Merge fields are null or absent: emulate a read-only cross-repo token.
			_, _ = w.Write([]byte(`{"name":"engine","full_name":"acme/engine","private":false,"description":"d","has_issues":true,"has_discussions":false,"has_wiki":false,"has_projects":false,"allow_squash_merge":null,"allow_merge_commit":null}`))
		case "/repos/acme/engine/teams", "/repos/acme/engine/labels", "/repos/acme/engine/rulesets":
			_, _ = w.Write([]byte(`[]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	state, err := c.ReadLiveState(context.Background(), "acme", ManagedTargets{Repos: []string{"engine"}})
	if err != nil {
		t.Fatalf("ReadLiveState: %v", err)
	}
	repo := state.Repos["engine"]
	for _, field := range []string{"allow_squash_merge", "allow_merge_commit", "allow_rebase_merge", "delete_branch_on_merge"} {
		if !repo.UnavailableSettings[field] {
			t.Fatalf("expected %s to be marked unavailable: %+v", field, repo.UnavailableSettings)
		}
	}
	if !repo.Settings.HasIssues {
		t.Fatalf("feature settings should still be read: %+v", repo.Settings)
	}
	joined := strings.Join(state.Warnings, " | ")
	if !strings.Contains(joined, "merge settings") || !strings.Contains(joined, "allow_squash_merge") {
		t.Fatalf("expected merge settings warning, got %q", joined)
	}
}

func TestClientReadLiveStateForbiddenTeamsMembersAndRepoTeamsDegrade(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/orgs/acme":
			_, _ = w.Write([]byte(`{"login":"acme","name":"Acme","description":"Org desc","blog":"https://acme.dev"}`))
		case "/orgs/acme/teams":
			http.Error(w, `{"message":"Forbidden"}`, http.StatusForbidden)
		case "/orgs/acme/repos":
			_, _ = w.Write([]byte(`[{"name":"engine","full_name":"acme/engine","private":false,"description":"d","has_issues":true}]`))
		case "/repos/acme/engine":
			_, _ = w.Write([]byte(`{"name":"engine","full_name":"acme/engine","private":false,"description":"d","homepage":"","topics":["go"],"archived":false,"has_issues":true,"has_discussions":false,"has_wiki":false,"has_projects":false,"allow_squash_merge":true,"allow_merge_commit":false,"allow_rebase_merge":true,"delete_branch_on_merge":true}`))
		case "/repos/acme/engine/teams":
			http.Error(w, `{"message":"Requires authentication"}`, http.StatusUnauthorized)
		case "/repos/acme/engine/labels":
			_, _ = w.Write([]byte(`[{"name":"bug","color":"D73A4A","description":"Bug"}]`))
		case "/repos/acme/engine/rulesets":
			_, _ = w.Write([]byte(`[{"id":1,"name":"main","target":"branch","enforcement":"active"}]`))
		case "/repos/acme/engine/rulesets/1":
			_, _ = w.Write([]byte(`{"id":1,"name":"main","target":"branch","enforcement":"active","rules":[{"type":"deletion"}]}`))
		case "/orgs/acme/members":
			http.Error(w, `{"message":"Forbidden"}`, http.StatusForbidden)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	state, err := c.ReadLiveState(context.Background(), "acme", ManagedTargets{
		Repos: []string{"engine"}, Teams: []string{"sig-runtime"}, IncludeOrgMember: true,
	})
	if err != nil {
		t.Fatalf("401/403 must not fail ReadLiveState: %v", err)
	}
	if !state.TeamsUnavailable {
		t.Fatalf("teams should be marked unavailable")
	}
	if !state.MembersUnavailable {
		t.Fatalf("members should be marked unavailable")
	}
	repo := state.Repos["engine"]
	if !repo.TeamsUnavailable {
		t.Fatalf("repo teams should be marked unavailable")
	}
	if repo.RulesetsUnavailable || len(repo.Rulesets) != 1 || repo.Rulesets["main"].ID != 1 {
		t.Fatalf("rulesets should still be read: unavailable=%v rulesets=%+v", repo.RulesetsUnavailable, repo.Rulesets)
	}
	if len(repo.Labels) != 1 || repo.Labels[0].Name != "bug" || repo.Labels[0].Color != "d73a4a" {
		t.Fatalf("labels should still be read: %+v", repo.Labels)
	}
	if !repo.Settings.AllowSquashMerge || repo.Settings.AllowMergeCommit || !repo.Settings.AllowRebaseMerge || !repo.Settings.DeleteBranchOnMerge {
		t.Fatalf("merge settings should still be read: %+v", repo.Settings)
	}
	joined := strings.Join(state.Warnings, " | ")
	for _, want := range []string{"teams", "team permissions", "organization members"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("warning missing %q: %s", want, joined)
		}
	}
}

func TestClientReadLiveStateTeamMembershipForbiddenDegrades(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/orgs/acme":
			_, _ = w.Write([]byte(`{"login":"acme","name":"Acme"}`))
		case "/orgs/acme/teams":
			_, _ = w.Write([]byte(`[{"id":1,"slug":"sig-runtime","name":"SIG","privacy":"closed"}]`))
		case "/orgs/acme/teams/sig-runtime/members":
			http.Error(w, `{"message":"Forbidden"}`, http.StatusForbidden)
		case "/orgs/acme/repos":
			_, _ = w.Write([]byte(`[]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := NewClient("tok", srv.URL)
	state, err := c.ReadLiveState(context.Background(), "acme", ManagedTargets{Teams: []string{"sig-runtime"}})
	if err != nil {
		t.Fatalf("forbidden team memberships must degrade gracefully: %v", err)
	}
	if !state.TeamsUnavailable {
		t.Fatalf("teams should be marked unavailable when memberships are forbidden")
	}
	joined := strings.Join(state.Warnings, " | ")
	if !strings.Contains(joined, "sig-runtime") || !strings.Contains(joined, "members") {
		t.Fatalf("warning missing team membership details: %s", joined)
	}
}
