package reconcile

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
	"github.com/xaclabs/osdi/cli/internal/output"
)

// Applier is the mutating GitHub API surface used by apply.
type Applier interface {
	CreateTeam(ctx context.Context, org, slug, privacy, parentSlug, description string) error
	UpdateTeam(ctx context.Context, org, slug, privacy, parentSlug string, parentChanged bool, description string) error
	SetTeamMembership(ctx context.Context, org, slug, login, role string) error
	RemoveTeamMembership(ctx context.Context, org, slug, login string) error
	SetOrgMembership(ctx context.Context, org, login, role string) error
	RemoveOrgMembership(ctx context.Context, org, login string) error
	UpdateOrgProfile(ctx context.Context, org string, fields map[string]any) error
	CreateRepo(ctx context.Context, org, name, description, homepage string) error
	UpdateRepo(ctx context.Context, org, repo string, fields map[string]any) error
	SetTopics(ctx context.Context, org, repo string, topics []string) error
	SetRepoTeamPermission(ctx context.Context, org, repo, teamSlug, permission string) error
	RemoveRepoTeamPermission(ctx context.Context, org, repo, teamSlug string) error
	CreateLabel(ctx context.Context, org, repo, name, color, description string) error
	UpdateLabel(ctx context.Context, org, repo, name, color, description string) error
	DeleteLabel(ctx context.Context, org, repo, name string) error
	CreateRepoRuleset(ctx context.Context, org, repo string, ruleset osdiconfig.RepoRuleset) error
	UpdateRepoRuleset(ctx context.Context, org, repo string, id int64, ruleset osdiconfig.RepoRuleset) error
}

var _ Applier = (*github.Client)(nil)

// ErrAborted is returned when an interactive confirmation is aborted.
var ErrAborted = errors.New("aborted")

// isTTY is a hook used by tests to simulate an interactive terminal.
var isTTY = func(in io.Reader) bool {
	w, ok := in.(io.Writer)
	return ok && output.IsTTY(w)
}

// PromptConfirmation implements human-in-the-loop confirmation. Destructive
// plans require an interactive TTY and typing the exact organization name;
// non-destructive plans use a [y/N] prompt. Aborted or EOF confirmations
// return a non-nil error wrapping ErrAborted.
func PromptConfirmation(p *Plan, in io.Reader, out io.Writer) (bool, error) {
	if p == nil || !p.HasChanges() {
		return false, nil
	}
	reader := bufio.NewReader(in)
	readLine := func() (string, error) {
		line, err := reader.ReadString('\n')
		trimmed := strings.TrimSpace(line)
		if err != nil {
			if err == io.EOF && trimmed == "" {
				return "", fmt.Errorf("%w: EOF before confirmation", ErrAborted)
			}
			if err != io.EOF {
				return "", err
			}
		}
		return trimmed, nil
	}
	safe, moderate, destructive, _ := p.Counts()
	if destructive > 0 {
		if !isTTY(in) {
			return false, fmt.Errorf("refusing destructive changes: interactive TTY required for confirmation (piped stdin is not allowed); run `osdi apply` in a terminal")
		}
		if _, err := fmt.Fprintf(out, "\n%d DESTRUCTIVE change(s) require explicit confirmation:\n", destructive); err != nil {
			return false, err
		}
		for _, a := range p.DestructiveActions() {
			if _, err := fmt.Fprintf(out, "  %s %s %s — %s\n", a.Risk.Tag(), a.Resource, a.Target, a.Summary); err != nil {
				return false, err
			}
		}
		if _, err := fmt.Fprintf(out, "\nType the organization name (%s) to confirm destructive changes: ", p.Org); err != nil {
			return false, err
		}
		answer, err := readLine()
		if err != nil {
			return false, err
		}
		if _, err := fmt.Fprintln(out); err != nil {
			return false, err
		}
		if !strings.EqualFold(strings.TrimSpace(answer), p.Org) {
			if _, err := fmt.Fprintln(out, "Aborted: organization name did not match; no changes were applied."); err != nil {
				return false, err
			}
			return false, fmt.Errorf("%w: organization name did not match; no changes were applied", ErrAborted)
		}
		return true, nil
	}
	if _, err := fmt.Fprintf(out, "\nApply %d change(s) (%d SAFE, %d MODERATE)? [y/N]: ", safe+moderate, safe, moderate); err != nil {
		return false, err
	}
	answer, err := readLine()
	if err != nil {
		return false, err
	}
	if _, err := fmt.Fprintln(out); err != nil {
		return false, err
	}
	switch strings.ToLower(strings.TrimSpace(answer)) {
	case "y", "yes":
		return true, nil
	default:
		if _, err := fmt.Fprintln(out, "Aborted: no changes were applied."); err != nil {
			return false, err
		}
		return false, fmt.Errorf("%w: no changes were applied", ErrAborted)
	}
}

// Apply executes all non-unmanaged actions in a safe dependency order.
func Apply(ctx context.Context, p *Plan, applier Applier) (int, error) {
	return ApplyWithProgress(ctx, p, applier, nil)
}

// ApplyWithProgress executes all non-unmanaged actions in a safe dependency
// order and invokes onStep after each action (or for the failed action).
func ApplyWithProgress(ctx context.Context, p *Plan, applier Applier, onStep func(index, total int, action Action, err error)) (int, error) {
	if p == nil {
		return 0, nil
	}
	var actions []Action
	for _, a := range p.Actions {
		if a.Risk == RiskUnmanaged {
			continue
		}
		actions = append(actions, a)
	}
	sort.SliceStable(actions, func(i, j int) bool {
		pi, pj := actionPriority(actions[i]), actionPriority(actions[j])
		if pi != pj {
			return pi < pj
		}
		return false
	})
	actions = orderCreateTeams(actions)
	groups := groupActions(actions)
	total := len(actions)
	applied := 0
	step := 0
	for _, group := range groups {
		if err := applyGroup(ctx, p.Org, applier, group); err != nil {
			first := group[0]
			step++
			if onStep != nil {
				onStep(step, total, first, err)
			}
			return applied, fmt.Errorf("applied %d of %d change(s) before failure: apply %s %s (%s): %w",
				applied, len(actions), first.Resource, first.Target, first.Op, err)
		}
		for _, a := range group {
			step++
			if onStep != nil {
				onStep(step, total, a, nil)
			}
		}
		applied += len(group)
	}
	return applied, nil
}

// orderCreateTeams topologically sorts create_team actions so parent teams are
// always created before their child teams.
func orderCreateTeams(actions []Action) []Action {
	type node struct {
		idx    int
		slug   string
		parent string
		action Action
	}
	var nodes []*node
	var positions []int
	bySlug := map[string]*node{}
	for i, a := range actions {
		if a.Op != "create_team" {
			continue
		}
		slug := github.NormalizeSlug(argString(a.Args, "slug"))
		if slug == "" {
			slug = github.NormalizeSlug(a.Key)
		}
		parent := github.NormalizeSlug(argString(a.Args, "parent"))
		n := &node{idx: i, slug: slug, parent: parent, action: a}
		nodes = append(nodes, n)
		positions = append(positions, i)
		if _, exists := bySlug[slug]; !exists {
			bySlug[slug] = n
		}
	}
	if len(nodes) < 2 {
		return actions
	}
	sort.SliceStable(nodes, func(i, j int) bool { return nodes[i].slug < nodes[j].slug })
	var ordered []Action
	state := map[string]int{} // 0 unvisited, 1 visiting, 2 done
	var visit func(n *node)
	visit = func(n *node) {
		if n == nil || state[n.slug] != 0 {
			return
		}
		state[n.slug] = 1
		if n.parent != "" && n.parent != n.slug {
			if p, ok := bySlug[n.parent]; ok {
				visit(p)
			}
		}
		state[n.slug] = 2
		ordered = append(ordered, n.action)
	}
	for _, n := range nodes {
		visit(n)
	}
	for _, n := range nodes {
		if state[n.slug] != 2 {
			visit(n)
		}
	}
	for i, pos := range positions {
		if i < len(ordered) {
			actions[pos] = ordered[i]
		}
	}
	return actions
}

func argString(args map[string]any, key string) string {
	if args == nil {
		return ""
	}
	if v, ok := args[key].(string); ok {
		return v
	}
	return ""
}

func argBool(args map[string]any, key string) bool {
	if args == nil {
		return false
	}
	if v, ok := args[key].(bool); ok {
		return v
	}
	return false
}

func argInt64(args map[string]any, key string) int64 {
	if args == nil {
		return 0
	}
	switch v := args[key].(type) {
	case int64:
		return v
	case int:
		return int64(v)
	case float64:
		return int64(v)
	}
	return 0
}

func argRuleset(args map[string]any) osdiconfig.RepoRuleset {
	if args == nil {
		return osdiconfig.RepoRuleset{}
	}
	switch v := args["ruleset"].(type) {
	case osdiconfig.RepoRuleset:
		return v
	case *osdiconfig.RepoRuleset:
		if v != nil {
			return *v
		}
	}
	return osdiconfig.RepoRuleset{}
}

func repoKeyForAction(a Action) string {
	if r := argString(a.Args, "repo"); r != "" {
		return strings.ToLower(r)
	}
	if i := strings.LastIndex(a.Target, "/"); i >= 0 {
		return strings.ToLower(a.Target[i+1:])
	}
	return strings.ToLower(a.Target)
}

// groupActions merges update_repo_field/update_repo_setting actions for the
// same repository and update_team_privacy/update_team_parent actions for the
// same team into single API calls.
func groupActions(actions []Action) [][]Action {
	var groups [][]Action
	repoGroup := map[string]int{}
	teamGroup := map[string]int{}
	orgProfileGroup := -1
	for _, a := range actions {
		switch a.Op {
		case "update_repo_field", "update_repo_setting":
			key := repoKeyForAction(a)
			if idx, ok := repoGroup[key]; ok {
				groups[idx] = append(groups[idx], a)
				continue
			}
			repoGroup[key] = len(groups)
			groups = append(groups, []Action{a})
		case "update_team_privacy", "update_team_parent", "update_team_description":
			key := github.NormalizeSlug(argString(a.Args, "slug"))
			if idx, ok := teamGroup[key]; ok {
				groups[idx] = append(groups[idx], a)
				continue
			}
			teamGroup[key] = len(groups)
			groups = append(groups, []Action{a})
		case "update_org_profile":
			if orgProfileGroup >= 0 {
				groups[orgProfileGroup] = append(groups[orgProfileGroup], a)
				continue
			}
			orgProfileGroup = len(groups)
			groups = append(groups, []Action{a})
		default:
			groups = append(groups, []Action{a})
		}
	}
	return groups
}

func applyGroup(ctx context.Context, org string, applier Applier, group []Action) error {
	if len(group) == 0 {
		return nil
	}
	if len(group) == 1 {
		return applyOne(ctx, org, applier, group[0])
	}
	first := group[0]
	switch first.Op {
	case "update_repo_field", "update_repo_setting":
		fields := map[string]any{}
		for _, a := range group {
			field := argString(a.Args, "field")
			if field == "" {
				continue
			}
			if a.Op == "update_repo_field" {
				fields[field] = argString(a.Args, "value")
			} else {
				fields[field] = argBool(a.Args, "value")
			}
		}
		return applier.UpdateRepo(ctx, org, argString(first.Args, "repo"), fields)
	case "update_team_privacy", "update_team_parent", "update_team_description":
		slug := argString(first.Args, "slug")
		privacy := ""
		parent := ""
		parentChanged := false
		description := ""
		for _, a := range group {
			if p := argString(a.Args, "privacy"); p != "" {
				privacy = p
			}
			if p := argString(a.Args, "description"); p != "" {
				description = p
			}
			if a.Op == "update_team_parent" {
				parent = argString(a.Args, "parent")
				parentChanged = argBool(a.Args, "parentChanged")
			}
		}
		return applier.UpdateTeam(ctx, org, slug, privacy, parent, parentChanged, description)
	case "update_org_profile":
		fields := map[string]any{}
		for _, a := range group {
			field := argString(a.Args, "field")
			if field == "" {
				continue
			}
			fields[field] = argString(a.Args, "value")
		}
		return applier.UpdateOrgProfile(ctx, org, fields)
	}
	for _, a := range group {
		if err := applyOne(ctx, org, applier, a); err != nil {
			return err
		}
	}
	return nil
}

func actionPriority(a Action) int {
	switch a.Op {
	case "create_team":
		return 10
	case "update_team_privacy", "update_team_parent", "update_team_description":
		return 20
	case "update_org_profile":
		return 45
	case "create_repo":
		return 30
	case "unarchive_repo":
		return 35
	case "update_repo_field", "update_repo_setting", "update_repo_topics":
		return 40
	case "add_team_member", "upgrade_team_member_role", "add_org_member", "promote_org_member":
		return 50
	case "create_repo_label", "update_repo_label":
		return 55
	case "add_repo_team_permission", "upgrade_repo_team_permission":
		return 60
	case "create_repo_ruleset", "update_repo_ruleset":
		return 62
	case "delete_repo_label":
		return 70
	case "remove_repo_team_permission", "downgrade_repo_team_permission":
		return 75
	case "demote_team_member_role", "demote_org_member", "remove_team_member", "remove_org_member":
		return 80
	case "archive_repo":
		return 100
	default:
		return 65
	}
}

func applyOne(ctx context.Context, org string, applier Applier, a Action) error {
	args := a.Args
	str := func(key string) string { return argString(args, key) }
	bl := func(key string) bool { return argBool(args, key) }
	switch a.Op {
	case "create_team":
		return applier.CreateTeam(ctx, org, str("slug"), str("privacy"), str("parent"), str("description"))
	case "update_team_privacy", "update_team_description":
		return applier.UpdateTeam(ctx, org, str("slug"), str("privacy"), str("parent"), false, str("description"))
	case "update_team_parent":
		return applier.UpdateTeam(ctx, org, str("slug"), str("privacy"), str("parent"), bl("parentChanged"), str("description"))
	case "add_team_member", "upgrade_team_member_role", "demote_team_member_role":
		return applier.SetTeamMembership(ctx, org, str("slug"), str("login"), str("role"))
	case "remove_team_member":
		return applier.RemoveTeamMembership(ctx, org, str("slug"), str("login"))
	case "add_org_member", "promote_org_member", "demote_org_member":
		return applier.SetOrgMembership(ctx, org, str("login"), str("role"))
	case "remove_org_member":
		return applier.RemoveOrgMembership(ctx, org, str("login"))
	case "update_org_profile":
		field := str("field")
		if field == "" {
			return nil
		}
		return applier.UpdateOrgProfile(ctx, org, map[string]any{field: str("value")})
	case "create_repo":
		return applier.CreateRepo(ctx, org, str("repo"), str("description"), str("homepage"))
	case "create_repo_ruleset":
		return applier.CreateRepoRuleset(ctx, org, str("repo"), argRuleset(args))
	case "update_repo_ruleset":
		return applier.UpdateRepoRuleset(ctx, org, str("repo"), argInt64(args, "id"), argRuleset(args))
	case "update_repo_field":
		return applier.UpdateRepo(ctx, org, str("repo"), map[string]any{str("field"): str("value")})
	case "update_repo_setting":
		return applier.UpdateRepo(ctx, org, str("repo"), map[string]any{str("field"): bl("value")})
	case "archive_repo", "unarchive_repo":
		return applier.UpdateRepo(ctx, org, str("repo"), map[string]any{"archived": bl("archived")})
	case "update_repo_topics":
		var topics []string
		if args != nil {
			switch t := args["topics"].(type) {
			case []string:
				topics = t
			case []any:
				for _, item := range t {
					if s, ok := item.(string); ok {
						topics = append(topics, s)
					}
				}
			}
		}
		normalized := make([]string, 0, len(topics))
		for _, t := range topics {
			if t = strings.ToLower(strings.TrimSpace(t)); t != "" {
				normalized = append(normalized, t)
			}
		}
		return applier.SetTopics(ctx, org, str("repo"), normalized)
	case "create_repo_label":
		err := applier.CreateLabel(ctx, org, str("repo"), str("name"), str("color"), str("description"))
		if err != nil {
			// GitHub auto-creates default labels on repo creation; a 422
			// already_exists is resolved by updating the existing label.
			var apiErr *github.APIError
			if errors.As(err, &apiErr) && apiErr.Status == http.StatusUnprocessableEntity {
				return applier.UpdateLabel(ctx, org, str("repo"), str("name"), str("color"), str("description"))
			}
		}
		return err
	case "update_repo_label":
		return applier.UpdateLabel(ctx, org, str("repo"), str("name"), str("color"), str("description"))
	case "delete_repo_label":
		return applier.DeleteLabel(ctx, org, str("repo"), str("name"))
	case "add_repo_team_permission", "upgrade_repo_team_permission", "downgrade_repo_team_permission":
		return applier.SetRepoTeamPermission(ctx, org, str("repo"), str("slug"), str("permission"))
	case "remove_repo_team_permission":
		return applier.RemoveRepoTeamPermission(ctx, org, str("repo"), str("slug"))
	default:
		return fmt.Errorf("unsupported apply operation %q", a.Op)
	}
}
