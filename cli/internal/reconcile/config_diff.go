package reconcile

import (
	"strings"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
)

// LiveStateFromIR maps a compiled base OSDI configuration into the live-state
// shape consumed by Compute, enabling an offline semantic config diff between
// two compiled configurations. A nil baseIR yields an empty live state (every
// desired resource is treated as new).
func LiveStateFromIR(baseIR *osdiconfig.IR) *github.LiveState {
	state := &github.LiveState{
		Teams:   map[string]github.TeamState{},
		Repos:   map[string]github.RepoState{},
		Members: map[string]github.OrgMemberState{},
	}
	if baseIR == nil {
		return state
	}
	state.Org = baseIR.GitHubOrg
	state.OrgProfile = github.OrgProfileState{
		Name:        baseIR.Organization.DisplayName,
		Description: baseIR.Organization.Description,
		Blog:        baseIR.Organization.Website,
	}

	for _, m := range baseIR.Members {
		login := github.NormalizeLogin(m.GitHubLogin)
		if login == "" {
			continue
		}
		role := strings.ToLower(strings.TrimSpace(m.OrgRole))
		if role != "owner" && role != "member" {
			continue
		}
		state.Members[login] = github.OrgMemberState{Login: login, Role: role}
	}

	for _, g := range baseIR.Groups {
		if g.GitHubTeam == nil {
			continue
		}
		slug := github.NormalizeSlug(g.GitHubTeam.Slug)
		if slug == "" {
			continue
		}
		privacy := github.NormalizeSlug(g.GitHubTeam.Privacy)
		if privacy == "" {
			privacy = "closed"
		}
		members := map[string]string{}
		for _, login := range g.Leads {
			if l := github.NormalizeLogin(login); l != "" {
				members[l] = "maintainer"
			}
		}
		for _, login := range g.Members {
			if l := github.NormalizeLogin(login); l != "" {
				if _, isLead := members[l]; !isLead {
					members[l] = "member"
				}
			}
		}
		state.Teams[slug] = github.TeamState{
			Slug:        slug,
			Description: g.Description,
			Privacy:     privacy,
			ParentTeam:  github.NormalizeSlug(g.GitHubTeam.ParentTeam),
			Members:     members,
		}
	}

	for _, r := range baseIR.Repos {
		key := strings.ToLower(strings.TrimSpace(r.Name))
		if key == "" {
			continue
		}
		fullName := r.FullName
		if fullName == "" {
			fullName = strings.ToLower(baseIR.GitHubOrg + "/" + r.Name)
		}
		teams := map[string]string{}
		for slug, perm := range r.TeamPermissions {
			if s := github.NormalizeSlug(slug); s != "" {
				teams[s] = strings.ToLower(strings.TrimSpace(perm))
			}
		}
		rulesets := map[string]github.RepoRulesetState{}
		for _, rs := range r.Rulesets {
			name := strings.TrimSpace(rs.Name)
			if name == "" {
				continue
			}
			rulesets[strings.ToLower(name)] = github.RepoRulesetState{
				Ruleset: osdiconfig.CanonicalizeRepoRuleset(rs),
			}
		}
		state.Repos[key] = github.RepoState{
			Exists:      true,
			Name:        r.Name,
			FullName:    fullName,
			Description: r.Description,
			Homepage:    r.Homepage,
			Topics:      append([]string{}, r.Topics...),
			Archived:    r.Archived,
			Settings:    r.Settings,
			Teams:       teams,
			Labels:      append([]osdiconfig.Label{}, r.Labels...),
			Rulesets:    rulesets,
		}
	}
	return state
}

// ComputeConfigDiff computes the semantic diff between a base configuration
// and a head configuration without contacting GitHub.
func ComputeConfigDiff(baseIR, headIR *osdiconfig.IR) *Plan {
	live := LiveStateFromIR(baseIR)
	if headIR != nil {
		live.Org = headIR.GitHubOrg
	}
	return Compute(headIR, live)
}
