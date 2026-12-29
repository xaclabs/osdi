package github

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

const DefaultBaseURL = "https://api.github.com"

// Client is a minimal, typed GitHub REST v3 client.
type Client struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

// NewClient creates a GitHub API client. baseURL may be empty for api.github.com.
func NewClient(token, baseURL string) *Client {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = DefaultBaseURL
	}
	return &Client{
		BaseURL: strings.TrimRight(baseURL, "/"),
		Token:   token,
		HTTP:    &http.Client{Timeout: 45 * time.Second},
	}
}

// APIError is returned for non-2xx GitHub API responses.
type APIError struct {
	Method  string
	Path    string
	Status  int
	Message string
}

func (e *APIError) Error() string {
	if e.Message != "" {
		return fmt.Sprintf("GitHub API %s %s failed (%d): %s", e.Method, e.Path, e.Status, e.Message)
	}
	return fmt.Sprintf("GitHub API %s %s failed (%d)", e.Method, e.Path, e.Status)
}

type requestOptions struct {
	accept string
	body   any
	out    any
}

const maxRateLimitRetries = 4

func (c *Client) doRequest(ctx context.Context, method, path string, opts requestOptions) (*http.Response, error) {
	var payload []byte
	if opts.body != nil {
		b, err := json.Marshal(opts.body)
		if err != nil {
			return nil, err
		}
		payload = b
	}
	requestURL := c.BaseURL + path
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
		requestURL = path
	}
	httpClient := c.HTTP
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	for attempt := 0; ; attempt++ {
		var bodyReader io.Reader
		if opts.body != nil {
			bodyReader = bytes.NewReader(payload)
		}
		req, err := http.NewRequestWithContext(ctx, method, requestURL, bodyReader)
		if err != nil {
			return nil, err
		}
		if c.Token != "" {
			req.Header.Set("Authorization", "Bearer "+c.Token)
		}
		accept := opts.accept
		if accept == "" {
			accept = "application/vnd.github+json"
		}
		req.Header.Set("Accept", accept)
		req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
		req.Header.Set("User-Agent", "osdi-cli")
		if opts.body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			return nil, err
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
		_ = resp.Body.Close()
		if readErr != nil {
			return resp, readErr
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			msg := ""
			var er struct {
				Message string `json:"message"`
			}
			if json.Unmarshal(data, &er) == nil {
				msg = er.Message
			}
			if msg == "" {
				msg = strings.TrimSpace(string(data))
			}
			if isRetryableRateLimit(resp, msg) && attempt < maxRateLimitRetries {
				if err := waitForRateLimit(ctx, resp, attempt); err != nil {
					return resp, err
				}
				continue
			}
			return resp, &APIError{Method: method, Path: path, Status: resp.StatusCode, Message: msg}
		}
		if opts.out != nil && len(data) > 0 {
			if err := json.Unmarshal(data, opts.out); err != nil {
				return resp, fmt.Errorf("decode GitHub API response for %s %s: %w", method, path, err)
			}
		}
		return resp, nil
	}
}

func isRetryableRateLimit(resp *http.Response, msg string) bool {
	if resp.StatusCode == http.StatusTooManyRequests {
		return true
	}
	if resp.StatusCode == http.StatusForbidden {
		if resp.Header.Get("Retry-After") != "" || resp.Header.Get("X-RateLimit-Remaining") == "0" {
			return true
		}
		lower := strings.ToLower(msg)
		return strings.Contains(lower, "rate limit") || strings.Contains(lower, "secondary rate")
	}
	return false
}

func waitForRateLimit(ctx context.Context, resp *http.Response, attempt int) error {
	delay := time.Duration(1<<attempt) * time.Second
	if retryAfter := strings.TrimSpace(resp.Header.Get("Retry-After")); retryAfter != "" {
		if secs, err := strconv.ParseFloat(retryAfter, 64); err == nil && secs >= 0 {
			delay = time.Duration(secs * float64(time.Second))
		} else if t, err := http.ParseTime(retryAfter); err == nil {
			if d := time.Until(t); d > 0 {
				delay = d
			} else {
				delay = 0
			}
		}
	} else if reset := strings.TrimSpace(resp.Header.Get("X-RateLimit-Reset")); reset != "" {
		if epoch, err := strconv.ParseInt(reset, 10, 64); err == nil {
			if d := time.Until(time.Unix(epoch, 0)); d > 0 {
				if d > 60*time.Second {
					d = 60 * time.Second
				}
				delay = d
			} else {
				delay = 0
			}
		}
	}
	if delay > 60*time.Second {
		delay = 60 * time.Second
	}
	if delay <= 0 {
		return nil
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (c *Client) do(ctx context.Context, method, path string, body any, out any) (*http.Response, error) {
	return c.doRequest(ctx, method, path, requestOptions{body: body, out: out})
}

func (c *Client) get(ctx context.Context, path string, out any) error {
	_, err := c.do(ctx, http.MethodGet, path, nil, out)
	return err
}

func listAll[T any](ctx context.Context, c *Client, path string) ([]T, error) {
	var all []T
	next := addQueryParam(path, "per_page", "100")
	seen := map[string]bool{}
	page := 1
	for next != "" && len(seen) < 1000 {
		if seen[next] {
			break
		}
		seen[next] = true
		var items []T
		resp, err := c.doRequest(ctx, http.MethodGet, next, requestOptions{out: &items})
		if err != nil {
			return nil, err
		}
		all = append(all, items...)
		if linkNext := parseNextLink(resp.Header.Get("Link")); linkNext != "" {
			next = linkNext
			continue
		}
		if len(items) < 100 {
			break
		}
		page++
		next = addQueryParam(path, "per_page", "100")
		next = addQueryParam(next, "page", strconv.Itoa(page))
	}
	return all, nil
}

func addQueryParam(path, key, value string) string {
	u, err := url.Parse(path)
	if err != nil {
		sep := "?"
		if strings.Contains(path, "?") {
			sep = "&"
		}
		return path + sep + url.QueryEscape(key) + "=" + url.QueryEscape(value)
	}
	q := u.Query()
	if q.Get(key) == "" {
		q.Set(key, value)
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func parseNextLink(header string) string {
	if strings.TrimSpace(header) == "" {
		return ""
	}
	for _, part := range strings.Split(header, ",") {
		if !strings.Contains(part, `rel="next"`) && !strings.Contains(part, "rel=next") {
			continue
		}
		start := strings.Index(part, "<")
		end := strings.Index(part, ">")
		if start >= 0 && end > start {
			return strings.TrimSpace(part[start+1 : end])
		}
	}
	return ""
}

// CheckScopes calls GET /user and verifies the OAuth scopes header when present.
func (c *Client) CheckScopes(ctx context.Context) error {
	var user struct {
		Login string `json:"login"`
	}
	resp, err := c.do(ctx, http.MethodGet, "/user", nil, &user)
	if err != nil {
		return err
	}
	scopeHeader := resp.Header.Get("X-OAuth-Scopes")
	if scopeHeader == "" {
		return nil
	}
	missing, hint := CheckScopesList(ParseScopes(scopeHeader))
	if len(missing) > 0 {
		return &ScopeError{Missing: missing, Hint: hint}
	}
	return nil
}

type apiUser struct {
	Login string `json:"login"`
}

type apiTeam struct {
	ID          int64  `json:"id"`
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Privacy     string `json:"privacy"`
	Parent      *struct {
		Slug string `json:"slug"`
	} `json:"parent"`
}

type apiRepo struct {
	Name                string   `json:"name"`
	FullName            string   `json:"full_name"`
	Private             bool     `json:"private"`
	Description         string   `json:"description"`
	Homepage            string   `json:"homepage"`
	Topics              []string `json:"topics"`
	Archived            bool     `json:"archived"`
	HasIssues           bool     `json:"has_issues"`
	HasDiscussions      bool     `json:"has_discussions"`
	HasWiki             bool     `json:"has_wiki"`
	HasProjects         bool     `json:"has_projects"`
	AllowSquashMerge    *bool    `json:"allow_squash_merge"`
	AllowMergeCommit    *bool    `json:"allow_merge_commit"`
	AllowRebaseMerge    *bool    `json:"allow_rebase_merge"`
	DeleteBranchOnMerge *bool    `json:"delete_branch_on_merge"`
}

type apiRepoTeam struct {
	Slug        string          `json:"slug"`
	Permission  string          `json:"permission"`
	Permissions map[string]bool `json:"permissions"`
}

type apiLabel struct {
	Name        string `json:"name"`
	Color       string `json:"color"`
	Description string `json:"description"`
}

func esc(s string) string { return url.PathEscape(s) }

func (c *Client) teamID(ctx context.Context, org, slug string) (int64, error) {
	var t struct {
		ID int64 `json:"id"`
	}
	if err := c.get(ctx, fmt.Sprintf("/orgs/%s/teams/%s", esc(org), esc(slug)), &t); err != nil {
		return 0, err
	}
	return t.ID, nil
}

// ReadLiveState reads public repos, teams, team memberships, repo teams/labels,
// repo merge settings and organization members (only when requested). Only
// managed repos/teams get detailed calls.
func (c *Client) ReadLiveState(ctx context.Context, org string, targets ManagedTargets) (*LiveState, error) {
	org = strings.ToLower(strings.TrimSpace(org))
	state := &LiveState{
		Org:     org,
		Teams:   map[string]TeamState{},
		Repos:   map[string]RepoState{},
		Members: map[string]OrgMemberState{},
	}

	// Organization profile (used for display_name/description/website sync).
	var apiOrg struct {
		Login       string `json:"login"`
		Name        string `json:"name"`
		Description string `json:"description"`
		Blog        string `json:"blog"`
	}
	if err := c.get(ctx, fmt.Sprintf("/orgs/%s", esc(org)), &apiOrg); err != nil {
		if status, ok := forbiddenOrNotFound(err); ok {
			state.OrgProfileUnavailable = true
			state.Warnings = append(state.Warnings, fmt.Sprintf(
				"could not read organization profile for %s (%d): %s; skipping organization profile sync", org, status, err))
		} else {
			return nil, err
		}
	} else {
		state.OrgProfile = OrgProfileState{
			Name:        apiOrg.Name,
			Description: apiOrg.Description,
			Blog:        apiOrg.Blog,
		}
	}

	managedRepos := map[string]bool{}
	for _, r := range targets.Repos {
		managedRepos[strings.ToLower(strings.TrimSpace(r))] = true
	}
	managedTeams := map[string]bool{}
	for _, t := range targets.Teams {
		managedTeams[NormalizeSlug(t)] = true
	}

	// Teams.
	teams, err := listAll[apiTeam](ctx, c, fmt.Sprintf("/orgs/%s/teams", esc(org)))
	if err != nil {
		if status, ok := unauthorizedOrForbidden(err); ok {
			state.TeamsUnavailable = true
			state.Warnings = append(state.Warnings, fmt.Sprintf(
				"could not read teams for %s (%d): %s; skipping team reconciliation", org, status, err))
		} else {
			return nil, err
		}
	} else {
	teamsLoop:
		for _, t := range teams {
			slug := NormalizeSlug(t.Slug)
			parent := ""
			if t.Parent != nil {
				parent = NormalizeSlug(t.Parent.Slug)
			}
			ts := TeamState{
				Slug:        slug,
				Name:        t.Name,
				Description: t.Description,
				Privacy:     strings.ToLower(strings.TrimSpace(t.Privacy)),
				ParentTeam:  parent,
				Members:     map[string]string{},
			}
			if managedTeams[slug] {
				members, err := c.listTeamMemberships(ctx, org, slug)
				if err != nil {
					if status, ok := unauthorizedOrForbidden(err); ok {
						state.TeamsUnavailable = true
						state.Warnings = append(state.Warnings, fmt.Sprintf(
							"could not read members for team %s in %s (%d): %s; skipping team reconciliation", slug, org, status, err))
						break teamsLoop
					}
					return nil, err
				}
				ts.Members = members
			}
			state.Teams[slug] = ts
		}
	}

	// Public repositories only: private repos must never leak into state/plans.
	repos, err := listAll[apiRepo](ctx, c, fmt.Sprintf("/orgs/%s/repos?type=public", esc(org)))
	if err != nil {
		return nil, err
	}
	repoNames := map[string]string{}
	for _, r := range repos {
		if r.Private {
			continue
		}
		key := strings.ToLower(r.Name)
		repoNames[key] = r.Name
		topics := append([]string{}, r.Topics...)
		settings := osdiconfig.RepoSettings{
			HasIssues:      r.HasIssues,
			HasDiscussions: r.HasDiscussions,
			HasWiki:        r.HasWiki,
			HasProjects:    r.HasProjects,
		}
		if r.AllowSquashMerge != nil {
			settings.AllowSquashMerge = *r.AllowSquashMerge
		}
		if r.AllowMergeCommit != nil {
			settings.AllowMergeCommit = *r.AllowMergeCommit
		}
		if r.AllowRebaseMerge != nil {
			settings.AllowRebaseMerge = *r.AllowRebaseMerge
		}
		if r.DeleteBranchOnMerge != nil {
			settings.DeleteBranchOnMerge = *r.DeleteBranchOnMerge
		}
		state.Repos[key] = RepoState{
			Exists:      true,
			Name:        r.Name,
			FullName:    strings.ToLower(r.FullName),
			Description: r.Description,
			Homepage:    r.Homepage,
			Topics:      topics,
			Archived:    r.Archived,
			Settings:    settings,
			Teams:       map[string]string{},
			Labels:      []osdiconfig.Label{},
			Rulesets:    map[string]RepoRulesetState{},
		}
	}
	desiredRulesetNames := map[string]map[string]bool{}
	for key, names := range targets.RepoRulesets {
		desired := map[string]bool{}
		for _, name := range names {
			if trimmed := strings.ToLower(strings.TrimSpace(name)); trimmed != "" {
				desired[trimmed] = true
			}
		}
		if len(desired) > 0 {
			desiredRulesetNames[strings.ToLower(strings.TrimSpace(key))] = desired
		}
	}
	for key := range managedRepos {
		name, exists := repoNames[key]
		if !exists {
			continue
		}
		rs := state.Repos[key]
		// Fetch the canonical repository resource for authoritative merge/feature
		// settings (the public org listing may not be sufficient for every field).
		var detail apiRepo
		if err := c.get(ctx, fmt.Sprintf("/repos/%s/%s", esc(org), esc(name)), &detail); err != nil {
			return nil, err
		}
		if detail.Name != "" {
			rs.Settings = osdiconfig.RepoSettings{
				HasIssues:      detail.HasIssues,
				HasDiscussions: detail.HasDiscussions,
				HasWiki:        detail.HasWiki,
				HasProjects:    detail.HasProjects,
			}
			var omitted []string
			setMerge := func(field string, ptr *bool, dst *bool) {
				if ptr == nil {
					if rs.UnavailableSettings == nil {
						rs.UnavailableSettings = map[string]bool{}
					}
					rs.UnavailableSettings[field] = true
					omitted = append(omitted, field)
					return
				}
				*dst = *ptr
			}
			setMerge("allow_squash_merge", detail.AllowSquashMerge, &rs.Settings.AllowSquashMerge)
			setMerge("allow_merge_commit", detail.AllowMergeCommit, &rs.Settings.AllowMergeCommit)
			setMerge("allow_rebase_merge", detail.AllowRebaseMerge, &rs.Settings.AllowRebaseMerge)
			setMerge("delete_branch_on_merge", detail.DeleteBranchOnMerge, &rs.Settings.DeleteBranchOnMerge)
			if len(omitted) > 0 {
				state.Warnings = append(state.Warnings, fmt.Sprintf(
					"GitHub omitted merge settings (%s) for %s/%s; token may lack admin/push permission on this repository; skipping those settings",
					strings.Join(omitted, ", "), org, name))
			}
		}
		teams, err := listAll[apiRepoTeam](ctx, c, fmt.Sprintf("/repos/%s/%s/teams", esc(org), esc(name)))
		if err != nil {
			if status, ok := unauthorizedOrForbidden(err); ok {
				rs.TeamsUnavailable = true
				state.Warnings = append(state.Warnings, fmt.Sprintf(
					"could not read team permissions for %s/%s (%d): %s; skipping repository team permission reconciliation", org, name, status, err))
			} else {
				return nil, err
			}
		} else {
			for _, t := range teams {
				perm := strings.ToLower(strings.TrimSpace(t.Permission))
				if perm == "" {
					perm = permissionFromMap(t.Permissions)
				}
				if perm != "" {
					rs.Teams[NormalizeSlug(t.Slug)] = perm
				}
			}
		}
		labels, err := listAll[apiLabel](ctx, c, fmt.Sprintf("/repos/%s/%s/labels", esc(org), esc(name)))
		if err != nil {
			return nil, err
		}
		for _, l := range labels {
			rs.Labels = append(rs.Labels, osdiconfig.Label{
				Name:        l.Name,
				Color:       strings.ToLower(strings.TrimPrefix(strings.TrimSpace(l.Color), "#")),
				Description: l.Description,
			})
		}
		rulesets, unavailable, warning, err := c.readRepoRulesets(ctx, org, name, desiredRulesetNames[key])
		if err != nil {
			return nil, err
		}
		if warning != "" {
			state.Warnings = append(state.Warnings, warning)
		}
		rs.Rulesets = rulesets
		rs.RulesetsUnavailable = unavailable
		state.Repos[key] = rs
	}

	// Organization members are only read when org membership is managed.
	if targets.IncludeOrgMember {
		admins, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/members?role=admin", esc(org)))
		if err != nil {
			if status, ok := unauthorizedOrForbidden(err); ok {
				state.MembersUnavailable = true
				state.Warnings = append(state.Warnings, fmt.Sprintf(
					"could not read organization members for %s (%d): %s; skipping org membership reconciliation", org, status, err))
			} else {
				return nil, err
			}
		} else {
			for _, u := range admins {
				login := NormalizeLogin(u.Login)
				if login != "" {
					state.Members[login] = OrgMemberState{Login: login, Role: "owner"}
				}
			}
			members, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/members?role=member", esc(org)))
			if err != nil {
				if status, ok := unauthorizedOrForbidden(err); ok {
					state.MembersUnavailable = true
					state.Warnings = append(state.Warnings, fmt.Sprintf(
						"could not read organization members for %s (%d): %s; skipping org membership reconciliation", org, status, err))
				} else {
					return nil, err
				}
			} else {
				for _, u := range members {
					login := NormalizeLogin(u.Login)
					if login == "" {
						continue
					}
					if _, isAdmin := state.Members[login]; !isAdmin {
						state.Members[login] = OrgMemberState{Login: login, Role: "member"}
					}
				}
			}
		}
	}
	return state, nil
}

// listTeamMemberships lists maintainers and members using the paginated team
// members endpoint (GET /orgs/{org}/teams/{slug}/members?role=...).
func (c *Client) listTeamMemberships(ctx context.Context, org, slug string) (map[string]string, error) {
	out := map[string]string{}
	maintainers, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/teams/%s/members?role=maintainer", esc(org), esc(slug)))
	if err != nil {
		return nil, err
	}
	for _, u := range maintainers {
		if login := NormalizeLogin(u.Login); login != "" {
			out[login] = "maintainer"
		}
	}
	members, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/teams/%s/members?role=member", esc(org), esc(slug)))
	if err != nil {
		return nil, err
	}
	for _, u := range members {
		login := NormalizeLogin(u.Login)
		if login == "" {
			continue
		}
		if _, isMaintainer := out[login]; !isMaintainer {
			out[login] = "member"
		}
	}
	return out, nil
}

func permissionFromMap(m map[string]bool) string {
	order := []string{"admin", "maintain", "push", "triage", "pull"}
	for _, k := range order {
		if m[k] {
			return k
		}
	}
	return ""
}

// ---- Mutating methods used by osdi apply ----

func (c *Client) CreateTeam(ctx context.Context, org, slug, privacy, parentSlug, description string) error {
	body := map[string]any{
		"name":        slug,
		"privacy":     privacy,
		"description": description,
	}
	if parentSlug != "" {
		id, err := c.teamID(ctx, org, parentSlug)
		if err != nil {
			return err
		}
		body["parent_team_id"] = id
	}
	_, err := c.do(ctx, http.MethodPost, fmt.Sprintf("/orgs/%s/teams", esc(org)), body, nil)
	return err
}

func (c *Client) UpdateTeam(ctx context.Context, org, slug, privacy, parentSlug string, parentChanged bool, description string) error {
	body := map[string]any{}
	if privacy != "" {
		body["privacy"] = privacy
	}
	if description != "" {
		body["description"] = description
	}
	if parentChanged {
		if parentSlug == "" {
			body["parent_team_id"] = nil
		} else {
			id, err := c.teamID(ctx, org, parentSlug)
			if err != nil {
				return err
			}
			body["parent_team_id"] = id
		}
	}
	_, err := c.do(ctx, http.MethodPatch, fmt.Sprintf("/orgs/%s/teams/%s", esc(org), esc(slug)), body, nil)
	return err
}

func (c *Client) SetTeamMembership(ctx context.Context, org, slug, login, role string) error {
	if role == "" {
		role = "member"
	}
	body := map[string]any{"role": role}
	_, err := c.do(ctx, http.MethodPut, fmt.Sprintf("/orgs/%s/teams/%s/memberships/%s", esc(org), esc(slug), esc(login)), body, nil)
	return err
}

func (c *Client) RemoveTeamMembership(ctx context.Context, org, slug, login string) error {
	_, err := c.do(ctx, http.MethodDelete, fmt.Sprintf("/orgs/%s/teams/%s/memberships/%s", esc(org), esc(slug), esc(login)), nil, nil)
	return err
}

func (c *Client) SetOrgMembership(ctx context.Context, org, login, role string) error {
	apiRole := "member"
	if role == "owner" || role == "admin" {
		apiRole = "admin"
	}
	body := map[string]any{"role": apiRole}
	_, err := c.do(ctx, http.MethodPut, fmt.Sprintf("/orgs/%s/memberships/%s", esc(org), esc(login)), body, nil)
	return err
}

func (c *Client) RemoveOrgMembership(ctx context.Context, org, login string) error {
	_, err := c.do(ctx, http.MethodDelete, fmt.Sprintf("/orgs/%s/memberships/%s", esc(org), esc(login)), nil, nil)
	return err
}

func (c *Client) CreateRepo(ctx context.Context, org, name, description, homepage string) error {
	body := map[string]any{
		"name":        name,
		"description": description,
		"homepage":    homepage,
		"private":     false,
		"auto_init":   false,
	}
	_, err := c.do(ctx, http.MethodPost, fmt.Sprintf("/orgs/%s/repos", esc(org)), body, nil)
	return err
}

func (c *Client) UpdateRepo(ctx context.Context, org, repo string, fields map[string]any) error {
	_, err := c.do(ctx, http.MethodPatch, fmt.Sprintf("/repos/%s/%s", esc(org), esc(repo)), fields, nil)
	return err
}

func (c *Client) SetTopics(ctx context.Context, org, repo string, topics []string) error {
	seen := map[string]bool{}
	normalized := make([]string, 0, len(topics))
	for _, t := range topics {
		t = strings.ToLower(strings.TrimSpace(t))
		if t == "" || seen[t] {
			continue
		}
		seen[t] = true
		normalized = append(normalized, t)
	}
	body := map[string]any{"names": normalized}
	_, err := c.do(ctx, http.MethodPut, fmt.Sprintf("/repos/%s/%s/topics", esc(org), esc(repo)), body, nil)
	return err
}

func (c *Client) SetRepoTeamPermission(ctx context.Context, org, repo, teamSlug, permission string) error {
	body := map[string]any{"permission": permission}
	_, err := c.do(ctx, http.MethodPut, fmt.Sprintf("/orgs/%s/teams/%s/repos/%s/%s", esc(org), esc(teamSlug), esc(org), esc(repo)), body, nil)
	return err
}

func (c *Client) RemoveRepoTeamPermission(ctx context.Context, org, repo, teamSlug string) error {
	_, err := c.do(ctx, http.MethodDelete, fmt.Sprintf("/orgs/%s/teams/%s/repos/%s/%s", esc(org), esc(teamSlug), esc(org), esc(repo)), nil, nil)
	return err
}

func (c *Client) CreateLabel(ctx context.Context, org, repo, name, color, description string) error {
	body := map[string]any{"name": name, "color": color, "description": description}
	_, err := c.do(ctx, http.MethodPost, fmt.Sprintf("/repos/%s/%s/labels", esc(org), esc(repo)), body, nil)
	return err
}

func (c *Client) UpdateLabel(ctx context.Context, org, repo, name, color, description string) error {
	body := map[string]any{"color": color, "description": description}
	_, err := c.do(ctx, http.MethodPatch, fmt.Sprintf("/repos/%s/%s/labels/%s", esc(org), esc(repo), esc(name)), body, nil)
	return err
}

func (c *Client) DeleteLabel(ctx context.Context, org, repo, name string) error {
	_, err := c.do(ctx, http.MethodDelete, fmt.Sprintf("/repos/%s/%s/labels/%s", esc(org), esc(repo), esc(name)), nil, nil)
	return err
}
