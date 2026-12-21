package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordedRequest struct {
	Method string
	Path   string
	Query  string
	Auth   string
}

func newTestServer(t *testing.T, routes map[string]func(w http.ResponseWriter, r *http.Request)) (*httptest.Server, *[]recordedRequest, *sync.Mutex) {
	t.Helper()
	var mu sync.Mutex
	var recorded []recordedRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		recorded = append(recorded, recordedRequest{Method: r.Method, Path: r.URL.Path, Query: r.URL.RawQuery, Auth: r.Header.Get("Authorization")})
		mu.Unlock()
		handler, ok := routes[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv, &recorded, &mu
}

func TestPublicAPIClientAllEndpoints(t *testing.T) {
	routes := map[string]func(w http.ResponseWriter, r *http.Request){
		"/api/v1/meta": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"site_name":"Acme OSDI","public_url":"https://osdi.acme.dev","events_mode":"governance","generated_at":1,"orgs":[{"github_org":"acme-core","commit_sha":"abc123","pushed_at":1},{"github_org":"plugins","commit_sha":null,"pushed_at":null}]}`))
		},
		"/api/v1/orgs/acme-core": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"github_org":"acme-core","commit_sha":"abc123","pushed_at":1,"organization":{"display_name":"Acme"},"members":[{"key":"alice","name":"Alice","github_login":"alice-gh","identities":{"discord":"1"},"org_role":"owner"}],"groups":[{"key":"sig-runtime","kind":"sig","leads":["alice-gh"],"members":["bob-gh"]}],"repos":[{"name":"engine","full_name":"acme-core/engine","topics":["go"],"owner_groups":["sig-runtime"]}],"sources":[{"provider":"discord","name":"help","space_id":"1","channel_id":"2","kind":"forum"}],"labels":[]}`))
		},
		"/api/v1/threads": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"threads":[{"uri":"gh:acme-core/engine#1","kind":"issue","github_org":"acme-core","repo_full_name":"acme-core/engine","channel_id":null,"external_id":"1","number":1,"title":"Bug","body":"Body","state":"open","author_handle":"alice","author_github_login":"alice","is_bot":false,"labels":["bug"],"comment_count":2,"url":"https://github.com/acme-core/engine/issues/1","meta":null,"created_at":1700000000000,"updated_at":1700000001000,"closed_at":null}],"total":1,"query":{"q":null,"org":null,"repo":null,"kind":null,"state":null,"label":null,"author":null,"since":null},"limit":20,"offset":0}`))
		},
		"/api/v1/context": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"thread":{"uri":"gh:acme-core/engine#1","kind":"issue","github_org":"acme-core","repo_full_name":"acme-core/engine","channel_id":null,"external_id":"1","number":1,"title":"Bug","body":"Body","state":"open","author_handle":"alice","author_github_login":"alice","is_bot":false,"labels":["bug"],"comment_count":1,"url":"https://github.com/acme-core/engine/issues/1","meta":null,"created_at":1700000000000,"updated_at":1700000001000,"closed_at":null},"comments":[{"id":"c1","thread_uri":"gh:acme-core/engine#1","kind":"comment","author_handle":"bob","author_github_login":"bob","is_bot":false,"body":"Fixed","review_state":null,"is_answer":false,"url":null,"created_at":1700000002000,"updated_at":1700000002000}],"links":{"outbound":[{"from_uri":"gh:acme-core/engine#2","to_uri":"gh:acme-core/engine#1","relation":"fixes","detected_at":1}],"inbound":[]},"responsible_groups":[{"key":"sig-runtime","kind":"sig","description":"Runtime","leads":["alice"],"members":["bob"]}]}`))
		},
		"/api/v1/triage": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"generated_at":1,"unanswered_community":[{"uri":"discord:123","kind":"discord_post","title":"Help"}],"unlabeled_issues":[{"uri":"gh:acme-core/engine#3","kind":"issue","title":"Needs label"}],"pending_reviews":[{"uri":"gh:acme-core/engine#4","kind":"pr","title":"PR"}]}`))
		},
		"/api/v1/events": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"enabled":true,"mode":"governance","events":[{"id":"e1","source":"osdi","github_org":"acme-core","event_type":"config.pushed","repo_full_name":null,"actor":null,"target_uri":null,"summary":"pushed config","occurred_at":1700000000000}],"total":1,"limit":50,"offset":0}`))
		},
		"/api/v1/contributors": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"contributors":[{"github_login":"alice","is_bot":false,"avatar_url":null,"prs_opened":3,"prs_merged":5,"prs_reviewed":2,"issues_opened":1,"discussions_opened":0,"discussions_answered":0,"total_additions":10,"total_deletions":2,"first_seen_at":1,"last_active_at":2,"orgs":["acme-core"]}],"total":1,"limit":20,"offset":0,"org":"acme-core","include_bots":false}`))
		},
		"/api/v1/contributors/alice": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"login":"alice","found":true,"avatar_url":"https://avatars.example/alice","is_bot":false,"first_seen_at":1,"last_active_at":2,"totals":{"prs_opened":3,"prs_merged":5,"prs_reviewed":2,"issues_opened":1,"discussions_opened":0,"discussions_answered":0,"total_additions":10,"total_deletions":2},"orgs":[{"github_login":"alice","github_org":"acme-core","is_bot":false,"avatar_url":null,"prs_opened":3,"prs_merged":5,"prs_reviewed":2,"issues_opened":1,"discussions_opened":0,"discussions_answered":0,"total_additions":10,"total_deletions":2,"first_seen_at":1,"last_active_at":2,"updated_at":2,"role":"owner"}],"roles":[{"github_org":"acme-core","key":"alice","name":"Alice","org_role":"owner","bio":"Lead","identities":{}}],"recent":{"threads":[{"uri":"gh:acme-core/engine#1","kind":"pr","title":"Fix"}],"comments":[],"merged_prs":[{"thread_uri":"gh:acme-core/engine#1","github_org":"acme-core","repo_full_name":"acme-core/engine","title":"Fix","url":"https://github.com/acme-core/engine/pull/1","merged_at":1,"additions":1,"deletions":1,"changed_files":1,"review_count":1,"first_response_ms":1}]}}`))
		},
		"/api/v1/health": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(`{"ok":true,"generated_at":1700000000000,"site_name":"Acme","events_mode":"governance","d1":"ok","webhook_last_received_at":null,"org_configs":[],"sync_tasks":[],"errors":[]}`))
		},
	}
	srv, recorded, mu := newTestServer(t, routes)
	c := New(srv.URL + "/")
	ctx := context.Background()

	meta, err := c.GetMeta(ctx)
	if err != nil {
		t.Fatalf("GetMeta: %v", err)
	}
	if meta.SiteName != "Acme OSDI" || len(meta.Orgs) != 2 || meta.Orgs[0].GitHubOrg != "acme-core" || meta.Orgs[1].GitHubOrg != "plugins" {
		t.Fatalf("meta = %+v", meta)
	}

	org, err := c.GetOrg(ctx, "acme-core")
	if err != nil {
		t.Fatalf("GetOrg: %v", err)
	}
	if len(org.Members) != 1 || org.Members[0].GitHubLogin == nil || *org.Members[0].GitHubLogin != "alice-gh" || len(org.Groups) != 1 || len(org.Repos) != 1 || len(org.Sources) != 1 {
		t.Fatalf("org = %+v", org)
	}

	threads, err := c.ListThreads(ctx, ThreadParams{Q: "bug fix", Org: "acme-core", Repo: "engine", Kind: "issue", Source: "discord", State: "open", Since: "2025-01-01", Limit: 10, Offset: 5})
	if err != nil {
		t.Fatalf("ListThreads: %v", err)
	}
	if len(threads.Threads) != 1 || threads.Total != 1 || threads.Threads[0].URI != "gh:acme-core/engine#1" || threads.Threads[0].Labels[0] != "bug" || threads.Threads[0].IsBot {
		t.Fatalf("threads = %+v", threads)
	}
	foundList := false
	mu.Lock()
	for _, r := range *recorded {
		if r.Method == http.MethodGet && r.Path == "/api/v1/threads" {
			foundList = true
			q := r.Query
			for _, want := range []string{"q=bug+fix", "org=acme-core", "repo=engine", "kind=issue", "source=discord", "state=open", "since=2025-01-01", "limit=10", "offset=5"} {
				if !strings.Contains(q, want) {
					t.Fatalf("threads query %q missing %q", q, want)
				}
			}
			if r.Auth != "" {
				t.Fatalf("public API must not send Authorization header: %q", r.Auth)
			}
		}
	}
	mu.Unlock()
	if !foundList {
		t.Fatal("missing /api/v1/threads request")
	}

	cctx, err := c.GetContext(ctx, "gh:acme-core/engine#1")
	if err != nil {
		t.Fatalf("GetContext: %v", err)
	}
	links := cctx.AllLinks()
	if cctx.Thread.URI != "gh:acme-core/engine#1" || cctx.Thread.Title != "Bug" || len(cctx.Comments) != 1 || len(links) != 1 || len(cctx.ResponsibleGroups) != 1 || cctx.ResponsibleGroups[0].Key != "sig-runtime" {
		t.Fatalf("context = %+v", cctx)
	}
	mu.Lock()
	for _, r := range *recorded {
		if r.Path == "/api/v1/context" && !strings.Contains(r.Query, "uri=gh%3Aacme-core%2Fengine%231") {
			t.Fatalf("context query must URL-encode uri: %q", r.Query)
		}
	}
	mu.Unlock()

	triage, err := c.GetTriage(ctx, TriageParams{Org: "acme-core", Repo: "engine", Since: "48h", Unanswered: true, Limit: 5})
	if err != nil {
		t.Fatalf("GetTriage: %v", err)
	}
	if len(triage.UnansweredCommunity) != 1 || len(triage.UnlabeledIssues) != 1 || len(triage.PendingReviews) != 1 {
		t.Fatalf("triage = %+v", triage)
	}
	mu.Lock()
	for _, r := range *recorded {
		if r.Path == "/api/v1/triage" {
			for _, want := range []string{"org=acme-core", "repo=engine", "since=48h", "unanswered=true", "limit=5"} {
				if !strings.Contains(r.Query, want) {
					t.Fatalf("triage query %q missing %q", r.Query, want)
				}
			}
		}
	}
	mu.Unlock()

	events, err := c.GetEvents(ctx, EventsParams{Org: "acme-core", Type: "config.pushed", Since: "24h", Limit: 5, Offset: 10})
	if err != nil {
		t.Fatalf("GetEvents: %v", err)
	}
	if !events.Enabled || len(events.Events) != 1 || events.Events[0].EventType != "config.pushed" {
		t.Fatalf("events = %+v", events)
	}
	mu.Lock()
	for _, r := range *recorded {
		if r.Path == "/api/v1/events" {
			for _, want := range []string{"org=acme-core", "type=config.pushed", "since=24h", "limit=5", "offset=10"} {
				if !strings.Contains(r.Query, want) {
					t.Fatalf("events query %q missing %q", r.Query, want)
				}
			}
		}
	}
	mu.Unlock()

	contribs, err := c.ListContributors(ctx, ContributorsParams{Org: "acme-core", Q: "ali", IncludeBots: true, Limit: 5, Offset: 3})
	if err != nil {
		t.Fatalf("ListContributors: %v", err)
	}
	if len(contribs.Contributors) != 1 || contribs.Contributors[0].PRsMerged != 5 {
		t.Fatalf("contributors = %+v", contribs)
	}
	mu.Lock()
	for _, r := range *recorded {
		if r.Path == "/api/v1/contributors" {
			for _, want := range []string{"org=acme-core", "q=ali", "include_bots=true", "limit=5", "offset=3"} {
				if !strings.Contains(r.Query, want) {
					t.Fatalf("contributors query %q missing %q", r.Query, want)
				}
			}
			if strings.Contains(r.Query, "sort=") {
				t.Fatalf("dead sort parameter must not be sent: %q", r.Query)
			}
		}
	}
	mu.Unlock()

	detail, err := c.GetContributor(ctx, "Alice", "acme-core")
	if err != nil {
		t.Fatalf("GetContributor: %v", err)
	}
	if detail.Login != "alice" || !detail.Found || detail.Totals.PRsMerged != 5 || len(detail.Roles) != 1 || len(detail.Recent.MergedPRs) != 1 {
		t.Fatalf("contributor detail = %+v", detail)
	}

	health, err := c.GetHealth(ctx)
	if err != nil {
		t.Fatalf("GetHealth: %v", err)
	}
	if !health.Ok || health.SiteName != "Acme" || health.D1 != "ok" {
		t.Fatalf("health = %+v", health)
	}

	empty := New("")
	if _, err := empty.GetMeta(ctx); err == nil || !strings.Contains(err.Error(), "OSDI_ENDPOINT") {
		t.Fatalf("expected endpoint configuration error, got %v", err)
	}
}

func TestClientHTTPErrorAndStrictShapes(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/orgs/missing":
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":"org not found"}`))
		case "/api/v1/threads":
			// Legacy top-level array shape is no longer accepted.
			_, _ = w.Write([]byte(`[{"uri":"discord:1","kind":"discord_post","title":"Hello"}]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := New(srv.URL)
	_, err := c.GetOrg(context.Background(), "missing")
	if err == nil {
		t.Fatal("expected error for 404")
	}
	apiErr, ok := err.(*APIError)
	if !ok || apiErr.Status != 404 || !strings.Contains(apiErr.Error(), "org not found") {
		t.Fatalf("unexpected error: %T %v", err, err)
	}
	if _, err := c.ListThreads(context.Background(), ThreadParams{Q: "hello"}); err == nil {
		t.Fatal("expected strict decode error for legacy top-level array")
	}
}

func TestNormalizeSinceAt(t *testing.T) {
	now := time.Date(2026, 1, 10, 12, 0, 0, 0, time.UTC)
	cases := map[string]string{
		"14d":                  "2025-12-27T12:00:00Z",
		"48h":                  "2026-01-08T12:00:00Z",
		"30m":                  "2026-01-10T11:30:00Z",
		"1w":                   "2026-01-03T12:00:00Z",
		"2025-01-01":           "2025-01-01",
		"2026-01-09T00:00:00Z": "2026-01-09T00:00:00Z",
		"":                     "",
	}
	for in, want := range cases {
		if got := NormalizeSinceAt(in, now); got != want {
			t.Fatalf("NormalizeSinceAt(%q)=%q want %q", in, got, want)
		}
	}
}

func TestGeneratedTypesDecodeServerPayloads(t *testing.T) {
	var th Thread
	if err := json.Unmarshal([]byte(`{"uri":"u","labels":["a","b"],"is_bot":true,"repo_full_name":null,"number":42,"meta":null}`), &th); err != nil {
		t.Fatal(err)
	}
	if len(th.Labels) != 2 || !th.IsBot || th.Number == nil || *th.Number != 42 || th.RepoFullName != nil {
		t.Fatalf("thread decode = %+v", th)
	}
	var events EventsResponse
	if err := json.Unmarshal([]byte(`[]`), &events); err == nil {
		t.Fatal("legacy top-level events array must be rejected")
	}
}

// Realistic payload copied from packages/server/src/routes/public.ts
// (GET /api/v1/context).
const serverContextPayload = `{
  "thread": {
    "uri": "gh:acme-core/engine#42",
    "kind": "issue",
    "github_org": "acme-core",
    "repo_full_name": "acme-core/engine",
    "channel_id": null,
    "external_id": "42",
    "number": 42,
    "title": "Scheduler panic",
    "body": "Crash on startup",
    "state": "open",
    "author_handle": "alice-gh",
    "author_github_login": "alice-gh",
    "is_bot": false,
    "labels": ["bug", "priority/high"],
    "comment_count": 1,
    "url": "https://github.com/acme-core/engine/issues/42",
    "meta": null,
    "created_at": 1700000000000,
    "updated_at": 1700000001000,
    "closed_at": null
  },
  "comments": [
    {
      "id": "gh-ic:1",
      "thread_uri": "gh:acme-core/engine#42",
      "kind": "comment",
      "author_handle": "bob-gh",
      "author_github_login": "bob-gh",
      "is_bot": false,
      "body": "Looking into this",
      "review_state": null,
      "is_answer": false,
      "url": "https://github.com/acme-core/engine/issues/42#issuecomment-1",
      "created_at": 1700000002000,
      "updated_at": 1700000002000
    }
  ],
  "links": {
    "outbound": [
      {
        "from_uri": "gh:acme-core/engine#42",
        "to_uri": "gh:acme-core/engine#43",
        "relation": "mentions",
        "detected_at": 1700000003000
      }
    ],
    "inbound": [
      {
        "from_uri": "gh:acme-core/engine#41",
        "to_uri": "gh:acme-core/engine#42",
        "relation": "fixes",
        "detected_at": 1700000004000
      }
    ]
  },
  "responsible_groups": [
    {
      "key": "sig-runtime",
      "kind": "sig",
      "description": "Core runtime & scheduler",
      "leads": ["alice-gh"],
      "members": ["bob-gh"]
    },
    {
      "key": "sig-dx",
      "kind": "sig",
      "description": "Developer experience",
      "leads": ["carol-gh"],
      "members": []
    }
  ]
}`

func TestContextServerPayload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/context" {
			http.NotFound(w, r)
			return
		}
		if got := r.URL.Query().Get("uri"); got != "gh:acme-core/engine#42" {
			t.Errorf("uri query = %q", got)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(serverContextPayload))
	}))
	defer srv.Close()

	resp, err := New(srv.URL).GetContext(context.Background(), "gh:acme-core/engine#42")
	if err != nil {
		t.Fatalf("GetContext server payload: %v", err)
	}
	if resp.Thread.URI != "gh:acme-core/engine#42" || resp.Thread.Title != "Scheduler panic" {
		t.Fatalf("thread decode wrong: %+v", resp.Thread)
	}
	if len(resp.Comments) != 1 || resp.Comments[0].Body != "Looking into this" {
		t.Fatalf("comments = %+v", resp.Comments)
	}
	if len(resp.Links.Outbound) != 1 || len(resp.Links.Inbound) != 1 {
		t.Fatalf("links = %+v", resp.Links)
	}
	if resp.Links.Outbound[0].Relation != "mentions" || resp.Links.Outbound[0].ToURI != "gh:acme-core/engine#43" {
		t.Fatalf("outbound link = %+v", resp.Links.Outbound[0])
	}
	if resp.Links.Inbound[0].Relation != "fixes" || resp.Links.Inbound[0].FromURI != "gh:acme-core/engine#41" {
		t.Fatalf("inbound link = %+v", resp.Links.Inbound[0])
	}
	if len(resp.AllLinks()) != 2 {
		t.Fatalf("AllLinks = %+v", resp.AllLinks())
	}
	if len(resp.ResponsibleGroups) != 2 || resp.ResponsibleGroups[0].Key != "sig-runtime" || resp.ResponsibleGroups[1].Key != "sig-dx" {
		t.Fatalf("responsible_groups = %+v", resp.ResponsibleGroups)
	}
	if len(resp.ResponsibleGroups[1].Leads) != 1 || resp.ResponsibleGroups[1].Leads[0] != "carol-gh" {
		t.Fatalf("responsible group leads = %+v", resp.ResponsibleGroups[1])
	}
}

func TestTriageServerPayload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/triage" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
          "generated_at": 1700000000000,
          "unanswered_community": [
            {"uri":"discord:900","kind":"discord_post","github_org":"acme-core","repo_full_name":null,"channel_id":"555","external_id":"900","number":null,"title":"Help me","body":"Need help","state":"open","author_handle":"alice","author_github_login":null,"is_bot":false,"labels":[],"comment_count":0,"url":"https://discord.com/channels/1/900","meta":null,"created_at":1700000000000,"updated_at":1700000001000,"closed_at":null}
          ],
          "unlabeled_issues": [
            {"uri":"gh:acme-core/engine#3","kind":"issue","github_org":"acme-core","repo_full_name":"acme-core/engine","channel_id":null,"external_id":"3","number":3,"title":"Needs label","body":"Body","state":"open","author_handle":"alice-gh","author_github_login":"alice-gh","is_bot":false,"labels":[],"comment_count":0,"url":"https://github.com/acme-core/engine/issues/3","meta":null,"created_at":1700000000000,"updated_at":1700000001000,"closed_at":null}
          ],
          "pending_reviews": [
            {"uri":"gh:acme-core/engine#4","kind":"pr","github_org":"acme-core","repo_full_name":"acme-core/engine","channel_id":null,"external_id":"4","number":4,"title":"Pending PR","body":"Body","state":"open","author_handle":"bob-gh","author_github_login":"bob-gh","is_bot":false,"labels":[],"comment_count":0,"url":"https://github.com/acme-core/engine/pull/4","meta":null,"created_at":1700000000000,"updated_at":1700000001000,"closed_at":null}
          ]
        }`))
	}))
	defer srv.Close()

	resp, err := New(srv.URL).GetTriage(context.Background(), TriageParams{Org: "acme-core"})
	if err != nil {
		t.Fatalf("GetTriage: %v", err)
	}
	if len(resp.UnansweredCommunity) != 1 || resp.UnansweredCommunity[0].URI != "discord:900" {
		t.Fatalf("unanswered_community = %+v", resp.UnansweredCommunity)
	}
	if len(resp.UnlabeledIssues) != 1 || resp.UnlabeledIssues[0].URI != "gh:acme-core/engine#3" {
		t.Fatalf("unlabeled_issues = %+v", resp.UnlabeledIssues)
	}
	if len(resp.PendingReviews) != 1 || resp.PendingReviews[0].URI != "gh:acme-core/engine#4" {
		t.Fatalf("pending_reviews = %+v", resp.PendingReviews)
	}
}

const serverContributorPayload = `{
  "login": "alice",
  "found": true,
  "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4",
  "is_bot": false,
  "first_seen_at": 1700000000000,
  "last_active_at": 1700000009000,
  "totals": {
    "prs_opened": 3,
    "prs_merged": 2,
    "prs_reviewed": 5,
    "issues_opened": 1,
    "discussions_opened": 0,
    "discussions_answered": 2,
    "total_additions": 100,
    "total_deletions": 20
  },
  "orgs": [
    {
      "github_login": "alice",
      "github_org": "acme-core",
      "is_bot": false,
      "avatar_url": null,
      "prs_opened": 3,
      "prs_merged": 2,
      "prs_reviewed": 5,
      "issues_opened": 1,
      "discussions_opened": 0,
      "discussions_answered": 2,
      "total_additions": 100,
      "total_deletions": 20,
      "first_seen_at": 1700000000000,
      "last_active_at": 1700000009000,
      "updated_at": 1700000009000,
      "role": "owner"
    }
  ],
  "roles": [
    {
      "github_org": "acme-core",
      "key": "alice",
      "name": "Alice",
      "org_role": "owner",
      "bio": "Runtime lead",
      "identities": {"discord": "987654321098765432"}
    }
  ],
  "recent": {
    "threads": [
      {
        "uri": "gh:acme-core/engine#42",
        "kind": "issue",
        "github_org": "acme-core",
        "repo_full_name": "acme-core/engine",
        "channel_id": null,
        "external_id": "42",
        "number": 42,
        "title": "Scheduler panic",
        "body": "Crash on startup",
        "state": "open",
        "author_handle": "alice",
        "author_github_login": "alice",
        "is_bot": false,
        "labels": ["bug"],
        "comment_count": 0,
        "url": "https://github.com/acme-core/engine/issues/42",
        "meta": null,
        "created_at": 1700000000000,
        "updated_at": 1700000001000,
        "closed_at": null
      }
    ],
    "comments": [],
    "merged_prs": [
      {
        "thread_uri": "gh:acme-core/engine#7",
        "github_org": "acme-core",
        "repo_full_name": "acme-core/engine",
        "title": "Fix scheduler panic",
        "url": "https://github.com/acme-core/engine/pull/7",
        "merged_at": 1700000008000,
        "additions": 12,
        "deletions": 3,
        "changed_files": 2,
        "review_count": 1,
        "first_response_ms": 1000
      }
    ]
  }
}`

func TestContributorDetailServerPayload(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/contributors/alice" {
			http.NotFound(w, r)
			return
		}
		if got := r.URL.Query().Get("org"); got != "acme-core" {
			t.Errorf("org query = %q", got)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(serverContributorPayload))
	}))
	defer srv.Close()

	detail, err := New(srv.URL).GetContributor(context.Background(), "Alice", "acme-core")
	if err != nil {
		t.Fatalf("GetContributor server payload: %v", err)
	}
	if detail.Login != "alice" || !detail.Found || detail.IsBot {
		t.Fatalf("basic fields = %+v", detail)
	}
	if detail.AvatarURL == nil || *detail.AvatarURL != "https://avatars.githubusercontent.com/u/1?v=4" || detail.FirstSeenAt != 1700000000000 || detail.LastActiveAt != 1700000009000 {
		t.Fatalf("profile fields = %+v", detail)
	}
	if detail.Totals.PRsOpened != 3 || detail.Totals.PRsMerged != 2 || detail.Totals.PRsReviewed != 5 || detail.Totals.IssuesOpened != 1 ||
		detail.Totals.DiscussionsOpened != 0 || detail.Totals.DiscussionsAnswered != 2 || detail.Totals.TotalAdditions != 100 || detail.Totals.TotalDeletions != 20 {
		t.Fatalf("totals mapping failed: %+v", detail.Totals)
	}
	if len(detail.Orgs) != 1 {
		t.Fatalf("orgs = %+v", detail.Orgs)
	}
	org := detail.Orgs[0]
	if org.GitHubLogin != "alice" || org.GitHubOrg != "acme-core" || org.PRsMerged != 2 || org.PRsReviewed != 5 ||
		org.Role == nil || *org.Role != "owner" || org.UpdatedAt != 1700000009000 || org.TotalAdditions != 100 {
		t.Fatalf("org breakdown mapping failed: %+v", org)
	}
	if len(detail.Roles) != 1 {
		t.Fatalf("roles = %+v", detail.Roles)
	}
	role := detail.Roles[0]
	if role.OrgRole != "owner" || role.GitHubOrg != "acme-core" || role.Key != "alice" || role.Name == nil || *role.Name != "Alice" ||
		role.Bio == nil || *role.Bio != "Runtime lead" || role.Identities["discord"] != "987654321098765432" {
		t.Fatalf("role mapping failed: %+v", role)
	}
	if len(detail.Recent.Threads) != 1 || detail.Recent.Threads[0].URI != "gh:acme-core/engine#42" {
		t.Fatalf("recent threads = %+v", detail.Recent.Threads)
	}
	if len(detail.Recent.MergedPRs) != 1 || detail.Recent.MergedPRs[0].ThreadURI != "gh:acme-core/engine#7" {
		t.Fatalf("recent merged prs = %+v", detail.Recent.MergedPRs)
	}
}
