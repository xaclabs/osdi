// Package reconcile implements the OSDI GitOps diff/plan engine and apply executor.
package reconcile

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
)

// Risk classifies the blast radius of a planned action.
type Risk string

const (
	RiskSafe        Risk = "SAFE"
	RiskModerate    Risk = "MODERATE"
	RiskDestructive Risk = "DESTRUCTIVE"
	RiskUnmanaged   Risk = "unmanaged"
)

// Tag renders the bracketed risk label used by markdown/tree output.
func (r Risk) Tag() string {
	if r == RiskUnmanaged {
		return "unmanaged"
	}
	return "[" + string(r) + "]"
}

// Action is one atomic planned change (or informational unmanaged notice).
type Action struct {
	Resource string         `json:"resource"`
	Target   string         `json:"target"`
	Op       string         `json:"op"`
	Key      string         `json:"key,omitempty"`
	Risk     Risk           `json:"risk"`
	Summary  string         `json:"summary"`
	Before   string         `json:"before,omitempty"`
	After    string         `json:"after,omitempty"`
	Args     map[string]any `json:"args,omitempty"`
}

// Plan is the deterministic result of comparing compiled IR to live state.
type Plan struct {
	Org      string   `json:"org"`
	Actions  []Action `json:"actions"`
	Warnings []string `json:"warnings,omitempty"`
}

// HasChanges reports whether any actionable (non-unmanaged) change exists.
func (p *Plan) HasChanges() bool {
	if p == nil {
		return false
	}
	for _, a := range p.Actions {
		if a.Risk != RiskUnmanaged {
			return true
		}
	}
	return false
}

// Counts returns counts by risk class.
func (p *Plan) Counts() (safe, moderate, destructive, unmanaged int) {
	if p == nil {
		return
	}
	for _, a := range p.Actions {
		switch a.Risk {
		case RiskSafe:
			safe++
		case RiskModerate:
			moderate++
		case RiskDestructive:
			destructive++
		case RiskUnmanaged:
			unmanaged++
		}
	}
	return
}

// ChangeCount returns the number of actionable changes.
func (p *Plan) ChangeCount() int {
	if p == nil {
		return 0
	}
	s, m, d, _ := p.Counts()
	return s + m + d
}

// DestructiveActions returns all destructive actions in plan order.
func (p *Plan) DestructiveActions() []Action {
	var out []Action
	if p == nil {
		return out
	}
	for _, a := range p.Actions {
		if a.Risk == RiskDestructive {
			out = append(out, a)
		}
	}
	return out
}

// ExitCode implements Terraform-style --detailed-exitcode semantics:
// 0 = no changes, 2 = drift/changes detected.
func (p *Plan) DetailedExitCode() int {
	if p != nil && p.HasChanges() {
		return 2
	}
	return 0
}

var settingsOrder = []string{
	"has_issues",
	"has_discussions",
	"has_wiki",
	"has_projects",
	"allow_squash_merge",
	"allow_merge_commit",
	"allow_rebase_merge",
	"delete_branch_on_merge",
}

func settingValue(s osdiconfig.RepoSettings, name string) bool {
	switch name {
	case "has_issues":
		return s.HasIssues
	case "has_discussions":
		return s.HasDiscussions
	case "has_wiki":
		return s.HasWiki
	case "has_projects":
		return s.HasProjects
	case "allow_squash_merge":
		return s.AllowSquashMerge
	case "allow_merge_commit":
		return s.AllowMergeCommit
	case "allow_rebase_merge":
		return s.AllowRebaseMerge
	case "delete_branch_on_merge":
		return s.DeleteBranchOnMerge
	}
	return false
}

var permissionRank = map[string]int{
	"pull":     1,
	"triage":   2,
	"push":     3,
	"maintain": 4,
	"admin":    5,
}

type desiredTeam struct {
	slug        string
	description string
	privacy     string
	parent      string
	roles       map[string]string
}

// Compute builds a deterministic plan from compiled IR and live state.
func Compute(ir *osdiconfig.IR, live *github.LiveState) *Plan {
	plan := &Plan{Org: ir.GitHubOrg}
	if live == nil {
		live = &github.LiveState{
			Teams:   map[string]github.TeamState{},
			Repos:   map[string]github.RepoState{},
			Members: map[string]github.OrgMemberState{},
		}
	}
	if live.Teams == nil {
		live.Teams = map[string]github.TeamState{}
	}
	if live.Repos == nil {
		live.Repos = map[string]github.RepoState{}
	}
	if live.Members == nil {
		live.Members = map[string]github.OrgMemberState{}
	}
	plan.Warnings = append(plan.Warnings, live.Warnings...)

	add := func(a Action) { plan.Actions = append(plan.Actions, a) }

	// ---- Org membership (only when manage_org_members = true) ----
	if ir.Organization.ManageOrgMembers && !live.MembersUnavailable {
		desiredMembers := map[string]string{}
		for _, m := range ir.Members {
			login := github.NormalizeLogin(m.GitHubLogin)
			if login == "" {
				continue
			}
			if m.OrgRole == "owner" || m.OrgRole == "member" {
				desiredMembers[login] = m.OrgRole
			}
		}
		desiredLogins := sortedKeys(desiredMembers)
		for _, login := range desiredLogins {
			desiredRole := desiredMembers[login]
			cur, ok := live.Members[login]
			if !ok || cur.Login == "" {
				add(Action{
					Resource: "org_member", Target: ir.GitHubOrg + "/" + login, Op: "add_org_member", Key: login,
					Risk: RiskModerate, Summary: fmt.Sprintf("add %s to organization as %s", login, desiredRole),
					Before: "", After: desiredRole,
					Args: map[string]any{"login": login, "role": desiredRole},
				})
				continue
			}
			curRole := cur.Role
			if curRole == "" {
				curRole = "member"
			}
			if !strings.EqualFold(curRole, desiredRole) {
				risk := RiskModerate
				op := "promote_org_member"
				summary := fmt.Sprintf("promote %s organization role %s -> %s", login, curRole, desiredRole)
				if desiredRole == "member" && curRole == "owner" {
					risk = RiskDestructive
					op = "demote_org_member"
					summary = fmt.Sprintf("demote %s organization role %s -> %s", login, curRole, desiredRole)
				}
				add(Action{
					Resource: "org_member", Target: ir.GitHubOrg + "/" + login, Op: op, Key: login,
					Risk: risk, Summary: summary, Before: curRole, After: desiredRole,
					Args: map[string]any{"login": login, "role": desiredRole},
				})
			}
		}
		liveLogins := make([]string, 0, len(live.Members))
		for login := range live.Members {
			liveLogins = append(liveLogins, login)
		}
		sort.Strings(liveLogins)
		for _, login := range liveLogins {
			if _, ok := desiredMembers[login]; ok {
				continue
			}
			cur := live.Members[login]
			curRole := cur.Role
			if curRole == "" {
				curRole = "member"
			}
			add(Action{
				Resource: "org_member", Target: ir.GitHubOrg + "/" + login, Op: "remove_org_member", Key: login,
				Risk: RiskDestructive, Summary: fmt.Sprintf("remove %s from organization (current role %s)", login, curRole),
				Before: curRole, After: "",
				Args: map[string]any{"login": login},
			})
		}
	}

	// ---- Organization profile (display_name, description, website) ----
	if !live.OrgProfileUnavailable {
		profileFields := []struct {
			yamlField string
			apiField  string
			desired   string
			live      string
		}{
			{"display_name", "name", ir.Organization.DisplayName, live.OrgProfile.Name},
			{"description", "description", ir.Organization.Description, live.OrgProfile.Description},
			{"website", "blog", ir.Organization.Website, live.OrgProfile.Blog},
		}
		for _, f := range profileFields {
			if f.desired == "" || f.desired == f.live {
				continue
			}
			add(Action{
				Resource: "org_profile", Target: ir.GitHubOrg, Op: "update_org_profile", Key: f.yamlField,
				Risk: RiskSafe, Summary: fmt.Sprintf("update organization %s", f.yamlField),
				Before: f.live, After: f.desired,
				Args: map[string]any{"field": f.apiField, "value": f.desired},
			})
		}
	}

	// ---- Teams from groups with github_team blocks ----
	desiredTeams := map[string]*desiredTeam{}
	var teamSlugOrder []string
	for _, g := range ir.Groups {
		if g.GitHubTeam == nil {
			continue
		}
		slug := github.NormalizeSlug(g.GitHubTeam.Slug)
		if slug == "" {
			continue
		}
		dt, exists := desiredTeams[slug]
		if !exists {
			privacy := github.NormalizeSlug(g.GitHubTeam.Privacy)
			if privacy == "" {
				privacy = "closed"
			}
			dt = &desiredTeam{
				slug:        slug,
				description: g.Description,
				privacy:     privacy,
				parent:      github.NormalizeSlug(g.GitHubTeam.ParentTeam),
				roles:       map[string]string{},
			}
			desiredTeams[slug] = dt
			teamSlugOrder = append(teamSlugOrder, slug)
		} else {
			plan.Warnings = append(plan.Warnings, fmt.Sprintf("multiple groups map to github_team slug %q; merging memberships", slug))
		}
		for _, login := range g.Leads {
			if l := github.NormalizeLogin(login); l != "" {
				dt.roles[l] = "maintainer"
			}
		}
		for _, login := range g.Members {
			if l := github.NormalizeLogin(login); l != "" {
				if _, isLead := dt.roles[l]; !isLead {
					dt.roles[l] = "member"
				}
			}
		}
	}
	sort.Strings(teamSlugOrder)
	targetTeam := func(slug string) string { return ir.GitHubOrg + "/" + slug }
	if !live.TeamsUnavailable {
		for _, slug := range teamSlugOrder {
			dt := desiredTeams[slug]
			liveTeam, exists := live.Teams[slug]
			liveMembers := map[string]string{}
			if exists {
				for l, role := range liveTeam.Members {
					liveMembers[github.NormalizeLogin(l)] = strings.ToLower(strings.TrimSpace(role))
				}
			}
			if !exists {
				parentLabel := dt.parent
				if parentLabel == "" {
					parentLabel = "(none)"
				}
				add(Action{
					Resource: "team", Target: targetTeam(slug), Op: "create_team", Key: slug,
					Risk:    RiskModerate,
					Summary: fmt.Sprintf("create team %s (privacy=%s, parent=%s)", slug, dt.privacy, parentLabel),
					Before:  "", After: dt.privacy,
					Args: map[string]any{"slug": slug, "privacy": dt.privacy, "parent": dt.parent, "description": dt.description},
				})
			} else {
				curPrivacy := github.NormalizeSlug(liveTeam.Privacy)
				if curPrivacy == "" {
					curPrivacy = "closed"
				}
				if curPrivacy != dt.privacy {
					add(Action{
						Resource: "team", Target: targetTeam(slug), Op: "update_team_privacy", Key: slug,
						Risk:    RiskModerate,
						Summary: fmt.Sprintf("update team %s privacy %s -> %s", slug, curPrivacy, dt.privacy),
						Before:  curPrivacy, After: dt.privacy,
						Args: map[string]any{"slug": slug, "privacy": dt.privacy},
					})
				}
				curParent := github.NormalizeSlug(liveTeam.ParentTeam)
				if curParent != dt.parent {
					beforeLabel, afterLabel := curParent, dt.parent
					if beforeLabel == "" {
						beforeLabel = "(none)"
					}
					if afterLabel == "" {
						afterLabel = "(none)"
					}
					add(Action{
						Resource: "team", Target: targetTeam(slug), Op: "update_team_parent", Key: slug,
						Risk:    RiskModerate,
						Summary: fmt.Sprintf("update team %s parent %s -> %s", slug, beforeLabel, afterLabel),
						Before:  curParent, After: dt.parent,
						Args: map[string]any{
							"slug": slug, "parent": dt.parent, "parentChanged": true, "beforeParent": curParent,
							"privacy": dt.privacy,
						},
					})
				}
				if strings.TrimSpace(dt.description) != "" && dt.description != liveTeam.Description {
					add(Action{
						Resource: "team", Target: targetTeam(slug), Op: "update_team_description", Key: slug,
						Risk: RiskSafe, Summary: fmt.Sprintf("update team %s description", slug),
						Before: liveTeam.Description, After: dt.description,
						Args: map[string]any{
							"slug": slug, "description": dt.description, "privacy": dt.privacy,
							"parent": dt.parent, "parentChanged": false,
						},
					})
				}
			}
			// Team memberships.
			desiredLogins := sortedKeys(dt.roles)
			for _, login := range desiredLogins {
				desiredRole := dt.roles[login]
				curRole, memberExists := liveMembers[login]
				if !memberExists {
					add(Action{
						Resource: "team_member", Target: targetTeam(slug) + "/" + login, Op: "add_team_member", Key: slug + "/" + login,
						Risk:    RiskModerate,
						Summary: fmt.Sprintf("add %s to team %s as %s", login, slug, desiredRole),
						Before:  "", After: desiredRole,
						Args: map[string]any{"slug": slug, "login": login, "role": desiredRole},
					})
					continue
				}
				if curRole == "" {
					curRole = "member"
				}
				if curRole != desiredRole {
					risk := RiskModerate
					op := "upgrade_team_member_role"
					summary := fmt.Sprintf("promote %s in team %s: %s -> %s", login, slug, curRole, desiredRole)
					if desiredRole == "member" && curRole == "maintainer" {
						risk = RiskDestructive
						op = "demote_team_member_role"
						summary = fmt.Sprintf("demote %s in team %s: %s -> %s", login, slug, curRole, desiredRole)
					}
					add(Action{
						Resource: "team_member", Target: targetTeam(slug) + "/" + login, Op: op, Key: slug + "/" + login,
						Risk: risk, Summary: summary, Before: curRole, After: desiredRole,
						Args: map[string]any{"slug": slug, "login": login, "role": desiredRole},
					})
				}
			}
			liveLogins := make([]string, 0, len(liveMembers))
			for login := range liveMembers {
				liveLogins = append(liveLogins, login)
			}
			sort.Strings(liveLogins)
			for _, login := range liveLogins {
				if _, ok := dt.roles[login]; ok {
					continue
				}
				curRole := liveMembers[login]
				if curRole == "" {
					curRole = "member"
				}
				add(Action{
					Resource: "team_member", Target: targetTeam(slug) + "/" + login, Op: "remove_team_member", Key: slug + "/" + login,
					Risk:    RiskDestructive,
					Summary: fmt.Sprintf("remove %s from team %s", login, slug),
					Before:  curRole, After: "",
					Args: map[string]any{"slug": slug, "login": login},
				})
			}
		}
		// Unmanaged live teams (informational only; never modified or deleted).
		liveTeamSlugs := make([]string, 0, len(live.Teams))
		for slug := range live.Teams {
			liveTeamSlugs = append(liveTeamSlugs, slug)
		}
		sort.Strings(liveTeamSlugs)
		for _, rawSlug := range liveTeamSlugs {
			slug := github.NormalizeSlug(rawSlug)
			if _, managed := desiredTeams[slug]; managed {
				continue
			}
			lt := live.Teams[rawSlug]
			add(Action{
				Resource: "team", Target: targetTeam(slug), Op: "unmanaged", Key: slug,
				Risk:    RiskUnmanaged,
				Summary: fmt.Sprintf("unmanaged team %s (not declared in OSDI YAML; left untouched)", slug),
				Before:  lt.Privacy, After: lt.Privacy,
			})
		}
	}

	// ---- Managed repositories ----
	managedRepoKeys := map[string]bool{}
	configuredRepos := append([]osdiconfig.Repo{}, ir.Repos...)
	sort.SliceStable(configuredRepos, func(i, j int) bool {
		return strings.ToLower(configuredRepos[i].Name) < strings.ToLower(configuredRepos[j].Name)
	})
	for _, repo := range configuredRepos {
		key := strings.ToLower(repo.Name)
		managedRepoKeys[key] = true
		fullName := repo.FullName
		if fullName == "" {
			fullName = strings.ToLower(ir.GitHubOrg + "/" + repo.Name)
		}
		liveRepo, exists := live.Repos[key]
		created := !exists || !liveRepo.Exists
		if created {
			liveRepo = github.RepoState{
				Exists: false, Name: repo.Name, FullName: fullName,
				Topics: []string{}, Teams: map[string]string{}, Labels: []osdiconfig.Label{},
				Settings: osdiconfig.RepoSettings{},
			}
			add(Action{
				Resource: "repo", Target: fullName, Op: "create_repo", Key: repo.Name,
				Risk: RiskModerate, Summary: fmt.Sprintf("create repository %s", fullName),
				Before: "", After: fmt.Sprintf("description=%q homepage=%q", repo.Description, repo.Homepage),
				Args: map[string]any{"repo": repo.Name, "description": repo.Description, "homepage": repo.Homepage},
			})
		} else if liveRepo.FullName == "" {
			liveRepo.FullName = fullName
		}
		repoArg := repo.Name

		// Description and homepage ([SAFE]). For newly created repos these are
		// already sent in CreateRepo, so do not emit redundant update actions.
		if !created && liveRepo.Description != repo.Description {
			add(Action{
				Resource: "repo_setting", Target: fullName, Op: "update_repo_field", Key: "description",
				Risk: RiskSafe, Summary: "update repository description",
				Before: liveRepo.Description, After: repo.Description,
				Args: map[string]any{"repo": repoArg, "field": "description", "value": repo.Description},
			})
		}
		if !created && liveRepo.Homepage != repo.Homepage {
			add(Action{
				Resource: "repo_setting", Target: fullName, Op: "update_repo_field", Key: "homepage",
				Risk: RiskSafe, Summary: "update repository homepage",
				Before: liveRepo.Homepage, After: repo.Homepage,
				Args: map[string]any{"repo": repoArg, "field": "homepage", "value": repo.Homepage},
			})
		}

		// Topics ([SAFE]).
		if !equalStringSets(liveRepo.Topics, repo.Topics) {
			lowerTopics := make([]string, 0, len(repo.Topics))
			for _, t := range sortedCopy(repo.Topics) {
				if t = strings.ToLower(strings.TrimSpace(t)); t != "" {
					lowerTopics = append(lowerTopics, t)
				}
			}
			add(Action{
				Resource: "repo_topic", Target: fullName, Op: "update_repo_topics", Key: "topics",
				Risk: RiskSafe, Summary: "update repository topics",
				Before: strings.Join(sortedCopy(liveRepo.Topics), ", "), After: strings.Join(lowerTopics, ", "),
				Args: map[string]any{"repo": repoArg, "topics": lowerTopics},
			})
		}

		// Archived state (archive is destructive; unarchive is moderate).
		if repo.Archived && !liveRepo.Archived {
			add(Action{
				Resource: "repo_setting", Target: fullName, Op: "archive_repo", Key: "archived",
				Risk: RiskDestructive, Summary: "archive repository (archived = true)",
				Before: "false", After: "true",
				Args: map[string]any{"repo": repoArg, "archived": true},
			})
		} else if !repo.Archived && liveRepo.Archived {
			add(Action{
				Resource: "repo_setting", Target: fullName, Op: "unarchive_repo", Key: "archived",
				Risk: RiskModerate, Summary: "unarchive repository (archived = false)",
				Before: "true", After: "false",
				Args: map[string]any{"repo": repoArg, "archived": false},
			})
		}

		// Feature/merge settings ([SAFE]).
		for _, name := range settingsOrder {
			if liveRepo.UnavailableSettings[name] {
				continue
			}
			want := settingValue(repo.Settings, name)
			got := settingValue(liveRepo.Settings, name)
			if want == got {
				continue
			}
			add(Action{
				Resource: "repo_setting", Target: fullName, Op: "update_repo_setting", Key: name,
				Risk: RiskSafe, Summary: fmt.Sprintf("set %s = %t", name, want),
				Before: strconv.FormatBool(got), After: strconv.FormatBool(want),
				Args: map[string]any{"repo": repoArg, "field": name, "value": want},
			})
		}

		// Labels.
		desiredLabels := map[string]osdiconfig.Label{}
		for _, l := range repo.Labels {
			desiredLabels[strings.ToLower(l.Name)] = l
		}
		liveLabels := map[string]osdiconfig.Label{}
		for _, l := range liveRepo.Labels {
			liveLabels[strings.ToLower(l.Name)] = osdiconfig.Label{
				Name: l.Name, Color: normalizeColor(l.Color), Description: l.Description,
			}
		}
		desiredLabelKeys := sortedKeys(desiredLabels)
		for _, lk := range desiredLabelKeys {
			want := desiredLabels[lk]
			want.Color = normalizeColor(want.Color)
			cur, ok := liveLabels[lk]
			if !ok {
				add(Action{
					Resource: "repo_label", Target: fullName, Op: "create_repo_label", Key: want.Name,
					Risk: RiskSafe, Summary: fmt.Sprintf("create label %s", want.Name),
					Before: "", After: labelDisplay(want),
					Args: map[string]any{
						"repo": repoArg, "name": want.Name, "color": want.Color, "description": want.Description,
					},
				})
				continue
			}
			if cur.Color != want.Color || cur.Description != want.Description {
				add(Action{
					Resource: "repo_label", Target: fullName, Op: "update_repo_label", Key: want.Name,
					Risk: RiskSafe, Summary: fmt.Sprintf("update label %s", want.Name),
					Before: labelDisplay(cur), After: labelDisplay(want),
					Args: map[string]any{
						"repo": repoArg, "name": want.Name, "color": want.Color, "description": want.Description,
					},
				})
			}
		}
		liveLabelKeys := sortedKeys(liveLabels)
		for _, lk := range liveLabelKeys {
			if _, ok := desiredLabels[lk]; ok {
				continue
			}
			cur := liveLabels[lk]
			if ir.Organization.PruneUnmanagedLabels {
				add(Action{
					Resource: "repo_label", Target: fullName, Op: "delete_repo_label", Key: cur.Name,
					Risk: RiskModerate, Summary: fmt.Sprintf("delete unmanaged label %s", cur.Name),
					Before: labelDisplay(cur), After: "",
					Args: map[string]any{"repo": repoArg, "name": cur.Name},
				})
			} else {
				add(Action{
					Resource: "repo_label", Target: fullName, Op: "unmanaged_label", Key: cur.Name,
					Risk:    RiskUnmanaged,
					Summary: fmt.Sprintf("unmanaged label %s (prune_unmanaged_labels=false; left untouched)", cur.Name),
					Before:  labelDisplay(cur), After: labelDisplay(cur),
				})
			}
		}

		// Repo team permissions.
		if !liveRepo.TeamsUnavailable {
			livePerms := map[string]string{}
			for slug, perm := range liveRepo.Teams {
				livePerms[github.NormalizeSlug(slug)] = strings.ToLower(strings.TrimSpace(perm))
			}
			desiredPerms := map[string]string{}
			for slug, perm := range repo.TeamPermissions {
				desiredPerms[github.NormalizeSlug(slug)] = strings.ToLower(strings.TrimSpace(perm))
			}
			for _, slug := range sortedKeys(desiredPerms) {
				want := desiredPerms[slug]
				cur, ok := livePerms[slug]
				if !ok || cur == "" {
					add(Action{
						Resource: "repo_team_permission", Target: fullName, Op: "add_repo_team_permission", Key: slug,
						Risk: RiskModerate, Summary: fmt.Sprintf("grant team %s %s permission on repository", slug, want),
						Before: "", After: want,
						Args: map[string]any{"repo": repoArg, "slug": slug, "permission": want},
					})
					continue
				}
				if cur == want {
					continue
				}
				risk, op, verb := RiskModerate, "upgrade_repo_team_permission", "change"
				if permissionRank[want] < permissionRank[cur] {
					risk, op, verb = RiskDestructive, "downgrade_repo_team_permission", "downgrade"
				}
				add(Action{
					Resource: "repo_team_permission", Target: fullName, Op: op, Key: slug,
					Risk: risk, Summary: fmt.Sprintf("%s team %s permission %s -> %s", verb, slug, cur, want),
					Before: cur, After: want,
					Args: map[string]any{"repo": repoArg, "slug": slug, "permission": want},
				})
			}
			for _, slug := range sortedKeys(livePerms) {
				cur := livePerms[slug]
				if _, ok := desiredPerms[slug]; ok {
					continue
				}
				if _, managedTeam := desiredTeams[slug]; managedTeam {
					add(Action{
						Resource: "repo_team_permission", Target: fullName, Op: "remove_repo_team_permission", Key: slug,
						Risk: RiskDestructive, Summary: fmt.Sprintf("revoke team %s permission %s on repository", slug, cur),
						Before: cur, After: "",
						Args: map[string]any{"repo": repoArg, "slug": slug, "permission": cur},
					})
				} else {
					add(Action{
						Resource: "repo_team_permission", Target: fullName, Op: "unmanaged_team_permission", Key: slug,
						Risk:    RiskUnmanaged,
						Summary: fmt.Sprintf("unmanaged team %s permission %s on repository (left untouched)", slug, cur),
						Before:  cur, After: cur,
					})
				}
			}
		}
		// Repository rulesets (managed by name; unmanaged rulesets are informational only).
		if !liveRepo.RulesetsUnavailable {
			desiredRulesets := append([]osdiconfig.RepoRuleset{}, repo.Rulesets...)
			sort.SliceStable(desiredRulesets, func(i, j int) bool {
				return strings.ToLower(desiredRulesets[i].Name) < strings.ToLower(desiredRulesets[j].Name)
			})
			desiredRulesetKeys := map[string]bool{}
			for _, rs := range desiredRulesets {
				rs = osdiconfig.CanonicalizeRepoRuleset(rs)
				key := strings.ToLower(strings.TrimSpace(rs.Name))
				if key == "" {
					continue
				}
				desiredRulesetKeys[key] = true
				liveEntry, found := liveRepo.Rulesets[key]
				if !found {
					add(Action{
						Resource: "repo_ruleset", Target: fullName, Op: "create_repo_ruleset", Key: rs.Name,
						Risk: RiskModerate, Summary: fmt.Sprintf("create repository ruleset %s (target=%s, enforcement=%s)", rs.Name, rs.Target, rs.Enforcement),
						Before: "", After: fmt.Sprintf("target=%s enforcement=%s", rs.Target, rs.Enforcement),
						Args: map[string]any{"repo": repoArg, "ruleset": rs},
					})
					continue
				}
				if osdiconfig.EqualRepoRulesets(liveEntry.Ruleset, rs) {
					continue
				}
				risk := rulesetUpdateRisk(liveEntry.Ruleset, rs)
				add(Action{
					Resource: "repo_ruleset", Target: fullName, Op: "update_repo_ruleset", Key: rs.Name,
					Risk: risk, Summary: fmt.Sprintf("update repository ruleset %s", rs.Name),
					Before: fmt.Sprintf("target=%s enforcement=%s", liveEntry.Ruleset.Target, liveEntry.Ruleset.Enforcement),
					After:  fmt.Sprintf("target=%s enforcement=%s", rs.Target, rs.Enforcement),
					Args:   map[string]any{"repo": repoArg, "ruleset": rs, "id": liveEntry.ID},
				})
			}
			liveRulesetKeys := make([]string, 0, len(liveRepo.Rulesets))
			for key := range liveRepo.Rulesets {
				liveRulesetKeys = append(liveRulesetKeys, key)
			}
			sort.Strings(liveRulesetKeys)
			for _, key := range liveRulesetKeys {
				if desiredRulesetKeys[key] {
					continue
				}
				liveEntry := liveRepo.Rulesets[key]
				name := liveEntry.Ruleset.Name
				if name == "" {
					name = key
				}
				add(Action{
					Resource: "repo_ruleset", Target: fullName, Op: "unmanaged_ruleset", Key: name,
					Risk:    RiskUnmanaged,
					Summary: fmt.Sprintf("unmanaged ruleset %s (not declared in OSDI YAML; left untouched)", name),
					Before:  liveEntry.Ruleset.Enforcement, After: liveEntry.Ruleset.Enforcement,
				})
			}
		}
	}
	// Unmanaged live repositories (informational only; never modified/deleted).
	liveRepoKeys := make([]string, 0, len(live.Repos))
	for key := range live.Repos {
		liveRepoKeys = append(liveRepoKeys, key)
	}
	sort.Strings(liveRepoKeys)
	for _, key := range liveRepoKeys {
		if managedRepoKeys[key] {
			continue
		}
		lr := live.Repos[key]
		if !lr.Exists && lr.Name == "" && lr.FullName == "" {
			continue
		}
		name := lr.Name
		if name == "" {
			name = key
		}
		fullName := lr.FullName
		if fullName == "" {
			fullName = strings.ToLower(ir.GitHubOrg + "/" + name)
		}
		add(Action{
			Resource: "repo", Target: fullName, Op: "unmanaged", Key: name,
			Risk:    RiskUnmanaged,
			Summary: fmt.Sprintf("unmanaged repository %s (not declared in OSDI YAML; left untouched)", name),
			Before:  lr.Description, After: lr.Description,
		})
	}
	return plan
}

func rulesetUpdateRisk(live, desired osdiconfig.RepoRuleset) Risk {
	live = osdiconfig.CanonicalizeRepoRuleset(live)
	desired = osdiconfig.CanonicalizeRepoRuleset(desired)
	if osdiconfig.RulesetEnforcementRank(desired.Enforcement) < osdiconfig.RulesetEnforcementRank(live.Enforcement) {
		return RiskDestructive
	}
	if live.Rules.Deletion && !desired.Rules.Deletion {
		return RiskDestructive
	}
	if live.Rules.NonFastForward && !desired.Rules.NonFastForward {
		return RiskDestructive
	}
	if osdiconfig.RulesetReviewCount(desired) < osdiconfig.RulesetReviewCount(live) {
		return RiskDestructive
	}
	return RiskModerate
}

var targetResourceTypes = map[string]bool{
	"repo": true, "repo_ruleset": true, "repo_label": true, "repo_setting": true,
	"repo_topic": true, "repo_team_permission": true, "team": true, "team_member": true,
	"org_profile": true, "org_member": true,
}

// FilterTargets returns a copy of the plan containing only actions matching
// the requested --target filters. Targets are case-insensitive and support
// repo:<name>, team:<slug>, org_profile, org_member, or a resource type.
func (p *Plan) FilterTargets(targets []string) (*Plan, error) {
	if p == nil {
		return nil, nil
	}
	if len(targets) == 0 {
		out := &Plan{Org: p.Org, Warnings: append([]string{}, p.Warnings...)}
		out.Actions = append(out.Actions, p.Actions...)
		return out, nil
	}
	matchers := make([]func(Action) bool, 0, len(targets))
	for _, rawTarget := range targets {
		token := strings.ToLower(strings.TrimSpace(rawTarget))
		if token == "" {
			return nil, fmt.Errorf("invalid --target %q: target must not be empty", rawTarget)
		}
		switch {
		case strings.HasPrefix(token, "repo:"):
			name := strings.TrimSpace(token[len("repo:"):])
			if name == "" || strings.ContainsAny(name, " \t\r\n") {
				return nil, fmt.Errorf("invalid --target %q: expected repo:<name>", rawTarget)
			}
			matchers = append(matchers, func(a Action) bool { return actionMatchesRepo(a, name) })
		case strings.HasPrefix(token, "team:"):
			slug := strings.TrimSpace(token[len("team:"):])
			if slug == "" || strings.ContainsAny(slug, " \t\r\n") {
				return nil, fmt.Errorf("invalid --target %q: expected team:<slug>", rawTarget)
			}
			matchers = append(matchers, func(a Action) bool { return actionMatchesTeam(a, slug) })
		case strings.Contains(token, ":"):
			return nil, fmt.Errorf("invalid --target %q: unknown target prefix (expected repo:<name>, team:<slug>, org_profile, org_member, or a resource type)", rawTarget)
		case targetResourceTypes[token]:
			resource := token
			matchers = append(matchers, func(a Action) bool { return strings.EqualFold(a.Resource, resource) })
		default:
			return nil, fmt.Errorf("invalid --target %q: unknown target or resource type", rawTarget)
		}
	}
	out := &Plan{Org: p.Org, Warnings: append([]string{}, p.Warnings...)}
	for _, a := range p.Actions {
		for _, matches := range matchers {
			if matches(a) {
				out.Actions = append(out.Actions, a)
				break
			}
		}
	}
	return out, nil
}

func actionMatchesRepo(a Action, target string) bool {
	if a.Resource != "repo" && !strings.HasPrefix(a.Resource, "repo_") {
		return false
	}
	target = strings.ToLower(target)
	if strings.Contains(target, "/") {
		return strings.EqualFold(a.Target, target)
	}
	if repoKeyForAction(a) == target {
		return true
	}
	return a.Resource == "repo" && strings.EqualFold(a.Key, target)
}

func actionMatchesTeam(a Action, targetSlug string) bool {
	if a.Resource != "team" && a.Resource != "team_member" {
		return false
	}
	targetSlug = github.NormalizeSlug(targetSlug)
	slug := github.NormalizeSlug(argString(a.Args, "slug"))
	if slug == "" {
		if a.Resource == "team" {
			if idx := strings.LastIndex(a.Target, "/"); idx >= 0 {
				slug = github.NormalizeSlug(a.Target[idx+1:])
			} else {
				slug = github.NormalizeSlug(a.Target)
			}
		} else if idx := strings.Index(a.Key, "/"); idx >= 0 {
			slug = github.NormalizeSlug(a.Key[:idx])
		} else {
			slug = github.NormalizeSlug(a.Key)
		}
	}
	return slug == targetSlug
}

func normalizeColor(c string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(c), "#"))
}

func labelDisplay(l osdiconfig.Label) string {
	parts := []string{"#" + l.Color}
	if l.Description != "" {
		parts = append(parts, l.Description)
	}
	return strings.Join(parts, " ")
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func sortedCopy(in []string) []string {
	out := append([]string{}, in...)
	sort.Strings(out)
	return out
}

func equalStringSets(a, b []string) bool {
	setA := map[string]bool{}
	for _, v := range a {
		setA[strings.ToLower(strings.TrimSpace(v))] = true
	}
	setB := map[string]bool{}
	for _, v := range b {
		setB[strings.ToLower(strings.TrimSpace(v))] = true
	}
	if len(setA) != len(setB) {
		return false
	}
	for k := range setA {
		if !setB[k] {
			return false
		}
	}
	return true
}
