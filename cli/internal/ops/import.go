package ops

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
)

// ImportOptions controls `osdi import`.
type ImportOptions struct {
	Org             string
	Dir             string
	Endpoint        string
	IncludeArchived bool
	Force           bool
}

// ImportResult summarizes a completed `osdi import`.
type ImportResult struct {
	Org      string
	Dir      string
	Repos    int
	Teams    int
	Members  int
	Labels   int
	Warnings []string
	Files    []string
}

var importFileOrder = []string{
	"osdi.yaml",
	"members.yaml",
	"groups.yaml",
	"labels.yaml",
	"repos/repos.yaml",
	"sources.yaml",
	".github/workflows/osdi-plan.yml",
}

type importLabelDef struct {
	Name        string
	Color       string
	Description string
}

type importRepoData struct {
	Name            string
	Description     string
	Homepage        string
	Topics          []string
	Archived        bool
	Settings        osdiconfig.RepoSettings
	Labels          []importLabelDef
	LabelKeys       []string
	TeamPermissions map[string]string
}

type importMemberData struct {
	Key   string
	Login string
	Role  string
}

type importTeamData struct {
	Slug        string
	Key         string
	Description string
	Privacy     string
	ParentSlug  string
	Leads       []string
	Members     []string
}

type generatedImport struct {
	Files    map[string]string
	Repos    int
	Teams    int
	Members  int
	Labels   int
	Warnings []string
}

// ImportOrg reads a live GitHub organization and writes a complete, valid
// `<org>/.osdi` YAML repository into opts.Dir. It validates the generated
// configuration with the OSDI compiler before returning success.
func ImportOrg(ctx context.Context, client *github.Client, opts ImportOptions) (*ImportResult, error) {
	org := strings.ToLower(strings.TrimSpace(opts.Org))
	if org == "" || !ValidOrgName(org) {
		return nil, fmt.Errorf("invalid organization name %q", opts.Org)
	}
	if client == nil {
		return nil, fmt.Errorf("GitHub client is required")
	}
	dir := strings.TrimSpace(opts.Dir)
	if dir == "" {
		dir = "."
	}
	opts.Org = org
	opts.Dir = dir
	opts.Endpoint = strings.TrimRight(strings.TrimSpace(opts.Endpoint), "/")
	if opts.Endpoint == "" {
		opts.Endpoint = "https://" + org + ".osdi.cloud"
	}

	// Refuse to overwrite existing files before making network calls.
	if !opts.Force {
		for _, rel := range importFileOrder {
			target := filepath.Join(dir, rel)
			if _, err := os.Stat(target); err == nil {
				return nil, fmt.Errorf("refusing to overwrite existing file %s (use --force to overwrite)", target)
			}
		}
	}

	snapshot, err := client.ReadImportSnapshot(ctx, org, opts.IncludeArchived)
	if err != nil {
		return nil, err
	}
	generated, err := generateImportFiles(org, opts, snapshot)
	if err != nil {
		return nil, err
	}

	created := make([]string, 0, len(importFileOrder))
	for _, rel := range importFileOrder {
		content, ok := generated.Files[rel]
		if !ok {
			return nil, fmt.Errorf("internal error: missing generated file %s", rel)
		}
		target := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return nil, err
		}
		if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
			return nil, err
		}
		created = append(created, target)
	}

	if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CompiledAt: time.Now()}); err != nil {
		return nil, fmt.Errorf("generated OSDI configuration failed validation: %w", err)
	}

	return &ImportResult{
		Org:      org,
		Dir:      dir,
		Repos:    generated.Repos,
		Teams:    generated.Teams,
		Members:  generated.Members,
		Labels:   generated.Labels,
		Warnings: generated.Warnings,
		Files:    created,
	}, nil
}

func generateImportFiles(org string, opts ImportOptions, snapshot *github.ImportSnapshot) (*generatedImport, error) {
	gen := &generatedImport{
		Files:    map[string]string{},
		Warnings: append([]string{}, snapshot.Warnings...),
	}

	memberEntries, memberKeyByLogin := importMembers(snapshot, gen)
	teamEntries, teamKeyBySlug, declaredTeamSlugs := importTeams(snapshot, memberKeyByLogin, gen)
	repos := importRepos(snapshot, gen)
	defaults := majorityRepoDefaults(repos)

	commonLabels, repoData := extractImportLabels(repos, gen)
	repoData = attachTeamPermissions(repoData, declaredTeamSlugs)

	gen.Members = len(memberEntries)
	gen.Teams = len(teamEntries)
	gen.Repos = len(repoData)
	gen.Labels = len(commonLabels)
	for _, repo := range repoData {
		gen.Labels += len(repo.specificLabels)
	}

	gen.Files["osdi.yaml"] = renderImportOsdiYAML(org, opts, snapshot.Org, defaults)
	gen.Files["members.yaml"] = renderImportMembersYAML(memberEntries)
	gen.Files["groups.yaml"] = renderImportGroupsYAML(teamEntries, teamKeyBySlug, declaredTeamSlugs)
	gen.Files["labels.yaml"] = renderImportLabelsYAML(commonLabels)
	gen.Files["repos/repos.yaml"] = renderImportReposYAML(repoData, defaults)
	gen.Files["sources.yaml"] = sourcesYAMLTemplate(InitOptions{})
	gen.Files[".github/workflows/osdi-plan.yml"] = planWorkflowTemplate(InitOptions{})
	return gen, nil
}

func importMembers(snapshot *github.ImportSnapshot, gen *generatedImport) ([]importMemberData, map[string]string) {
	roles := map[string]string{}
	for _, member := range snapshot.Members {
		login := normalizeImportLogin(member.Login)
		if login == "" {
			continue
		}
		if !ValidOrgName(login) {
			gen.Warnings = append(gen.Warnings, fmt.Sprintf("skipping member with invalid GitHub login %q", member.Login))
			continue
		}
		role := strings.ToLower(strings.TrimSpace(member.Role))
		if role != "owner" && role != "member" {
			role = "member"
		}
		if existing, ok := roles[login]; ok {
			if existing == "owner" || role != "owner" {
				continue
			}
		}
		roles[login] = role
	}

	// Team memberships may reference logins that were not returned by the
	// org-members endpoint (for example when the token lacks read:org). Ensure
	// every referenced login exists in members.yaml so the config always
	// compiles cleanly.
	for _, team := range snapshot.Teams {
		for _, login := range append(append([]string{}, team.Leads...), team.Members...) {
			normalized := normalizeImportLogin(login)
			if normalized == "" || !ValidOrgName(normalized) {
				if normalized != "" {
					gen.Warnings = append(gen.Warnings, fmt.Sprintf("skipping team member with invalid GitHub login %q", login))
				}
				continue
			}
			if _, ok := roles[normalized]; !ok {
				roles[normalized] = "member"
			}
		}
	}

	logins := make([]string, 0, len(roles))
	for login := range roles {
		logins = append(logins, login)
	}
	sort.Strings(logins)

	memberKeyByLogin := map[string]string{}
	usedKeys := map[string]bool{}
	entries := make([]importMemberData, 0, len(logins))
	for _, login := range logins {
		base := sanitizeImportKey(login)
		if base == "" {
			base = "member"
		}
		key := base
		for suffix := 2; usedKeys[key]; suffix++ {
			key = fmt.Sprintf("%s-%d", base, suffix)
		}
		usedKeys[key] = true
		memberKeyByLogin[login] = key
		entries = append(entries, importMemberData{Key: key, Login: login, Role: roles[login]})
	}
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].Key < entries[j].Key
	})
	return entries, memberKeyByLogin
}

func importTeams(snapshot *github.ImportSnapshot, memberKeyByLogin map[string]string, gen *generatedImport) ([]importTeamData, map[string]string, map[string]bool) {
	teamsBySlug := map[string]github.ImportTeam{}
	slugs := make([]string, 0, len(snapshot.Teams))
	for _, team := range snapshot.Teams {
		slug := strings.ToLower(strings.TrimSpace(team.Slug))
		if slug == "" {
			continue
		}
		if _, ok := teamsBySlug[slug]; ok {
			continue
		}
		teamsBySlug[slug] = team
		slugs = append(slugs, slug)
	}
	sort.Strings(slugs)

	declaredTeamSlugs := map[string]bool{}
	for _, slug := range slugs {
		declaredTeamSlugs[slug] = true
	}

	usedKeys := map[string]bool{}
	teamKeyBySlug := map[string]string{}
	entries := make([]importTeamData, 0, len(slugs))
	for _, slug := range slugs {
		team := teamsBySlug[slug]
		base := sanitizeImportKey(slug)
		if base == "" {
			base = "team"
		}
		key := base
		for suffix := 2; usedKeys[key]; suffix++ {
			key = fmt.Sprintf("%s-%d", base, suffix)
		}
		usedKeys[key] = true
		teamKeyBySlug[slug] = key

		privacy := strings.ToLower(strings.TrimSpace(team.Privacy))
		if privacy != "closed" && privacy != "secret" {
			privacy = "closed"
		}
		entry := importTeamData{
			Slug:        slug,
			Key:         key,
			Description: strings.TrimSpace(team.Description),
			Privacy:     privacy,
			Leads:       mapTeamMemberKeys(team.Leads, memberKeyByLogin, gen, slug, "leads"),
			Members:     mapTeamMemberKeys(team.Members, memberKeyByLogin, gen, slug, "members"),
		}
		parent := strings.ToLower(strings.TrimSpace(team.ParentSlug))
		if parent != "" {
			if parent == slug {
				gen.Warnings = append(gen.Warnings, fmt.Sprintf("team %s cannot be its own parent; omitting parent_team", slug))
			} else if !declaredTeamSlugs[parent] {
				gen.Warnings = append(gen.Warnings, fmt.Sprintf("team %s parent %s was not discovered; omitting parent_team", slug, parent))
			} else if importParentCycle(slug, parent, teamsBySlug) {
				gen.Warnings = append(gen.Warnings, fmt.Sprintf("team %s parent chain forms a cycle; omitting parent_team", slug))
			} else {
				entry.ParentSlug = parent
			}
		}
		entries = append(entries, entry)
	}
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].Key < entries[j].Key
	})
	return entries, teamKeyBySlug, declaredTeamSlugs
}

func importParentCycle(slug, parent string, teams map[string]github.ImportTeam) bool {
	visited := map[string]bool{slug: true}
	current := parent
	for current != "" {
		if visited[current] {
			return true
		}
		visited[current] = true
		team, ok := teams[current]
		if !ok {
			return false
		}
		current = strings.ToLower(strings.TrimSpace(team.ParentSlug))
	}
	return false
}

func mapTeamMemberKeys(logins []string, memberKeyByLogin map[string]string, gen *generatedImport, slug, field string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(logins))
	for _, rawLogin := range logins {
		login := normalizeImportLogin(rawLogin)
		key, ok := memberKeyByLogin[login]
		if !ok {
			if login != "" {
				gen.Warnings = append(gen.Warnings, fmt.Sprintf("team %s %s references unknown member %q; skipping", slug, field, rawLogin))
			}
			continue
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, key)
	}
	sort.Strings(out)
	return out
}

func importRepos(snapshot *github.ImportSnapshot, gen *generatedImport) []importRepoData {
	repos := make([]importRepoData, 0, len(snapshot.Repos))
	seen := map[string]bool{}
	for _, rawRepo := range snapshot.Repos {
		name := strings.TrimSpace(rawRepo.Name)
		if name == "" {
			continue
		}
		lower := strings.ToLower(name)
		if seen[lower] {
			gen.Warnings = append(gen.Warnings, fmt.Sprintf("duplicate repository %q discovered; skipping", name))
			continue
		}
		seen[lower] = true
		topics := normalizeImportTopics(rawRepo.Topics)
		repo := importRepoData{
			Name:            name,
			Description:     strings.TrimSpace(rawRepo.Description),
			Homepage:        strings.TrimSpace(rawRepo.Homepage),
			Topics:          topics,
			Archived:        rawRepo.Archived,
			Settings:        rawRepo.Settings,
			TeamPermissions: map[string]string{},
		}
		for _, label := range rawRepo.Labels {
			repo.Labels = append(repo.Labels, importLabelDef{
				Name:        label.Name,
				Color:       label.Color,
				Description: label.Description,
			})
		}
		for slug, permission := range rawRepo.TeamPermissions {
			normalizedSlug := strings.ToLower(strings.TrimSpace(slug))
			normalizedPermission := strings.ToLower(strings.TrimSpace(permission))
			switch normalizedPermission {
			case "read":
				normalizedPermission = "pull"
			case "write":
				normalizedPermission = "push"
			}
			switch normalizedPermission {
			case "pull", "triage", "push", "maintain", "admin":
				if normalizedSlug != "" {
					repo.TeamPermissions[normalizedSlug] = normalizedPermission
				}
			}
		}
		repos = append(repos, repo)
	}
	sort.SliceStable(repos, func(i, j int) bool {
		li := strings.ToLower(repos[i].Name)
		lj := strings.ToLower(repos[j].Name)
		if li != lj {
			return li < lj
		}
		return repos[i].Name < repos[j].Name
	})
	return repos
}

func normalizeImportTopics(topics []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(topics))
	for _, topic := range topics {
		normalized := strings.ToLower(strings.TrimSpace(topic))
		if normalized == "" || seen[normalized] {
			continue
		}
		seen[normalized] = true
		out = append(out, normalized)
	}
	sort.Strings(out)
	return out
}

func majorityRepoDefaults(repos []importRepoData) osdiconfig.RepoSettings {
	defaults := osdiconfig.DefaultRepoSettings()
	if len(repos) == 0 {
		return defaults
	}
	counts := make([]int, 8)
	for _, repo := range repos {
		if repo.Settings.HasIssues {
			counts[0]++
		}
		if repo.Settings.HasDiscussions {
			counts[1]++
		}
		if repo.Settings.HasWiki {
			counts[2]++
		}
		if repo.Settings.HasProjects {
			counts[3]++
		}
		if repo.Settings.AllowSquashMerge {
			counts[4]++
		}
		if repo.Settings.AllowMergeCommit {
			counts[5]++
		}
		if repo.Settings.AllowRebaseMerge {
			counts[6]++
		}
		if repo.Settings.DeleteBranchOnMerge {
			counts[7]++
		}
	}
	n := len(repos)
	defaults.HasIssues = majorityBool(counts[0], n, defaults.HasIssues)
	defaults.HasDiscussions = majorityBool(counts[1], n, defaults.HasDiscussions)
	defaults.HasWiki = majorityBool(counts[2], n, defaults.HasWiki)
	defaults.HasProjects = majorityBool(counts[3], n, defaults.HasProjects)
	defaults.AllowSquashMerge = majorityBool(counts[4], n, defaults.AllowSquashMerge)
	defaults.AllowMergeCommit = majorityBool(counts[5], n, defaults.AllowMergeCommit)
	defaults.AllowRebaseMerge = majorityBool(counts[6], n, defaults.AllowRebaseMerge)
	defaults.DeleteBranchOnMerge = majorityBool(counts[7], n, defaults.DeleteBranchOnMerge)
	return defaults
}

func majorityBool(trueCount, total int, fallback bool) bool {
	falseCount := total - trueCount
	if trueCount > falseCount {
		return true
	}
	if falseCount > trueCount {
		return false
	}
	return fallback
}

type importRepoWithLabels struct {
	importRepoData
	specificLabels []importLabelDef
}

func extractImportLabels(repos []importRepoData, gen *generatedImport) ([]importLabelDef, []importRepoWithLabels) {
	counts := map[string]int{}
	defs := map[string]importLabelDef{}
	repoDefs := make([][]importLabelDef, len(repos))
	repoKeys := make([][]string, len(repos))

	for repoIndex, repo := range repos {
		seenLower := map[string]bool{}
		for _, label := range repo.Labels {
			name := strings.TrimSpace(label.Name)
			if name == "" {
				gen.Warnings = append(gen.Warnings, fmt.Sprintf("skipping unnamed label on repository %s", repo.Name))
				continue
			}
			color := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(label.Color), "#"))
			if !isImportHexColor(color) {
				gen.Warnings = append(gen.Warnings, fmt.Sprintf(
					"skipping label %q on repository %s: invalid color %q (expected 6 hex digits)",
					name, repo.Name, label.Color,
				))
				continue
			}
			lower := strings.ToLower(name)
			if seenLower[lower] {
				continue
			}
			seenLower[lower] = true
			def := importLabelDef{
				Name:        name,
				Color:       color,
				Description: strings.TrimSpace(label.Description),
			}
			key := importLabelIdentity(def)
			counts[key]++
			if _, ok := defs[key]; !ok {
				defs[key] = def
			}
			repoDefs[repoIndex] = append(repoDefs[repoIndex], def)
			repoKeys[repoIndex] = append(repoKeys[repoIndex], key)
		}
	}

	commonKeys := map[string]bool{}
	bestByLower := map[string]struct {
		key   string
		count int
	}{}
	n := len(repos)
	if n > 0 {
		for key, count := range counts {
			if count*2 < n {
				continue
			}
			lower := strings.ToLower(defs[key].Name)
			current, ok := bestByLower[lower]
			if !ok || count > current.count || (count == current.count && key < current.key) {
				bestByLower[lower] = struct {
					key   string
					count int
				}{key: key, count: count}
			}
		}
	}
	commonLabels := make([]importLabelDef, 0, len(bestByLower))
	for _, best := range bestByLower {
		commonKeys[best.key] = true
		commonLabels = append(commonLabels, defs[best.key])
	}
	sort.SliceStable(commonLabels, func(i, j int) bool {
		li := strings.ToLower(commonLabels[i].Name)
		lj := strings.ToLower(commonLabels[j].Name)
		if li != lj {
			return li < lj
		}
		return commonLabels[i].Name < commonLabels[j].Name
	})

	result := make([]importRepoWithLabels, 0, len(repos))
	for repoIndex, repo := range repos {
		specific := make([]importLabelDef, 0)
		seenLower := map[string]bool{}
		for i, def := range repoDefs[repoIndex] {
			if commonKeys[repoKeys[repoIndex][i]] {
				continue
			}
			lower := strings.ToLower(def.Name)
			if seenLower[lower] {
				continue
			}
			seenLower[lower] = true
			specific = append(specific, def)
		}
		sort.SliceStable(specific, func(i, j int) bool {
			li := strings.ToLower(specific[i].Name)
			lj := strings.ToLower(specific[j].Name)
			if li != lj {
				return li < lj
			}
			return specific[i].Name < specific[j].Name
		})
		result = append(result, importRepoWithLabels{
			importRepoData: repo,
			specificLabels: specific,
		})
	}
	return commonLabels, result
}

func attachTeamPermissions(repos []importRepoWithLabels, declaredTeamSlugs map[string]bool) []importRepoWithLabels {
	for i := range repos {
		repo := &repos[i]
		filtered := map[string]string{}
		for slug, permission := range repo.TeamPermissions {
			if !declaredTeamSlugs[slug] {
				continue
			}
			filtered[slug] = permission
		}
		repo.TeamPermissions = filtered
	}
	return repos
}

func importLabelIdentity(label importLabelDef) string {
	return strings.ToLower(label.Name) + "\x00" + label.Color + "\x00" + label.Description
}

func isImportHexColor(color string) bool {
	if len(color) != 6 {
		return false
	}
	for i := 0; i < len(color); i++ {
		c := color[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') {
			continue
		}
		return false
	}
	return true
}

func normalizeImportLogin(login string) string {
	return strings.ToLower(strings.TrimSpace(login))
}

func sanitizeImportKey(raw string) string {
	raw = strings.ToLower(strings.TrimSpace(raw))
	var b strings.Builder
	prevHyphen := false
	for _, r := range raw {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			prevHyphen = false
		default:
			if b.Len() > 0 && !prevHyphen {
				b.WriteByte('-')
				prevHyphen = true
			}
		}
	}
	return strings.Trim(b.String(), "-")
}

func renderImportOsdiYAML(org string, opts ImportOptions, meta github.ImportOrg, defaults osdiconfig.RepoSettings) string {
	displayName := strings.TrimSpace(meta.Name)
	if displayName == "" {
		displayName = org
	}
	website := strings.TrimSpace(meta.Blog)
	if website == "" {
		website = "https://github.com/" + org
	}
	endpoint := opts.Endpoint
	if endpoint == "" {
		endpoint = "https://" + org + ".osdi.cloud"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n", schemaDirective)
	fmt.Fprintf(&b, "# OSDI organization configuration for %s (generated by `osdi import`).\n\n", org)
	b.WriteString("organization:\n")
	fmt.Fprintf(&b, "  github_org: %s\n", importYAMLScalar(org))
	fmt.Fprintf(&b, "  display_name: %s\n", importYAMLScalar(displayName))
	fmt.Fprintf(&b, "  description: %s\n", importYAMLScalar(meta.Description))
	fmt.Fprintf(&b, "  website: %s\n", importYAMLScalar(website))
	fmt.Fprintf(&b, "  osdi_endpoint: %s\n", importYAMLScalar(endpoint))
	b.WriteString("  discussion_repo: .osdi\n\n")
	b.WriteString("  # Progressive adoption safety switches (conservative defaults).\n")
	b.WriteString("  manage_org_members: false\n")
	b.WriteString("  prune_unmanaged_labels: false\n\n")
	b.WriteString("  repo_defaults:\n")
	b.WriteString("    label_sets:\n")
	b.WriteString("      - standard\n")
	for _, setting := range importBoolSettings(defaults) {
		fmt.Fprintf(&b, "    %s: %t\n", setting.name, setting.value)
	}
	return b.String()
}

func renderImportMembersYAML(members []importMemberData) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n", schemaDirective)
	b.WriteString("# Organization members discovered from GitHub.\n\n")
	if len(members) == 0 {
		b.WriteString("members: {}\n")
		return b.String()
	}
	b.WriteString("members:\n")
	for _, member := range members {
		fmt.Fprintf(&b, "  %s:\n", importYAMLKey(member.Key))
		fmt.Fprintf(&b, "    name: %s\n", importYAMLScalar(member.Login))
		fmt.Fprintf(&b, "    github: %s\n", importYAMLScalar(member.Login))
		fmt.Fprintf(&b, "    org_role: %s\n", importYAMLScalar(member.Role))
	}
	return b.String()
}

func renderImportGroupsYAML(teams []importTeamData, teamKeyBySlug map[string]string, declaredTeamSlugs map[string]bool) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n", schemaDirective)
	b.WriteString("# Governance groups mapped from GitHub teams.\n\n")
	if len(teams) == 0 {
		b.WriteString("groups: {}\n")
		return b.String()
	}
	b.WriteString("groups:\n")
	for _, team := range teams {
		fmt.Fprintf(&b, "  %s:\n", importYAMLKey(team.Key))
		b.WriteString("    kind: team\n")
		if team.Description != "" {
			fmt.Fprintf(&b, "    description: %s\n", importYAMLScalar(team.Description))
		}
		writeImportStringList(&b, "    ", "leads", team.Leads)
		writeImportStringList(&b, "    ", "members", team.Members)
		b.WriteString("    github_team:\n")
		fmt.Fprintf(&b, "      slug: %s\n", importYAMLScalar(team.Slug))
		fmt.Fprintf(&b, "      privacy: %s\n", importYAMLScalar(team.Privacy))
		if team.ParentSlug != "" && declaredTeamSlugs[team.ParentSlug] {
			if parentKey, ok := teamKeyBySlug[team.ParentSlug]; ok && parentKey != team.Key {
				fmt.Fprintf(&b, "      parent_team: %s\n", importYAMLScalar(team.ParentSlug))
			}
		}
	}
	return b.String()
}

func renderImportLabelsYAML(commonLabels []importLabelDef) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n", schemaDirective)
	b.WriteString("# Common repository labels shared across the organization.\n\n")
	b.WriteString("label_sets:\n")
	if len(commonLabels) == 0 {
		b.WriteString("  standard: {}\n")
		return b.String()
	}
	b.WriteString("  standard:\n")
	for _, label := range commonLabels {
		fmt.Fprintf(&b, "    %s:\n", importYAMLKey(label.Name))
		fmt.Fprintf(&b, "      color: %q\n", label.Color)
		if label.Description != "" {
			fmt.Fprintf(&b, "      description: %s\n", importYAMLScalar(label.Description))
		}
	}
	return b.String()
}

func renderImportReposYAML(repos []importRepoWithLabels, defaults osdiconfig.RepoSettings) string {
	var b strings.Builder
	fmt.Fprintf(&b, "%s\n", schemaDirective)
	b.WriteString("# Repository declarations inherit organization.repo_defaults and declare only differences.\n\n")
	if len(repos) == 0 {
		b.WriteString("repos: {}\n")
		return b.String()
	}
	defaultSettings := importBoolSettings(defaults)
	b.WriteString("repos:\n")
	for _, repo := range repos {
		var lines []string
		if repo.Description != "" {
			lines = append(lines, fmt.Sprintf("    description: %s", importYAMLScalar(repo.Description)))
		}
		if repo.Homepage != "" {
			lines = append(lines, fmt.Sprintf("    homepage: %s", importYAMLScalar(repo.Homepage)))
		}
		if len(repo.Topics) > 0 {
			lines = append(lines, "    topics:")
			for _, topic := range repo.Topics {
				lines = append(lines, fmt.Sprintf("      - %s", importYAMLScalar(topic)))
			}
		}
		if repo.Archived {
			lines = append(lines, "    archived: true")
		}
		if len(repo.specificLabels) > 0 {
			lines = append(lines, "    labels:")
			for _, label := range repo.specificLabels {
				lines = append(lines, fmt.Sprintf("      %s:", importYAMLKey(label.Name)))
				lines = append(lines, fmt.Sprintf("        color: %q", label.Color))
				if label.Description != "" {
					lines = append(lines, fmt.Sprintf("        description: %s", importYAMLScalar(label.Description)))
				}
			}
		}
		if len(repo.TeamPermissions) > 0 {
			slugs := make([]string, 0, len(repo.TeamPermissions))
			for slug := range repo.TeamPermissions {
				slugs = append(slugs, slug)
			}
			sort.Strings(slugs)
			lines = append(lines, "    team_permissions:")
			for _, slug := range slugs {
				lines = append(lines, fmt.Sprintf("      %s: %s", importYAMLKey(slug), importYAMLScalar(repo.TeamPermissions[slug])))
			}
		}
		for i, setting := range importBoolSettings(repo.Settings) {
			if setting.value != defaultSettings[i].value {
				lines = append(lines, fmt.Sprintf("    %s: %t", setting.name, setting.value))
			}
		}

		fmt.Fprintf(&b, "  %s:", importYAMLKey(repo.Name))
		if len(lines) == 0 {
			b.WriteString(" {}\n")
			continue
		}
		b.WriteByte('\n')
		for _, line := range lines {
			b.WriteString(line)
			b.WriteByte('\n')
		}
	}
	return b.String()
}

type importBoolSetting struct {
	name  string
	value bool
}

func importBoolSettings(settings osdiconfig.RepoSettings) []importBoolSetting {
	return []importBoolSetting{
		{name: "has_issues", value: settings.HasIssues},
		{name: "has_discussions", value: settings.HasDiscussions},
		{name: "has_wiki", value: settings.HasWiki},
		{name: "has_projects", value: settings.HasProjects},
		{name: "allow_squash_merge", value: settings.AllowSquashMerge},
		{name: "allow_merge_commit", value: settings.AllowMergeCommit},
		{name: "allow_rebase_merge", value: settings.AllowRebaseMerge},
		{name: "delete_branch_on_merge", value: settings.DeleteBranchOnMerge},
	}
}

func writeImportStringList(b *strings.Builder, indent, name string, values []string) {
	if len(values) == 0 {
		fmt.Fprintf(b, "%s%s: []\n", indent, name)
		return
	}
	fmt.Fprintf(b, "%s%s:\n", indent, name)
	for _, value := range values {
		fmt.Fprintf(b, "%s  - %s\n", indent, importYAMLScalar(value))
	}
}

var importYAMLKeyPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]*$`)

var importYAMLReservedScalars = map[string]bool{
	"true": true, "false": true, "yes": true, "no": true, "on": true, "off": true,
	"null": true, "~": true, ".inf": true, "-.inf": true, "+.inf": true, ".nan": true,
}

func importYAMLKey(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return `""`
	}
	if importYAMLKeyPattern.MatchString(trimmed) &&
		!importYAMLReservedScalars[strings.ToLower(trimmed)] &&
		!importLooksNumeric(trimmed) {
		return trimmed
	}
	return strconv.Quote(trimmed)
}

func importYAMLScalar(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return `""`
	}
	if importNeedsYAMLQuote(trimmed) {
		return strconv.Quote(trimmed)
	}
	return trimmed
}

func importNeedsYAMLQuote(s string) bool {
	if importYAMLReservedScalars[strings.ToLower(s)] || importLooksNumeric(s) {
		return true
	}
	if strings.ContainsAny(s, "\n\r\t\"'#[]{},&*!|>%@`") {
		return true
	}
	if strings.Contains(s, ": ") || strings.HasSuffix(s, ":") {
		return true
	}
	first := s[0]
	switch first {
	case '-', '?', ':', '&', '*', '!', '|', '>', '\'', '"', '%', '@', '`':
		return true
	}
	return false
}

func importLooksNumeric(s string) bool {
	if s == "" {
		return false
	}
	_, err := strconv.ParseFloat(s, 64)
	return err == nil
}
