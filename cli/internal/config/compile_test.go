package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func fixedOpts() CompileOptions {
	return CompileOptions{
		CommitSHA:  "a1b2c3d4",
		CompiledAt: time.UnixMilli(1797532800000),
	}
}

func fullFixture() map[string]string {
	return map[string]string{
		"osdi.yaml": `organization:
  github_org: Acme-Core
  display_name: Acme Core
  description: Core runtime and infrastructure
  website: https://acme.dev
  osdi_endpoint: https://osdi.acme.dev
  discussion_repo: .osdi
  manage_org_members: false
  prune_unmanaged_labels: false
  repo_defaults:
    label_sets: [standard]
    has_issues: true
    has_discussions: false
    has_wiki: false
    has_projects: false
    allow_squash_merge: true
    allow_merge_commit: false
    allow_rebase_merge: true
    delete_branch_on_merge: true
`,
		"sources.yaml": `sources:
  - provider: discord
    name: help-and-feedback
    space_id: "123456789012345678"
    channel_id: "234567890123456789"
    kind: forum
    group: sig-dx
`,
		"members.yaml": `members:
  alice:
    name: Alice Chen
    github: Alice-GH
    org_role: owner
    bio: Runtime lead
    identities:
      discord: "987654321098765432"
  bob:
    name: Bob
    github: bob-gh
  carol:
    name: Carol
    github: carol-gh
    org_role: emeritus
`,
		"groups.yaml": `groups:
  sig-runtime:
    kind: sig
    description: Core runtime & scheduler
    leads: [alice]
    members: [bob, carol]
    github_team:
      slug: SIG-Runtime
      privacy: closed
  sig-dx:
    kind: sig
    description: Developer experience
`,
		"labels.yaml": `label_sets:
  standard:
    bug:
      color: "d73a4a"
      description: Something isn't working
    enhancement:
      color: "a2eeef"
      description: New feature or request
    good-first-issue:
      color: "7057ff"
      description: Good for newcomers
`,
		"repos/core.yaml": `repos:
  engine:
    description: Core execution engine
    homepage: https://acme.dev/engine
    topics: [go, runtime]
    archived: false
    owners: [sig-runtime]
    team_permissions:
      sig-runtime: maintain
`,
	}
}

func compileExpectError(t *testing.T, files map[string]string, wants ...string) *Error {
	t.Helper()
	dir := t.TempDir()
	writeFiles(t, dir, files)
	_, err := Compile(dir, fixedOpts())
	if err == nil {
		t.Fatal("expected error, got nil")
	}
	var cerr *Error
	if !errors.As(err, &cerr) {
		t.Fatalf("error is not *config.Error: %T %v", err, err)
	}
	msg := err.Error()
	for _, want := range wants {
		if !strings.Contains(msg, want) {
			t.Fatalf("diagnostic missing %q:\n%s", want, msg)
		}
	}
	if !strings.Contains(msg, ".yaml:") && !strings.Contains(msg, ".yml:") && !strings.Contains(msg, "No YAML files") {
		// Missing-organization errors point at the directory itself.
		if !strings.Contains(msg, "Missing organization") {
			t.Fatalf("diagnostic missing file:line:column location:\n%s", msg)
		}
	}
	return cerr
}

func TestCompileFullFixture(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, fullFixture())
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	if ir.SchemaVersion != 1 || ir.GitHubOrg != "acme-core" {
		t.Fatalf("unexpected header: %+v", ir)
	}
	if ir.CommitSHA != "a1b2c3d4" || ir.CompiledAt != 1797532800000 {
		t.Fatalf("unexpected metadata: sha=%q compiled=%d", ir.CommitSHA, ir.CompiledAt)
	}
	org := ir.Organization
	if org.DisplayName != "Acme Core" || org.Description != "Core runtime and infrastructure" || org.Website != "https://acme.dev" {
		t.Fatalf("unexpected organization: %+v", org)
	}
	if org.DiscussionRepo != "acme-core/.osdi" {
		t.Fatalf("discussion_repo = %q", org.DiscussionRepo)
	}
	if org.ManageOrgMembers || org.PruneUnmanagedLabels {
		t.Fatalf("conservative switches must default false: %+v", org)
	}
	if org.OsdiEndpoint != "https://osdi.acme.dev" {
		t.Fatalf("osdi endpoint not captured: %q", org.OsdiEndpoint)
	}

	if len(ir.Sources) != 1 {
		t.Fatalf("sources = %+v", ir.Sources)
	}
	src := ir.Sources[0]
	if src.Provider != "discord" || src.Name != "help-and-feedback" || src.SpaceID != "123456789012345678" ||
		src.ChannelID != "234567890123456789" || src.Kind != "forum" || src.GroupKey != "sig-dx" {
		t.Fatalf("unexpected source: %+v", src)
	}

	if len(ir.Members) != 3 {
		t.Fatalf("members = %+v", ir.Members)
	}
	alice := ir.Members[0]
	if alice.Key != "alice" || alice.GitHubLogin != "alice-gh" || alice.OrgRole != "owner" {
		t.Fatalf("unexpected member: %+v", alice)
	}
	if alice.Identities["discord"] != "987654321098765432" {
		t.Fatalf("identities = %+v", alice.Identities)
	}
	if ir.Members[1].OrgRole != "member" {
		t.Fatalf("default org_role should be member: %+v", ir.Members[1])
	}
	if ir.Members[2].OrgRole != "emeritus" {
		t.Fatalf("org_role = %q", ir.Members[2].OrgRole)
	}

	if len(ir.Groups) != 2 {
		t.Fatalf("groups = %+v", ir.Groups)
	}
	dx, rt := ir.Groups[0], ir.Groups[1]
	if dx.Key != "sig-dx" || dx.GitHubTeam != nil {
		t.Fatalf("unexpected sig-dx: %+v", dx)
	}
	if rt.Key != "sig-runtime" || rt.Kind != "sig" || len(rt.Leads) != 1 || rt.Leads[0] != "alice-gh" {
		t.Fatalf("unexpected sig-runtime: %+v", rt)
	}
	if len(rt.Members) != 2 || rt.Members[0] != "bob-gh" || rt.Members[1] != "carol-gh" {
		t.Fatalf("group members = %+v", rt.Members)
	}
	if rt.GitHubTeam == nil || rt.GitHubTeam.Slug != "sig-runtime" || rt.GitHubTeam.Privacy != "closed" || rt.GitHubTeam.ParentTeam != "" {
		t.Fatalf("github_team normalization = %+v", rt.GitHubTeam)
	}

	if len(ir.Repos) != 1 {
		t.Fatalf("repos = %+v", ir.Repos)
	}
	repo := ir.Repos[0]
	if repo.Name != "engine" || repo.FullName != "acme-core/engine" || repo.Description != "Core execution engine" ||
		repo.Homepage != "https://acme.dev/engine" || repo.Archived {
		t.Fatalf("unexpected repo: %+v", repo)
	}
	if len(repo.Topics) != 2 || repo.Topics[0] != "go" || repo.Topics[1] != "runtime" {
		t.Fatalf("topics = %+v", repo.Topics)
	}
	if len(repo.OwnerGroups) != 1 || repo.OwnerGroups[0] != "sig-runtime" {
		t.Fatalf("owner groups = %+v", repo.OwnerGroups)
	}
	if repo.Settings.HasIssues != true || repo.Settings.HasDiscussions != false || repo.Settings.HasWiki != false ||
		repo.Settings.HasProjects != false || repo.Settings.AllowSquashMerge != true || repo.Settings.AllowMergeCommit != false ||
		repo.Settings.AllowRebaseMerge != true || repo.Settings.DeleteBranchOnMerge != true {
		t.Fatalf("repo settings inheritance failed: %+v", repo.Settings)
	}
	if len(repo.Labels) != 3 || repo.Labels[0].Name != "bug" || repo.Labels[1].Name != "enhancement" || repo.Labels[2].Name != "good-first-issue" {
		t.Fatalf("labels = %+v", repo.Labels)
	}
	if repo.TeamPermissions["sig-runtime"] != "maintain" {
		t.Fatalf("team_permissions = %+v", repo.TeamPermissions)
	}
}

func TestIRJSONSnapshot(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, fullFixture())
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	b, err := MarshalIR(ir)
	if err != nil {
		t.Fatalf("MarshalIR: %v", err)
	}
	var generic map[string]any
	if err := json.Unmarshal(b, &generic); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	for _, key := range []string{"schema_version", "github_org", "commit_sha", "compiled_at", "organization", "sources", "members", "groups", "repos"} {
		if _, ok := generic[key]; !ok {
			t.Fatalf("missing top-level key %q", key)
		}
	}
	if strings.Contains(string(b), "osdi_endpoint") {
		t.Fatalf("osdi_endpoint must not leak into canonical IR JSON:\n%s", b)
	}
	expected := `{
  "schema_version": 1,
  "github_org": "acme-core",
  "commit_sha": "a1b2c3d4",
  "compiled_at": 1797532800000,
  "organization": {
    "display_name": "Acme Core",
    "description": "Core runtime and infrastructure",
    "website": "https://acme.dev",
    "discussion_repo": "acme-core/.osdi",
    "manage_org_members": false,
    "prune_unmanaged_labels": false
  },
  "sources": [
    {
      "provider": "discord",
      "name": "help-and-feedback",
      "space_id": "123456789012345678",
      "channel_id": "234567890123456789",
      "kind": "forum",
      "group_key": "sig-dx"
    }
  ],
  "members": [
    {
      "key": "alice",
      "name": "Alice Chen",
      "github_login": "alice-gh",
      "identities": {
        "discord": "987654321098765432"
      },
      "org_role": "owner",
      "bio": "Runtime lead"
    },
    {
      "key": "bob",
      "name": "Bob",
      "github_login": "bob-gh",
      "identities": {},
      "org_role": "member",
      "bio": ""
    },
    {
      "key": "carol",
      "name": "Carol",
      "github_login": "carol-gh",
      "identities": {},
      "org_role": "emeritus",
      "bio": ""
    }
  ],
  "groups": [
    {
      "key": "sig-dx",
      "kind": "sig",
      "description": "Developer experience",
      "leads": [],
      "members": []
    },
    {
      "key": "sig-runtime",
      "kind": "sig",
      "description": "Core runtime & scheduler",
      "leads": [
        "alice-gh"
      ],
      "members": [
        "bob-gh",
        "carol-gh"
      ],
      "github_team": {
        "slug": "sig-runtime",
        "privacy": "closed",
        "parent_team": ""
      }
    }
  ],
  "repos": [
    {
      "name": "engine",
      "full_name": "acme-core/engine",
      "description": "Core execution engine",
      "homepage": "https://acme.dev/engine",
      "topics": [
        "go",
        "runtime"
      ],
      "archived": false,
      "owner_groups": [
        "sig-runtime"
      ],
      "settings": {
        "has_issues": true,
        "has_discussions": false,
        "has_wiki": false,
        "has_projects": false,
        "allow_squash_merge": true,
        "allow_merge_commit": false,
        "allow_rebase_merge": true,
        "delete_branch_on_merge": true
      },
      "labels": [
        {
          "name": "bug",
          "color": "d73a4a",
          "description": "Something isn't working"
        },
        {
          "name": "enhancement",
          "color": "a2eeef",
          "description": "New feature or request"
        },
        {
          "name": "good-first-issue",
          "color": "7057ff",
          "description": "Good for newcomers"
        }
      ],
      "team_permissions": {
        "sig-runtime": "maintain"
      }
    }
  ]
}
`
	if string(b) != expected {
		t.Fatalf("IR snapshot mismatch.\n--- got ---\n%s\n--- want ---\n%s", string(b), expected)
	}
}

func TestRepoDefaultsInheritanceAndOverride(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
  repo_defaults:
    label_sets: [base]
    has_issues: false
    has_discussions: true
    allow_merge_commit: true
    delete_branch_on_merge: false
`,
		"labels.yaml": `label_sets:
  base:
    triage:
      color: "#ABCDEF"
      description: Needs triage
  extra:
    security:
      color: ff0000
      description: Security
`,
		"repos/r.yaml": `repos:
  inherits: {}
  overrides:
    label_sets: [extra]
    has_issues: true
    has_discussions: false
    allow_merge_commit: false
    archived: true
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	if len(ir.Repos) != 2 {
		t.Fatalf("repos = %+v", ir.Repos)
	}
	inherits, overrides := ir.Repos[0], ir.Repos[1]
	if inherits.Name != "inherits" || overrides.Name != "overrides" {
		t.Fatalf("repo sort order wrong: %s %s", inherits.Name, overrides.Name)
	}
	if inherits.Settings.HasIssues || !inherits.Settings.HasDiscussions || !inherits.Settings.AllowMergeCommit ||
		inherits.Settings.DeleteBranchOnMerge || !inherits.Settings.AllowSquashMerge || !inherits.Settings.AllowRebaseMerge {
		t.Fatalf("inherited settings wrong: %+v", inherits.Settings)
	}
	if len(inherits.Labels) != 1 || inherits.Labels[0].Name != "triage" || inherits.Labels[0].Color != "abcdef" {
		t.Fatalf("inherited labels wrong: %+v", inherits.Labels)
	}
	if !overrides.Settings.HasIssues || overrides.Settings.HasDiscussions || overrides.Settings.AllowMergeCommit || !overrides.Archived {
		t.Fatalf("override settings wrong: %+v archived=%v", overrides.Settings, overrides.Archived)
	}
	if len(overrides.Labels) != 1 || overrides.Labels[0].Name != "security" {
		t.Fatalf("override labels should replace defaults: %+v", overrides.Labels)
	}
}

func TestLabelFlattenOverrideOrder(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
`,
		"labels.yaml": `label_sets:
  base:
    common:
      color: "111111"
      description: from base
    zeta:
      color: "aaaaaa"
  extra:
    common:
      color: "222222"
      description: from extra
    alpha:
      color: "bbbbbb"
`,
		"repos/r.yaml": `repos:
  app:
    label_sets: [base, extra]
    labels:
      common:
        color: "333333"
        description: from repo
      middle:
        color: "cccccc"
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	labels := ir.Repos[0].Labels
	// Sorted by label name; later sets and repo labels override earlier.
	want := []struct{ name, color, desc string }{
		{"alpha", "bbbbbb", ""},
		{"common", "333333", "from repo"},
		{"middle", "cccccc", ""},
		{"zeta", "aaaaaa", ""},
	}
	if len(labels) != len(want) {
		t.Fatalf("labels = %+v", labels)
	}
	for i, w := range want {
		if labels[i].Name != w.name || labels[i].Color != w.color || labels[i].Description != w.desc {
			t.Fatalf("label[%d] = %+v, want %+v", i, labels[i], w)
		}
	}
	// Explicit empty label_sets clears inherited defaults.
	dir2 := t.TempDir()
	writeFiles(t, dir2, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
  repo_defaults:
    label_sets: [base]
`,
		"labels.yaml": `label_sets:
  base:
    bug:
      color: "d73a4a"
`,
		"repos/r.yaml": `repos:
  bare:
    label_sets: []
`,
	})
	ir2, err := Compile(dir2, fixedOpts())
	if err != nil {
		t.Fatalf("Compile bare: %v", err)
	}
	if len(ir2.Repos[0].Labels) != 0 {
		t.Fatalf("explicit empty label_sets should not inherit: %+v", ir2.Repos[0].Labels)
	}
}

func TestSourcesSlackAndMemberIdentities(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme-plugins
  manage_org_members: true
  prune_unmanaged_labels: true
`,
		"members.yaml": `members:
  dana:
    name: Dana
    github: Dana-GH
    identities:
      discord: "111222333"
      slack: "U01234567"
`,
		"sources.yaml": `sources:
  - provider: discord
    name: forum-support
    space_id: "123"
    channel_id: "456"
    kind: forum
  - provider: slack
    name: dev-support
    space_id: "T01234567"
    channel_id: "C09876543"
    kind: channel
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	if !ir.Organization.ManageOrgMembers || !ir.Organization.PruneUnmanagedLabels {
		t.Fatalf("explicit switches not preserved: %+v", ir.Organization)
	}
	if len(ir.Sources) != 2 || ir.Sources[0].Provider != "discord" || ir.Sources[1].Provider != "slack" {
		t.Fatalf("sources = %+v", ir.Sources)
	}
	if ir.Sources[1].SpaceID != "T01234567" || ir.Sources[1].ChannelID != "C09876543" || ir.Sources[1].Kind != "channel" || ir.Sources[1].GroupKey != "" {
		t.Fatalf("slack source = %+v", ir.Sources[1])
	}
	m := ir.Members[0]
	if m.GitHubLogin != "dana-gh" || m.Identities["discord"] != "111222333" || m.Identities["slack"] != "U01234567" {
		t.Fatalf("member identities = %+v", m)
	}
}

func TestGitHubTeamSlugDefaultsAndGroupDefaults(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
`,
		"groups.yaml": `groups:
  core:
    github_team:
      privacy: secret
  plain: {}
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	if len(ir.Groups) != 2 {
		t.Fatalf("groups = %+v", ir.Groups)
	}
	core, plain := ir.Groups[0], ir.Groups[1]
	if core.Key != "core" || core.Kind != "team" {
		t.Fatalf("default group kind wrong: %+v", core)
	}
	gt := core.GitHubTeam
	if gt == nil || gt.Slug != "core" || gt.Privacy != "secret" || gt.ParentTeam != "" {
		t.Fatalf("github_team = %+v", gt)
	}
	if plain.GitHubTeam != nil || plain.Kind != "team" {
		t.Fatalf("plain group = %+v", plain)
	}
	if ir.Organization.DiscussionRepo != "acme/.osdi" || ir.Organization.DisplayName != "acme" {
		t.Fatalf("defaults wrong: %+v", ir.Organization)
	}
}

func TestParentTeamValidation(t *testing.T) {
	t.Run("valid parent reference", func(t *testing.T) {
		dir := t.TempDir()
		writeFiles(t, dir, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"groups.yaml": `groups:
  engineering:
    kind: team
    github_team:
      slug: Engineering
  sig:
    kind: sig
    github_team:
      slug: sig
      parent_team: Engineering
`,
		})
		ir, err := Compile(dir, fixedOpts())
		if err != nil {
			t.Fatalf("Compile: %v", err)
		}
		var parent string
		for _, g := range ir.Groups {
			if g.Key == "sig" && g.GitHubTeam != nil {
				parent = g.GitHubTeam.ParentTeam
			}
		}
		if parent != "engineering" {
			t.Fatalf("parent_team = %q, want engineering", parent)
		}
	})

	t.Run("unknown parent slug", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"groups.yaml": `groups:
  sig:
    kind: sig
    github_team:
      slug: sig
      parent_team: ghost
`,
		}, "Unknown parent_team", "ghost", "groups.yaml:")
	})

	t.Run("self parent and cycle", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"groups.yaml": `groups:
  a:
    github_team:
      slug: a
      parent_team: a
`,
		}, "cannot be its own parent", "Invalid parent_team", "groups.yaml:")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"groups.yaml": `groups:
  a:
    github_team:
      slug: a
      parent_team: b
  b:
    github_team:
      slug: b
      parent_team: a
`,
		}, "Team parent cycle", "groups.yaml:")
	})
}

func TestUnknownFieldsRejected(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
  nope: true
`,
		"members.yaml": `members:
  alice:
    github: alice-gh
    bogus: value
`,
		"labels.yaml": `label_sets:
  base:
    bug:
      colour: "d73a4a"
`,
		"groups.yaml": `groups:
  core:
    github_team:
      visibility: secret
`,
	})
	_, err := Compile(dir, fixedOpts())
	if err == nil {
		t.Fatal("expected unknown field error")
	}
	var cerr *Error
	if !errors.As(err, &cerr) {
		t.Fatalf("error is not *config.Error: %T %v", err, err)
	}
	msg := err.Error()
	for _, want := range []string{
		"Unknown field", "nope", "bogus", "colour", "visibility",
		"osdi.yaml:3:", "members.yaml:4:", "labels.yaml:4:", "groups.yaml:4:",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("missing %q in diagnostics:\n%s", want, msg)
		}
	}
}

func TestYAMLSyntaxError(t *testing.T) {
	_ = compileExpectError(t, map[string]string{
		"osdi.yaml": "organization:\n  github_org: [unclosed\n",
	}, "Invalid YAML", "osdi.yaml:")
}

func TestDuplicateKeysRejected(t *testing.T) {
	t.Run("duplicate key in same file", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"members.yaml": `members:
  alice:
    github: alice-gh
  alice:
    github: alice-two
`,
		}, "Duplicate key", "mapping key", "members.yaml:")
	})

	t.Run("duplicate top-level section in same file", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
organization:
  github_org: other
`,
		}, "Duplicate key", "osdi.yaml:")
	})

	baseOrg := map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
`,
	}
	with := func(extra map[string]string) map[string]string {
		out := map[string]string{}
		for k, v := range baseOrg {
			out[k] = v
		}
		for k, v := range extra {
			out[k] = v
		}
		return out
	}

	t.Run("duplicate organization across files", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"other.yaml": `organization:
  github_org: other
`,
		}), "Duplicate organization", "other.yaml:")
	})

	t.Run("duplicate member across files", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"members.yaml": `members:
  alice:
    github: alice-gh
`,
			"more.yaml": `members:
  alice:
    github: alice-other
`,
		}), "Duplicate member", "more.yaml:")
	})

	t.Run("duplicate group across files", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"groups.yaml": `groups:
  core: {}
`,
			"more.yml": `groups:
  core: {}
`,
		}), "Duplicate group", "more.yml:")
	})

	t.Run("duplicate label_set across files", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"labels.yaml": `label_sets:
  base:
    bug:
      color: "d73a4a"
`,
			"more.yaml": `label_sets:
  base: {}
`,
		}), "Duplicate label_set", "more.yaml:")
	})

	t.Run("duplicate repo case-insensitive", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"repos/a.yaml": `repos:
  Core: {}
`,
			"repos/b.yaml": `repos:
  core: {}
`,
		}), "Duplicate repo", "repos/b.yaml:")
	})

	t.Run("duplicate source name", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"sources.yaml": `sources:
  - provider: discord
    name: help
    space_id: "1"
    channel_id: "2"
    kind: forum
  - provider: discord
    name: help
    space_id: "3"
    channel_id: "4"
    kind: forum
`,
		}), "Duplicate source", "sources.yaml:")
	})

	t.Run("duplicate source channel triple", func(t *testing.T) {
		_ = compileExpectError(t, with(map[string]string{
			"sources.yaml": `sources:
  - provider: discord
    name: one
    space_id: "1"
    channel_id: "2"
    kind: forum
  - provider: discord
    name: two
    space_id: "1"
    channel_id: "2"
    kind: forum
`,
		}), "Duplicate source channel", "sources.yaml:")
	})
}

func TestDanglingReferences(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
  repo_defaults:
    label_sets: [missing_default]
`,
		"members.yaml": `members:
  alice:
    github: alice-gh
`,
		"groups.yaml": `groups:
  sig:
    kind: sig
    leads: [ghost-lead]
    members: [ghost-member]
    github_team:
      slug: sig
`,
		"sources.yaml": `sources:
  - provider: discord
    name: help
    space_id: "1"
    channel_id: "2"
    kind: forum
    group: ghost-group
`,
		"repos/r.yaml": `repos:
  app:
    owners: [ghost-group]
    label_sets: [missing_set]
    team_permissions:
      ghost-team: maintain
      sig: bogus
`,
	})
	_, err := Compile(dir, fixedOpts())
	if err == nil {
		t.Fatal("expected dangling reference errors")
	}
	var cerr *Error
	if !errors.As(err, &cerr) {
		t.Fatalf("error is not *config.Error: %T %v", err, err)
	}
	msg := err.Error()
	for _, want := range []string{
		"Unknown label_set reference", "missing_default", "missing_set",
		"Unknown member reference", "ghost-lead", "ghost-member",
		"Unknown group reference", "ghost-group",
		"Unknown github_team reference", "ghost-team",
		"Invalid team permission", "bogus",
		"repos/r.yaml:", "groups.yaml:", "sources.yaml:", "osdi.yaml:",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("missing %q in diagnostics:\n%s", want, msg)
		}
	}
	if len(cerr.Diags) < 8 {
		t.Fatalf("expected all dangling refs reported, got %d:\n%s", len(cerr.Diags), msg)
	}
}

func TestValidationRulesAndCommitFallback(t *testing.T) {
	t.Run("empty and invalid github org", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  display_name: No Org
`,
		}, "Missing github_org")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: "Bad Org!"
`,
		}, "Invalid github_org")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: bad--org
`,
		}, "Invalid github_org")
	})

	t.Run("commit fallback", func(t *testing.T) {
		dir := t.TempDir()
		writeFiles(t, dir, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
		})
		ir, err := Compile(dir)
		if err != nil {
			t.Fatalf("Compile: %v", err)
		}
		if ir.CommitSHA != "local-uncommitted" {
			t.Fatalf("commit_sha fallback = %q, want local-uncommitted", ir.CommitSHA)
		}
	})

	t.Run("member and group enum errors have positions", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"members.yaml": `members:
  a:
    github: a
    org_role: superuser
`,
			"groups.yaml": `groups:
  g:
    kind: guild
`,
		}, "Invalid org_role", "members.yaml:4:", "Invalid group kind", "groups.yaml:3:")
	})

	t.Run("label color and duplicate labels", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"labels.yaml": `label_sets:
  bad:
    x:
      color: xyz
`,
		}, "Invalid label color", "labels.yaml:")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"labels.yaml": `label_sets:
  missing:
    x:
      description: no color
`,
		}, "Missing label color", "labels.yaml:")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"labels.yaml": `label_sets:
  dup:
    Bug:
      color: "d73a4a"
    bug:
      color: "d73a4a"
`,
		}, "Duplicate label", "labels.yaml:")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"repos/r.yaml": `repos:
  app:
    labels:
      Bug:
        color: "d73a4a"
      bug:
        color: "d73a4a"
`,
		}, "Duplicate label", "repos/r.yaml:")
	})

	t.Run("duplicate github login and team slug", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"members.yaml": `members:
  a:
    github: Alice-GH
  b:
    github: alice-gh
`,
		}, "Duplicate github login", "members.yaml:")

		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"groups.yaml": `groups:
  a:
    github_team:
      slug: Core
  b:
    github_team:
      slug: core
`,
		}, "Duplicate github_team slug", "groups.yaml:")
	})

	t.Run("source validation", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"sources.yaml": `sources:
  - provider: discord
    name: help
    space_id: "1"
    channel_id: "2"
    kind: invalid
  - provider: ""
    name: ""
    kind: ""
`,
		}, "Invalid source kind", "Missing source provider", "Missing source name", "Missing source space_id", "Missing source channel_id", "Missing source kind")
	})

	t.Run("privacy enum", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"groups.yaml": `groups:
  a:
    github_team:
      privacy: public
`,
		}, "Invalid team privacy", "groups.yaml:")
	})

	t.Run("dedup and deterministic sorting", func(t *testing.T) {
		dir := t.TempDir()
		writeFiles(t, dir, map[string]string{
			"osdi.yaml": `organization:
  github_org: acme
`,
			"members.yaml": `members:
  zed:
    github: zed-gh
  amy:
    github: amy-gh
  bob:
    github: bob-gh
`,
			"groups.yaml": `groups:
  g:
    kind: team
    leads: [zed, zed, amy]
    members: [zed, bob, bob, amy]
`,
			"sources.yaml": `sources:
  - provider: slack
    name: z
    space_id: "1"
    channel_id: "1"
    kind: channel
  - provider: discord
    name: b
    space_id: "2"
    channel_id: "2"
    kind: forum
  - provider: discord
    name: a
    space_id: "3"
    channel_id: "3"
    kind: forum
`,
			"repos/r.yaml": `repos:
  zebra:
    topics: [z, a]
    owners: [g, g]
  Alpha:
    topics: [m, b]
    owners: [g]
`,
		})
		ir, err := Compile(dir, fixedOpts())
		if err != nil {
			t.Fatalf("Compile: %v", err)
		}
		if ir.Members[0].Key != "amy" || ir.Members[1].Key != "bob" || ir.Members[2].Key != "zed" {
			t.Fatalf("members not sorted: %+v", ir.Members)
		}
		g := ir.Groups[0]
		wantLeads := []string{"amy-gh", "zed-gh"}
		if len(g.Leads) != len(wantLeads) || g.Leads[0] != wantLeads[0] || g.Leads[1] != wantLeads[1] {
			t.Fatalf("leads not deduped/sorted: %+v", g.Leads)
		}
		wantMembers := []string{"amy-gh", "bob-gh", "zed-gh"}
		if len(g.Members) != len(wantMembers) || g.Members[0] != wantMembers[0] || g.Members[1] != wantMembers[1] || g.Members[2] != wantMembers[2] {
			t.Fatalf("group members not deduped/sorted: %+v", g.Members)
		}
		if ir.Sources[0].Provider != "discord" || ir.Sources[0].Name != "a" || ir.Sources[1].Name != "b" || ir.Sources[2].Provider != "slack" {
			t.Fatalf("sources not sorted: %+v", ir.Sources)
		}
		if ir.Repos[0].Name != "Alpha" || ir.Repos[1].Name != "zebra" {
			t.Fatalf("repos not sorted case-insensitively: %+v", ir.Repos)
		}
		if len(ir.Repos[0].Topics) != 2 || ir.Repos[0].Topics[0] != "b" || ir.Repos[0].Topics[1] != "m" {
			t.Fatalf("topics not sorted: %+v", ir.Repos[0].Topics)
		}
		if len(ir.Repos[0].OwnerGroups) != 1 || ir.Repos[0].OwnerGroups[0] != "g" {
			t.Fatalf("owners not deduped: %+v", ir.Repos[0].OwnerGroups)
		}
	})
}

func TestHiddenAndIgnoredDirectoriesSkipped(t *testing.T) {
	dir := t.TempDir()
	badYAML := "this: [is: not: valid: yaml\norganization: { broken"
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
`,
		"repos/app.yml": `repos:
  app: {}
`,
		".github/workflows/ci.yml": badYAML,
		".hidden/bad.yaml":         badYAML,
		".git/config.yaml":         badYAML,
		"infra/main.yaml":          badYAML,
		"terraform/main.yaml":      badYAML,
		"node_modules/pkg/bad.yml": badYAML,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("ignored directories should not be parsed: %v", err)
	}
	if ir.GitHubOrg != "acme" || len(ir.Repos) != 1 || ir.Repos[0].Name != "app" {
		t.Fatalf("unexpected IR: %+v", ir)
	}

	// The root directory itself may be hidden (for example .osdi).
	hiddenRoot := filepath.Join(t.TempDir(), ".osdi")
	writeFiles(t, hiddenRoot, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
`,
	})
	if _, err := Compile(hiddenRoot, fixedOpts()); err != nil {
		t.Fatalf("hidden root config dir should compile: %v", err)
	}
}

func TestMultiFileMergingAndYamlExtension(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"all.yml": `# Any single file may declare one or more top-level sections.
organization:
  github_org: acme
label_sets:
  base:
    bug:
      color: "d73a4a"
members:
  alice:
    github: alice-gh
groups:
  core:
    leads: [alice]
sources:
  - provider: discord
    name: help
    space_id: "1"
    channel_id: "2"
    kind: forum
    group: core
repos:
  app:
    owners: [core]
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile all-in-one yml: %v", err)
	}
	if ir.GitHubOrg != "acme" || len(ir.Members) != 1 || len(ir.Groups) != 1 || len(ir.Sources) != 1 || len(ir.Repos) != 1 {
		t.Fatalf("unexpected IR: %+v", ir)
	}
	if len(ir.Repos[0].Labels) != 0 {
		// repo_defaults did not select the label set, so no labels are applied.
		t.Fatalf("unexpected labels: %+v", ir.Repos[0].Labels)
	}
}

func TestMissingFilesAndOrganization(t *testing.T) {
	t.Run("no yaml files", func(t *testing.T) {
		dir := t.TempDir()
		writeFiles(t, dir, map[string]string{
			".github/workflows/ci.yml": "name: CI\n",
			"infra/main.yaml":          "resource: x\n",
			"README.md":                "# hi\n",
		})
		_, err := Compile(dir, fixedOpts())
		if err == nil || !strings.Contains(err.Error(), "No YAML files found") {
			t.Fatalf("expected no YAML files error, got %v", err)
		}
		var cerr *Error
		if !errors.As(err, &cerr) {
			t.Fatalf("wrong error type: %T", err)
		}
	})

	t.Run("missing organization", func(t *testing.T) {
		_ = compileExpectError(t, map[string]string{
			"repos/core.yaml": `repos:
  engine: {}
`,
		}, "Missing organization")
	})
}

func TestDeterministicJSONAcrossRuns(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, fullFixture())
	ir1, err := CompileDir(dir, fixedOpts())
	if err != nil {
		t.Fatalf("CompileDir: %v", err)
	}
	ir2, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	b1, err := MarshalIR(ir1)
	if err != nil {
		t.Fatal(err)
	}
	b2, err := MarshalIR(ir2)
	if err != nil {
		t.Fatal(err)
	}
	if string(b1) != string(b2) {
		t.Fatalf("compilation is not deterministic:\n%s\nvs\n%s", b1, b2)
	}
}

func TestRulesetsInheritanceOverrideAndNormalization(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
  repo_defaults:
    rulesets:
      main:
        target: branch
        enforcement: active
        include: ["refs/heads/main", "~DEFAULT_BRANCH"]
        exclude: ["refs/heads/tmp"]
        bypass_actors:
          - actor_type: Team
            actor_id: 42
            bypass_mode: pull_request
          - actor_type: RepositoryRole
            actor_id: 5
        rules:
          deletion: true
          non_fast_forward: true
          required_linear_history: true
          required_signatures: true
          pull_request:
            required_approving_review_count: 2
            dismiss_stale_reviews_on_push: true
            require_code_owner_review: true
            require_last_push_approval: true
            required_review_thread_resolution: true
          required_status_checks:
            strict_required_status_checks_policy: true
            checks: [test, build]
      release-tags:
        target: tag
        enforcement: evaluate
        include: ["v*"]
        rules:
          deletion: true
`,
		"repos/app.yaml": `repos:
  app:
    description: app
    rulesets:
      main:
        enforcement: disabled
      tag-guard:
        target: tag
        include: ["v*"]
        rules:
          deletion: true
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	if len(ir.Repos) != 1 {
		t.Fatalf("repos = %+v", ir.Repos)
	}
	repo := ir.Repos[0]
	if len(repo.Rulesets) != 3 {
		t.Fatalf("rulesets = %+v", repo.Rulesets)
	}
	// Deterministic sort by name: main, release-tags, tag-guard.
	if repo.Rulesets[0].Name != "main" || repo.Rulesets[1].Name != "release-tags" || repo.Rulesets[2].Name != "tag-guard" {
		t.Fatalf("ruleset order = %q, %q, %q", repo.Rulesets[0].Name, repo.Rulesets[1].Name, repo.Rulesets[2].Name)
	}
	main := repo.Rulesets[0]
	if main.Enforcement != "disabled" {
		t.Fatalf("repo override of main ruleset not applied: %+v", main)
	}
	// Overriding the same ruleset name replaces the inherited ruleset entirely.
	if main.Rules.Deletion {
		t.Fatalf("repo override should replace inherited rules: %+v", main)
	}
	if main.Target != "branch" || len(main.Include) != 1 || main.Include[0] != "~DEFAULT_BRANCH" {
		t.Fatalf("overridden main ruleset defaults wrong: %+v", main)
	}
	// Inherited release-tags with target tag preserves explicit include.
	rel := repo.Rulesets[1]
	if rel.Target != "tag" || rel.Enforcement != "evaluate" || len(rel.Include) != 1 || rel.Include[0] != "v*" {
		t.Fatalf("inherited release-tags wrong: %+v", rel)
	}
	tagGuard := repo.Rulesets[2]
	if tagGuard.Enforcement != "active" || !tagGuard.Rules.Deletion {
		t.Fatalf("repo-specific ruleset wrong: %+v", tagGuard)
	}
	if tagGuard.Include == nil || len(tagGuard.Include) != 1 || tagGuard.Include[0] != "v*" {
		t.Fatalf("tag-guard include wrong: %+v", tagGuard)
	}
}

func TestRulesetDefaultsAndSorting(t *testing.T) {
	dir := t.TempDir()
	writeFiles(t, dir, map[string]string{
		"osdi.yaml": `organization:
  github_org: acme
  repo_defaults:
    rulesets:
      zed:
        include: [b, a, b]
        exclude: [y, x]
        bypass_actors:
          - actor_type: Team
            actor_id: 9
          - actor_type: Integration
            actor_id: 3
            bypass_mode: pull_request
        rules:
          required_status_checks:
            checks: [z, a, m, a]
`,
		"repos/app.yaml": `repos:
  app: {}
`,
	})
	ir, err := Compile(dir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile: %v", err)
	}
	rs := ir.Repos[0].Rulesets[0]
	if rs.Target != "branch" || rs.Enforcement != "active" {
		t.Fatalf("defaults wrong: %+v", rs)
	}
	if strings.Join(rs.Include, ",") != "a,b" || strings.Join(rs.Exclude, ",") != "x,y" {
		t.Fatalf("include/exclude not normalized: %+v", rs)
	}
	if len(rs.BypassActors) != 2 || rs.BypassActors[0].ActorType != "Integration" || rs.BypassActors[0].BypassMode != "pull_request" || rs.BypassActors[1].BypassMode != "always" {
		t.Fatalf("bypass actors not normalized/sorted: %+v", rs.BypassActors)
	}
	if rs.Rules.RequiredStatusChecks == nil || strings.Join(rs.Rules.RequiredStatusChecks.Checks, ",") != "a,m,z" {
		t.Fatalf("checks not sorted: %+v", rs.Rules.RequiredStatusChecks)
	}

	// A tag ruleset with include omitted gets an empty include list.
	tagDir := t.TempDir()
	writeFiles(t, tagDir, map[string]string{
		"osdi.yaml": "organization:\n  github_org: acme\n",
		"repos/app.yaml": `repos:
  app:
    rulesets:
      tags:
        target: tag
        rules:
          deletion: true
`,
	})
	irTag, err := Compile(tagDir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile tag: %v", err)
	}
	if inc := irTag.Repos[0].Rulesets[0].Include; inc == nil || len(inc) != 0 {
		t.Fatalf("tag include default = %#v, want empty slice", inc)
	}

	// Omitting rulesets entirely keeps the IR JSON free of a rulesets key.
	plainDir := t.TempDir()
	writeFiles(t, plainDir, map[string]string{
		"osdi.yaml": "organization:\n  github_org: acme\nrepos:\n  app: {}\n",
	})
	plainIR, err := Compile(plainDir, fixedOpts())
	if err != nil {
		t.Fatalf("Compile plain: %v", err)
	}
	data, err := MarshalIR(plainIR)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), `"rulesets"`) {
		t.Fatalf("IR JSON must omit empty rulesets: %s", data)
	}
}

func TestRulesetValidationErrors(t *testing.T) {
	base := `organization:
  github_org: acme
repos:
  app:
    rulesets:
      main:
`
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        bogus: true\n"}, "Unknown field")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        target: repo\n"}, "Invalid ruleset target")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        enforcement: nope\n"}, "Invalid ruleset enforcement")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        include: [\"\"]\n"}, "Invalid ruleset include")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        exclude: [\"\"]\n"}, "Invalid ruleset exclude")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        bypass_actors:\n          - actor_type: Bogus\n"}, "Invalid ruleset actor_type")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        bypass_actors:\n          - actor_type: Team\n            bypass_mode: sometimes\n"}, "Invalid ruleset bypass_mode")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        rules:\n          pull_request:\n            required_approving_review_count: 11\n"}, "Invalid required_approving_review_count")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        rules:\n          required_status_checks:\n            checks: [\"\"]\n"}, "Invalid required status check")
	_ = compileExpectError(t, map[string]string{"osdi.yaml": base + "        rules:\n          unknown_rule: true\n"}, "Unknown field")
	_ = compileExpectError(t, map[string]string{
		"osdi.yaml": "organization:\n  github_org: acme\n  repo_defaults:\n    rulesets:\n      \"\": {}\n",
	}, "Invalid ruleset name")
}
