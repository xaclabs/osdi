package backfill

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

func TestBuildBatchesThreadAndCommentLimits(t *testing.T) {
	org := "acme-core"
	var threads []ThreadRecord
	var comments []CommentRecord
	for i := 0; i < 60; i++ {
		uri := fmt.Sprintf("gh:acme-core/engine#%d", i+1)
		threads = append(threads, ThreadRecord{URI: uri, Title: "t", Kind: "issue", GitHubOrg: org})
		for j := 0; j < 4; j++ {
			comments = append(comments, CommentRecord{
				ID: fmt.Sprintf("c-%d-%d", i, j), ThreadURI: uri, Body: "body",
			})
		}
	}
	batches := BuildBatches(org, threads, comments)
	if len(batches) == 0 {
		t.Fatal("expected batches")
	}
	seenThread := map[string]int{}
	seenComment := map[string]int{}
	for i, b := range batches {
		if b.Org != org {
			t.Fatalf("batch %d org = %q", i, b.Org)
		}
		if b.Recompute {
			t.Fatalf("batch %d must carry recompute=false", i)
		}
		if b.Mode != "ingest" {
			t.Fatalf("batch %d mode = %q, want ingest", i, b.Mode)
		}
		if len(b.Threads) > MaxThreadsPerBatch {
			t.Fatalf("batch %d has %d threads (>25)", i, len(b.Threads))
		}
		if len(b.Comments) > MaxCommentsPerBatch {
			t.Fatalf("batch %d has %d comments (>100)", i, len(b.Comments))
		}
		for _, th := range b.Threads {
			seenThread[th.URI]++
		}
		for _, c := range b.Comments {
			seenComment[c.ID]++
		}
	}
	if len(seenThread) != 60 {
		t.Fatalf("covered %d threads, want 60", len(seenThread))
	}
	for uri, n := range seenThread {
		if n != 1 {
			t.Fatalf("thread %s sent %d times", uri, n)
		}
	}
	if len(seenComment) != 240 {
		t.Fatalf("covered %d comments, want 240", len(seenComment))
	}
	for id, n := range seenComment {
		if n != 1 {
			t.Fatalf("comment %s sent %d times", id, n)
		}
	}
	if len(batches[0].Threads) == 0 || len(batches[0].Threads) > 25 {
		t.Fatalf("first batch thread count = %d", len(batches[0].Threads))
	}
}

func TestBuildBatchesSingleThreadHugeCommentsAndLeftovers(t *testing.T) {
	uri := "gh:acme/engine#1"
	var comments []CommentRecord
	for i := 0; i < 250; i++ {
		comments = append(comments, CommentRecord{ID: fmt.Sprintf("c%d", i), ThreadURI: uri})
	}
	for i := 0; i < 130; i++ {
		comments = append(comments, CommentRecord{ID: fmt.Sprintf("u%d", i), ThreadURI: "gh:acme/engine#999"})
	}
	batches := BuildBatches("acme", []ThreadRecord{{URI: uri}}, comments)
	if batches[0].Threads == nil || len(batches[0].Threads) != 1 || len(batches[0].Comments) != 100 {
		t.Fatalf("first batch should carry thread + 100 comments: %+v", batches[0])
	}
	totalComments := 0
	for i, b := range batches {
		if len(b.Threads) > 25 || len(b.Comments) > 100 {
			t.Fatalf("batch %d exceeds limits: %d threads, %d comments", i, len(b.Threads), len(b.Comments))
		}
		if i > 0 && len(b.Threads) != 0 {
			t.Fatalf("follow-up batch %d unexpectedly repeats threads", i)
		}
		totalComments += len(b.Comments)
	}
	if totalComments != 380 {
		t.Fatalf("comment coverage = %d, want 380", totalComments)
	}
	if got := BuildBatches("acme", nil, nil); len(got) != 0 {
		t.Fatalf("empty input should produce no batches: %+v", got)
	}
}

func TestBuildBatchesWireMatchesServerIngestSchema(t *testing.T) {
	number := 42
	threads := []ThreadRecord{{
		URI:               "gh:acme-core/engine#42",
		Kind:              "pr",
		GitHubOrg:         "acme-core",
		RepoFullName:      "acme-core/engine",
		ExternalID:        "42",
		Number:            &number,
		Title:             "Scheduler panic",
		Body:              "Crash on startup",
		State:             "merged",
		AuthorHandle:      "alice-gh",
		AuthorGitHubLogin: "alice-gh",
		IsBot:             false,
		Labels:            []string{"bug"},
		CommentCount:      1,
		URL:               "https://github.com/acme-core/engine/issues/42",
		ContentHash:       ContentHash("Scheduler panic"),
		CreatedAt:         1700000000000,
		UpdatedAt:         1700000001000,
		PrDetails: &PrDetailsRecord{
			AuthorLogin: "alice-gh", IsDraft: false, Merged: true,
			MergedBy: "maintainer", Additions: 12, Deletions: 3, ChangedFiles: 2,
			HeadRef: "feature", BaseRef: "main",
		},
	}}
	comments := []CommentRecord{{
		ID:                "gh-ic:1",
		ThreadURI:         "gh:acme-core/engine#42",
		Kind:              "comment",
		AuthorHandle:      "bob-gh",
		AuthorGitHubLogin: "bob-gh",
		IsBot:             false,
		Body:              "Looking into this",
		ContentHash:       ContentHash("Looking into this"),
		CreatedAt:         1700000002000,
		UpdatedAt:         1700000002000,
	}}
	batches := BuildBatches("acme-core", threads, comments)
	if len(batches) != 1 {
		t.Fatalf("expected 1 batch, got %d", len(batches))
	}
	raw, err := json.Marshal(batches[0])
	if err != nil {
		t.Fatalf("marshal batch: %v", err)
	}
	var wire map[string]any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatalf("unmarshal wire batch: %v", err)
	}
	if wire["mode"] != "ingest" || wire["org"] != "acme-core" || wire["recompute"] != false {
		t.Fatalf("wire batch top-level mismatch: %s", raw)
	}
	if _, legacy := wire["github_org"]; legacy {
		t.Fatalf("top-level github_org should not be sent: %s", raw)
	}
	wt := wire["threads"].([]any)[0].(map[string]any)
	if wt["uri"] != "gh:acme-core/engine#42" || wt["github_org"] != "acme-core" || wt["repo_full_name"] != "acme-core/engine" ||
		wt["author_github_login"] != "alice-gh" || wt["title"] != "Scheduler panic" {
		t.Fatalf("wire thread = %+v", wt)
	}
	pd, ok := wt["pr_details"].(map[string]any)
	if !ok || pd["merged"] != true || pd["additions"].(float64) != 12 || pd["deletions"].(float64) != 3 ||
		pd["changed_files"].(float64) != 2 || pd["merged_by"] != "maintainer" || pd["head_ref"] != "feature" || pd["base_ref"] != "main" {
		t.Fatalf("wire pr_details = %+v", wt["pr_details"])
	}
	wc := wire["comments"].([]any)[0].(map[string]any)
	if wc["id"] != "gh-ic:1" || wc["thread_uri"] != "gh:acme-core/engine#42" || wc["body"] != "Looking into this" {
		t.Fatalf("wire comment = %+v", wc)
	}

	recompute := BatchRequest{
		Org: "acme-core", Mode: "recompute", Recompute: true,
		Targets: &RecomputeTargets{
			Contributors: []RecomputeContributor{{GitHubLogin: "alice", GitHubOrg: "acme-core"}},
			Days:         []RecomputeDay{{Day: "2025-01-01", GitHubOrg: "acme-core"}},
		},
	}
	rawRecompute, _ := json.Marshal(recompute)
	var rw map[string]any
	_ = json.Unmarshal(rawRecompute, &rw)
	if rw["mode"] != "recompute" || rw["org"] != "acme-core" || rw["recompute"] != true {
		t.Fatalf("recompute wire mismatch: %s", rawRecompute)
	}
	targets := rw["targets"].(map[string]any)
	if len(targets["contributors"].([]any)) != 1 || len(targets["days"].([]any)) != 1 {
		t.Fatalf("recompute targets wire mismatch: %s", rawRecompute)
	}
}

func TestCheckpointSaveLoadIsSlim(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "cp.json")
	cp := &Checkpoint{
		Org: "acme", Since: "2025-01-01", GitHubCursor: "cur", GitHubPhase: "issues",
		TouchedLogins: []string{"alice"}, TouchedDays: []string{"2025-01-01"},
		DiscordSources: map[string]DiscordSourceState{"discord:1:2": {CompletedThreads: []string{"900"}}},
	}
	if err := SaveCheckpoint(path, cp); err != nil {
		t.Fatalf("SaveCheckpoint: %v", err)
	}
	loaded, err := LoadCheckpoint(path)
	if err != nil {
		t.Fatalf("LoadCheckpoint: %v", err)
	}
	if loaded.Org != "acme" || loaded.GitHubCursor != "cur" || loaded.UpdatedAt == 0 || len(loaded.TouchedLogins) != 1 {
		t.Fatalf("loaded checkpoint = %+v", loaded)
	}
	raw, _ := os.ReadFile(path)
	for _, forbidden := range []string{"pending_batches", "content_hash", `"threads":`, `"comments":`} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("slim checkpoint must not contain %q:\n%s", forbidden, raw)
		}
	}
}

func makeIssueNode(num int) map[string]any {
	created := "2025-02-01T10:00:00Z"
	updated := "2025-02-02T10:00:00Z"
	return map[string]any{
		"__typename": "Issue",
		"id":         fmt.Sprintf("I_%d", num),
		"number":     num,
		"title":      fmt.Sprintf("Issue %d", num),
		"body":       "Body text",
		"state":      "OPEN",
		"createdAt":  created,
		"updatedAt":  updated,
		"closedAt":   nil,
		"url":        fmt.Sprintf("https://github.com/acme-core/engine/issues/%d", num),
		"author":     map[string]any{"login": fmt.Sprintf("User%d", num)},
		"repository": map[string]any{"name": "engine", "nameWithOwner": "Acme-Core/Engine"},
		"labels":     map[string]any{"nodes": []any{map[string]any{"name": "bug"}}},
		"comments": map[string]any{"nodes": []any{
			map[string]any{
				"id": fmt.Sprintf("IC_%d", num), "body": "comment", "createdAt": created, "updatedAt": updated,
				"url":    fmt.Sprintf("https://github.com/acme-core/engine/issues/%d#issuecomment-1", num),
				"author": map[string]any{"login": "Reviewer"},
			},
		}},
	}
}

func TestRunnerBackfillBatchesResumeAndChunkedRecompute(t *testing.T) {
	var mu sync.Mutex
	failSecondBatchAttempt := 0
	issueCursors := []string{}
	discussionQueries := 0
	attempts := []BatchRequest{}
	successful := []BatchRequest{}
	successfulRaw := []map[string]any{}
	successBatchReq := 0

	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/graphql" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer gh-test-token" {
			t.Errorf("unexpected GitHub auth header: %q", r.Header.Get("Authorization"))
		}
		var body struct {
			Query     string         `json:"query"`
			Variables map[string]any `json:"variables"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode graphql body: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(body.Query, "type: DISCUSSION") {
			mu.Lock()
			discussionQueries++
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"search": map[string]any{
					"issueCount": 0,
					"pageInfo":   map[string]any{"hasNextPage": false, "endCursor": ""},
					"nodes":      []any{},
				}},
			})
			return
		}
		cursor, _ := body.Variables["cursor"].(string)
		q, _ := body.Variables["q"].(string)
		if !strings.Contains(q, "org:acme-core") || !strings.Contains(q, "repo:acme-core/engine") || !strings.Contains(q, "updated:>=2025-01-01") {
			t.Errorf("unexpected search qualifier: %q", q)
		}
		mu.Lock()
		issueCursors = append(issueCursors, cursor)
		mu.Unlock()
		if cursor == "" {
			var nodes []any
			for i := 1; i <= 28; i++ {
				nodes = append(nodes, makeIssueNode(i))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"search": map[string]any{
					"issueCount": 30,
					"pageInfo":   map[string]any{"hasNextPage": true, "endCursor": "cursor-page-1"},
					"nodes":      nodes,
				}},
			})
			return
		}
		if cursor == "cursor-page-1" {
			nodes := []any{makeIssueNode(29), makeIssueNode(30)}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"search": map[string]any{
					"issueCount": 30,
					"pageInfo":   map[string]any{"hasNextPage": false, "endCursor": "cursor-page-2"},
					"nodes":      nodes,
				}},
			})
			return
		}
		http.Error(w, "unexpected cursor", http.StatusBadRequest)
	}))
	defer ghSrv.Close()

	batchSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/internal/ingest/batch" {
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodPost {
			t.Errorf("batch method = %s", r.Method)
		}
		if r.Header.Get("Authorization") != "Bearer admin-secret" {
			t.Errorf("batch auth = %q", r.Header.Get("Authorization"))
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read batch body: %v", err)
		}
		var b BatchRequest
		if err := json.Unmarshal(raw, &b); err != nil {
			t.Errorf("decode batch: %v", err)
		}
		var rawMap map[string]any
		if err := json.Unmarshal(raw, &rawMap); err != nil {
			t.Errorf("decode raw batch map: %v", err)
		}
		mu.Lock()
		attempts = append(attempts, b)
		successBatchReq++
		shouldFail := failSecondBatchAttempt == 1 && b.Mode == "ingest" && successBatchReq == 2
		mu.Unlock()
		if shouldFail {
			http.Error(w, `{"error":"injected failure"}`, http.StatusInternalServerError)
			return
		}
		mu.Lock()
		successful = append(successful, b)
		successfulRaw = append(successfulRaw, rawMap)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer batchSrv.Close()

	cpPath := filepath.Join(t.TempDir(), "checkpoint.json")
	cfg := Config{
		Org:                   "acme-core",
		Since:                 "2025-01-01",
		Repo:                  "engine",
		Endpoint:              batchSrv.URL,
		Token:                 "admin-secret",
		GitHubToken:           "gh-test-token",
		GitHubGraphQLEndpoint: ghSrv.URL + "/graphql",
		CheckpointPath:        cpPath,
	}
	runner, err := NewRunner(cfg)
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	mu.Lock()
	failSecondBatchAttempt = 1
	mu.Unlock()
	if _, err := runner.Run(context.Background(), nil); err == nil {
		t.Fatal("expected injected failure on second batch")
	}
	rawCP, err := os.ReadFile(cpPath)
	if err != nil {
		t.Fatalf("checkpoint not written: %v", err)
	}
	if strings.Contains(string(rawCP), "pending_batches") || strings.Contains(string(rawCP), "content_hash") {
		t.Fatalf("checkpoint stored batch payloads:\n%s", rawCP)
	}
	cpMid, err := LoadCheckpoint(cpPath)
	if err != nil {
		t.Fatalf("LoadCheckpoint mid: %v", err)
	}
	if cpMid.GitHubCursor != "" || cpMid.GitHubDone {
		t.Fatalf("failed page must not advance cursor: %+v", cpMid)
	}

	// Reset captured success state, then resume; the uncommitted page is
	// refetched idempotently and processing completes.
	mu.Lock()
	failSecondBatchAttempt = 0
	successBatchReq = 0
	attempts = nil
	successful = nil
	successfulRaw = nil
	issueCursors = nil
	mu.Unlock()
	cfg.Resume = true
	runner2, err := NewRunner(cfg)
	if err != nil {
		t.Fatalf("NewRunner resume: %v", err)
	}
	cp, err := runner2.Run(context.Background(), nil)
	if err != nil {
		t.Fatalf("resume Run: %v", err)
	}
	if !cp.GitHubDone || !cp.RecomputeDone {
		t.Fatalf("resume did not finish: %+v", cp)
	}
	if len(cp.GitHubWindows) != 0 || cp.GitHubCursor != "" {
		t.Fatalf("resume left cursor/window state: %+v", cp)
	}

	mu.Lock()
	cursors := append([]string{}, issueCursors...)
	success := append([]BatchRequest{}, successful...)
	successRaw := append([]map[string]any{}, successfulRaw...)
	discQueries := discussionQueries
	mu.Unlock()
	if len(cursors) < 2 || cursors[0] != "" || cursors[1] != "cursor-page-1" {
		t.Fatalf("graphql cursors = %v, want initial then cursor-page-1", cursors)
	}
	if discQueries == 0 {
		t.Fatal("expected a GraphQL discussions query")
	}

	threadSeen := map[string]int{}
	commentSeen := map[string]int{}
	var ingestCount, recomputeCount int
	recomputeContrib := map[string]bool{}
	for i := range success {
		b := success[i]
		if b.Mode == "recompute" {
			recomputeCount++
			if !b.Recompute || b.Org != "acme-core" || b.Targets == nil {
				t.Fatalf("bad recompute batch: %+v", b)
			}
			if len(b.Targets.Contributors) > MaxRecomputeTargets || len(b.Targets.Days) > MaxRecomputeTargets {
				t.Fatalf("recompute targets exceed limit: %+v", b.Targets)
			}
			if len(b.Targets.Contributors) == 0 && len(b.Targets.Days) == 0 {
				t.Fatalf("empty targets would trigger unbounded recompute: %+v", b)
			}
			for _, c := range b.Targets.Contributors {
				recomputeContrib[c.GitHubLogin] = true
			}
			rawMap := successRaw[i]
			if _, has := rawMap["threads"]; has {
				t.Fatalf("recompute must not carry threads: %+v", rawMap)
			}
			targets, ok := rawMap["targets"].(map[string]any)
			if !ok {
				t.Fatalf("recompute wire missing targets: %+v", rawMap)
			}
			if _, has := targets["days"]; !has {
				t.Fatalf("recompute wire missing days key: %+v", targets)
			}
			continue
		}
		ingestCount++
		if b.Mode != "ingest" || b.Recompute {
			t.Fatalf("batch %d wrong mode/recompute: mode=%q recompute=%v", i, b.Mode, b.Recompute)
		}
		if b.Org != "acme-core" {
			t.Fatalf("batch %d org = %q, want acme-core", i, b.Org)
		}
		rawMap := successRaw[i]
		if rawMap["mode"] != "ingest" || rawMap["org"] != "acme-core" || rawMap["recompute"] != false {
			t.Fatalf("batch %d wire JSON does not match server schema: %+v", i, rawMap)
		}
		if len(b.Threads) > 25 || len(b.Comments) > 100 {
			t.Fatalf("batch %d exceeds limits", i)
		}
		for _, th := range b.Threads {
			threadSeen[th.URI]++
		}
		for _, c := range b.Comments {
			commentSeen[c.ID]++
		}
	}
	if len(threadSeen) != 30 || len(commentSeen) != 30 {
		t.Fatalf("covered %d threads / %d comments, want 30/30", len(threadSeen), len(commentSeen))
	}
	for uri, n := range threadSeen {
		if n != 1 {
			t.Fatalf("thread %s sent %d times in resumed run", uri, n)
		}
	}
	if ingestCount < 3 || recomputeCount < 1 {
		t.Fatalf("ingest=%d recompute=%d", ingestCount, recomputeCount)
	}
	// 30 issue authors + the comment author ("reviewer") = 31 unique touched logins.
	if len(recomputeContrib) != 31 {
		t.Fatalf("recompute contributors covered %d, want 31", len(recomputeContrib))
	}
	if recomputeCount < 2 {
		t.Fatalf("expected chunked recompute requests for 31 contributors, got %d", recomputeCount)
	}
	if success[len(success)-1].Mode != "recompute" {
		t.Fatalf("recompute must be the final request")
	}
	lastRaw := successRaw[len(successRaw)-1]
	if lastRaw["mode"] != "recompute" || lastRaw["recompute"] != true {
		t.Fatalf("recompute wire mismatch: %+v", lastRaw)
	}

	finalRaw, _ := os.ReadFile(cpPath)
	if strings.Contains(string(finalRaw), "pending_batches") {
		t.Fatalf("final checkpoint contains pending batches:\n%s", finalRaw)
	}
	finalCP, err := LoadCheckpoint(cpPath)
	if err != nil {
		t.Fatalf("LoadCheckpoint final: %v", err)
	}
	if !finalCP.RecomputeDone || !finalCP.GitHubDone || finalCP.BatchesSent < 3 {
		t.Fatalf("final checkpoint = %+v", finalCP)
	}
	if len(finalCP.TouchedLogins) != 31 {
		t.Fatalf("touched logins = %d, want 31", len(finalCP.TouchedLogins))
	}
	lastIssueThread := success[0].Threads[0]
	if !strings.HasPrefix(lastIssueThread.URI, "gh:acme-core/engine#") || lastIssueThread.Kind != "issue" || lastIssueThread.RepoFullName != "acme-core/engine" {
		t.Fatalf("unexpected normalized thread: %+v", lastIssueThread)
	}
}

func TestRunnerPrDetailsCommentsPaginationAndDiscussions(t *testing.T) {
	var mu sync.Mutex
	var seenCommentsPage, seenReviewsPage bool
	batches := []BatchRequest{}
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Query     string         `json:"query"`
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(body.Query, "type: DISCUSSION") {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": map[string]any{"search": map[string]any{
					"issueCount": 1,
					"pageInfo":   map[string]any{"hasNextPage": false, "endCursor": ""},
					"nodes": []any{map[string]any{
						"__typename": "Discussion", "id": "D_1", "number": 7,
						"title": "Discussion title", "body": "Discussion body", "state": "OPEN",
						"createdAt": "2025-02-01T10:00:00Z", "updatedAt": "2025-02-02T10:00:00Z",
						"url":        "https://github.com/acme-core/engine/discussions/7",
						"author":     map[string]any{"login": "Alice"},
						"repository": map[string]any{"name": "engine", "nameWithOwner": "Acme-Core/Engine"},
						"labels":     map[string]any{"nodes": []any{map[string]any{"name": "question"}}},
						"comments": map[string]any{"pageInfo": map[string]any{"hasNextPage": false, "endCursor": ""}, "nodes": []any{
							map[string]any{"id": "DC_1", "body": "answer", "isAnswer": true, "createdAt": "2025-02-01T11:00:00Z", "updatedAt": "2025-02-01T11:00:00Z", "url": "https://github.com/acme-core/engine/discussions/7#discussioncomment-1", "author": map[string]any{"login": "Bob"}},
						}},
					}},
				}},
			})
			return
		}
		if strings.Contains(body.Query, "node(id: $id)") {
			if strings.Contains(body.Query, "reviews(first: 50, after:") {
				mu.Lock()
				seenReviewsPage = true
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"node": map[string]any{"reviews": map[string]any{
					"pageInfo": map[string]any{"hasNextPage": false, "endCursor": ""},
					"nodes":    []any{map[string]any{"id": "REV_2", "state": "COMMENTED", "body": "review 2", "createdAt": "2025-02-02T09:00:00Z", "submittedAt": "2025-02-02T09:00:00Z", "url": "https://github.com/acme-core/engine/pull/1#pullrequestreview-2", "author": map[string]any{"login": "Carol"}}},
				}}}})
				return
			}
			mu.Lock()
			seenCommentsPage = true
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"node": map[string]any{"comments": map[string]any{
				"pageInfo": map[string]any{"hasNextPage": false, "endCursor": ""},
				"nodes":    []any{map[string]any{"id": "IC_2", "body": "second comment", "createdAt": "2025-02-02T08:00:00Z", "updatedAt": "2025-02-02T08:00:00Z", "url": "https://github.com/acme-core/engine/pull/1#issuecomment-2", "author": map[string]any{"login": "Dave"}}},
			}}}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]any{"search": map[string]any{
				"issueCount": 1,
				"pageInfo":   map[string]any{"hasNextPage": false, "endCursor": ""},
				"nodes": []any{map[string]any{
					"__typename": "PullRequest", "id": "PR_1", "number": 1,
					"title": "Fix scheduler", "body": "PR body", "state": "MERGED",
					"createdAt": "2025-02-01T10:00:00Z", "updatedAt": "2025-02-02T10:00:00Z",
					"mergedAt": "2025-02-02T10:00:00Z", "merged": true, "isDraft": false,
					"additions": 42, "deletions": 7, "changedFiles": 5,
					"headRefName": "fix/scheduler", "baseRefName": "main",
					"mergedBy":   map[string]any{"login": "Maintainer"},
					"url":        "https://github.com/acme-core/engine/pull/1",
					"author":     map[string]any{"login": "Alice"},
					"repository": map[string]any{"name": "engine", "nameWithOwner": "Acme-Core/Engine"},
					"labels":     map[string]any{"nodes": []any{map[string]any{"name": "bug"}}},
					"comments": map[string]any{
						"pageInfo": map[string]any{"hasNextPage": true, "endCursor": "comments-cursor"},
						"nodes":    []any{map[string]any{"id": "IC_1", "body": "first comment", "createdAt": "2025-02-01T11:00:00Z", "updatedAt": "2025-02-01T11:00:00Z", "url": "https://github.com/acme-core/engine/pull/1#issuecomment-1", "author": map[string]any{"login": "Bob"}}},
					},
					"reviews": map[string]any{
						"pageInfo": map[string]any{"hasNextPage": true, "endCursor": "reviews-cursor"},
						"nodes":    []any{map[string]any{"id": "REV_1", "state": "APPROVED", "body": "lgtm", "createdAt": "2025-02-02T07:00:00Z", "submittedAt": "2025-02-02T07:00:00Z", "url": "https://github.com/acme-core/engine/pull/1#pullrequestreview-1", "author": map[string]any{"login": "Carol"}}},
					},
				}},
			}},
		})
	}))
	defer ghSrv.Close()

	batchSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b BatchRequest
		_ = json.NewDecoder(r.Body).Decode(&b)
		mu.Lock()
		batches = append(batches, b)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer batchSrv.Close()

	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: batchSrv.URL, Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: ghSrv.URL + "/graphql",
		CheckpointPath:        filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := runner.Run(context.Background(), nil); err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !seenCommentsPage || !seenReviewsPage {
		t.Fatalf("pagination pages not fetched: comments=%v reviews=%v", seenCommentsPage, seenReviewsPage)
	}
	var pr, discussion *ThreadRecord
	var prComments, discComments []CommentRecord
	var prDetailsRaw map[string]any
	for i := range batches {
		for j := range batches[i].Threads {
			th := batches[i].Threads[j]
			copyTh := th
			switch th.Kind {
			case "pr":
				pr = &copyTh
				prComments = append(prComments, batches[i].Comments...)
				raw, _ := json.Marshal(th)
				var m map[string]any
				_ = json.Unmarshal(raw, &m)
				prDetailsRaw, _ = m["pr_details"].(map[string]any)
			case "discussion":
				discussion = &copyTh
				discComments = append(discComments, batches[i].Comments...)
			}
		}
	}
	if pr == nil || pr.State != "merged" || pr.PrDetails == nil {
		t.Fatalf("missing PR details: %+v", pr)
	}
	pd := pr.PrDetails
	if pd.Additions != 42 || pd.Deletions != 7 || pd.ChangedFiles != 5 || !pd.Merged || pd.MergedAt == nil ||
		pd.MergedBy != "maintainer" || pd.HeadRef != "fix/scheduler" || pd.BaseRef != "main" || pd.AuthorLogin != "alice" {
		t.Fatalf("PR details wrong: %+v", pd)
	}
	if prDetailsRaw["additions"].(float64) != 42 || prDetailsRaw["merged"] != true || prDetailsRaw["changed_files"].(float64) != 5 ||
		prDetailsRaw["head_ref"] != "fix/scheduler" || prDetailsRaw["base_ref"] != "main" || prDetailsRaw["merged_by"] != "maintainer" {
		t.Fatalf("pr_details wire wrong: %+v", prDetailsRaw)
	}
	if len(prComments) != 4 {
		t.Fatalf("expected 4 PR comments/reviews after pagination, got %d: %+v", len(prComments), prComments)
	}
	if discussion == nil || discussion.Title != "Discussion title" || discussion.Kind != "discussion" {
		t.Fatalf("missing discussion: %+v", discussion)
	}
	if len(discComments) != 1 || discComments[0].Kind != "discussion_comment" || !discComments[0].IsAnswer {
		t.Fatalf("discussion comments = %+v", discComments)
	}
}

func TestRunnerDiscordArchivedPaginationAndStarterFetch(t *testing.T) {
	var mu sync.Mutex
	archivedBefores := []string{}
	starterCalls := 0
	batches := []BatchRequest{}

	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"search":{"issueCount":0,"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[]}}}`))
	}))
	defer ghSrv.Close()

	discordSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/guilds/123/threads/active":
			_, _ = w.Write([]byte(`{"threads":[{"id":"900","parent_id":"555","name":"Active thread","thread_metadata":{"create_timestamp":"2025-03-01T10:00:00.000Z"}}],"has_more":false}`))
		case "/channels/555/threads/archived/public":
			before := r.URL.Query().Get("before")
			mu.Lock()
			archivedBefores = append(archivedBefores, before)
			mu.Unlock()
			if before == "" {
				_, _ = w.Write([]byte(`{"threads":[{"id":"901","parent_id":"555","name":"Archived 1","thread_metadata":{"create_timestamp":"2024-01-01T00:00:00.000Z","archive_timestamp":"2025-03-01T00:00:00.000000+00:00"}}],"has_more":true}`))
				return
			}
			if before != "2025-03-01T00:00:00.000000+00:00" {
				t.Errorf("unexpected archived before=%q", before)
			}
			_, _ = w.Write([]byte(`{"threads":[{"id":"902","parent_id":"555","name":"Archived 2","thread_metadata":{"create_timestamp":"2024-02-01T00:00:00.000Z","archive_timestamp":"2025-02-01T00:00:00.000000+00:00"}}],"has_more":false}`))
		case "/channels/900/messages":
			// sinceMs cuts off the starter; only a reply is returned.
			_, _ = w.Write([]byte(`[{"id":"901","channel_id":"900","author":{"id":"u2","username":"bob","bot":false},"content":"reply in window","timestamp":"2025-03-02T12:00:00.000Z"}]`))
		case "/channels/900/messages/900":
			mu.Lock()
			starterCalls++
			mu.Unlock()
			_, _ = w.Write([]byte(`{"id":"900","channel_id":"900","author":{"id":"u1","username":"alice","bot":false},"content":"starter body","timestamp":"2025-03-01T10:00:00.000Z"}`))
		case "/channels/901/messages/901":
			_, _ = w.Write([]byte(`{"id":"901","channel_id":"901","author":{"id":"u1","username":"alice","bot":false},"content":"archived starter 1","timestamp":"2025-03-03T00:00:00.000Z"}`))
		case "/channels/902/messages/902":
			_, _ = w.Write([]byte(`{"id":"902","channel_id":"902","author":{"id":"u1","username":"alice","bot":false},"content":"archived starter 2","timestamp":"2025-03-03T00:00:00.000Z"}`))
		default:
			// Message listings for archived threads or active thread pages.
			if strings.HasPrefix(r.URL.Path, "/channels/") && strings.HasSuffix(r.URL.Path, "/messages") {
				_, _ = w.Write([]byte(`[]`))
				return
			}
			http.NotFound(w, r)
		}
	}))
	defer discordSrv.Close()

	batchSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var b BatchRequest
		_ = json.NewDecoder(r.Body).Decode(&b)
		mu.Lock()
		batches = append(batches, b)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer batchSrv.Close()

	runner, err := NewRunner(Config{
		Org: "acme-core", Since: "2025-03-02", Discord: true,
		Endpoint: batchSrv.URL, Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: ghSrv.URL + "/graphql",
		DiscordAPIURL:         discordSrv.URL, DiscordToken: "discord-token",
		DiscordSources: []osdiconfig.Source{{Provider: "discord", Name: "help", SpaceID: "123", ChannelID: "555", Kind: "forum"}},
		CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	// Use a permissive mock for the Discord message path (the switch above has
	// exact cases plus a default for message listings).
	cp, err := runner.Run(context.Background(), nil)
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !cp.RecomputeDone {
		t.Fatalf("checkpoint incomplete: %+v", cp)
	}
	mu.Lock()
	befores := append([]string{}, archivedBefores...)
	stCalls := starterCalls
	reqs := append([]BatchRequest{}, batches...)
	mu.Unlock()
	if len(befores) != 2 || befores[0] != "" || befores[1] != "2025-03-01T00:00:00.000000+00:00" {
		t.Fatalf("archived pagination before values = %v", befores)
	}
	if stCalls != 1 {
		t.Fatalf("expected direct starter fetch for active thread, got %d", stCalls)
	}
	var active *ThreadRecord
	var activeComments []CommentRecord
	threadsSeen := map[string]bool{}
	for i := range reqs {
		for j := range reqs[i].Threads {
			th := reqs[i].Threads[j]
			threadsSeen[th.URI] = true
			if th.URI == "discord:900" {
				copyTh := th
				active = &copyTh
				activeComments = append(activeComments, reqs[i].Comments...)
			}
		}
	}
	if active == nil || active.Title != "Active thread" || active.Body != "starter body" || active.AuthorHandle != "alice" {
		t.Fatalf("active thread starter body not preserved: %+v", active)
	}
	if len(activeComments) != 1 || activeComments[0].Body != "reply in window" {
		t.Fatalf("active comments = %+v", activeComments)
	}
	if !threadsSeen["discord:901"] || !threadsSeen["discord:902"] {
		t.Fatalf("archived threads missing: %v", threadsSeen)
	}
}

func TestRunnerChunkedRecomputeTargets(t *testing.T) {
	var mu sync.Mutex
	var requests []BatchRequest
	var rawRequests []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var b BatchRequest
		_ = json.Unmarshal(raw, &b)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		mu.Lock()
		requests = append(requests, b)
		rawRequests = append(rawRequests, m)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: srv.URL, Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: srv.URL, CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	runner.cp = &Checkpoint{Org: "acme-core", DiscordSources: map[string]DiscordSourceState{}}
	for i := 0; i < 45; i++ {
		runner.cp.TouchedLogins = append(runner.cp.TouchedLogins, fmt.Sprintf("user%02d", i))
		runner.cp.TouchedDays = append(runner.cp.TouchedDays, fmt.Sprintf("2025-01-%02d", i+1))
	}
	if err := runner.runRecompute(context.Background()); err != nil {
		t.Fatalf("runRecompute: %v", err)
	}
	mu.Lock()
	reqs := append([]BatchRequest{}, requests...)
	raws := append([]map[string]any{}, rawRequests...)
	mu.Unlock()
	if len(reqs) != 3 {
		t.Fatalf("expected 3 chunked recompute requests, got %d", len(reqs))
	}
	coveredC := map[string]bool{}
	coveredD := map[string]bool{}
	for i, b := range reqs {
		if b.Mode != "recompute" || !b.Recompute || b.Org != "acme-core" || b.Targets == nil {
			t.Fatalf("request %d wrong envelope: %+v", i, b)
		}
		if len(b.Targets.Contributors) == 0 || len(b.Targets.Contributors) > 20 {
			t.Fatalf("request %d contributors = %d", i, len(b.Targets.Contributors))
		}
		if len(b.Targets.Days) == 0 || len(b.Targets.Days) > 20 {
			t.Fatalf("request %d days = %d", i, len(b.Targets.Days))
		}
		for _, c := range b.Targets.Contributors {
			if c.GitHubLogin == "" || c.GitHubOrg != "acme-core" {
				t.Fatalf("bad contributor target: %+v", c)
			}
			coveredC[c.GitHubLogin] = true
		}
		for _, d := range b.Targets.Days {
			if d.Day == "" || d.GitHubOrg != "acme-core" {
				t.Fatalf("bad day target: %+v", d)
			}
			coveredD[d.Day] = true
		}
		targets := raws[i]["targets"].(map[string]any)
		firstC := targets["contributors"].([]any)[0].(map[string]any)
		if firstC["github_login"] == nil || firstC["github_org"] != "acme-core" {
			t.Fatalf("contributor wire shape wrong: %+v", firstC)
		}
		firstD := targets["days"].([]any)[0].(map[string]any)
		if firstD["day"] == nil || firstD["github_org"] != "acme-core" {
			t.Fatalf("day wire shape wrong: %+v", firstD)
		}
	}
	if len(coveredC) != 45 || len(coveredD) != 45 {
		t.Fatalf("coverage contributors=%d days=%d, want 45/45", len(coveredC), len(coveredD))
	}
}

func TestRunnerGraphQLRetries429(t *testing.T) {
	var attempts int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts
		attempts++
		if n == 0 {
			w.Header().Set("Retry-After", "0")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"message":"rate limited"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"search":{"issueCount":0,"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[]}}}`))
	}))
	defer srv.Close()
	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: "http://127.0.0.1:1", Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: srv.URL, CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	page, err := runner.fetchGitHubPage(context.Background(), "")
	if err != nil {
		t.Fatalf("fetchGitHubPage after retry: %v", err)
	}
	if attempts != 2 {
		t.Fatalf("attempts = %d, want 2 (429 then success)", attempts)
	}
	if len(page.Threads) != 0 {
		t.Fatalf("page = %+v", page)
	}
}

func TestRunnerSkipsBotGitHubThreadsCommentsAndReviews(t *testing.T) {
	ghSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Query string `json:"query"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if strings.Contains(body.Query, "node(id: $id)") {
			t.Errorf("bot threads must be skipped before paginating comments/reviews: %s", body.Query)
			http.Error(w, "unexpected pagination", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"search":{"issueCount":4,"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[
			{
				"__typename":"Issue","id":"I_1","number":1,"title":"Human issue","body":"body","state":"OPEN",
				"createdAt":"2025-02-01T10:00:00Z","updatedAt":"2025-02-02T10:00:00Z",
				"url":"https://github.com/acme-core/engine/issues/1",
				"author":{"__typename":"User","login":"Alice"},
				"repository":{"name":"engine","nameWithOwner":"acme-core/engine","isPrivate":false},
				"labels":{"nodes":[]},
				"comments":{"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[
					{"id":"IC_bot1","body":"bot comment","createdAt":"2025-02-01T11:00:00Z","updatedAt":"2025-02-01T11:00:00Z","author":{"__typename":"Bot","login":"dependabot[bot]"}},
					{"id":"IC_bot2","body":"bot login comment","createdAt":"2025-02-01T11:01:00Z","updatedAt":"2025-02-01T11:01:00Z","author":{"__typename":"User","login":"renovate[bot]"}},
					{"id":"IC_human","body":"human comment","createdAt":"2025-02-01T11:02:00Z","updatedAt":"2025-02-01T11:02:00Z","author":{"__typename":"User","login":"Bob"}}
				]}
			},
			{
				"__typename":"Issue","id":"I_2","number":2,"title":"Bot issue","body":"bot","state":"OPEN",
				"createdAt":"2025-02-01T10:00:00Z","updatedAt":"2025-02-02T10:00:00Z",
				"url":"https://github.com/acme-core/engine/issues/2",
				"author":{"__typename":"Bot","login":"dependabot[bot]"},
				"repository":{"name":"engine","nameWithOwner":"acme-core/engine","isPrivate":false},
				"labels":{"nodes":[]},
				"comments":{"pageInfo":{"hasNextPage":true,"endCursor":"should-never-fetch"},"nodes":[]}
			},
			{
				"__typename":"Issue","id":"I_3","number":3,"title":"Bot login issue","body":"bot","state":"OPEN",
				"createdAt":"2025-02-01T10:00:00Z","updatedAt":"2025-02-02T10:00:00Z",
				"url":"https://github.com/acme-core/engine/issues/3",
				"author":{"__typename":"User","login":"codecov[bot]"},
				"repository":{"name":"engine","nameWithOwner":"acme-core/engine","isPrivate":false},
				"labels":{"nodes":[]},
				"comments":{"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[]}
			},
			{
				"__typename":"PullRequest","id":"PR_4","number":4,"title":"Human PR","body":"pr","state":"MERGED",
				"createdAt":"2025-02-01T10:00:00Z","updatedAt":"2025-02-02T10:00:00Z",
				"mergedAt":"2025-02-02T10:00:00Z","merged":true,"isDraft":false,
				"additions":3,"deletions":1,"changedFiles":1,"headRefName":"fix","baseRefName":"main",
				"url":"https://github.com/acme-core/engine/pull/4",
				"author":{"__typename":"User","login":"Carol"},
				"repository":{"name":"engine","nameWithOwner":"acme-core/engine","isPrivate":false},
				"labels":{"nodes":[]},
				"comments":{"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[]},
				"reviews":{"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[
					{"id":"REV_bot","state":"COMMENTED","body":"bot review","createdAt":"2025-02-02T09:00:00Z","submittedAt":"2025-02-02T09:00:00Z","author":{"__typename":"Bot","login":"review-bot"}},
					{"id":"REV_human","state":"APPROVED","body":"human review","createdAt":"2025-02-02T09:30:00Z","submittedAt":"2025-02-02T09:30:00Z","author":{"__typename":"User","login":"Dave"}}
				]}
			}
		]}}}`))
	}))
	defer ghSrv.Close()

	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: "http://127.0.0.1:1", Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: ghSrv.URL, CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	runner.searchPaceDelay = 0
	page, err := runner.fetchGitHubPage(context.Background(), "")
	if err != nil {
		t.Fatalf("fetchGitHubPage: %v", err)
	}
	if len(page.Threads) != 2 {
		t.Fatalf("threads = %+v, want only human issue + human PR", page.Threads)
	}
	if page.Threads[0].URI != "gh:acme-core/engine#1" || page.Threads[1].URI != "gh:acme-core/engine#4" {
		t.Fatalf("unexpected thread URIs: %+v", page.Threads)
	}
	if len(page.Comments) != 2 {
		t.Fatalf("comments = %+v, want only human comment + human review", page.Comments)
	}
	for _, c := range page.Comments {
		if c.IsBot {
			t.Fatalf("bot comment was not dropped: %+v", c)
		}
	}
}

func TestConvertDiscordThreadSkipsBotAuthorAndReplies(t *testing.T) {
	runner := &Runner{cfg: Config{Org: "acme-core"}}
	src := discordSource{
		source: osdiconfig.Source{Provider: "discord", SpaceID: "900", ChannelID: "200"},
		key:    "discord:900:200",
	}
	botStarter := discordMessage{
		ID: "100", Content: "bot post", Timestamp: "2025-03-01T10:00:00.000Z",
		Author: discordAuthor{ID: "u1", Username: "helper-bot", Bot: true},
	}
	botThread := discordThread{ID: "100", Name: "Bot thread"}
	if _, _, keep := runner.convertDiscordThread(src, botThread, []discordMessage{botStarter}, 0, false); keep {
		t.Fatal("bot-authored Discord thread must be dropped")
	}

	humanStarter := discordMessage{
		ID: "200", Content: "human post", Timestamp: "2025-03-01T10:00:00.000Z",
		Author: discordAuthor{ID: "u2", Username: "alice", Bot: false},
	}
	humanReply := discordMessage{
		ID: "201", Content: "human reply", Timestamp: "2025-03-01T10:01:00.000Z",
		Author: discordAuthor{ID: "u3", Username: "bob", Bot: false},
	}
	botFlagReply := discordMessage{
		ID: "202", Content: "bot flag reply", Timestamp: "2025-03-01T10:02:00.000Z",
		Author: discordAuthor{ID: "u4", Username: "ci", Bot: true},
	}
	botLoginReply := discordMessage{
		ID: "203", Content: "bot login reply", Timestamp: "2025-03-01T10:03:00.000Z",
		Author: discordAuthor{ID: "u5", Username: "release[bot]", Bot: false},
	}
	thread, comments, keep := runner.convertDiscordThread(
		src,
		discordThread{ID: "200", Name: "Human thread"},
		[]discordMessage{humanStarter, humanReply, botFlagReply, botLoginReply},
		0,
		false,
	)
	if !keep {
		t.Fatal("human Discord thread should be kept")
	}
	if thread.IsBot || thread.Body != "human post" {
		t.Fatalf("unexpected human thread: %+v", thread)
	}
	if len(comments) != 1 || comments[0].ID != "discord-msg:201" || comments[0].IsBot {
		t.Fatalf("comments = %+v, want only human reply", comments)
	}
}

func TestPostBatchRetriesTransientErrors(t *testing.T) {
	var mu sync.Mutex
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls++
		call := calls
		mu.Unlock()
		switch call {
		case 1:
			w.Header().Set("Retry-After", "2")
			http.Error(w, "rate limited", http.StatusTooManyRequests)
		case 2:
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
		default:
			_, _ = w.Write([]byte(`{"ok":true}`))
		}
	}))
	defer srv.Close()

	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: srv.URL, Token: "admin", GitHubToken: "gh",
		CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	var delays []time.Duration
	runner.sleepFn = func(ctx context.Context, d time.Duration) error {
		delays = append(delays, d)
		return nil
	}
	if err := runner.postBatch(context.Background(), BatchRequest{
		Org: "acme-core", Mode: "ingest", Recompute: false,
	}); err != nil {
		t.Fatalf("postBatch should retry 429/503 and succeed: %v", err)
	}
	mu.Lock()
	gotCalls := calls
	mu.Unlock()
	if gotCalls != 3 {
		t.Fatalf("calls = %d, want 3", gotCalls)
	}
	if len(delays) != 2 || delays[0] != 2*time.Second || delays[1] != 2*time.Second {
		t.Fatalf("retry delays = %v, want [2s 2s]", delays)
	}

	// Persistent transient failures stop after 4 attempts.
	var alwaysCalls int
	alwaysSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		alwaysCalls++
		http.Error(w, "bad gateway", http.StatusBadGateway)
	}))
	defer alwaysSrv.Close()
	runner2, err := NewRunner(Config{
		Org: "acme-core", Endpoint: alwaysSrv.URL, Token: "admin", GitHubToken: "gh",
		CheckpointPath: filepath.Join(t.TempDir(), "cp2.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	var delays2 []time.Duration
	runner2.sleepFn = func(ctx context.Context, d time.Duration) error {
		delays2 = append(delays2, d)
		return nil
	}
	if err := runner2.postBatch(context.Background(), BatchRequest{Org: "acme-core", Mode: "ingest"}); err == nil {
		t.Fatal("expected persistent 502 to fail after retries")
	}
	if alwaysCalls != 4 || len(delays2) != 3 {
		t.Fatalf("persistent retry calls=%d delays=%v, want 4 calls / 3 delays", alwaysCalls, delays2)
	}
}

func TestRunnerGraphQLRateLimitWaitHonorsResetBeyondSixtySeconds(t *testing.T) {
	var attempts int
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		attempts++
		n := attempts
		mu.Unlock()
		if n == 1 {
			w.Header().Set("X-RateLimit-Remaining", "0")
			w.Header().Set("X-RateLimit-Reset", fmt.Sprintf("%d", time.Now().Add(120*time.Second).Unix()))
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"message":"rate limited"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"search":{"issueCount":0,"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[]}}}`))
	}))
	defer srv.Close()

	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: "http://127.0.0.1:1", Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: srv.URL, CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	runner.searchPaceDelay = 0
	runner.maxRateLimitWait = 15 * time.Minute
	var delays []time.Duration
	runner.sleepFn = func(ctx context.Context, d time.Duration) error {
		delays = append(delays, d)
		return nil
	}
	var events []ProgressEvent
	runner.progress = func(ev ProgressEvent) {
		events = append(events, ev)
	}
	if _, err := runner.fetchGitHubPage(context.Background(), ""); err != nil {
		t.Fatalf("fetchGitHubPage: %v", err)
	}
	if len(delays) != 1 {
		t.Fatalf("sleep delays = %v, want one rate-limit wait", delays)
	}
	if delays[0] <= 60*time.Second || delays[0] > 121*time.Second {
		t.Fatalf("rate-limit wait = %s, want ~120s (not capped at 60s)", delays[0])
	}
	foundRateLimitStage := false
	for _, ev := range events {
		if ev.Stage == "rate_limit" {
			foundRateLimitStage = true
		}
	}
	if !foundRateLimitStage {
		t.Fatalf("expected rate_limit progress event, got %+v", events)
	}
}

func TestRunnerGraphQLWaitsWhenRemainingQuotaLow(t *testing.T) {
	resetAt := time.Now().Add(180 * time.Second)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-RateLimit-Remaining", "10")
		w.Header().Set("X-RateLimit-Reset", fmt.Sprintf("%d", resetAt.Unix()))
		_, _ = w.Write([]byte(`{"data":{"search":{"issueCount":0,"pageInfo":{"hasNextPage":false,"endCursor":""},"nodes":[]}}}`))
	}))
	defer srv.Close()
	runner, err := NewRunner(Config{
		Org: "acme-core", Endpoint: "http://127.0.0.1:1", Token: "admin", GitHubToken: "gh",
		GitHubGraphQLEndpoint: srv.URL, CheckpointPath: filepath.Join(t.TempDir(), "cp.json"),
	})
	if err != nil {
		t.Fatal(err)
	}
	runner.searchPaceDelay = 0
	var delays []time.Duration
	runner.sleepFn = func(ctx context.Context, d time.Duration) error {
		delays = append(delays, d)
		return nil
	}
	var events []ProgressEvent
	runner.progress = func(ev ProgressEvent) {
		events = append(events, ev)
	}
	if _, err := runner.fetchGitHubPage(context.Background(), ""); err != nil {
		t.Fatalf("fetchGitHubPage: %v", err)
	}
	if len(delays) != 1 || delays[0] <= 60*time.Second || delays[0] > 181*time.Second {
		t.Fatalf("low-quota wait delays = %v, want ~180s", delays)
	}
	if len(events) == 0 || events[0].Stage != "rate_limit" {
		t.Fatalf("expected rate_limit progress event, got %+v", events)
	}
}
