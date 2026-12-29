package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

type apiRulesetBypassActor struct {
	ActorID    int    `json:"actor_id"`
	ActorType  string `json:"actor_type"`
	BypassMode string `json:"bypass_mode"`
}

type apiRuleset struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Target      string `json:"target"`
	Enforcement string `json:"enforcement"`
	Conditions  struct {
		RefName struct {
			Include []string `json:"include"`
			Exclude []string `json:"exclude"`
		} `json:"ref_name"`
	} `json:"conditions"`
	BypassActors []apiRulesetBypassActor `json:"bypass_actors"`
	Rules        []apiRulesetRule        `json:"rules"`
}

type apiRulesetRule struct {
	Type       string          `json:"type"`
	Parameters json.RawMessage `json:"parameters"`
}

type apiPullRequestParameters struct {
	RequiredApprovingReviewCount   int  `json:"required_approving_review_count"`
	DismissStaleReviewsOnPush      bool `json:"dismiss_stale_reviews_on_push"`
	RequireCodeOwnerReview         bool `json:"require_code_owner_review"`
	RequireLastPushApproval        bool `json:"require_last_push_approval"`
	RequiredReviewThreadResolution bool `json:"required_review_thread_resolution"`
}

type apiStatusChecksParameters struct {
	StrictRequiredStatusChecksPolicy bool `json:"strict_required_status_checks_policy"`
	RequiredStatusChecks             []struct {
		Context string `json:"context"`
	} `json:"required_status_checks"`
}

func forbiddenOrNotFound(err error) (int, bool) {
	var apiErr *APIError
	if errors.As(err, &apiErr) && (apiErr.Status == http.StatusForbidden || apiErr.Status == http.StatusNotFound) {
		return apiErr.Status, true
	}
	return 0, false
}

// unauthorizedOrForbidden reports whether err is a GitHub API error that
// indicates the token cannot read the resource (401/403, or 404 when GitHub
// masks inaccessible resources).
func unauthorizedOrForbidden(err error) (int, bool) {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Status {
		case http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound:
			return apiErr.Status, true
		}
	}
	return 0, false
}

func boolValueOrFalse(v *bool) bool {
	if v == nil {
		return false
	}
	return *v
}

func rulesetFromAPI(api apiRuleset, fallbackName string) osdiconfig.RepoRuleset {
	name := strings.TrimSpace(api.Name)
	if name == "" {
		name = fallbackName
	}
	rs := osdiconfig.RepoRuleset{
		Name:         name,
		Target:       api.Target,
		Enforcement:  api.Enforcement,
		Include:      append([]string{}, api.Conditions.RefName.Include...),
		Exclude:      append([]string{}, api.Conditions.RefName.Exclude...),
		BypassActors: []osdiconfig.RulesetBypassActor{},
	}
	for _, actor := range api.BypassActors {
		rs.BypassActors = append(rs.BypassActors, osdiconfig.RulesetBypassActor{
			ActorType:  actor.ActorType,
			ActorID:    actor.ActorID,
			BypassMode: actor.BypassMode,
		})
	}
	for _, rule := range api.Rules {
		switch strings.ToLower(strings.TrimSpace(rule.Type)) {
		case "deletion":
			rs.Rules.Deletion = true
		case "non_fast_forward":
			rs.Rules.NonFastForward = true
		case "required_linear_history":
			rs.Rules.RequiredLinearHistory = true
		case "required_signatures":
			rs.Rules.RequiredSignatures = true
		case "pull_request":
			pr := osdiconfig.RulesetPullRequest{}
			if len(rule.Parameters) > 0 {
				var params apiPullRequestParameters
				if json.Unmarshal(rule.Parameters, &params) == nil {
					pr = osdiconfig.RulesetPullRequest{
						RequiredApprovingReviewCount:   params.RequiredApprovingReviewCount,
						DismissStaleReviewsOnPush:      params.DismissStaleReviewsOnPush,
						RequireCodeOwnerReview:         params.RequireCodeOwnerReview,
						RequireLastPushApproval:        params.RequireLastPushApproval,
						RequiredReviewThreadResolution: params.RequiredReviewThreadResolution,
					}
				}
			}
			rs.Rules.PullRequest = &pr
		case "required_status_checks":
			sc := osdiconfig.RulesetStatusChecks{Checks: []string{}}
			if len(rule.Parameters) > 0 {
				var params apiStatusChecksParameters
				if json.Unmarshal(rule.Parameters, &params) == nil {
					sc.StrictRequiredStatusChecksPolicy = params.StrictRequiredStatusChecksPolicy
					for _, check := range params.RequiredStatusChecks {
						if context := strings.TrimSpace(check.Context); context != "" {
							sc.Checks = append(sc.Checks, context)
						}
					}
				}
			}
			rs.Rules.RequiredStatusChecks = &sc
		}
	}
	return osdiconfig.CanonicalizeRepoRuleset(rs)
}

func rulesetToAPIPayload(input osdiconfig.RepoRuleset) map[string]any {
	rs := osdiconfig.CanonicalizeRepoRuleset(input)
	actors := make([]map[string]any, 0, len(rs.BypassActors))
	for _, actor := range rs.BypassActors {
		entry := map[string]any{
			"actor_type":  actor.ActorType,
			"bypass_mode": actor.BypassMode,
		}
		if actor.ActorID != 0 {
			entry["actor_id"] = actor.ActorID
		}
		actors = append(actors, entry)
	}

	rules := []map[string]any{}
	if rs.Rules.Deletion {
		rules = append(rules, map[string]any{"type": "deletion"})
	}
	if rs.Rules.NonFastForward {
		rules = append(rules, map[string]any{"type": "non_fast_forward"})
	}
	if rs.Rules.RequiredLinearHistory {
		rules = append(rules, map[string]any{"type": "required_linear_history"})
	}
	if rs.Rules.RequiredSignatures {
		rules = append(rules, map[string]any{"type": "required_signatures"})
	}
	if rs.Rules.PullRequest != nil {
		pr := rs.Rules.PullRequest
		rules = append(rules, map[string]any{
			"type": "pull_request",
			"parameters": map[string]any{
				"required_approving_review_count":   pr.RequiredApprovingReviewCount,
				"dismiss_stale_reviews_on_push":     pr.DismissStaleReviewsOnPush,
				"require_code_owner_review":         pr.RequireCodeOwnerReview,
				"require_last_push_approval":        pr.RequireLastPushApproval,
				"required_review_thread_resolution": pr.RequiredReviewThreadResolution,
			},
		})
	}
	if rs.Rules.RequiredStatusChecks != nil {
		sc := rs.Rules.RequiredStatusChecks
		checks := make([]map[string]any, 0, len(sc.Checks))
		for _, context := range sc.Checks {
			checks = append(checks, map[string]any{"context": context})
		}
		rules = append(rules, map[string]any{
			"type": "required_status_checks",
			"parameters": map[string]any{
				"strict_required_status_checks_policy": sc.StrictRequiredStatusChecksPolicy,
				"required_status_checks":               checks,
			},
		})
	}

	return map[string]any{
		"name":        rs.Name,
		"target":      rs.Target,
		"enforcement": rs.Enforcement,
		"conditions": map[string]any{
			"ref_name": map[string]any{
				"include": rs.Include,
				"exclude": rs.Exclude,
			},
		},
		"bypass_actors": actors,
		"rules":         rules,
	}
}

func (c *Client) readRepoRulesets(ctx context.Context, org, repo string, desired map[string]bool) (map[string]RepoRulesetState, bool, string, error) {
	out := map[string]RepoRulesetState{}
	var summaries []apiRuleset
	if err := c.get(ctx, fmt.Sprintf("/repos/%s/%s/rulesets", esc(org), esc(repo)), &summaries); err != nil {
		if status, ok := forbiddenOrNotFound(err); ok {
			warning := fmt.Sprintf("could not read repository rulesets for %s/%s (%d): %s; skipping ruleset reconciliation for this repository", org, repo, status, err)
			return out, true, warning, nil
		}
		return out, false, "", err
	}

	for _, summary := range summaries {
		name := strings.TrimSpace(summary.Name)
		if name == "" {
			continue
		}
		key := strings.ToLower(name)
		full := summary
		fetchDetail := desired[key] || len(desired) == 0
		if fetchDetail && summary.ID != 0 {
			var detail apiRuleset
			err := c.get(ctx, fmt.Sprintf("/repos/%s/%s/rulesets/%d", esc(org), esc(repo), summary.ID), &detail)
			if err != nil {
				if status, ok := forbiddenOrNotFound(err); ok {
					if desired[key] {
						warning := fmt.Sprintf("could not read repository ruleset %q for %s/%s (%d): %s; skipping ruleset reconciliation for this repository", name, org, repo, status, err)
						return map[string]RepoRulesetState{}, true, warning, nil
					}
					// For unmanaged rulesets fall back to the list summary.
				} else {
					return out, false, "", err
				}
			} else {
				if detail.ID == 0 {
					detail.ID = summary.ID
				}
				if strings.TrimSpace(detail.Name) == "" {
					detail.Name = name
				}
				full = detail
			}
		}
		rs := rulesetFromAPI(full, name)
		out[key] = RepoRulesetState{ID: full.ID, Ruleset: rs}
	}
	return out, false, "", nil
}

// CreateRepoRuleset creates a repository ruleset via GitHub's REST v3 API.
func (c *Client) CreateRepoRuleset(ctx context.Context, org, repo string, ruleset osdiconfig.RepoRuleset) error {
	_, err := c.do(ctx, http.MethodPost, fmt.Sprintf("/repos/%s/%s/rulesets", esc(org), esc(repo)), rulesetToAPIPayload(ruleset), nil)
	return err
}

// UpdateRepoRuleset updates an existing repository ruleset by ID.
func (c *Client) UpdateRepoRuleset(ctx context.Context, org, repo string, id int64, ruleset osdiconfig.RepoRuleset) error {
	_, err := c.do(ctx, http.MethodPut, fmt.Sprintf("/repos/%s/%s/rulesets/%d", esc(org), esc(repo), id), rulesetToAPIPayload(ruleset), nil)
	return err
}

// UpdateOrgProfile patches organization profile fields via PATCH /orgs/{org}.
func (c *Client) UpdateOrgProfile(ctx context.Context, org string, fields map[string]any) error {
	_, err := c.do(ctx, http.MethodPatch, fmt.Sprintf("/orgs/%s", esc(org)), fields, nil)
	return err
}
