package backfill

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const githubSearchQuery = `
query($q: String!, $cursor: String) {
  search(query: $q, type: ISSUE, first: 25, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue {
        id
        number
        title
        body
        state
        createdAt
        updatedAt
        closedAt
        url
        author { __typename login }
        repository { name nameWithOwner isPrivate }
        labels(first: 20) { nodes { name } }
        comments(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes { id databaseId body createdAt updatedAt url author { __typename login } }
        }
      }
      ... on PullRequest {
        id
        number
        title
        body
        state
        createdAt
        updatedAt
        closedAt
        mergedAt
        merged
        isDraft
        additions
        deletions
        changedFiles
        headRefName
        baseRefName
        mergedBy { __typename login }
        url
        author { __typename login }
        repository { name nameWithOwner isPrivate }
        labels(first: 20) { nodes { name } }
        comments(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes { id databaseId body createdAt updatedAt url author { __typename login } }
        }
        reviews(first: 50) {
          pageInfo { hasNextPage endCursor }
          nodes { id databaseId state body createdAt submittedAt url author { __typename login } }
        }
      }
    }
  }
}`

const githubDiscussionSearchQuery = `
query($q: String!, $cursor: String) {
  search(query: $q, type: DISCUSSION, first: 25, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Discussion {
        id
        number
        title
        body
        state
        createdAt
        updatedAt
        url
        author { __typename login }
        repository { name nameWithOwner isPrivate }
        category { slug name }
        labels(first: 20) { nodes { name } }
        comments(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes { id databaseId body createdAt updatedAt url isAnswer author { __typename login } }
        }
      }
    }
  }
}`

const githubCommentsPageQuery = `
query($id: ID!, $after: String) {
  node(id: $id) {
    ... on Issue {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id databaseId body createdAt updatedAt url author { __typename login } }
      }
    }
    ... on PullRequest {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id databaseId body createdAt updatedAt url author { __typename login } }
      }
    }
    ... on Discussion {
      comments(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id databaseId body createdAt updatedAt url isAnswer author { __typename login } }
      }
    }
  }
}`

const githubReviewsPageQuery = `
query($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequest {
      reviews(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { id databaseId state body createdAt submittedAt url author { __typename login } }
      }
    }
  }
}`

type gqlPageInfo struct {
	HasNextPage bool   `json:"hasNextPage"`
	EndCursor   string `json:"endCursor"`
}

type githubPage struct {
	Threads    []ThreadRecord
	Comments   []CommentRecord
	NextCursor string
	HasNext    bool
	IssueCount int
}

type gqlResponse struct {
	Data struct {
		Search struct {
			IssueCount int         `json:"issueCount"`
			PageInfo   gqlPageInfo `json:"pageInfo"`
			Nodes      []gqlNode   `json:"nodes"`
		} `json:"search"`
		Node struct {
			Comments gqlComments `json:"comments"`
			Reviews  gqlReviews  `json:"reviews"`
		} `json:"node"`
	} `json:"data"`
	Errors []struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	} `json:"errors"`
}

type gqlAuthor struct {
	Typename string `json:"__typename"`
	Login    string `json:"login"`
}

func isBotAuthor(a *gqlAuthor) bool {
	if a == nil {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(a.Typename), "Bot") {
		return true
	}
	return isBotLogin(a.Login)
}

type gqlLabelNodes struct {
	Nodes []struct {
		Name string `json:"name"`
	} `json:"nodes"`
}

type gqlComment struct {
	ID         string     `json:"id"`
	DatabaseID int64      `json:"databaseId"`
	Body       string     `json:"body"`
	CreatedAt  string     `json:"createdAt"`
	UpdatedAt  string     `json:"updatedAt"`
	URL        string     `json:"url"`
	IsAnswer   bool       `json:"isAnswer"`
	Author     *gqlAuthor `json:"author"`
}

type gqlComments struct {
	PageInfo gqlPageInfo  `json:"pageInfo"`
	Nodes    []gqlComment `json:"nodes"`
}

type gqlReview struct {
	ID          string     `json:"id"`
	DatabaseID  int64      `json:"databaseId"`
	State       string     `json:"state"`
	Body        string     `json:"body"`
	CreatedAt   string     `json:"createdAt"`
	SubmittedAt string     `json:"submittedAt"`
	URL         string     `json:"url"`
	Author      *gqlAuthor `json:"author"`
}

type gqlReviews struct {
	PageInfo gqlPageInfo `json:"pageInfo"`
	Nodes    []gqlReview `json:"nodes"`
}

type gqlNode struct {
	Typename   string     `json:"__typename"`
	ID         string     `json:"id"`
	Number     int        `json:"number"`
	Title      string     `json:"title"`
	Body       string     `json:"body"`
	State      string     `json:"state"`
	CreatedAt  string     `json:"createdAt"`
	UpdatedAt  string     `json:"updatedAt"`
	ClosedAt   *string    `json:"closedAt"`
	MergedAt   *string    `json:"mergedAt"`
	Merged     bool       `json:"merged"`
	IsDraft    bool       `json:"isDraft"`
	Additions  int        `json:"additions"`
	Deletions  int        `json:"deletions"`
	Changed    int        `json:"changedFiles"`
	HeadRef    string     `json:"headRefName"`
	BaseRef    string     `json:"baseRefName"`
	MergedBy   *gqlAuthor `json:"mergedBy"`
	URL        string     `json:"url"`
	Author     *gqlAuthor `json:"author"`
	Repository struct {
		Name          string `json:"name"`
		NameWithOwner string `json:"nameWithOwner"`
		IsPrivate     bool   `json:"isPrivate"`
	} `json:"repository"`
	Category struct {
		Slug string `json:"slug"`
		Name string `json:"name"`
	} `json:"category"`
	Labels   gqlLabelNodes `json:"labels"`
	Comments gqlComments   `json:"comments"`
	Reviews  gqlReviews    `json:"reviews"`
}

func (r *Runner) githubSearchQualifierBase() string {
	// Hard public-only guardrail: never backfill private repository content.
	parts := []string{"org:" + r.cfg.Org, "is:public"}
	if strings.TrimSpace(r.cfg.Repo) != "" {
		parts = append(parts, "repo:"+strings.ToLower(r.cfg.Org)+"/"+strings.TrimSpace(r.cfg.Repo))
	}
	return strings.Join(parts, " ")
}

func (r *Runner) githubSearchQualifier() string {
	parts := []string{r.githubSearchQualifierBase()}
	if strings.TrimSpace(r.cfg.Since) != "" {
		parts = append(parts, "updated:>="+strings.TrimSpace(r.cfg.Since))
	}
	return strings.Join(parts, " ")
}

func (r *Runner) githubWindowQualifier(window string) string {
	return strings.TrimSpace(r.githubSearchQualifierBase() + " updated:" + window)
}

// githubGraphQL posts a GraphQL query with retry/backoff for 429 and secondary
// rate limit or RATE_LIMITED responses.
func (r *Runner) githubGraphQL(ctx context.Context, query string, variables map[string]any, out any) error {
	body := map[string]any{
		"query":     query,
		"variables": variables,
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	const maxAttempts = 5
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.githubGraphQLURL, bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+r.githubToken)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "osdi-cli-backfill")
		resp, err := r.githubHTTP.Do(req)
		if err != nil {
			return err
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
		_ = resp.Body.Close()
		if readErr != nil {
			return readErr
		}
		if resp.StatusCode == http.StatusTooManyRequests ||
			(resp.StatusCode == http.StatusForbidden && (resp.Header.Get("Retry-After") != "" || resp.Header.Get("X-RateLimit-Remaining") == "0" || strings.Contains(strings.ToLower(string(data)), "rate limit"))) {
			if attempt < maxAttempts-1 {
				if err := r.waitGraphQLRetry(ctx, resp, attempt); err != nil {
					return err
				}
				continue
			}
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return fmt.Errorf("GitHub GraphQL failed (%d): %s", resp.StatusCode, strings.TrimSpace(string(data)))
		}
		var decoded gqlResponse
		if err := json.Unmarshal(data, &decoded); err != nil {
			return fmt.Errorf("decode GitHub GraphQL response: %w", err)
		}
		if len(decoded.Errors) > 0 {
			rateLimited := false
			msgs := make([]string, 0, len(decoded.Errors))
			for _, e := range decoded.Errors {
				msgs = append(msgs, e.Message)
				if e.Type == "RATE_LIMITED" || strings.Contains(strings.ToLower(e.Message), "rate limit") {
					rateLimited = true
				}
			}
			if rateLimited && attempt < maxAttempts-1 {
				if err := r.waitGraphQLRetry(ctx, resp, attempt); err != nil {
					return err
				}
				continue
			}
			return fmt.Errorf("GitHub GraphQL errors: %s", strings.Join(msgs, "; "))
		}
		if out != nil {
			raw, err := json.Marshal(decoded)
			if err != nil {
				return err
			}
			if err := json.Unmarshal(raw, out); err != nil {
				return err
			}
		}
		if err := r.waitForLowQuota(ctx, resp); err != nil {
			return err
		}
		return nil
	}
}

func (r *Runner) rateLimitWaitCap() time.Duration {
	if r.maxRateLimitWait > 0 {
		return r.maxRateLimitWait
	}
	return 15 * time.Minute
}

func (r *Runner) waitForLowQuota(ctx context.Context, resp *http.Response) error {
	remainingHeader := strings.TrimSpace(resp.Header.Get("X-RateLimit-Remaining"))
	if remainingHeader == "" {
		return nil
	}
	remaining, err := strconv.Atoi(remainingHeader)
	if err != nil || remaining > 25 {
		return nil
	}
	resetHeader := strings.TrimSpace(resp.Header.Get("X-RateLimit-Reset"))
	if resetHeader == "" {
		return nil
	}
	resetEpoch, err := strconv.ParseInt(resetHeader, 10, 64)
	if err != nil {
		return nil
	}
	delay := time.Until(time.Unix(resetEpoch, 0))
	if delay <= 0 {
		return nil
	}
	if cap := r.rateLimitWaitCap(); delay > cap {
		delay = cap
	}
	r.emit(ProgressEvent{
		Stage:   "rate_limit",
		Message: fmt.Sprintf("GitHub GraphQL rate limit is low (%d remaining); waiting %s until reset", remaining, delay.Round(time.Second)),
	})
	return r.sleepFor(ctx, delay)
}

func (r *Runner) waitGraphQLRetry(ctx context.Context, resp *http.Response, attempt int) error {
	delay := time.Duration(1<<attempt) * time.Second
	if retryAfter := strings.TrimSpace(resp.Header.Get("Retry-After")); retryAfter != "" {
		delay = parseRetryAfterDelay(retryAfter, delay)
	} else if reset := strings.TrimSpace(resp.Header.Get("X-RateLimit-Reset")); reset != "" {
		if epoch, err := strconv.ParseInt(reset, 10, 64); err == nil {
			if d := time.Until(time.Unix(epoch, 0)); d > 0 {
				delay = d
			} else {
				delay = 0
			}
		}
	}
	if maxWait := r.rateLimitWaitCap(); delay > maxWait {
		delay = maxWait
	}
	if delay <= 0 {
		return nil
	}
	r.emit(ProgressEvent{
		Stage:   "rate_limit",
		Message: fmt.Sprintf("GitHub GraphQL rate limited; waiting %s before retry", delay.Round(time.Second)),
	})
	return r.sleepFor(ctx, delay)
}

func (r *Runner) fetchSearchPage(ctx context.Context, queryTemplate, qualifier, cursor string, discussion bool) (*githubPage, error) {
	if r.searchPages > 0 && r.searchPaceDelay > 0 {
		if err := r.sleepFor(ctx, r.searchPaceDelay); err != nil {
			return nil, err
		}
	}
	r.searchPages++
	variables := map[string]any{
		"q":      qualifier,
		"cursor": nil,
	}
	if cursor != "" {
		variables["cursor"] = cursor
	}
	var decoded gqlResponse
	if err := r.githubGraphQL(ctx, queryTemplate, variables, &decoded); err != nil {
		return nil, err
	}
	page := &githubPage{
		NextCursor: decoded.Data.Search.PageInfo.EndCursor,
		HasNext:    decoded.Data.Search.PageInfo.HasNextPage,
		IssueCount: decoded.Data.Search.IssueCount,
	}
	for i := range decoded.Data.Search.Nodes {
		node := decoded.Data.Search.Nodes[i]
		if node.Repository.IsPrivate || isBotAuthor(node.Author) {
			continue
		}
		if err := r.paginateNode(ctx, &node); err != nil {
			return nil, err
		}
		thread, comments := r.convertGitHubNode(node, discussion)
		page.Threads = append(page.Threads, thread)
		page.Comments = append(page.Comments, comments...)
	}
	return page, nil
}

func (r *Runner) fetchGitHubPage(ctx context.Context, cursor string) (*githubPage, error) {
	return r.fetchSearchPage(ctx, githubSearchQuery, r.githubSearchQualifier(), cursor, false)
}

func (r *Runner) fetchGitHubDiscussionPage(ctx context.Context, qualifier, cursor string) (*githubPage, error) {
	return r.fetchSearchPage(ctx, githubDiscussionSearchQuery, qualifier, cursor, true)
}

func (r *Runner) paginateNode(ctx context.Context, node *gqlNode) error {
	if node.ID == "" {
		return nil
	}
	if node.Comments.PageInfo.HasNextPage {
		after := node.Comments.PageInfo.EndCursor
		for after != "" {
			var resp gqlResponse
			if err := r.githubGraphQL(ctx, githubCommentsPageQuery, map[string]any{"id": node.ID, "after": after}, &resp); err != nil {
				return err
			}
			more := resp.Data.Node.Comments
			node.Comments.Nodes = append(node.Comments.Nodes, more.Nodes...)
			if !more.PageInfo.HasNextPage || more.PageInfo.EndCursor == "" || more.PageInfo.EndCursor == after {
				break
			}
			after = more.PageInfo.EndCursor
		}
	}
	if node.Reviews.PageInfo.HasNextPage {
		after := node.Reviews.PageInfo.EndCursor
		for after != "" {
			var resp gqlResponse
			if err := r.githubGraphQL(ctx, githubReviewsPageQuery, map[string]any{"id": node.ID, "after": after}, &resp); err != nil {
				return err
			}
			more := resp.Data.Node.Reviews
			node.Reviews.Nodes = append(node.Reviews.Nodes, more.Nodes...)
			if !more.PageInfo.HasNextPage || more.PageInfo.EndCursor == "" || more.PageInfo.EndCursor == after {
				break
			}
			after = more.PageInfo.EndCursor
		}
	}
	return nil
}

func (r *Runner) convertGitHubNode(n gqlNode, discussion bool) (ThreadRecord, []CommentRecord) {
	fullName := strings.ToLower(strings.TrimSpace(n.Repository.NameWithOwner))
	if fullName == "" {
		repoName := n.Repository.Name
		if repoName == "" {
			repoName = r.cfg.Repo
		}
		if repoName != "" {
			fullName = strings.ToLower(r.cfg.Org + "/" + repoName)
		}
	}
	kind := "issue"
	lowerType := strings.ToLower(n.Typename)
	switch {
	case discussion || strings.Contains(lowerType, "discussion"):
		kind = "discussion"
	case strings.Contains(lowerType, "pullrequest") || n.MergedAt != nil || n.Merged || strings.HasPrefix(n.ID, "PR_"):
		kind = "pr"
	}
	state := strings.ToLower(strings.TrimSpace(n.State))
	if kind == "pr" && (n.Merged || (n.MergedAt != nil && strings.TrimSpace(*n.MergedAt) != "") || state == "merged") {
		state = "merged"
	}
	author := ""
	if n.Author != nil {
		author = strings.ToLower(strings.TrimSpace(n.Author.Login))
	}
	createdAt := parseGitHubTime(n.CreatedAt)
	updatedAt := parseGitHubTime(n.UpdatedAt)
	var closedAt *int64
	if n.ClosedAt != nil {
		if v := parseGitHubTime(*n.ClosedAt); v > 0 {
			closedAt = &v
		}
	}
	if closedAt == nil && n.MergedAt != nil {
		if v := parseGitHubTime(*n.MergedAt); v > 0 {
			closedAt = &v
		}
	}
	labels := make([]string, 0, len(n.Labels.Nodes))
	for _, l := range n.Labels.Nodes {
		labels = append(labels, l.Name)
	}
	uriPrefix := "gh:"
	if kind == "discussion" {
		uriPrefix = "disc:"
	}
	uri := fmt.Sprintf("%s%s#%d", uriPrefix, fullName, n.Number)
	number := n.Number
	externalID := strconv.Itoa(n.Number)
	if n.Number == 0 && n.ID != "" {
		externalID = n.ID
	}
	channelID := ""
	if kind == "discussion" {
		channelID = strings.ToLower(strings.TrimSpace(n.Category.Slug))
	}
	commentKind := "comment"
	if kind == "discussion" {
		commentKind = "discussion_comment"
	}
	comments := make([]CommentRecord, 0, len(n.Comments.Nodes)+len(n.Reviews.Nodes))
	for _, c := range n.Comments.Nodes {
		if isBotAuthor(c.Author) {
			continue
		}
		cAuthor := ""
		if c.Author != nil {
			cAuthor = strings.ToLower(strings.TrimSpace(c.Author.Login))
		}
		contentHash := ContentHash(c.Body, cAuthor, c.CreatedAt, c.UpdatedAt)
		rawID := c.ID
		if c.DatabaseID > 0 {
			rawID = strconv.FormatInt(c.DatabaseID, 10)
		}
		id := rawID
		prefix := "gh-ic:"
		if kind == "discussion" {
			prefix = "gh-dc:"
		}
		if !strings.HasPrefix(id, "gh-") {
			id = prefix + id
		}
		comments = append(comments, CommentRecord{
			ID:                id,
			ThreadURI:         uri,
			Kind:              commentKind,
			AuthorHandle:      cAuthor,
			AuthorGitHubLogin: cAuthor,
			IsBot:             isBotAuthor(c.Author),
			Body:              c.Body,
			IsAnswer:          c.IsAnswer,
			URL:               c.URL,
			ContentHash:       contentHash,
			CreatedAt:         parseGitHubTime(c.CreatedAt),
			UpdatedAt:         parseGitHubTime(c.UpdatedAt),
		})
	}
	for _, rv := range n.Reviews.Nodes {
		if isBotAuthor(rv.Author) {
			continue
		}
		rAuthor := ""
		if rv.Author != nil {
			rAuthor = strings.ToLower(strings.TrimSpace(rv.Author.Login))
		}
		created := parseGitHubTime(rv.SubmittedAt)
		if created == 0 {
			created = parseGitHubTime(rv.CreatedAt)
		}
		contentHash := ContentHash(rv.Body, rv.State, rAuthor, rv.SubmittedAt)
		rawID := rv.ID
		if rv.DatabaseID > 0 {
			rawID = strconv.FormatInt(rv.DatabaseID, 10)
		}
		id := rawID
		if !strings.HasPrefix(id, "gh-") {
			id = "gh-rev:" + id
		}
		comments = append(comments, CommentRecord{
			ID:                id,
			ThreadURI:         uri,
			Kind:              "pr_review",
			AuthorHandle:      rAuthor,
			AuthorGitHubLogin: rAuthor,
			IsBot:             isBotAuthor(rv.Author),
			Body:              rv.Body,
			ReviewState:       strings.ToUpper(strings.TrimSpace(rv.State)),
			URL:               rv.URL,
			ContentHash:       contentHash,
			CreatedAt:         created,
			UpdatedAt:         created,
		})
	}
	var prDetails *PrDetailsRecord
	if kind == "pr" {
		var mergedAt *int64
		if n.MergedAt != nil {
			if v := parseGitHubTime(*n.MergedAt); v > 0 {
				mergedAt = &v
			}
		}
		mergedBy := ""
		if n.MergedBy != nil {
			mergedBy = strings.ToLower(strings.TrimSpace(n.MergedBy.Login))
		}
		prDetails = &PrDetailsRecord{
			AuthorLogin:  author,
			IsDraft:      n.IsDraft,
			Merged:       n.Merged || mergedAt != nil || state == "merged",
			MergedAt:     mergedAt,
			MergedBy:     mergedBy,
			Additions:    n.Additions,
			Deletions:    n.Deletions,
			ChangedFiles: n.Changed,
			HeadRef:      n.HeadRef,
			BaseRef:      n.BaseRef,
		}
	}
	thread := ThreadRecord{
		URI:               uri,
		Kind:              kind,
		GitHubOrg:         strings.ToLower(r.cfg.Org),
		RepoFullName:      fullName,
		ChannelID:         channelID,
		ExternalID:        externalID,
		Number:            &number,
		Title:             n.Title,
		Body:              n.Body,
		State:             state,
		AuthorHandle:      author,
		AuthorGitHubLogin: author,
		IsBot:             isBotAuthor(n.Author),
		Labels:            labels,
		CommentCount:      len(comments),
		URL:               n.URL,
		ContentHash:       ContentHash(n.Title, n.Body, state, author, strconv.FormatInt(updatedAt, 10)),
		CreatedAt:         createdAt,
		UpdatedAt:         updatedAt,
		ClosedAt:          closedAt,
		PrDetails:         prDetails,
	}
	return thread, comments
}

func parseGitHubTime(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}

func isBotLogin(login string) bool {
	l := strings.ToLower(strings.TrimSpace(login))
	return strings.HasSuffix(l, "[bot]")
}
