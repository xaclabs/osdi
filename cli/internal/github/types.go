package github

import (
	"context"
	"strings"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

// ManagedTargets tells the live-state reader which resources are declared in
// YAML configuration so it can fetch detailed state only for those resources.
type ManagedTargets struct {
	Repos            []string
	Teams            []string
	IncludeOrgMember bool
	// RepoRulesets maps lowercase repo name to desired ruleset names so the
	// client can fetch full detail only for rulesets managed by OSDI.
	RepoRulesets map[string][]string
}

// RepoRulesetState is a live GitHub repository ruleset with its API ID.
type RepoRulesetState struct {
	ID      int64
	Ruleset osdiconfig.RepoRuleset
}

// RepoState is the live GitHub repository state relevant to governance.
type RepoState struct {
	Exists              bool
	Name                string
	FullName            string
	Description         string
	Homepage            string
	Topics              []string
	Archived            bool
	Settings            osdiconfig.RepoSettings
	Teams               map[string]string // team slug -> permission
	Labels              []osdiconfig.Label
	Rulesets            map[string]RepoRulesetState // lowercase name -> state
	RulesetsUnavailable bool
	// TeamsUnavailable is true when the token could not read repository team
	// permissions (401/403/404); repo_team_permission diffing is skipped.
	TeamsUnavailable bool
	// UnavailableSettings contains setting names (for example
	// "allow_squash_merge") that GitHub omitted from the repository response
	// because the token lacks admin/push access. Nil or empty means every
	// setting is known.
	UnavailableSettings map[string]bool
}

// TeamState is the live GitHub organization team state.
type TeamState struct {
	Slug        string
	Name        string
	Description string
	Privacy     string
	ParentTeam  string
	Members     map[string]string // github login -> role (member|maintainer)
}

// OrgProfileState is the live GitHub organization profile.
type OrgProfileState struct {
	Name        string
	Description string
	Blog        string
}

// OrgMemberState is a live organization membership role.
type OrgMemberState struct {
	Login string
	Role  string // owner | member
}

// LiveState is the full live snapshot needed by the diff engine.
type LiveState struct {
	Org                   string
	OrgProfile            OrgProfileState
	OrgProfileUnavailable bool
	Teams                 map[string]TeamState
	TeamsUnavailable      bool
	Repos                 map[string]RepoState
	Members               map[string]OrgMemberState
	MembersUnavailable    bool
	Warnings              []string
}

// Reader reads live GitHub state for an organization.
type Reader interface {
	ReadLiveState(ctx context.Context, org string, targets ManagedTargets) (*LiveState, error)
}

// NormalizeLogin lowercases and trims a GitHub login.
func NormalizeLogin(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// NormalizeSlug lowercases and trims a team slug.
func NormalizeSlug(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
