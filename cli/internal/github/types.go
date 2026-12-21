package github

import (
	"context"
	"strings"

	osdiconfig "github.com/osdi-dev/osdi/cli/internal/config"
)

// ManagedTargets tells the live-state reader which resources are declared in
// YAML configuration so it can fetch detailed state only for those resources.
type ManagedTargets struct {
	Repos            []string
	Teams            []string
	IncludeOrgMember bool
}

// RepoState is the live GitHub repository state relevant to governance.
type RepoState struct {
	Exists      bool
	Name        string
	FullName    string
	Description string
	Homepage    string
	Topics      []string
	Archived    bool
	Settings    osdiconfig.RepoSettings
	Teams       map[string]string // team slug -> permission
	Labels      []osdiconfig.Label
}

// TeamState is the live GitHub organization team state.
type TeamState struct {
	Slug       string
	Name       string
	Privacy    string
	ParentTeam string
	Members    map[string]string // github login -> role (member|maintainer)
}

// OrgMemberState is a live organization membership role.
type OrgMemberState struct {
	Login string
	Role  string // owner | member
}

// LiveState is the full live snapshot needed by the diff engine.
type LiveState struct {
	Org     string
	Teams   map[string]TeamState
	Repos   map[string]RepoState
	Members map[string]OrgMemberState
}

// Reader reads live GitHub state for an organization.
type Reader interface {
	ReadLiveState(ctx context.Context, org string, targets ManagedTargets) (*LiveState, error)
}

// NormalizeLogin lowercases and trims a GitHub login.
func NormalizeLogin(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

// NormalizeSlug lowercases and trims a team slug.
func NormalizeSlug(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
