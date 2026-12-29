// Package config implements the authoritative OSDI YAML v3 compiler.
//
// It parses a <org>/.osdi directory recursively for *.yaml and *.yml files,
// resolves cross-file references and repo_defaults inheritance, and produces
// the canonical schema_version 1 configuration model used by validate, plan
// and apply.
package config

import (
	"bytes"
	"encoding/json"
)

// MarshalIR renders an IR as deterministic, indented JSON with trailing newline.
func MarshalIR(ir *IR) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(ir); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// IR is the canonical compiled configuration model (schema_version 1).
type IR struct {
	SchemaVersion int          `json:"schema_version"`
	GitHubOrg     string       `json:"github_org"`
	CommitSHA     string       `json:"commit_sha"`
	CompiledAt    int64        `json:"compiled_at"`
	Organization  Organization `json:"organization"`
	Sources       []Source     `json:"sources"`
	Members       []Member     `json:"members"`
	Groups        []Group      `json:"groups"`
	Repos         []Repo       `json:"repos"`
}

// Organization is the flattened organization metadata.
type Organization struct {
	DisplayName          string `json:"display_name"`
	Description          string `json:"description"`
	Website              string `json:"website"`
	DiscussionRepo       string `json:"discussion_repo"`
	ManageOrgMembers     bool   `json:"manage_org_members"`
	PruneUnmanagedLabels bool   `json:"prune_unmanaged_labels"`

	// OsdiEndpoint is accepted in YAML and used by local commands, but is not
	// part of the canonical compiled IR contract.
	OsdiEndpoint string `json:"-"`
}

// Source is an external read-only collection source (Discord, Slack, ...).
type Source struct {
	Provider  string `json:"provider"`
	Name      string `json:"name"`
	SpaceID   string `json:"space_id"`
	ChannelID string `json:"channel_id"`
	Kind      string `json:"kind"`
	GroupKey  string `json:"group_key"`
}

// Member is a formally registered organization member.
type Member struct {
	Key         string            `json:"key"`
	Name        string            `json:"name"`
	GitHubLogin string            `json:"github_login"`
	Identities  map[string]string `json:"identities"`
	OrgRole     string            `json:"org_role"`
	Bio         string            `json:"bio"`
}

// Group is an organizational group (committee, SIG, WG or team).
type Group struct {
	Key         string      `json:"key"`
	Kind        string      `json:"kind"`
	Description string      `json:"description"`
	Leads       []string    `json:"leads"`
	Members     []string    `json:"members"`
	GitHubTeam  *GitHubTeam `json:"github_team,omitempty"`
}

// GitHubTeam is the optional GitHub Team mapping for a group.
type GitHubTeam struct {
	Slug       string `json:"slug"`
	Privacy    string `json:"privacy"`
	ParentTeam string `json:"parent_team"`
}

// Label is a repository label.
type Label struct {
	Name        string `json:"name"`
	Color       string `json:"color"`
	Description string `json:"description"`
}

// RepoSettings are the repository feature/merge settings.
type RepoSettings struct {
	HasIssues           bool `json:"has_issues"`
	HasDiscussions      bool `json:"has_discussions"`
	HasWiki             bool `json:"has_wiki"`
	HasProjects         bool `json:"has_projects"`
	AllowSquashMerge    bool `json:"allow_squash_merge"`
	AllowMergeCommit    bool `json:"allow_merge_commit"`
	AllowRebaseMerge    bool `json:"allow_rebase_merge"`
	DeleteBranchOnMerge bool `json:"delete_branch_on_merge"`
}

// Repo is a flattened managed repository declaration.
type Repo struct {
	Name            string            `json:"name"`
	FullName        string            `json:"full_name"`
	Description     string            `json:"description"`
	Homepage        string            `json:"homepage"`
	Topics          []string          `json:"topics"`
	Archived        bool              `json:"archived"`
	OwnerGroups     []string          `json:"owner_groups"`
	Settings        RepoSettings      `json:"settings"`
	Labels          []Label           `json:"labels"`
	TeamPermissions map[string]string `json:"team_permissions"`
	Rulesets        []RepoRuleset     `json:"rulesets,omitempty"`
}

// RepoRuleset is a canonical GitHub repository ruleset declaration.
type RepoRuleset struct {
	Name         string               `json:"name"`
	Target       string               `json:"target"`
	Enforcement  string               `json:"enforcement"`
	Include      []string             `json:"include"`
	Exclude      []string             `json:"exclude"`
	BypassActors []RulesetBypassActor `json:"bypass_actors"`
	Rules        RulesetRules         `json:"rules"`
}

// RulesetBypassActor is an actor allowed to bypass a repository ruleset.
type RulesetBypassActor struct {
	ActorType  string `json:"actor_type"`
	ActorID    int    `json:"actor_id,omitempty"`
	BypassMode string `json:"bypass_mode"`
}

// RulesetRules are the rules enforced by a repository ruleset.
type RulesetRules struct {
	Deletion              bool                 `json:"deletion"`
	NonFastForward        bool                 `json:"non_fast_forward"`
	RequiredLinearHistory bool                 `json:"required_linear_history"`
	RequiredSignatures    bool                 `json:"required_signatures"`
	PullRequest           *RulesetPullRequest  `json:"pull_request,omitempty"`
	RequiredStatusChecks  *RulesetStatusChecks `json:"required_status_checks,omitempty"`
}

// RulesetPullRequest configures pull request review requirements.
type RulesetPullRequest struct {
	RequiredApprovingReviewCount   int  `json:"required_approving_review_count"`
	DismissStaleReviewsOnPush      bool `json:"dismiss_stale_reviews_on_push"`
	RequireCodeOwnerReview         bool `json:"require_code_owner_review"`
	RequireLastPushApproval        bool `json:"require_last_push_approval"`
	RequiredReviewThreadResolution bool `json:"required_review_thread_resolution"`
}

// RulesetStatusChecks configures required status check requirements.
type RulesetStatusChecks struct {
	StrictRequiredStatusChecksPolicy bool     `json:"strict_required_status_checks_policy"`
	Checks                           []string `json:"checks"`
}

// DefaultRepoSettings returns OSDI's conservative default repository settings.
func DefaultRepoSettings() RepoSettings {
	return RepoSettings{
		HasIssues:           true,
		HasDiscussions:      false,
		HasWiki:             false,
		HasProjects:         false,
		AllowSquashMerge:    true,
		AllowMergeCommit:    false,
		AllowRebaseMerge:    true,
		DeleteBranchOnMerge: true,
	}
}
