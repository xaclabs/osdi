package client

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Client talks to the OSDI public HTTP API.
type Client struct {
	Endpoint string
	HTTP     *http.Client
}

// New creates a client for endpoint (e.g. https://osdi.acme.dev).
func New(endpoint string) *Client {
	return &Client{
		Endpoint: strings.TrimRight(strings.TrimSpace(endpoint), "/"),
		HTTP:     &http.Client{Timeout: 30 * time.Second},
	}
}

// APIError is a non-2xx OSDI API response.
type APIError struct {
	Method string
	URL    string
	Status int
	Body   string
}

func (e *APIError) Error() string {
	msg := strings.TrimSpace(e.Body)
	if len(msg) > 300 {
		msg = msg[:300]
	}
	return fmt.Sprintf("OSDI API %s %s failed (%d): %s", e.Method, e.URL, e.Status, msg)
}

func (c *Client) doGET(ctx context.Context, path string, query url.Values, out any) error {
	if c.Endpoint == "" {
		return fmt.Errorf("OSDI endpoint is not configured: pass --endpoint or set OSDI_ENDPOINT")
	}
	u := c.Endpoint + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "osdi-cli")
	hc := c.HTTP
	if hc == nil {
		hc = http.DefaultClient
	}
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return &APIError{Method: http.MethodGet, URL: u, Status: resp.StatusCode, Body: string(data)}
	}
	if out == nil {
		return nil
	}
	if len(data) == 0 {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("decode OSDI API response %s: %w", path, err)
	}
	return nil
}

func addIf(values url.Values, key, val string) {
	if strings.TrimSpace(val) != "" {
		values.Set(key, val)
	}
}

func addInt(values url.Values, key string, val int) {
	if val > 0 {
		values.Set(key, strconv.Itoa(val))
	}
}

// GetMeta calls GET /api/v1/meta.
func (c *Client) GetMeta(ctx context.Context) (*MetaResponse, error) {
	var out MetaResponse
	if err := c.doGET(ctx, "/api/v1/meta", nil, &out); err != nil {
		return nil, err
	}
	if out.Orgs == nil {
		out.Orgs = []struct {
			CommitSHA *string `json:"commit_sha"`
			GitHubOrg string  `json:"github_org"`
			PushedAt  *int64  `json:"pushed_at"`
		}{}
	}
	return &out, nil
}

// GetOrg calls GET /api/v1/orgs/:org.
func (c *Client) GetOrg(ctx context.Context, org string) (*OrgSnapshotResponse, error) {
	var out OrgSnapshotResponse
	path := "/api/v1/orgs/" + url.PathEscape(strings.TrimSpace(org))
	if err := c.doGET(ctx, path, nil, &out); err != nil {
		return nil, err
	}
	if out.GitHubOrg == "" {
		out.GitHubOrg = strings.ToLower(strings.TrimSpace(org))
	}
	if out.Members == nil {
		out.Members = []OrgMember{}
	}
	if out.Groups == nil {
		out.Groups = []OrgGroup{}
	}
	if out.Repos == nil {
		out.Repos = []OrgRepo{}
	}
	if out.Sources == nil {
		out.Sources = []OrgSource{}
	}
	if out.Labels == nil {
		out.Labels = []OrgLabel{}
	}
	if out.Organization == nil {
		out.Organization = map[string]any{}
	}
	return &out, nil
}

// ThreadParams are filters for GET /api/v1/threads.
type ThreadParams struct {
	Q      string
	Org    string
	Repo   string
	Kind   string
	Source string
	State  string
	Label  string
	Author string
	Since  string
	Limit  int
	Offset int
}

// ListThreads calls GET /api/v1/threads with q/filter params.
func (c *Client) ListThreads(ctx context.Context, p ThreadParams) (*ThreadsResponse, error) {
	q := url.Values{}
	addIf(q, "q", p.Q)
	addIf(q, "org", p.Org)
	addIf(q, "repo", p.Repo)
	addIf(q, "kind", p.Kind)
	addIf(q, "source", p.Source)
	addIf(q, "state", p.State)
	addIf(q, "label", p.Label)
	addIf(q, "author", p.Author)
	addIf(q, "since", p.Since)
	addInt(q, "limit", p.Limit)
	addInt(q, "offset", p.Offset)
	var out ThreadsResponse
	if err := c.doGET(ctx, "/api/v1/threads", q, &out); err != nil {
		return nil, err
	}
	if out.Threads == nil {
		out.Threads = []Thread{}
	}
	return &out, nil
}

// GetContext calls GET /api/v1/context?uri=...
func (c *Client) GetContext(ctx context.Context, uri string) (*ContextResponse, error) {
	q := url.Values{}
	q.Set("uri", uri)
	var out ContextResponse
	if err := c.doGET(ctx, "/api/v1/context", q, &out); err != nil {
		return nil, err
	}
	if out.Comments == nil {
		out.Comments = []ThreadComment{}
	}
	if out.ResponsibleGroups == nil {
		out.ResponsibleGroups = []OrgGroup{}
	}
	if out.Links.Outbound == nil {
		out.Links.Outbound = []ThreadLink{}
	}
	if out.Links.Inbound == nil {
		out.Links.Inbound = []ThreadLink{}
	}
	return &out, nil
}

// TriageParams are filters for GET /api/v1/triage.
type TriageParams struct {
	Org        string
	Repo       string
	Since      string
	Unanswered bool
	Limit      int
}

// GetTriage calls GET /api/v1/triage.
func (c *Client) GetTriage(ctx context.Context, p TriageParams) (*TriageResponse, error) {
	q := url.Values{}
	addIf(q, "org", p.Org)
	addIf(q, "repo", p.Repo)
	addIf(q, "since", p.Since)
	if p.Unanswered {
		q.Set("unanswered", "true")
	}
	addInt(q, "limit", p.Limit)
	var out TriageResponse
	if err := c.doGET(ctx, "/api/v1/triage", q, &out); err != nil {
		return nil, err
	}
	if out.UnansweredCommunity == nil {
		out.UnansweredCommunity = []Thread{}
	}
	if out.UnlabeledIssues == nil {
		out.UnlabeledIssues = []Thread{}
	}
	if out.PendingReviews == nil {
		out.PendingReviews = []Thread{}
	}
	return &out, nil
}

// EventsParams are filters for GET /api/v1/events.
type EventsParams struct {
	Org    string
	Type   string
	Since  string
	Limit  int
	Offset int
}

// GetEvents calls GET /api/v1/events.
func (c *Client) GetEvents(ctx context.Context, p EventsParams) (*EventsResponse, error) {
	q := url.Values{}
	addIf(q, "org", p.Org)
	addIf(q, "type", p.Type)
	addIf(q, "since", p.Since)
	addInt(q, "limit", p.Limit)
	addInt(q, "offset", p.Offset)
	var out EventsResponse
	if err := c.doGET(ctx, "/api/v1/events", q, &out); err != nil {
		return nil, err
	}
	if out.Events == nil {
		out.Events = []Event{}
	}
	return &out, nil
}

// ContributorsParams are filters for GET /api/v1/contributors.
type ContributorsParams struct {
	Org         string
	Q           string
	IncludeBots bool
	Limit       int
	Offset      int
}

// ListContributors calls GET /api/v1/contributors.
func (c *Client) ListContributors(ctx context.Context, p ContributorsParams) (*ContributorsResponse, error) {
	q := url.Values{}
	addIf(q, "org", p.Org)
	addIf(q, "q", p.Q)
	if p.IncludeBots {
		q.Set("include_bots", "true")
	}
	addInt(q, "limit", p.Limit)
	addInt(q, "offset", p.Offset)
	var out ContributorsResponse
	if err := c.doGET(ctx, "/api/v1/contributors", q, &out); err != nil {
		return nil, err
	}
	if out.Contributors == nil {
		out.Contributors = []ContributorSummary{}
	}
	return &out, nil
}

// GetContributor calls GET /api/v1/contributors/:login.
func (c *Client) GetContributor(ctx context.Context, login, org string) (*ContributorDetailResponse, error) {
	q := url.Values{}
	addIf(q, "org", org)
	path := "/api/v1/contributors/" + url.PathEscape(strings.ToLower(strings.TrimSpace(login)))
	var out ContributorDetailResponse
	if err := c.doGET(ctx, path, q, &out); err != nil {
		return nil, err
	}
	if out.Login == "" {
		out.Login = strings.ToLower(strings.TrimSpace(login))
	}
	if out.Orgs == nil {
		out.Orgs = []ContributorOrg{}
	}
	if out.Roles == nil {
		out.Roles = []ContributorRole{}
	}
	if out.Recent.Threads == nil {
		out.Recent.Threads = []Thread{}
	}
	if out.Recent.Comments == nil {
		out.Recent.Comments = []ThreadComment{}
	}
	if out.Recent.MergedPRs == nil {
		out.Recent.MergedPRs = []MergedPrFact{}
	}
	return &out, nil
}

// GetHealth calls GET /api/v1/health.
func (c *Client) GetHealth(ctx context.Context) (*HealthResponse, error) {
	var out HealthResponse
	if err := c.doGET(ctx, "/api/v1/health", nil, &out); err != nil {
		return nil, err
	}
	if out.OrgConfigs == nil {
		out.OrgConfigs = []struct {
			CommitSHA string `json:"commit_sha"`
			GitHubOrg string `json:"github_org"`
			PushedAt  int64  `json:"pushed_at"`
		}{}
	}
	if out.SyncTasks == nil {
		out.SyncTasks = []SyncTask{}
	}
	if out.Errors == nil {
		out.Errors = []SyncTask{}
	}
	return &out, nil
}

var relativeSinceRE = regexp.MustCompile(`^(\d+)([smhdw])$`)

// NormalizeSince converts relative durations like 14d/48h/30m into RFC3339
// UTC timestamps. Absolute values (YYYY-MM-DD, RFC3339) pass through unchanged.
func NormalizeSince(s string) string {
	return NormalizeSinceAt(s, time.Now().UTC())
}

// NormalizeSinceAt is the deterministic form of NormalizeSince.
func NormalizeSinceAt(s string, now time.Time) string {
	s = strings.TrimSpace(s)
	m := relativeSinceRE.FindStringSubmatch(s)
	if m == nil {
		return s
	}
	n, err := strconv.Atoi(m[1])
	if err != nil {
		return s
	}
	var d time.Duration
	switch m[2] {
	case "s":
		d = time.Duration(n) * time.Second
	case "m":
		d = time.Duration(n) * time.Minute
	case "h":
		d = time.Duration(n) * time.Hour
	case "d":
		d = time.Duration(n) * 24 * time.Hour
	case "w":
		d = time.Duration(n) * 7 * 24 * time.Hour
	}
	return now.Add(-d).UTC().Format(time.RFC3339)
}
