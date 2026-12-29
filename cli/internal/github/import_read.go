package github

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

// ImportOrg is the organization metadata discovered for `osdi import`.
type ImportOrg struct {
	Login       string
	Name        string
	Description string
	Blog        string
}

// ImportRepo is one public repository discovered for `osdi import`.
type ImportRepo struct {
	Name            string
	FullName        string
	Description     string
	Homepage        string
	Topics          []string
	Archived        bool
	Settings        osdiconfig.RepoSettings
	Labels          []osdiconfig.Label
	TeamPermissions map[string]string
}

// ImportTeam is one GitHub team discovered for `osdi import`.
type ImportTeam struct {
	Slug        string
	Name        string
	Description string
	Privacy     string
	ParentSlug  string
	Leads       []string
	Members     []string
}

// ImportOrgMember is one organization member with its GitHub org role.
type ImportOrgMember struct {
	Login string
	Role  string // owner | member
}

// ImportSnapshot is the complete read-only snapshot used to generate an
// `<org>/.osdi` repository.
type ImportSnapshot struct {
	Org      ImportOrg
	Repos    []ImportRepo
	Teams    []ImportTeam
	Members  []ImportOrgMember
	Warnings []string
}

type apiImportOrg struct {
	Login       string `json:"login"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Blog        string `json:"blog"`
}

// ReadImportSnapshot discovers public organization metadata, repositories,
// labels, teams, memberships and org members without modifying GitHub. Missing
// org-level read permissions degrade gracefully into Warnings.
func (c *Client) ReadImportSnapshot(ctx context.Context, org string, includeArchived bool) (*ImportSnapshot, error) {
	org = NormalizeLogin(org)
	snapshot := &ImportSnapshot{
		Org:      ImportOrg{Login: org},
		Warnings: []string{},
	}

	var meta apiImportOrg
	if err := c.get(ctx, fmt.Sprintf("/orgs/%s", esc(org)), &meta); err != nil {
		return nil, err
	}
	snapshot.Org = ImportOrg{
		Login:       org,
		Name:        strings.TrimSpace(meta.Name),
		Description: strings.TrimSpace(meta.Description),
		Blog:        strings.TrimSpace(meta.Blog),
	}

	teams, err := listAll[apiTeam](ctx, c, fmt.Sprintf("/orgs/%s/teams", esc(org)))
	if err != nil {
		if isImportDegradeStatus(err, http.StatusForbidden, http.StatusNotFound) {
			snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf(
				"teams unavailable for %s (HTTP %d); skipping team discovery (token may lack read:org scope)",
				org, apiErrorStatus(err),
			))
		} else {
			return nil, err
		}
	} else {
		seenTeams := map[string]bool{}
		sortedTeams := append([]apiTeam(nil), teams...)
		sort.SliceStable(sortedTeams, func(i, j int) bool {
			return NormalizeSlug(sortedTeams[i].Slug) < NormalizeSlug(sortedTeams[j].Slug)
		})
		for _, team := range sortedTeams {
			slug := NormalizeSlug(team.Slug)
			if slug == "" || seenTeams[slug] {
				continue
			}
			seenTeams[slug] = true
			importTeam := ImportTeam{
				Slug:        slug,
				Name:        strings.TrimSpace(team.Name),
				Description: strings.TrimSpace(team.Description),
				Privacy:     normalizeImportTeamPrivacy(team.Privacy),
				Leads:       []string{},
				Members:     []string{},
			}
			if team.Parent != nil {
				importTeam.ParentSlug = NormalizeSlug(team.Parent.Slug)
			}
			leads, err := c.importTeamRoleMembers(ctx, org, slug, "maintainer", snapshot)
			if err != nil {
				return nil, err
			}
			members, err := c.importTeamRoleMembers(ctx, org, slug, "member", snapshot)
			if err != nil {
				return nil, err
			}
			leadSet := map[string]bool{}
			for _, login := range leads {
				if !leadSet[login] {
					leadSet[login] = true
					importTeam.Leads = append(importTeam.Leads, login)
				}
			}
			memberSet := map[string]bool{}
			for _, login := range members {
				if leadSet[login] || memberSet[login] {
					continue
				}
				memberSet[login] = true
				importTeam.Members = append(importTeam.Members, login)
			}
			sort.Strings(importTeam.Leads)
			sort.Strings(importTeam.Members)
			snapshot.Teams = append(snapshot.Teams, importTeam)
		}
	}

	// Public repositories only: private repos must never be imported.
	repos, err := listAll[apiRepo](ctx, c, fmt.Sprintf("/orgs/%s/repos?type=public", esc(org)))
	if err != nil {
		return nil, err
	}
	sortedRepos := append([]apiRepo(nil), repos...)
	sort.SliceStable(sortedRepos, func(i, j int) bool {
		return strings.ToLower(sortedRepos[i].Name) < strings.ToLower(sortedRepos[j].Name)
	})
	for _, listed := range sortedRepos {
		if listed.Private {
			continue
		}
		name := strings.TrimSpace(listed.Name)
		if name == "" || strings.EqualFold(name, ".osdi") {
			continue
		}
		if listed.Archived && !includeArchived {
			continue
		}

		var detail apiRepo
		if err := c.get(ctx, fmt.Sprintf("/repos/%s/%s", esc(org), esc(name)), &detail); err != nil {
			return nil, err
		}
		if detail.Private {
			continue
		}
		repoName := strings.TrimSpace(detail.Name)
		if repoName == "" {
			repoName = name
		}
		if strings.EqualFold(repoName, ".osdi") {
			continue
		}
		if detail.Archived && !includeArchived {
			continue
		}

		importRepo := ImportRepo{
			Name:        repoName,
			FullName:    strings.TrimSpace(detail.FullName),
			Description: strings.TrimSpace(detail.Description),
			Homepage:    strings.TrimSpace(detail.Homepage),
			Topics:      append([]string{}, detail.Topics...),
			Archived:    detail.Archived,
			Settings: osdiconfig.RepoSettings{
				HasIssues:           detail.HasIssues,
				HasDiscussions:      detail.HasDiscussions,
				HasWiki:             detail.HasWiki,
				HasProjects:         detail.HasProjects,
				AllowSquashMerge:    boolValueOrFalse(detail.AllowSquashMerge),
				AllowMergeCommit:    boolValueOrFalse(detail.AllowMergeCommit),
				AllowRebaseMerge:    boolValueOrFalse(detail.AllowRebaseMerge),
				DeleteBranchOnMerge: boolValueOrFalse(detail.DeleteBranchOnMerge),
			},
			Labels:          []osdiconfig.Label{},
			TeamPermissions: map[string]string{},
		}

		labels, err := listAll[apiLabel](ctx, c, fmt.Sprintf("/repos/%s/%s/labels", esc(org), esc(repoName)))
		if err != nil {
			return nil, err
		}
		for _, label := range labels {
			importRepo.Labels = append(importRepo.Labels, osdiconfig.Label{
				Name:        strings.TrimSpace(label.Name),
				Color:       strings.ToLower(strings.TrimPrefix(strings.TrimSpace(label.Color), "#")),
				Description: strings.TrimSpace(label.Description),
			})
		}

		repoTeams, err := listAll[apiRepoTeam](ctx, c, fmt.Sprintf("/repos/%s/%s/teams", esc(org), esc(repoName)))
		if err != nil {
			if isImportDegradeStatus(err, http.StatusForbidden, http.StatusNotFound) {
				snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf(
					"team permissions unavailable for %s/%s (HTTP %d); skipping",
					org, repoName, apiErrorStatus(err),
				))
			} else {
				return nil, err
			}
		} else {
			for _, repoTeam := range repoTeams {
				slug := NormalizeSlug(repoTeam.Slug)
				if slug == "" {
					continue
				}
				permission := normalizeImportPermission(repoTeam.Permission, repoTeam.Permissions)
				if permission == "" {
					snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf(
						"skipping unsupported permission %q for team %s on %s/%s",
						repoTeam.Permission, slug, org, repoName,
					))
					continue
				}
				importRepo.TeamPermissions[slug] = permission
			}
		}
		snapshot.Repos = append(snapshot.Repos, importRepo)
	}

	memberRoles := map[string]string{}
	owners, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/members?role=admin", esc(org)))
	if err != nil {
		if isImportDegradeStatus(err, http.StatusForbidden, http.StatusNotFound) {
			snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf(
				"organization owners unavailable for %s (HTTP %d); skipping (token may lack read:org scope)",
				org, apiErrorStatus(err),
			))
		} else {
			return nil, err
		}
	} else {
		for _, user := range owners {
			if login := NormalizeLogin(user.Login); login != "" {
				memberRoles[login] = "owner"
			}
		}
	}
	members, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/members?role=member", esc(org)))
	if err != nil {
		if isImportDegradeStatus(err, http.StatusForbidden, http.StatusNotFound) {
			snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf(
				"organization members unavailable for %s (HTTP %d); skipping (token may lack read:org scope)",
				org, apiErrorStatus(err),
			))
		} else {
			return nil, err
		}
	} else {
		for _, user := range members {
			login := NormalizeLogin(user.Login)
			if login == "" {
				continue
			}
			if _, isOwner := memberRoles[login]; !isOwner {
				memberRoles[login] = "member"
			}
		}
	}
	for login, role := range memberRoles {
		snapshot.Members = append(snapshot.Members, ImportOrgMember{Login: login, Role: role})
	}
	sort.Slice(snapshot.Members, func(i, j int) bool {
		return snapshot.Members[i].Login < snapshot.Members[j].Login
	})
	return snapshot, nil
}

func (c *Client) importTeamRoleMembers(ctx context.Context, org, slug, role string, snapshot *ImportSnapshot) ([]string, error) {
	users, err := listAll[apiUser](ctx, c, fmt.Sprintf("/orgs/%s/teams/%s/members?role=%s", esc(org), esc(slug), role))
	if err != nil {
		if isImportDegradeStatus(err, http.StatusForbidden, http.StatusNotFound) {
			snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf(
				"cannot read %s members for team %s (HTTP %d); skipping",
				role, slug, apiErrorStatus(err),
			))
			return nil, nil
		}
		return nil, err
	}
	logins := make([]string, 0, len(users))
	for _, user := range users {
		if login := NormalizeLogin(user.Login); login != "" {
			logins = append(logins, login)
		}
	}
	sort.Strings(logins)
	return logins, nil
}

func apiErrorStatus(err error) int {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return apiErr.Status
	}
	return 0
}

func isImportDegradeStatus(err error, statuses ...int) bool {
	status := apiErrorStatus(err)
	if status == 0 {
		return false
	}
	for _, want := range statuses {
		if status == want {
			return true
		}
	}
	return false
}

func normalizeImportTeamPrivacy(privacy string) string {
	privacy = strings.ToLower(strings.TrimSpace(privacy))
	if privacy == "secret" {
		return "secret"
	}
	return "closed"
}

func normalizeImportPermission(permission string, permissions map[string]bool) string {
	normalized := strings.ToLower(strings.TrimSpace(permission))
	switch normalized {
	case "read":
		normalized = "pull"
	case "write":
		normalized = "push"
	}
	switch normalized {
	case "pull", "triage", "push", "maintain", "admin":
		return normalized
	}
	if mapped := permissionFromMap(permissions); mapped != "" {
		return mapped
	}
	return ""
}
