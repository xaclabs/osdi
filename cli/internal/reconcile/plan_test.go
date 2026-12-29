package reconcile

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"testing"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
)

func baseIR() *osdiconfig.IR {
	return &osdiconfig.IR{
		SchemaVersion: 1,
		GitHubOrg:     "acme-core",
		Organization: osdiconfig.Organization{
			DisplayName:    "Acme Core",
			DiscussionRepo: "acme-core/.osdi",
		},
		Sources: []osdiconfig.Source{},
		Members: []osdiconfig.Member{
			{Key: "alice", GitHubLogin: "alice", OrgRole: "owner", Identities: map[string]string{}},
			{Key: "bob", GitHubLogin: "bob", OrgRole: "member", Identities: map[string]string{}},
		},
		Groups: []osdiconfig.Group{
			{
				Key: "sig-runtime", Kind: "sig", Description: "Runtime",
				Leads:      []string{"alice"},
				Members:    []string{"bob"},
				GitHubTeam: &osdiconfig.GitHubTeam{Slug: "sig-runtime", Privacy: "closed"},
			},
			{
				Key: "ops", Kind: "team", Description: "Ops",
				Leads:      []string{},
				Members:    []string{},
				GitHubTeam: &osdiconfig.GitHubTeam{Slug: "ops", Privacy: "closed"},
			},
		},
		Repos: []osdiconfig.Repo{
			{
				Name: "engine", FullName: "acme-core/engine",
				Description: "New description",
				Homepage:    "https://acme.dev/engine",
				Topics:      []string{"go", "runtime"},
				Archived:    false,
				OwnerGroups: []string{"sig-runtime"},
				Settings: osdiconfig.RepoSettings{
					HasIssues: true, HasDiscussions: false, HasWiki: false, HasProjects: false,
					AllowSquashMerge: true, AllowMergeCommit: false, AllowRebaseMerge: true, DeleteBranchOnMerge: true,
				},
				Labels: []osdiconfig.Label{
					{Name: "bug", Color: "d73a4a", Description: "Bug report"},
					{Name: "enhancement", Color: "a2eeef", Description: "Feature"},
				},
				TeamPermissions: map[string]string{"sig-runtime": "maintain"},
			},
		},
	}
}

func liveBase() *github.LiveState {
	return &github.LiveState{
		Org:        "acme-core",
		OrgProfile: github.OrgProfileState{Name: "Acme Core"},
		Teams: map[string]github.TeamState{
			"sig-runtime": {
				Slug: "sig-runtime", Description: "Runtime", Privacy: "closed",
				Members: map[string]string{"alice": "member", "bob": "member", "carol": "member"},
			},
			"ops":         {Slug: "ops", Description: "Ops", Privacy: "closed", Members: map[string]string{}},
			"legacy-team": {Slug: "legacy-team", Privacy: "secret", Members: map[string]string{}},
		},
		Repos: map[string]github.RepoState{
			"engine": {
				Exists: true, Name: "engine", FullName: "acme-core/engine",
				Description: "Old description", Homepage: "https://acme.dev/engine",
				Topics: []string{"runtime", "go"}, Archived: false,
				Settings: osdiconfig.RepoSettings{
					HasIssues: true, HasDiscussions: false, HasWiki: false, HasProjects: false,
					AllowSquashMerge: true, AllowMergeCommit: false, AllowRebaseMerge: true, DeleteBranchOnMerge: true,
				},
				Teams: map[string]string{
					"sig-runtime": "admin",
					"ops":         "push",
					"unmanaged-x": "triage",
				},
				Labels: []osdiconfig.Label{
					{Name: "bug", Color: "000000", Description: "Old bug"},
					{Name: "legacy", Color: "ffffff", Description: "Legacy label"},
				},
			},
			"legacy-repo": {
				Exists: true, Name: "legacy-repo", FullName: "acme-core/legacy-repo",
				Description: "Old repo",
			},
		},
		Members: map[string]github.OrgMemberState{
			"alice":    {Login: "alice", Role: "owner"},
			"bob":      {Login: "bob", Role: "member"},
			"outsider": {Login: "outsider", Role: "member"},
		},
	}
}

func findAction(p *Plan, resource, op, key string) *Action {
	for i := range p.Actions {
		a := &p.Actions[i]
		if a.Resource == resource && a.Op == op && (key == "" || a.Key == key) {
			return a
		}
	}
	return nil
}

func TestPlanRiskClassifications(t *testing.T) {
	ir := baseIR()
	live := liveBase()
	plan := Compute(ir, live)

	// SAFE: description update, label update, label create.
	if a := findAction(plan, "repo_setting", "update_repo_field", "description"); a == nil || a.Risk != RiskSafe {
		t.Fatalf("description update should be SAFE, got %+v", a)
	}
	if a := findAction(plan, "repo_label", "update_repo_label", "bug"); a == nil || a.Risk != RiskSafe {
		t.Fatalf("label update should be SAFE, got %+v", a)
	}
	if a := findAction(plan, "repo_label", "create_repo_label", "enhancement"); a == nil || a.Risk != RiskSafe {
		t.Fatalf("label create should be SAFE, got %+v", a)
	}
	// No description/homepage/topics setting noise for equal values.
	if a := findAction(plan, "repo_setting", "update_repo_field", "homepage"); a != nil {
		t.Fatalf("homepage should not change: %+v", a)
	}
	if a := findAction(plan, "repo_topic", "update_repo_topics", "topics"); a != nil {
		t.Fatalf("topics with different order should be equal: %+v", a)
	}

	// MODERATE: team membership upgrade (member -> maintainer).
	if a := findAction(plan, "team_member", "upgrade_team_member_role", "sig-runtime/alice"); a == nil || a.Risk != RiskModerate {
		t.Fatalf("lead upgrade should be MODERATE, got %+v", a)
	}
	// DESTRUCTIVE: remove team member not desired.
	if a := findAction(plan, "team_member", "remove_team_member", "sig-runtime/carol"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("team member removal should be DESTRUCTIVE, got %+v", a)
	}
	// DESTRUCTIVE: repo team permission downgrade admin -> maintain.
	if a := findAction(plan, "repo_team_permission", "downgrade_repo_team_permission", "sig-runtime"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("permission downgrade should be DESTRUCTIVE, got %+v", a)
	}
	// DESTRUCTIVE: revoke permission of a managed team not desired on repo.
	if a := findAction(plan, "repo_team_permission", "remove_repo_team_permission", "ops"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("managed team permission revoke should be DESTRUCTIVE, got %+v", a)
	}
	// Unmanaged live team and repo reported informational only.
	if a := findAction(plan, "team", "unmanaged", "legacy-team"); a == nil || a.Risk != RiskUnmanaged {
		t.Fatalf("unmanaged team missing, got %+v", a)
	}
	if a := findAction(plan, "repo", "unmanaged", "legacy-repo"); a == nil || a.Risk != RiskUnmanaged {
		t.Fatalf("unmanaged repo missing, got %+v", a)
	}
	// Unmanaged team permission on managed repo stays untouched.
	if a := findAction(plan, "repo_team_permission", "unmanaged_team_permission", "unmanaged-x"); a == nil || a.Risk != RiskUnmanaged {
		t.Fatalf("unmanaged repo team permission missing, got %+v", a)
	}
	// prune_unmanaged_labels=false: no delete action, informational only.
	if a := findAction(plan, "repo_label", "delete_repo_label", "legacy"); a != nil {
		t.Fatalf("must not delete labels when prune=false: %+v", a)
	}
	if a := findAction(plan, "repo_label", "unmanaged_label", "legacy"); a == nil || a.Risk != RiskUnmanaged {
		t.Fatalf("expected informational unmanaged label, got %+v", a)
	}
	// manage_org_members=false: outsider is not touched.
	if a := findAction(plan, "org_member", "remove_org_member", "outsider"); a != nil {
		t.Fatalf("org membership must not be managed when manage_org_members=false: %+v", a)
	}
	// Every action is classified.
	for _, a := range plan.Actions {
		switch a.Risk {
		case RiskSafe, RiskModerate, RiskDestructive, RiskUnmanaged:
		default:
			t.Fatalf("unclassified risk %q in %+v", a.Risk, a)
		}
	}
	// Unmanaged actions never count as drift.
	hasUnmanagedOnly := true
	for _, a := range plan.Actions {
		if a.Risk != RiskUnmanaged {
			hasUnmanagedOnly = false
		}
	}
	if hasUnmanagedOnly {
		t.Fatal("expected actionable changes in this scenario")
	}
	if plan.DetailedExitCode() != 2 {
		t.Fatalf("detailed exit code = %d, want 2", plan.DetailedExitCode())
	}
}

func TestPruneUnmanagedLabelsTrue(t *testing.T) {
	ir := baseIR()
	ir.Organization.PruneUnmanagedLabels = true
	live := liveBase()
	plan := Compute(ir, live)
	a := findAction(plan, "repo_label", "delete_repo_label", "legacy")
	if a == nil || a.Risk != RiskModerate {
		t.Fatalf("delete label should be MODERATE when prune=true, got %+v", a)
	}
}

func TestManageOrgMembersTrue(t *testing.T) {
	ir := baseIR()
	ir.Organization.ManageOrgMembers = true
	// Add an emeritus member that exists live as owner (should be removed).
	ir.Members = append(ir.Members, osdiconfig.Member{Key: "carol", GitHubLogin: "carol", OrgRole: "emeritus"})
	live := liveBase()
	live.Members["alice"] = github.OrgMemberState{Login: "alice", Role: "member"} // needs promotion to owner? Wait IR owner -> live member => MODERATE promote.
	live.Members["carol"] = github.OrgMemberState{Login: "carol", Role: "owner"}
	plan := Compute(ir, live)
	if a := findAction(plan, "org_member", "promote_org_member", "alice"); a == nil || a.Risk != RiskModerate {
		t.Fatalf("promote should be MODERATE, got %+v", a)
	}
	if a := findAction(plan, "org_member", "remove_org_member", "outsider"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("remove org member should be DESTRUCTIVE, got %+v", a)
	}
	if a := findAction(plan, "org_member", "remove_org_member", "carol"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("emeritus removal should be DESTRUCTIVE, got %+v", a)
	}
}

func TestOrgOwnerDemotionDestructive(t *testing.T) {
	ir := baseIR()
	ir.Organization.ManageOrgMembers = true
	ir.Members = []osdiconfig.Member{{Key: "alice", GitHubLogin: "alice", OrgRole: "member"}}
	live := liveBase()
	live.Members["alice"] = github.OrgMemberState{Login: "alice", Role: "owner"}
	plan := Compute(ir, live)
	a := findAction(plan, "org_member", "demote_org_member", "alice")
	if a == nil || a.Risk != RiskDestructive {
		t.Fatalf("owner demotion must be DESTRUCTIVE, got %+v", a)
	}
}

func TestArchiveRepoDestructiveAndUnarchiveModerate(t *testing.T) {
	ir := baseIR()
	ir.Repos[0].Archived = true
	live := liveBase()
	plan := Compute(ir, live)
	if a := findAction(plan, "repo_setting", "archive_repo", "archived"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("archive must be DESTRUCTIVE, got %+v", a)
	}

	ir2 := baseIR()
	ir2.Repos[0].Archived = false
	live2 := liveBase()
	rs := live2.Repos["engine"]
	rs.Archived = true
	live2.Repos["engine"] = rs
	plan2 := Compute(ir2, live2)
	if a := findAction(plan2, "repo_setting", "unarchive_repo", "archived"); a == nil || a.Risk != RiskModerate {
		t.Fatalf("unarchive should be MODERATE, got %+v", a)
	}
}

func TestNoChangesAndUnmanagedOnlyExitCode(t *testing.T) {
	// Build a minimal plan with no actions.
	empty := &Plan{Org: "acme-core"}
	if empty.HasChanges() || empty.DetailedExitCode() != 0 {
		t.Fatalf("empty plan should have no changes and exit 0")
	}
	// Only unmanaged informational notices do not count as drift.
	unmanagedOnly := &Plan{Org: "acme-core", Actions: []Action{{Resource: "repo", Target: "acme-core/legacy", Risk: RiskUnmanaged, Op: "unmanaged"}}}
	if unmanagedOnly.HasChanges() {
		t.Fatal("unmanaged actions must not count as changes")
	}
	if unmanagedOnly.DetailedExitCode() != 0 {
		t.Fatalf("unmanaged-only exit code = %d, want 0", unmanagedOnly.DetailedExitCode())
	}
	// Real changes return 2.
	changed := &Plan{Org: "acme-core", Actions: []Action{{Resource: "repo_setting", Target: "acme-core/engine", Risk: RiskSafe, Op: "update_repo_field"}}}
	if changed.DetailedExitCode() != 2 {
		t.Fatalf("changed exit code = %d, want 2", changed.DetailedExitCode())
	}
	safe, moderate, destructive, unmanaged := unmanagedOnly.Counts()
	if safe != 0 || moderate != 0 || destructive != 0 || unmanaged != 1 {
		t.Fatalf("counts mismatch: %d %d %d %d", safe, moderate, destructive, unmanaged)
	}
}

func TestComputeNoChangesForMatchingState(t *testing.T) {
	ir := &osdiconfig.IR{
		SchemaVersion: 1, GitHubOrg: "acme",
		Organization: osdiconfig.Organization{DisplayName: "Acme", DiscussionRepo: "acme/.osdi"},
		Sources:      []osdiconfig.Source{}, Members: []osdiconfig.Member{}, Groups: []osdiconfig.Group{},
		Repos: []osdiconfig.Repo{
			{
				Name: "core", FullName: "acme/core", Description: "d", Homepage: "h",
				Topics: []string{"go"}, Labels: []osdiconfig.Label{{Name: "bug", Color: "d73a4a", Description: "b"}},
				Settings: osdiconfig.RepoSettings{HasIssues: true}, TeamPermissions: map[string]string{},
			},
		},
	}
	live := &github.LiveState{
		Org:        "acme",
		OrgProfile: github.OrgProfileState{Name: "Acme"},
		Teams:      map[string]github.TeamState{},
		Repos: map[string]github.RepoState{
			"core": {
				Exists: true, Name: "core", FullName: "acme/core", Description: "d", Homepage: "h",
				Topics: []string{"go"}, Settings: osdiconfig.RepoSettings{HasIssues: true},
				Labels: []osdiconfig.Label{{Name: "bug", Color: "d73a4a", Description: "b"}},
				Teams:  map[string]string{},
			},
		},
		Members: map[string]github.OrgMemberState{},
	}
	plan := Compute(ir, live)
	if plan.HasChanges() {
		t.Fatalf("expected no changes, got %s", RenderMarkdown(plan))
	}
	if plan.DetailedExitCode() != 0 {
		t.Fatalf("exit code = %d", plan.DetailedExitCode())
	}
}

func TestMarkdownAndTreeRendering(t *testing.T) {
	ir := baseIR()
	live := liveBase()
	plan := Compute(ir, live)
	md := RenderMarkdown(plan)
	for _, want := range []string{
		"## OSDI Plan: acme-core",
		"| Risk | Resource | Target | Change | Before | After |",
		"[SAFE]",
		"[MODERATE]",
		"[DESTRUCTIVE]",
		"unmanaged",
		"Unmanaged resources (informational only)",
		"acme-core/engine",
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("markdown missing %q:\n%s", want, md)
		}
	}
	if strings.Contains(md, "\x1b[") {
		t.Fatalf("markdown must not contain ANSI codes: %q", md)
	}
	plain := RenderTree(plan, false)
	if strings.Contains(plain, "\x1b[") {
		t.Fatalf("plain tree must not contain ANSI codes: %q", plain)
	}
	for _, want := range []string{"OSDI Plan: acme-core", "[SAFE]", "[DESTRUCTIVE]", "unmanaged"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("tree missing %q:\n%s", want, plain)
		}
	}
	mdEmpty := RenderMarkdown(&Plan{Org: "acme-core"})
	if !strings.Contains(mdEmpty, "No changes detected") || strings.Contains(mdEmpty, "\x1b[") {
		t.Fatalf("empty markdown wrong: %q", mdEmpty)
	}
}

type fakeApplier struct {
	calls    []string
	failOn   string
	label422 map[string]bool
}

func (f *fakeApplier) rec(format string, args ...any) error {
	call := fmt.Sprintf(format, args...)
	f.calls = append(f.calls, call)
	if f.failOn != "" && strings.Contains(call, f.failOn) {
		return errors.New("boom")
	}
	return nil
}

func (f *fakeApplier) CreateTeam(ctx context.Context, org, slug, privacy, parentSlug, description string) error {
	return f.rec("create_team %s parent=%s description=%s", slug, parentSlug, description)
}
func (f *fakeApplier) UpdateTeam(ctx context.Context, org, slug, privacy, parentSlug string, parentChanged bool, description string) error {
	return f.rec("update_team %s privacy=%s parent=%s changed=%v description=%s", slug, privacy, parentSlug, parentChanged, description)
}
func (f *fakeApplier) SetTeamMembership(ctx context.Context, org, slug, login, role string) error {
	return f.rec("set_team_membership %s %s %s", slug, login, role)
}
func (f *fakeApplier) RemoveTeamMembership(ctx context.Context, org, slug, login string) error {
	return f.rec("remove_team_membership %s %s", slug, login)
}
func (f *fakeApplier) SetOrgMembership(ctx context.Context, org, login, role string) error {
	return f.rec("set_org_membership %s %s", login, role)
}
func (f *fakeApplier) RemoveOrgMembership(ctx context.Context, org, login string) error {
	return f.rec("remove_org_membership %s", login)
}
func (f *fakeApplier) UpdateOrgProfile(ctx context.Context, org string, fields map[string]any) error {
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%v", k, fields[k]))
	}
	return f.rec("update_org_profile %s %s", org, strings.Join(parts, ","))
}
func (f *fakeApplier) CreateRepo(ctx context.Context, org, name, description, homepage string) error {
	return f.rec("create_repo %s", name)
}
func (f *fakeApplier) UpdateRepo(ctx context.Context, org, repo string, fields map[string]any) error {
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	op := "update_repo_field"
	if len(fields) == 1 {
		if archived, ok := fields["archived"]; ok {
			if b, _ := archived.(bool); b {
				op = "archive_repo"
			} else {
				op = "unarchive_repo"
			}
		}
	}
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%v", k, fields[k]))
	}
	return f.rec("%s %s %s", op, repo, strings.Join(parts, ","))
}
func (f *fakeApplier) SetTopics(ctx context.Context, org, repo string, topics []string) error {
	return f.rec("set_topics %s %s", repo, strings.Join(topics, ","))
}
func (f *fakeApplier) SetRepoTeamPermission(ctx context.Context, org, repo, teamSlug, permission string) error {
	return f.rec("set_repo_team_permission %s %s %s", repo, teamSlug, permission)
}
func (f *fakeApplier) RemoveRepoTeamPermission(ctx context.Context, org, repo, teamSlug string) error {
	return f.rec("remove_repo_team_permission %s %s", repo, teamSlug)
}
func (f *fakeApplier) CreateLabel(ctx context.Context, org, repo, name, color, description string) error {
	if f.label422 != nil && f.label422[repo+"/"+name] {
		f.calls = append(f.calls, fmt.Sprintf("create_label_422 %s %s", repo, name))
		return &github.APIError{Method: "POST", Path: "/repos/" + org + "/" + repo + "/labels", Status: 422, Message: "already_exists"}
	}
	return f.rec("create_label %s %s", repo, name)
}
func (f *fakeApplier) UpdateLabel(ctx context.Context, org, repo, name, color, description string) error {
	return f.rec("update_label %s %s color=%s desc=%s", repo, name, color, description)
}
func (f *fakeApplier) DeleteLabel(ctx context.Context, org, repo, name string) error {
	return f.rec("delete_label %s %s", repo, name)
}
func (f *fakeApplier) CreateRepoRuleset(ctx context.Context, org, repo string, ruleset osdiconfig.RepoRuleset) error {
	return f.rec("create_repo_ruleset %s %s", repo, ruleset.Name)
}
func (f *fakeApplier) UpdateRepoRuleset(ctx context.Context, org, repo string, id int64, ruleset osdiconfig.RepoRuleset) error {
	return f.rec("update_repo_ruleset %s %s id=%d", repo, ruleset.Name, id)
}

func TestPromptConfirmation(t *testing.T) {
	origTTY := isTTY
	defer func() { isTTY = origTTY }()

	destructive := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "team", Target: "acme-core/x", Risk: RiskDestructive, Op: "remove_team_member", Summary: "remove x"},
	}}
	var out bytes.Buffer
	// Piped stdin must never confirm destructive changes.
	isTTY = func(io.Reader) bool { return false }
	ok, err := PromptConfirmation(destructive, strings.NewReader("acme-core\n"), &out)
	if err == nil || ok || !strings.Contains(err.Error(), "TTY") {
		t.Fatalf("piped destructive confirmation must be rejected: ok=%v err=%v", ok, err)
	}

	isTTY = func(io.Reader) bool { return true }
	out.Reset()
	ok, err = PromptConfirmation(destructive, strings.NewReader("wrong\n"), &out)
	if err == nil || ok || !errors.Is(err, ErrAborted) {
		t.Fatalf("wrong org name must abort with ErrAborted: ok=%v err=%v", ok, err)
	}
	if !strings.Contains(out.String(), "DESTRUCTIVE") {
		t.Fatalf("prompt should highlight destructive action: %s", out.String())
	}
	out.Reset()
	ok, err = PromptConfirmation(destructive, strings.NewReader("acme-core\n"), &out)
	if err != nil || !ok {
		t.Fatalf("matching org name must confirm: ok=%v err=%v", ok, err)
	}
	out.Reset()
	ok, err = PromptConfirmation(destructive, strings.NewReader(""), &out)
	if err == nil || ok || !errors.Is(err, ErrAborted) {
		t.Fatalf("EOF must return abort error: ok=%v err=%v", ok, err)
	}

	safePlan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "repo_setting", Target: "acme-core/engine", Risk: RiskSafe, Op: "update_repo_field", Summary: "desc"},
	}}
	out.Reset()
	ok, err = PromptConfirmation(safePlan, strings.NewReader("\n"), &out)
	if err == nil || ok || !errors.Is(err, ErrAborted) {
		t.Fatalf("empty answer aborts with error: ok=%v err=%v", ok, err)
	}
	out.Reset()
	ok, err = PromptConfirmation(safePlan, strings.NewReader("y\n"), &out)
	if err != nil || !ok {
		t.Fatalf("yes should confirm: ok=%v err=%v", ok, err)
	}
	if !strings.Contains(out.String(), "[y/N]") {
		t.Fatalf("missing [y/N] prompt: %s", out.String())
	}
	out.Reset()
	ok, err = PromptConfirmation(safePlan, strings.NewReader(""), &out)
	if err == nil || ok {
		t.Fatalf("EOF on safe prompt must error: ok=%v err=%v", ok, err)
	}
	// No changes returns false nil.
	ok, err = PromptConfirmation(&Plan{Org: "acme-core"}, strings.NewReader("y\n"), &out)
	if err != nil || ok {
		t.Fatalf("no changes should not prompt: ok=%v err=%v", ok, err)
	}
}

func TestApplyOrderingAndSkipUnmanaged(t *testing.T) {
	plan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "team", Target: "acme-core/sig", Op: "create_team", Risk: RiskModerate, Key: "sig", Args: map[string]any{"slug": "sig", "privacy": "closed", "parent": "engineering"}},
		{Resource: "team", Target: "acme-core/engineering", Op: "create_team", Risk: RiskModerate, Key: "engineering", Args: map[string]any{"slug": "engineering", "privacy": "closed", "parent": ""}},
		{Resource: "team_member", Target: "acme-core/sig/a", Op: "add_team_member", Risk: RiskModerate, Args: map[string]any{"slug": "sig", "login": "a", "role": "maintainer"}},
		{Resource: "repo", Target: "acme-core/legacy", Op: "unmanaged", Risk: RiskUnmanaged},
		{Resource: "repo_setting", Target: "acme-core/engine", Op: "update_repo_field", Risk: RiskSafe, Args: map[string]any{"repo": "engine", "field": "description", "value": "new"}},
		{Resource: "repo_setting", Target: "acme-core/engine", Op: "update_repo_field", Risk: RiskSafe, Args: map[string]any{"repo": "engine", "field": "homepage", "value": "https://acme.dev"}},
		{Resource: "repo_setting", Target: "acme-core/engine", Op: "unarchive_repo", Risk: RiskModerate, Args: map[string]any{"repo": "engine", "archived": false}},
		{Resource: "repo_setting", Target: "acme-core/engine", Op: "archive_repo", Risk: RiskDestructive, Args: map[string]any{"repo": "engine", "archived": true}},
	}}
	f := &fakeApplier{}
	n, err := Apply(context.Background(), plan, f)
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	// 7 actionable actions; the two repo field updates are merged into one PATCH.
	if n != 7 {
		t.Fatalf("applied=%d want 7; calls=%v", n, f.calls)
	}
	indexOf := func(prefix string) int {
		for i, c := range f.calls {
			if strings.HasPrefix(c, prefix) {
				return i
			}
		}
		return -1
	}
	idxParent := indexOf("create_team engineering")
	idxChild := indexOf("create_team sig")
	idxUnarchive := indexOf("unarchive_repo engine")
	idxField := indexOf("update_repo_field engine")
	idxArchive := indexOf("archive_repo engine")
	if idxParent < 0 || idxChild < 0 || idxParent > idxChild {
		t.Fatalf("parent team must be created before child: %v", f.calls)
	}
	if idxUnarchive < 0 || idxField < 0 || idxUnarchive > idxField {
		t.Fatalf("unarchive_repo must run before update_repo_field: %v", f.calls)
	}
	if idxArchive <= idxField || idxArchive <= idxUnarchive {
		t.Fatalf("archive_repo must run last: %v", f.calls)
	}
	// Two update_repo_field actions for the same repo are merged into one call
	// carrying both fields.
	fieldCalls := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, "update_repo_field engine") {
			fieldCalls++
			if !strings.Contains(c, "description=new") || !strings.Contains(c, "homepage=https://acme.dev") {
				t.Fatalf("merged update_repo_field call missing fields: %s", c)
			}
		}
		if strings.Contains(c, "legacy") {
			t.Fatalf("unmanaged action must not be applied: %v", f.calls)
		}
	}
	if fieldCalls != 1 {
		t.Fatalf("expected 1 merged update_repo_field call, got %d: %v", fieldCalls, f.calls)
	}
}

func TestApplyCreateLabel422UpsertsDefaultLabel(t *testing.T) {
	plan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "repo_label", Target: "acme-core/engine", Op: "create_repo_label", Risk: RiskSafe, Args: map[string]any{
			"repo": "engine", "name": "bug", "color": "d73a4a", "description": "Bug",
		}},
	}}
	f := &fakeApplier{label422: map[string]bool{"engine/bug": true}}
	n, err := Apply(context.Background(), plan, f)
	if err != nil {
		t.Fatalf("Apply 422 fallback: %v", err)
	}
	if n != 1 {
		t.Fatalf("applied = %d", n)
	}
	joined := strings.Join(f.calls, " | ")
	if !strings.Contains(joined, "create_label_422 engine bug") || !strings.Contains(joined, "update_label engine bug color=d73a4a desc=Bug") {
		t.Fatalf("expected 422 fallback to update_label, calls=%v", f.calls)
	}
}

func TestApplyMergesTeamUpdatesAndReportsPartialApplied(t *testing.T) {
	plan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "team", Target: "acme-core/sig", Op: "update_team_privacy", Risk: RiskModerate, Args: map[string]any{"slug": "sig", "privacy": "secret"}},
		{Resource: "team", Target: "acme-core/sig", Op: "update_team_parent", Risk: RiskModerate, Args: map[string]any{"slug": "sig", "privacy": "secret", "parent": "eng", "parentChanged": true}},
		{Resource: "repo_setting", Target: "acme-core/engine", Op: "update_repo_field", Risk: RiskSafe, Args: map[string]any{"repo": "engine", "field": "description", "value": "d"}},
	}}
	f := &fakeApplier{}
	n, err := Apply(context.Background(), plan, f)
	if err != nil {
		t.Fatalf("Apply team merge: %v", err)
	}
	if n != 3 {
		t.Fatalf("applied = %d", n)
	}
	teamCalls := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, "update_team sig") {
			teamCalls++
			if !strings.Contains(c, "privacy=secret") || !strings.Contains(c, "parent=eng") || !strings.Contains(c, "changed=true") {
				t.Fatalf("team update not merged correctly: %s", c)
			}
		}
	}
	if teamCalls != 1 {
		t.Fatalf("expected 1 merged update_team call, got %v", f.calls)
	}

	failPlan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "team", Target: "acme-core/eng", Op: "create_team", Risk: RiskModerate, Args: map[string]any{"slug": "eng", "privacy": "closed", "parent": ""}},
		{Resource: "repo", Target: "acme-core/engine", Op: "create_repo", Risk: RiskModerate, Args: map[string]any{"repo": "engine", "description": "", "homepage": ""}},
		{Resource: "team_member", Target: "acme-core/sig/a", Op: "add_team_member", Risk: RiskModerate, Args: map[string]any{"slug": "sig", "login": "a", "role": "member"}},
	}}
	failFake := &fakeApplier{failOn: "create_repo engine"}
	n, err = Apply(context.Background(), failPlan, failFake)
	if err == nil {
		t.Fatal("expected apply failure")
	}
	if n != 1 {
		t.Fatalf("expected partial applied count 1, got %d (calls=%v)", n, failFake.calls)
	}
	if !strings.Contains(err.Error(), "applied 1 of 3") {
		t.Fatalf("error should report partial applied count: %v", err)
	}
}

func TestComputeCreateRepoDoesNotEmitRedundantFieldUpdates(t *testing.T) {
	ir := &osdiconfig.IR{
		SchemaVersion: 1, GitHubOrg: "acme",
		Organization: osdiconfig.Organization{DisplayName: "Acme", DiscussionRepo: "acme/.osdi"},
		Sources:      []osdiconfig.Source{}, Members: []osdiconfig.Member{}, Groups: []osdiconfig.Group{},
		Repos: []osdiconfig.Repo{{
			Name: "newrepo", FullName: "acme/newrepo", Description: "New", Homepage: "https://acme.dev",
			Topics: []string{"Go"}, Labels: []osdiconfig.Label{}, TeamPermissions: map[string]string{},
		}},
	}
	plan := Compute(ir, &github.LiveState{Org: "acme", Teams: map[string]github.TeamState{}, Repos: map[string]github.RepoState{}, Members: map[string]github.OrgMemberState{}})
	if findAction(plan, "repo", "create_repo", "") == nil {
		t.Fatalf("missing create_repo: %+v", plan.Actions)
	}
	if a := findAction(plan, "repo_setting", "update_repo_field", "description"); a != nil {
		t.Fatalf("description already sent in CreateRepo must not emit update_repo_field: %+v", a)
	}
	if a := findAction(plan, "repo_setting", "update_repo_field", "homepage"); a != nil {
		t.Fatalf("homepage already sent in CreateRepo must not emit update_repo_field: %+v", a)
	}
	unarchive := findAction(plan, "repo_setting", "unarchive_repo", "archived")
	if unarchive != nil {
		t.Fatalf("unexpected unarchive for new repo: %+v", unarchive)
	}
}

func rulesetIR(rulesets ...osdiconfig.RepoRuleset) *osdiconfig.IR {
	ir := baseIR()
	ir.Repos[0].Rulesets = rulesets
	return ir
}

func TestRulesetPlanCreateUpdateRiskAndUnmanaged(t *testing.T) {
	desired := osdiconfig.RepoRuleset{
		Name:         "main",
		Target:       "branch",
		Enforcement:  "active",
		Include:      []string{"~DEFAULT_BRANCH"},
		Exclude:      []string{},
		BypassActors: []osdiconfig.RulesetBypassActor{},
		Rules: osdiconfig.RulesetRules{
			Deletion:       true,
			NonFastForward: true,
			PullRequest: &osdiconfig.RulesetPullRequest{
				RequiredApprovingReviewCount: 2,
			},
			RequiredStatusChecks: &osdiconfig.RulesetStatusChecks{
				Checks: []string{"ci"},
			},
		},
	}
	ir := rulesetIR(desired)

	// Not found live -> create MODERATE.
	live := liveBase()
	lr := live.Repos["engine"]
	lr.Rulesets = map[string]github.RepoRulesetState{}
	live.Repos["engine"] = lr
	plan := Compute(ir, live)
	create := findAction(plan, "repo_ruleset", "create_repo_ruleset", "main")
	if create == nil || create.Risk != RiskModerate || create.Target != "acme-core/engine" {
		t.Fatalf("missing create_repo_ruleset: %+v", plan.Actions)
	}

	// Equal live state -> no ruleset actions.
	sameLive := liveBase()
	lr = sameLive.Repos["engine"]
	lr.Rulesets = map[string]github.RepoRulesetState{
		"main": {ID: 7, Ruleset: osdiconfig.CanonicalizeRepoRuleset(desired)},
	}
	sameLive.Repos["engine"] = lr
	plan = Compute(ir, sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a != nil {
		t.Fatalf("expected no update for equal ruleset: %+v", a)
	}
	if a := findAction(plan, "repo_ruleset", "create_repo_ruleset", "main"); a != nil {
		t.Fatalf("expected no create for existing ruleset: %+v", a)
	}

	// Non-weakening change -> MODERATE.
	changed := osdiconfig.CanonicalizeRepoRuleset(desired)
	changed.Rules.RequiredStatusChecks.Checks = []string{"ci", "lint"}
	modLive := liveBase()
	lr = modLive.Repos["engine"]
	lr.Rulesets = map[string]github.RepoRulesetState{
		"main": {ID: 7, Ruleset: osdiconfig.CanonicalizeRepoRuleset(desired)},
	}
	modLive.Repos["engine"] = lr
	plan = Compute(rulesetIR(changed), modLive)
	a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main")
	if a == nil || a.Risk != RiskModerate {
		t.Fatalf("expected MODERATE update_repo_ruleset, got %+v", a)
	}
	if a.Args["id"] != int64(7) {
		t.Fatalf("update args id = %#v", a.Args["id"])
	}

	// Enforcement weakening active -> disabled is DESTRUCTIVE.
	weakened := osdiconfig.CanonicalizeRepoRuleset(desired)
	weakened.Enforcement = "disabled"
	plan = Compute(rulesetIR(weakened), sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("enforcement weakening must be DESTRUCTIVE: %+v", a)
	}
	// active -> evaluate is also DESTRUCTIVE.
	evaluated := osdiconfig.CanonicalizeRepoRuleset(desired)
	evaluated.Enforcement = "evaluate"
	plan = Compute(rulesetIR(evaluated), sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("active->evaluate must be DESTRUCTIVE: %+v", a)
	}

	// deletion turned off is DESTRUCTIVE.
	noDeletion := osdiconfig.CanonicalizeRepoRuleset(desired)
	noDeletion.Rules.Deletion = false
	plan = Compute(rulesetIR(noDeletion), sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("disabling deletion must be DESTRUCTIVE: %+v", a)
	}

	// non_fast_forward turned off is DESTRUCTIVE.
	noNFF := osdiconfig.CanonicalizeRepoRuleset(desired)
	noNFF.Rules.NonFastForward = false
	plan = Compute(rulesetIR(noNFF), sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("disabling non_fast_forward must be DESTRUCTIVE: %+v", a)
	}

	// Review count decrease is DESTRUCTIVE; increase is MODERATE.
	fewer := osdiconfig.CanonicalizeRepoRuleset(desired)
	fewer.Rules.PullRequest.RequiredApprovingReviewCount = 1
	plan = Compute(rulesetIR(fewer), sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a == nil || a.Risk != RiskDestructive {
		t.Fatalf("review count decrease must be DESTRUCTIVE: %+v", a)
	}
	more := osdiconfig.CanonicalizeRepoRuleset(desired)
	more.Rules.PullRequest.RequiredApprovingReviewCount = 3
	plan = Compute(rulesetIR(more), sameLive)
	if a := findAction(plan, "repo_ruleset", "update_repo_ruleset", "main"); a == nil || a.Risk != RiskModerate {
		t.Fatalf("review count increase must be MODERATE: %+v", a)
	}

	// Undeclared live rulesets are informational unmanaged only.
	unmanagedLive := liveBase()
	lr = unmanagedLive.Repos["engine"]
	lr.Rulesets = map[string]github.RepoRulesetState{
		"main":    {ID: 7, Ruleset: osdiconfig.CanonicalizeRepoRuleset(desired)},
		"stale":   {ID: 8, Ruleset: osdiconfig.RepoRuleset{Name: "stale", Target: "branch", Enforcement: "active"}},
		"legacy2": {ID: 9, Ruleset: osdiconfig.RepoRuleset{Name: "legacy2", Target: "tag", Enforcement: "disabled"}},
	}
	unmanagedLive.Repos["engine"] = lr
	plan = Compute(ir, unmanagedLive)
	if a := findAction(plan, "repo_ruleset", "unmanaged_ruleset", "legacy2"); a == nil || a.Risk != RiskUnmanaged {
		t.Fatalf("expected unmanaged legacy2 ruleset: %+v", plan.Actions)
	}
	if a := findAction(plan, "repo_ruleset", "unmanaged_ruleset", "stale"); a == nil || a.Risk != RiskUnmanaged {
		t.Fatalf("expected unmanaged stale ruleset: %+v", plan.Actions)
	}
	for _, action := range plan.Actions {
		if action.Op == "update_repo_ruleset" || action.Op == "create_repo_ruleset" || action.Op == "delete_repo_ruleset" {
			t.Fatalf("unmanaged ruleset must never be modified or deleted: %+v", action)
		}
	}
}

func TestRulesetWarningsPropagatedAndUnavailableSkipsDiff(t *testing.T) {
	desired := osdiconfig.RepoRuleset{Name: "main", Target: "branch", Enforcement: "active", Include: []string{"~DEFAULT_BRANCH"}}
	live := liveBase()
	lr := live.Repos["engine"]
	lr.Rulesets = map[string]github.RepoRulesetState{}
	lr.RulesetsUnavailable = true
	live.Repos["engine"] = lr
	live.Warnings = []string{"rulesets forbidden for acme-core/engine"}
	plan := Compute(rulesetIR(desired), live)
	if len(plan.Warnings) == 0 || !strings.Contains(plan.Warnings[0], "rulesets forbidden") {
		t.Fatalf("warnings not surfaced: %+v", plan.Warnings)
	}
	if a := findAction(plan, "repo_ruleset", "create_repo_ruleset", "main"); a != nil {
		t.Fatalf("unavailable rulesets must skip ruleset diff: %+v", a)
	}
}

func TestOrgProfileSyncPlan(t *testing.T) {
	ir := baseIR()
	ir.Organization.Description = "New org description"
	ir.Organization.Website = "https://new.acme.dev"
	live := liveBase()
	live.OrgProfile = github.OrgProfileState{
		Name:        "Old Name",
		Description: "Old org description",
		Blog:        "https://old.acme.dev",
	}
	plan := Compute(ir, live)
	display := findAction(plan, "org_profile", "update_org_profile", "display_name")
	if display == nil || display.Risk != RiskSafe || display.Target != "acme-core" {
		t.Fatalf("display_name action wrong: %+v", display)
	}
	if display.Args["field"] != "name" || display.Args["value"] != ir.Organization.DisplayName {
		t.Fatalf("display_name args = %+v", display.Args)
	}
	desc := findAction(plan, "org_profile", "update_org_profile", "description")
	if desc == nil || desc.Risk != RiskSafe || desc.Args["field"] != "description" || desc.Args["value"] != "New org description" {
		t.Fatalf("description action wrong: %+v", desc)
	}
	website := findAction(plan, "org_profile", "update_org_profile", "website")
	if website == nil || website.Risk != RiskSafe || website.Args["field"] != "blog" || website.Args["value"] != "https://new.acme.dev" {
		t.Fatalf("website action wrong: %+v", website)
	}
	// Matching profile emits nothing; empty desired fields never emit.
	matching := liveBase()
	matching.OrgProfile = github.OrgProfileState{Name: ir.Organization.DisplayName}
	plan = Compute(ir, matching)
	if a := findAction(plan, "org_profile", "update_org_profile", "display_name"); a != nil {
		t.Fatalf("matching display_name must not emit: %+v", a)
	}
	// Unavailable org profile skips sync.
	unavailable := liveBase()
	unavailable.OrgProfileUnavailable = true
	plan = Compute(ir, unavailable)
	if a := findAction(plan, "org_profile", "update_org_profile", ""); a != nil {
		t.Fatalf("unavailable org profile must skip sync: %+v", a)
	}
}

func TestTeamDescriptionSyncPlan(t *testing.T) {
	ir := baseIR()
	live := liveBase()
	// sig-runtime already matches ("Runtime"); change live description to drift.
	liveTeam := live.Teams["sig-runtime"]
	liveTeam.Description = "Old team description"
	live.Teams["sig-runtime"] = liveTeam
	plan := Compute(ir, live)
	a := findAction(plan, "team", "update_team_description", "sig-runtime")
	if a == nil || a.Risk != RiskSafe || a.Args["description"] != "Runtime" {
		t.Fatalf("update_team_description wrong: %+v", a)
	}
	if a := findAction(plan, "team", "update_team_description", "ops"); a != nil {
		t.Fatalf("matching description must not emit: %+v", a)
	}

	// New team create carries description in args.
	createLive := liveBase()
	delete(createLive.Teams, "ops")
	plan = Compute(ir, createLive)
	create := findAction(plan, "team", "create_team", "ops")
	if create == nil || create.Args["description"] != "Ops" {
		t.Fatalf("create_team must carry description: %+v", create)
	}
}

func TestFilterTargets(t *testing.T) {
	plan := &Plan{
		Org:      "acme-core",
		Warnings: []string{"warn"},
		Actions: []Action{
			{Resource: "repo_setting", Target: "acme-core/engine", Op: "update_repo_field", Key: "description", Risk: RiskSafe, Args: map[string]any{"repo": "engine"}},
			{Resource: "repo_ruleset", Target: "acme-core/engine", Op: "create_repo_ruleset", Key: "main", Risk: RiskModerate, Args: map[string]any{"repo": "engine"}},
			{Resource: "repo_setting", Target: "acme-core/cli", Op: "update_repo_field", Key: "description", Risk: RiskSafe, Args: map[string]any{"repo": "cli"}},
			{Resource: "team", Target: "acme-core/sig-runtime", Op: "update_team_description", Key: "sig-runtime", Risk: RiskSafe, Args: map[string]any{"slug": "sig-runtime"}},
			{Resource: "team_member", Target: "acme-core/sig-runtime/alice", Op: "add_team_member", Key: "sig-runtime/alice", Risk: RiskModerate, Args: map[string]any{"slug": "sig-runtime", "login": "alice"}},
			{Resource: "repo_team_permission", Target: "acme-core/engine", Op: "add_repo_team_permission", Key: "sig-runtime", Risk: RiskModerate, Args: map[string]any{"repo": "engine", "slug": "sig-runtime"}},
			{Resource: "org_profile", Target: "acme-core", Op: "update_org_profile", Key: "description", Risk: RiskSafe, Args: map[string]any{"field": "description", "value": "x"}},
			{Resource: "org_member", Target: "acme-core/alice", Op: "add_org_member", Key: "alice", Risk: RiskModerate, Args: map[string]any{"login": "alice"}},
		},
	}
	// repo:<name> matches all repo-scoped actions for that repo, case-insensitive.
	filtered, err := plan.FilterTargets([]string{"REPO:Engine"})
	if err != nil {
		t.Fatal(err)
	}
	if len(filtered.Actions) != 3 {
		t.Fatalf("repo filter actions = %+v", filtered.Actions)
	}
	for _, a := range filtered.Actions {
		if !strings.Contains(a.Target, "engine") {
			t.Fatalf("repo filter leaked action: %+v", a)
		}
	}
	if len(filtered.Warnings) != 1 {
		t.Fatalf("warnings lost: %+v", filtered.Warnings)
	}
	// team:<slug> matches team + team_member for that slug.
	filtered, err = plan.FilterTargets([]string{"team:sig-runtime"})
	if err != nil {
		t.Fatal(err)
	}
	if len(filtered.Actions) != 2 {
		t.Fatalf("team filter actions = %+v", filtered.Actions)
	}
	// Resource type filters and multiple repeatable targets.
	filtered, err = plan.FilterTargets([]string{"repo_ruleset", "org_profile", "org_member"})
	if err != nil {
		t.Fatal(err)
	}
	if len(filtered.Actions) != 3 {
		t.Fatalf("resource filter actions = %+v", filtered.Actions)
	}
	filtered, err = plan.FilterTargets([]string{"repo:cli", "team:sig-runtime"})
	if err != nil {
		t.Fatal(err)
	}
	if len(filtered.Actions) != 3 {
		t.Fatalf("multi target filter actions = %+v", filtered.Actions)
	}
	// Malformed/unknown targets error.
	for _, bad := range []string{"", "repo:", "team:", "unknown:thing", "bogus", "repo:has space"} {
		if _, err := plan.FilterTargets([]string{bad}); err == nil {
			t.Fatalf("expected error for target %q", bad)
		}
	}
	// Original plan must not be mutated.
	if len(plan.Actions) != 8 {
		t.Fatalf("original plan mutated: %d", len(plan.Actions))
	}
}

func TestApplyRulesetOrgProfileTeamDescriptionAndProgress(t *testing.T) {
	rs := osdiconfig.RepoRuleset{
		Name: "main", Target: "branch", Enforcement: "active",
		Include: []string{"~DEFAULT_BRANCH"}, Exclude: []string{}, BypassActors: []osdiconfig.RulesetBypassActor{},
		Rules: osdiconfig.RulesetRules{Deletion: true},
	}
	plan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "org_profile", Target: "acme-core", Op: "update_org_profile", Key: "display_name", Risk: RiskSafe, Summary: "org name", Args: map[string]any{"field": "name", "value": "Acme"}},
		{Resource: "org_profile", Target: "acme-core", Op: "update_org_profile", Key: "description", Risk: RiskSafe, Summary: "org desc", Args: map[string]any{"field": "description", "value": "Desc"}},
		{Resource: "org_profile", Target: "acme-core", Op: "update_org_profile", Key: "website", Risk: RiskSafe, Summary: "org site", Args: map[string]any{"field": "blog", "value": "https://acme.dev"}},
		{Resource: "team", Target: "acme-core/sig", Op: "create_team", Risk: RiskModerate, Summary: "create", Args: map[string]any{"slug": "sig", "privacy": "closed", "parent": "", "description": "SIG desc"}},
		{Resource: "team", Target: "acme-core/sig", Op: "update_team_privacy", Risk: RiskModerate, Summary: "privacy", Args: map[string]any{"slug": "sig", "privacy": "secret"}},
		{Resource: "team", Target: "acme-core/sig", Op: "update_team_description", Risk: RiskSafe, Summary: "desc", Args: map[string]any{"slug": "sig", "description": "New desc", "privacy": "secret"}},
		{Resource: "repo_ruleset", Target: "acme-core/engine", Op: "create_repo_ruleset", Key: "main", Risk: RiskModerate, Summary: "create rs", Args: map[string]any{"repo": "engine", "ruleset": rs}},
		{Resource: "repo_ruleset", Target: "acme-core/engine", Op: "update_repo_ruleset", Key: "main", Risk: RiskModerate, Summary: "update rs", Args: map[string]any{"repo": "engine", "ruleset": rs, "id": int64(9)}},
	}}
	f := &fakeApplier{}
	var steps []string
	n, err := ApplyWithProgress(context.Background(), plan, f, func(index, total int, a Action, stepErr error) {
		if stepErr != nil {
			steps = append(steps, fmt.Sprintf("%d/%d ERR %s", index, total, a.Op))
			return
		}
		steps = append(steps, fmt.Sprintf("%d/%d OK %s", index, total, a.Op))
	})
	if err != nil {
		t.Fatalf("ApplyWithProgress: %v", err)
	}
	if n != 8 {
		t.Fatalf("applied = %d calls=%v", n, f.calls)
	}
	if len(steps) != 8 || steps[0] != "1/8 OK create_team" {
		t.Fatalf("progress steps = %v", steps)
	}
	// 3 org profile actions grouped into one PATCH-style call.
	orgCalls := 0
	teamCalls := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, "update_org_profile acme-core") {
			orgCalls++
			if !strings.Contains(c, "blog=https://acme.dev") || !strings.Contains(c, "description=Desc") || !strings.Contains(c, "name=Acme") {
				t.Fatalf("org profile group wrong: %s", c)
			}
		}
		if strings.HasPrefix(c, "update_team sig") {
			teamCalls++
			if !strings.Contains(c, "privacy=secret") || !strings.Contains(c, "description=New desc") {
				t.Fatalf("team update group wrong: %s", c)
			}
		}
	}
	if orgCalls != 1 {
		t.Fatalf("expected 1 grouped org profile call, calls=%v", f.calls)
	}
	if teamCalls != 1 {
		t.Fatalf("expected 1 grouped team update call, calls=%v", f.calls)
	}
	joined := strings.Join(f.calls, " | ")
	if !strings.Contains(joined, "create_team sig parent= description=SIG desc") {
		t.Fatalf("create_team description missing: %s", joined)
	}
	if !strings.Contains(joined, "create_repo_ruleset engine main") || !strings.Contains(joined, "update_repo_ruleset engine main id=9") {
		t.Fatalf("ruleset calls missing: %s", joined)
	}

	// Progress reports the failing step and stops partial application.
	failPlan := &Plan{Org: "acme-core", Actions: []Action{
		{Resource: "team", Target: "acme-core/alpha", Op: "create_team", Risk: RiskModerate, Summary: "a", Args: map[string]any{"slug": "alpha", "privacy": "closed", "parent": "", "description": ""}},
		{Resource: "repo", Target: "acme-core/b", Op: "create_repo", Risk: RiskModerate, Summary: "b", Args: map[string]any{"repo": "b"}},
		{Resource: "repo_setting", Target: "acme-core/c", Op: "update_repo_field", Risk: RiskSafe, Summary: "c", Args: map[string]any{"repo": "c", "field": "description", "value": "x"}},
	}}
	failFake := &fakeApplier{failOn: "create_repo b"}
	var failSteps []string
	applied, err := ApplyWithProgress(context.Background(), failPlan, failFake, func(index, total int, a Action, stepErr error) {
		if stepErr != nil {
			failSteps = append(failSteps, fmt.Sprintf("%d/%d ERR %s", index, total, a.Op))
		} else {
			failSteps = append(failSteps, fmt.Sprintf("%d/%d OK %s", index, total, a.Op))
		}
	})
	if err == nil || applied != 1 {
		t.Fatalf("expected failure after 1 applied: applied=%d err=%v", applied, err)
	}
	if len(failSteps) != 2 || failSteps[1] != "2/3 ERR create_repo" {
		t.Fatalf("failure progress steps = %v", failSteps)
	}
}

func findActionOn(p *Plan, resource, op, key, target string) *Action {
	for i := range p.Actions {
		a := &p.Actions[i]
		if a.Resource == resource && a.Op == op && (key == "" || a.Key == key) && (target == "" || strings.EqualFold(a.Target, target)) {
			return a
		}
	}
	return nil
}

func TestPlanSkipsOmittedMergeSettings(t *testing.T) {
	ir := baseIR()
	ir.Repos[0].Settings.HasIssues = false
	ir.Repos[0].Settings.AllowSquashMerge = false
	ir.Repos[0].Settings.AllowMergeCommit = true
	ir.Repos[0].Settings.AllowRebaseMerge = false
	ir.Repos[0].Settings.DeleteBranchOnMerge = false
	live := liveBase()
	repo := live.Repos["engine"]
	repo.UnavailableSettings = map[string]bool{
		"allow_squash_merge":     true,
		"allow_merge_commit":     true,
		"allow_rebase_merge":     true,
		"delete_branch_on_merge": true,
	}
	live.Repos["engine"] = repo
	plan := Compute(ir, live)
	for _, field := range []string{"allow_squash_merge", "allow_merge_commit", "allow_rebase_merge", "delete_branch_on_merge"} {
		if a := findAction(plan, "repo_setting", "update_repo_setting", field); a != nil {
			t.Fatalf("omitted merge setting %s must not produce a diff: %+v", field, a)
		}
	}
	if a := findAction(plan, "repo_setting", "update_repo_setting", "has_issues"); a == nil {
		t.Fatalf("known feature settings should still diff")
	}
}

func TestPlanSkipsUnavailableTeamsMembersAndRepoTeams(t *testing.T) {
	ir := baseIR()
	ir.Organization.ManageOrgMembers = true
	live := liveBase()
	live.TeamsUnavailable = true
	live.MembersUnavailable = true
	repo := live.Repos["engine"]
	repo.TeamsUnavailable = true
	live.Repos["engine"] = repo
	plan := Compute(ir, live)
	for _, a := range plan.Actions {
		switch a.Resource {
		case "team", "team_member", "org_member", "repo_team_permission":
			t.Fatalf("unavailable resource must be skipped, got %+v", a)
		}
	}
	// Public repo metadata, labels, and settings still diff normally.
	if findAction(plan, "repo_setting", "update_repo_field", "description") == nil {
		t.Fatalf("repo description should still diff")
	}
	if findAction(plan, "repo_label", "update_repo_label", "bug") == nil {
		t.Fatalf("repo labels should still diff")
	}
}

func TestLiveStateFromIRMapping(t *testing.T) {
	base := baseIR()
	base.Organization.Description = "Org desc"
	base.Organization.Website = "https://acme.dev"
	base.Groups[0].GitHubTeam.ParentTeam = "ops"
	base.Repos[0].Rulesets = []osdiconfig.RepoRuleset{{
		Name: "main", Target: "branch", Enforcement: "active",
		Include: []string{"~DEFAULT_BRANCH"}, Exclude: []string{}, BypassActors: []osdiconfig.RulesetBypassActor{},
		Rules: osdiconfig.RulesetRules{Deletion: true},
	}}
	live := LiveStateFromIR(base)
	if live.Org != "acme-core" {
		t.Fatalf("org = %q", live.Org)
	}
	if live.OrgProfile.Name != "Acme Core" || live.OrgProfile.Description != "Org desc" || live.OrgProfile.Blog != "https://acme.dev" {
		t.Fatalf("org profile = %+v", live.OrgProfile)
	}
	if live.Members["alice"].Role != "owner" || live.Members["bob"].Role != "member" {
		t.Fatalf("members = %+v", live.Members)
	}
	team := live.Teams["sig-runtime"]
	if team.Slug != "sig-runtime" || team.Description != "Runtime" || team.Privacy != "closed" || team.ParentTeam != "ops" ||
		team.Members["alice"] != "maintainer" || team.Members["bob"] != "member" {
		t.Fatalf("team = %+v", team)
	}
	repo := live.Repos["engine"]
	if !repo.Exists || repo.Name != "engine" || repo.FullName != "acme-core/engine" || repo.Description != "New description" ||
		repo.Homepage != "https://acme.dev/engine" || strings.Join(repo.Topics, ",") != "go,runtime" || repo.Archived ||
		repo.Settings != base.Repos[0].Settings || len(repo.Labels) != 2 || repo.Teams["sig-runtime"] != "maintain" {
		t.Fatalf("repo = %+v", repo)
	}
	if rs, ok := repo.Rulesets["main"]; !ok || rs.Ruleset.Name != "main" || !rs.Ruleset.Rules.Deletion {
		t.Fatalf("repo rulesets = %+v", repo.Rulesets)
	}

	empty := LiveStateFromIR(nil)
	if empty.Org != "" || len(empty.Teams) != 0 || len(empty.Repos) != 0 || len(empty.Members) != 0 {
		t.Fatalf("nil base mapping = %+v", empty)
	}
}

func TestComputeConfigDiff(t *testing.T) {
	// Nil base treats every declared resource as new and uses head org.
	fromEmpty := ComputeConfigDiff(nil, baseIR())
	if fromEmpty.Org != "acme-core" {
		t.Fatalf("plan org = %q", fromEmpty.Org)
	}
	if findAction(fromEmpty, "repo", "create_repo", "engine") == nil {
		t.Fatalf("nil base should create declared repo: %+v", fromEmpty.Actions)
	}
	if findAction(fromEmpty, "team", "create_team", "sig-runtime") == nil {
		t.Fatalf("nil base should create declared team: %+v", fromEmpty.Actions)
	}

	// Identical base and head produce no changes.
	if plan := ComputeConfigDiff(baseIR(), baseIR()); plan.HasChanges() {
		t.Fatalf("identical base/head should have no changes:\n%s", RenderMarkdown(plan))
	}

	// Semantic diff expands defaults, labels, rulesets, team changes, and repo settings.
	base := baseIR()
	head := baseIR()
	head.Organization.Description = "New org description"
	head.Organization.ManageOrgMembers = true
	head.Members = append(head.Members, osdiconfig.Member{Key: "carol", GitHubLogin: "carol", OrgRole: "member"})
	head.Groups[0].Description = "Runtime v2"
	head.Groups[0].GitHubTeam.Privacy = "secret"
	head.Groups[0].GitHubTeam.ParentTeam = "ops"
	head.Groups[0].Members = append(head.Groups[0].Members, "carol")

	head.Repos[0].Description = "Newer description"
	head.Repos[0].Homepage = "https://acme.dev/new"
	head.Repos[0].Topics = append(head.Repos[0].Topics, "cli")
	head.Repos[0].Archived = true
	head.Repos[0].Settings.HasIssues = false
	head.Repos[0].Labels[0].Color = "ffffff"
	head.Repos[0].Labels = append(head.Repos[0].Labels, osdiconfig.Label{Name: "security", Color: "ff0000", Description: "Security"})
	head.Repos[0].TeamPermissions["sig-runtime"] = "admin"
	head.Repos[0].TeamPermissions["ops"] = "pull"
	head.Repos[0].Rulesets = []osdiconfig.RepoRuleset{{
		Name: "main", Target: "branch", Enforcement: "active",
		Include: []string{"~DEFAULT_BRANCH"}, Exclude: []string{}, BypassActors: []osdiconfig.RulesetBypassActor{},
		Rules: osdiconfig.RulesetRules{Deletion: true, NonFastForward: true},
	}}
	head.Repos = append(head.Repos, osdiconfig.Repo{
		Name: "cli", FullName: "acme-core/cli", Settings: osdiconfig.DefaultRepoSettings(),
		Topics: []string{}, Labels: []osdiconfig.Label{}, TeamPermissions: map[string]string{},
	})

	plan := ComputeConfigDiff(base, head)
	if plan.DetailedExitCode() != 2 {
		t.Fatalf("expected drift exit code 2")
	}
	checks := []struct {
		resource, op, key, target string
	}{
		{"org_profile", "update_org_profile", "description", "acme-core"},
		{"org_member", "add_org_member", "carol", "acme-core/carol"},
		{"team", "update_team_privacy", "sig-runtime", "acme-core/sig-runtime"},
		{"team", "update_team_description", "sig-runtime", "acme-core/sig-runtime"},
		{"team", "update_team_parent", "sig-runtime", "acme-core/sig-runtime"},
		{"team_member", "add_team_member", "sig-runtime/carol", "acme-core/sig-runtime/carol"},
		{"repo_setting", "update_repo_field", "description", "acme-core/engine"},
		{"repo_setting", "update_repo_field", "homepage", "acme-core/engine"},
		{"repo_topic", "update_repo_topics", "topics", "acme-core/engine"},
		{"repo_setting", "archive_repo", "archived", "acme-core/engine"},
		{"repo_setting", "update_repo_setting", "has_issues", "acme-core/engine"},
		{"repo_label", "update_repo_label", "bug", "acme-core/engine"},
		{"repo_label", "create_repo_label", "security", "acme-core/engine"},
		{"repo_team_permission", "upgrade_repo_team_permission", "sig-runtime", "acme-core/engine"},
		{"repo_team_permission", "add_repo_team_permission", "ops", "acme-core/engine"},
		{"repo_ruleset", "create_repo_ruleset", "main", "acme-core/engine"},
		{"repo", "create_repo", "cli", "acme-core/cli"},
	}
	for _, c := range checks {
		if a := findActionOn(plan, c.resource, c.op, c.key, c.target); a == nil {
			t.Fatalf("missing %s %s %s on %s:\n%s", c.resource, c.op, c.key, c.target, RenderMarkdown(plan))
		}
	}
}
