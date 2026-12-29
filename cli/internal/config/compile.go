package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

// CompileOptions controls metadata on the compiled IR.
type CompileOptions struct {
	// CommitSHA overrides automatic git HEAD detection when non-empty.
	CommitSHA string
	// CompiledAt sets compiled_at; defaults to time.Now().
	CompiledAt time.Time
}

// Diagnostic is a single compiler diagnostic with source location.
type Diagnostic struct {
	File    string
	Line    int
	Column  int
	Summary string
	Detail  string
}

// Error wraps YAML/config diagnostics with deterministic file:line:column
// formatting.
type Error struct {
	Diags []Diagnostic
}

func (e *Error) Error() string {
	var b strings.Builder
	for _, d := range e.Diags {
		if d.File != "" {
			line := d.Line
			if line <= 0 {
				line = 1
			}
			col := d.Column
			if col <= 0 {
				col = 1
			}
			fmt.Fprintf(&b, "%s:%d:%d: %s", d.File, line, col, d.Summary)
			if d.Detail != "" {
				fmt.Fprintf(&b, ": %s", d.Detail)
			}
			b.WriteByte('\n')
			continue
		}
		fmt.Fprintf(&b, "%s: %s\n", d.Summary, d.Detail)
	}
	return strings.TrimRight(b.String(), "\n")
}

// ---- Raw YAML document shapes (strictly decoded with KnownFields). ----

type rawFile struct {
	Organization *rawOrganization               `yaml:"organization"`
	Sources      []rawSource                    `yaml:"sources"`
	Members      map[string]rawMember           `yaml:"members"`
	Groups       map[string]rawGroup            `yaml:"groups"`
	LabelSets    map[string]map[string]rawLabel `yaml:"label_sets"`
	Repos        map[string]rawRepo             `yaml:"repos"`
}

type rawOrganization struct {
	GitHubOrg            string           `yaml:"github_org"`
	DisplayName          string           `yaml:"display_name"`
	Description          string           `yaml:"description"`
	Website              string           `yaml:"website"`
	OsdiEndpoint         string           `yaml:"osdi_endpoint"`
	DiscussionRepo       string           `yaml:"discussion_repo"`
	ManageOrgMembers     bool             `yaml:"manage_org_members"`
	PruneUnmanagedLabels bool             `yaml:"prune_unmanaged_labels"`
	RepoDefaults         *rawRepoDefaults `yaml:"repo_defaults"`
}

type rawRepoDefaults struct {
	LabelSets           []string                  `yaml:"label_sets"`
	HasIssues           *bool                     `yaml:"has_issues"`
	HasDiscussions      *bool                     `yaml:"has_discussions"`
	HasWiki             *bool                     `yaml:"has_wiki"`
	HasProjects         *bool                     `yaml:"has_projects"`
	AllowSquashMerge    *bool                     `yaml:"allow_squash_merge"`
	AllowMergeCommit    *bool                     `yaml:"allow_merge_commit"`
	AllowRebaseMerge    *bool                     `yaml:"allow_rebase_merge"`
	DeleteBranchOnMerge *bool                     `yaml:"delete_branch_on_merge"`
	Rulesets            map[string]rawRepoRuleset `yaml:"rulesets"`
}

type rawRepoRuleset struct {
	Target       *string          `yaml:"target"`
	Enforcement  *string          `yaml:"enforcement"`
	Include      *[]string        `yaml:"include"`
	Exclude      []string         `yaml:"exclude"`
	BypassActors []rawBypassActor `yaml:"bypass_actors"`
	Rules        rawRulesetRules  `yaml:"rules"`
}

type rawBypassActor struct {
	ActorType  string  `yaml:"actor_type"`
	ActorID    *int    `yaml:"actor_id"`
	BypassMode *string `yaml:"bypass_mode"`
}

type rawRulesetRules struct {
	Deletion              bool                     `yaml:"deletion"`
	NonFastForward        bool                     `yaml:"non_fast_forward"`
	RequiredLinearHistory bool                     `yaml:"required_linear_history"`
	RequiredSignatures    bool                     `yaml:"required_signatures"`
	PullRequest           *rawPullRequest          `yaml:"pull_request"`
	RequiredStatusChecks  *rawRequiredStatusChecks `yaml:"required_status_checks"`
}

type rawPullRequest struct {
	RequiredApprovingReviewCount   *int `yaml:"required_approving_review_count"`
	DismissStaleReviewsOnPush      bool `yaml:"dismiss_stale_reviews_on_push"`
	RequireCodeOwnerReview         bool `yaml:"require_code_owner_review"`
	RequireLastPushApproval        bool `yaml:"require_last_push_approval"`
	RequiredReviewThreadResolution bool `yaml:"required_review_thread_resolution"`
}

type rawRequiredStatusChecks struct {
	StrictRequiredStatusChecksPolicy bool     `yaml:"strict_required_status_checks_policy"`
	Checks                           []string `yaml:"checks"`
}

type rawSource struct {
	Provider  string `yaml:"provider"`
	Name      string `yaml:"name"`
	SpaceID   string `yaml:"space_id"`
	ChannelID string `yaml:"channel_id"`
	Kind      string `yaml:"kind"`
	Group     string `yaml:"group"`
}

type rawMember struct {
	Name       string            `yaml:"name"`
	GitHub     string            `yaml:"github"`
	OrgRole    *string           `yaml:"org_role"`
	Bio        string            `yaml:"bio"`
	Identities map[string]string `yaml:"identities"`
}

type rawGroup struct {
	Kind        *string        `yaml:"kind"`
	Description string         `yaml:"description"`
	Leads       []string       `yaml:"leads"`
	Members     []string       `yaml:"members"`
	GitHubTeam  *rawGitHubTeam `yaml:"github_team"`
}

type rawGitHubTeam struct {
	Slug       string  `yaml:"slug"`
	Privacy    *string `yaml:"privacy"`
	ParentTeam string  `yaml:"parent_team"`
}

type rawLabel struct {
	Color       string `yaml:"color"`
	Description string `yaml:"description"`
}

type rawRepo struct {
	Description         string                    `yaml:"description"`
	Homepage            string                    `yaml:"homepage"`
	Topics              []string                  `yaml:"topics"`
	Archived            bool                      `yaml:"archived"`
	Owners              []string                  `yaml:"owners"`
	LabelSets           *[]string                 `yaml:"label_sets"`
	Labels              map[string]rawLabel       `yaml:"labels"`
	TeamPermissions     map[string]string         `yaml:"team_permissions"`
	HasIssues           *bool                     `yaml:"has_issues"`
	HasDiscussions      *bool                     `yaml:"has_discussions"`
	HasWiki             *bool                     `yaml:"has_wiki"`
	HasProjects         *bool                     `yaml:"has_projects"`
	AllowSquashMerge    *bool                     `yaml:"allow_squash_merge"`
	AllowMergeCommit    *bool                     `yaml:"allow_merge_commit"`
	AllowRebaseMerge    *bool                     `yaml:"allow_rebase_merge"`
	DeleteBranchOnMerge *bool                     `yaml:"delete_branch_on_merge"`
	Rulesets            map[string]rawRepoRuleset `yaml:"rulesets"`
}

// ---- Parsed entities with source locations. ----

type position struct {
	file string
	line int
	col  int
}

type parsedFile struct {
	path string
	root *yaml.Node
	raw  rawFile
}

type orgEntity struct {
	raw  rawOrganization
	file string
	node *yaml.Node
}

type sourceEntity struct {
	raw  rawSource
	file string
	node *yaml.Node
}

type memberEntity struct {
	key     string
	raw     rawMember
	file    string
	node    *yaml.Node
	keyNode *yaml.Node
}

type groupEntity struct {
	key     string
	raw     rawGroup
	file    string
	node    *yaml.Node
	keyNode *yaml.Node
}

type labelEntity struct {
	name    string
	raw     rawLabel
	file    string
	node    *yaml.Node // mapping with color/description
	rawName string
	keyNode *yaml.Node
}

type labelSetEntity struct {
	name    string
	file    string
	node    *yaml.Node // mapping of label name -> label spec
	keyNode *yaml.Node
	labels  []labelEntity
}

type repoEntity struct {
	name    string
	raw     rawRepo
	file    string
	node    *yaml.Node
	keyNode *yaml.Node
}

type repoDefaultsData struct {
	labelSets []string
	settings  RepoSettings
	rulesets  map[string]RepoRuleset
}

type compiler struct {
	dir string

	diags []Diagnostic

	org       *orgEntity
	sources   []sourceEntity
	members   []memberEntity
	groups    []groupEntity
	labelSets []labelSetEntity
	repos     []repoEntity
}

func (c *compiler) add(pos position, summary, detail string) {
	line := pos.line
	if line <= 0 {
		line = 1
	}
	col := pos.col
	if col <= 0 {
		col = 1
	}
	c.diags = append(c.diags, Diagnostic{
		File:    pos.file,
		Line:    line,
		Column:  col,
		Summary: summary,
		Detail:  detail,
	})
}

func (c *compiler) addFileLine(file string, summary, detail string) {
	c.add(position{file: file, line: 1, col: 1}, summary, detail)
}

// Compile compiles an OSDI YAML configuration directory into canonical IR.
// The optional CompileOptions argument overrides commit metadata.
func Compile(dir string, opts ...CompileOptions) (*IR, error) {
	var opt CompileOptions
	if len(opts) > 0 {
		opt = opts[0]
	}
	return compile(dir, opt)
}

// CompileDir is kept as an explicit-options alias for Compile.
func CompileDir(dir string, opts CompileOptions) (*IR, error) {
	return compile(dir, opts)
}

func compile(dir string, opts CompileOptions) (*IR, error) {
	files, err := findYAMLFiles(dir)
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, &Error{Diags: []Diagnostic{{
			File:    dir,
			Line:    1,
			Column:  1,
			Summary: "No YAML files found",
			Detail:  fmt.Sprintf("directory %q does not contain any *.yaml or *.yml files", dir),
		}}}
	}

	// Phase 1: parse every file strictly (KnownFields) and parse the YAML node
	// tree for precise source positions.
	parsed := make([]parsedFile, 0, len(files))
	var parseDiags []Diagnostic
	for _, f := range files {
		content, readErr := os.ReadFile(f)
		if readErr != nil {
			parseDiags = append(parseDiags, Diagnostic{
				File:    f,
				Line:    1,
				Column:  1,
				Summary: "Failed to read YAML file",
				Detail:  readErr.Error(),
			})
			continue
		}

		var doc yaml.Node
		nodeDec := yaml.NewDecoder(bytes.NewReader(content))
		if err := nodeDec.Decode(&doc); err != nil && !errors.Is(err, io.EOF) {
			parseDiags = append(parseDiags, yamlErrorDiags(f, err)...)
			continue
		}

		dec := yaml.NewDecoder(bytes.NewReader(content))
		dec.KnownFields(true)
		var rf rawFile
		if err := dec.Decode(&rf); err != nil && !errors.Is(err, io.EOF) {
			parseDiags = append(parseDiags, yamlErrorDiags(f, err)...)
			continue
		}

		parsed = append(parsed, parsedFile{
			path: f,
			root: documentMapping(&doc),
			raw:  rf,
		})
	}
	if len(parseDiags) > 0 {
		return nil, errorFromDiags(parseDiags)
	}

	c := &compiler{dir: dir}
	c.buildEntities(parsed)
	ir, ok := c.compileSemantics(opts)
	if len(c.diags) > 0 || !ok {
		if len(c.diags) == 0 {
			c.addFileLine(dir, "Invalid configuration", "configuration compilation failed")
		}
		return nil, errorFromDiags(c.diags)
	}
	return ir, nil
}

func (c *compiler) buildEntities(files []parsedFile) {
	memberKeys := map[string]bool{}
	groupKeys := map[string]bool{}
	labelSetNames := map[string]bool{}
	repoNames := map[string]string{} // lower name -> first declared name

	for _, pf := range files {
		root := pf.root

		// organization
		if pf.raw.Organization != nil {
			_, orgNode := mappingValue(root, "organization")
			if c.org != nil {
				c.add(nodePos(pf.path, orgNode), "Duplicate organization",
					"only one organization declaration is allowed per .osdi directory")
			} else {
				c.org = &orgEntity{raw: *pf.raw.Organization, file: pf.path, node: orgNode}
			}
		}

		// sources
		if len(pf.raw.Sources) > 0 {
			sourcesNode, _ := mappingValue(root, "sources")
			for i, s := range pf.raw.Sources {
				var itemNode *yaml.Node
				if sourcesNode != nil && sourcesNode.Kind == yaml.SequenceNode && i < len(sourcesNode.Content) {
					itemNode = sourcesNode.Content[i]
				} else {
					itemNode = sourcesNode
				}
				c.sources = append(c.sources, sourceEntity{raw: s, file: pf.path, node: itemNode})
			}
		}

		// members
		for _, rawKey := range sortedKeys(pf.raw.Members) {
			key := strings.TrimSpace(rawKey)
			keyNode, valNode := nestedMapValue(root, "members", rawKey)
			if key == "" {
				c.add(nodePos(pf.path, keyNode), "Invalid member key", "member key must not be empty")
				continue
			}
			if memberKeys[key] {
				c.add(nodePos(pf.path, keyNode), "Duplicate member", fmt.Sprintf("member %q is already declared", key))
				continue
			}
			memberKeys[key] = true
			c.members = append(c.members, memberEntity{
				key:     key,
				raw:     pf.raw.Members[rawKey],
				file:    pf.path,
				node:    valNode,
				keyNode: keyNode,
			})
		}

		// groups
		for _, rawKey := range sortedKeys(pf.raw.Groups) {
			key := strings.TrimSpace(rawKey)
			keyNode, valNode := nestedMapValue(root, "groups", rawKey)
			if key == "" {
				c.add(nodePos(pf.path, keyNode), "Invalid group key", "group key must not be empty")
				continue
			}
			if groupKeys[key] {
				c.add(nodePos(pf.path, keyNode), "Duplicate group", fmt.Sprintf("group %q is already declared", key))
				continue
			}
			groupKeys[key] = true
			c.groups = append(c.groups, groupEntity{
				key:     key,
				raw:     pf.raw.Groups[rawKey],
				file:    pf.path,
				node:    valNode,
				keyNode: keyNode,
			})
		}

		// label_sets
		for _, rawSetName := range sortedKeys(pf.raw.LabelSets) {
			setName := strings.TrimSpace(rawSetName)
			setKeyNode, setNode := nestedMapValue(root, "label_sets", rawSetName)
			if setName == "" {
				c.add(nodePos(pf.path, setKeyNode), "Invalid label_set key", "label_set name must not be empty")
				continue
			}
			if labelSetNames[setName] {
				c.add(nodePos(pf.path, setKeyNode), "Duplicate label_set", fmt.Sprintf("label_set %q is already declared", setName))
				continue
			}
			labelSetNames[setName] = true
			ls := labelSetEntity{
				name:    setName,
				file:    pf.path,
				node:    setNode,
				keyNode: setKeyNode,
			}
			rawLabels := pf.raw.LabelSets[rawSetName]
			for _, rawLabelName := range sortedKeys(rawLabels) {
				labelKeyNode, labelNode := mappingValue(setNode, rawLabelName)
				ls.labels = append(ls.labels, labelEntity{
					name:    strings.TrimSpace(rawLabelName),
					raw:     rawLabels[rawLabelName],
					file:    pf.path,
					node:    labelNode,
					rawName: rawLabelName,
					keyNode: labelKeyNode,
				})
			}
			c.labelSets = append(c.labelSets, ls)
		}

		// repos
		for _, rawName := range sortedKeys(pf.raw.Repos) {
			name := strings.TrimSpace(rawName)
			keyNode, valNode := nestedMapValue(root, "repos", rawName)
			if name == "" {
				c.add(nodePos(pf.path, keyNode), "Invalid repo name", "repo name must not be empty")
				continue
			}
			if strings.Contains(name, "/") {
				c.add(nodePos(pf.path, keyNode), "Invalid repo name", fmt.Sprintf("repo name %q must not contain '/'", name))
				continue
			}
			lname := strings.ToLower(name)
			if prev, exists := repoNames[lname]; exists {
				c.add(nodePos(pf.path, keyNode), "Duplicate repo", fmt.Sprintf("repo %q is already declared (first as %q)", name, prev))
				continue
			}
			repoNames[lname] = name
			c.repos = append(c.repos, repoEntity{
				name:    name,
				raw:     pf.raw.Repos[rawName],
				file:    pf.path,
				node:    valNode,
				keyNode: keyNode,
			})
		}
	}
}

func (c *compiler) compileSemantics(opts CompileOptions) (*IR, bool) {
	// ---- Label sets ----
	labelSetLabels := map[string][]Label{}
	labelSetDeclared := map[string]bool{}
	for _, ls := range c.labelSets {
		labelSetDeclared[ls.name] = true
		labelSetLabels[ls.name] = c.decodeLabelEntities(ls.file, ls.node, ls.labels, fmt.Sprintf("label_set %q", ls.name))
	}

	// ---- Organization ----
	var orgName string
	org := Organization{}
	defaults := repoDefaultsData{settings: DefaultRepoSettings(), rulesets: map[string]RepoRuleset{}}
	if c.org == nil {
		c.addFileLine(c.dir, "Missing organization", "exactly one organization mapping with github_org is required in the .osdi directory")
	} else {
		rawOrg := c.org.raw
		orgName = strings.ToLower(strings.TrimSpace(rawOrg.GitHubOrg))
		if orgName == "" {
			c.add(nodeFieldPos(c.org.file, c.org.node, "github_org"), "Missing github_org",
				"organization must declare a non-empty github_org")
		} else if !isValidGitHubLogin(orgName) {
			c.add(nodeFieldPos(c.org.file, c.org.node, "github_org"), "Invalid github_org",
				fmt.Sprintf("github_org %q is not a valid GitHub organization login", orgName))
		}
		org.DisplayName = orgName
		if rawOrg.DisplayName != "" {
			org.DisplayName = rawOrg.DisplayName
		}
		org.Description = rawOrg.Description
		org.Website = rawOrg.Website
		org.OsdiEndpoint = strings.TrimSpace(rawOrg.OsdiEndpoint)
		org.DiscussionRepo = orgName + "/.osdi"
		if rawOrg.DiscussionRepo != "" {
			v := strings.TrimSpace(rawOrg.DiscussionRepo)
			if v == "" {
				v = ".osdi"
			}
			if strings.Contains(v, "/") {
				org.DiscussionRepo = strings.ToLower(strings.Trim(v, "/"))
			} else {
				org.DiscussionRepo = orgName + "/" + strings.ToLower(strings.Trim(v, "/"))
			}
		}
		org.ManageOrgMembers = rawOrg.ManageOrgMembers
		org.PruneUnmanagedLabels = rawOrg.PruneUnmanagedLabels

		if rawOrg.RepoDefaults != nil {
			rd := rawOrg.RepoDefaults
			rdNode := fieldNode(c.org.node, "repo_defaults")
			labelSetsNode := fieldNode(rdNode, "label_sets")
			for i, ref := range rd.LabelSets {
				refName := strings.TrimSpace(ref)
				itemNode := sequenceItemNode(labelSetsNode, i)
				pos := nodePos(c.org.file, itemNode)
				if itemNode == nil {
					pos = nodeFieldPos(c.org.file, rdNode, "label_sets")
				}
				if refName == "" {
					c.add(pos, "Invalid label_set reference", "label_sets entries must be non-empty label set names")
					continue
				}
				if !labelSetDeclared[refName] {
					c.add(pos, "Unknown label_set reference", fmt.Sprintf("label_set %q is not declared", refName))
					continue
				}
				defaults.labelSets = append(defaults.labelSets, refName)
			}
			defaults.settings = applyRawSettings(defaults.settings, settingPtrs{
				hasIssues:           rd.HasIssues,
				hasDiscussions:      rd.HasDiscussions,
				hasWiki:             rd.HasWiki,
				hasProjects:         rd.HasProjects,
				allowSquashMerge:    rd.AllowSquashMerge,
				allowMergeCommit:    rd.AllowMergeCommit,
				allowRebaseMerge:    rd.AllowRebaseMerge,
				deleteBranchOnMerge: rd.DeleteBranchOnMerge,
			})
			defaults.rulesets = c.decodeRulesets(c.org.file, fieldNode(rdNode, "rulesets"), rd.Rulesets, "organization.repo_defaults.rulesets")
		}
	}

	// ---- Members ----
	membersByKey := map[string]Member{}
	memberLoginByKey := map[string]string{}
	loginToMemberKey := map[string]string{}
	for _, me := range c.members {
		m := Member{
			Key:        me.key,
			Name:       me.raw.Name,
			Identities: map[string]string{},
			OrgRole:    "member",
		}
		login := strings.ToLower(strings.TrimSpace(me.raw.GitHub))
		if login == "" {
			c.add(nodeFieldPos(me.file, me.node, "github"), "Missing github handle",
				fmt.Sprintf("member %q must declare a non-empty github field", me.key))
		} else if !isValidGitHubLogin(login) {
			c.add(nodeFieldPos(me.file, me.node, "github"), "Invalid github login",
				fmt.Sprintf("member %q github %q is not a valid GitHub login", me.key, login))
		}
		m.GitHubLogin = login
		if me.raw.OrgRole != nil {
			role := strings.ToLower(strings.TrimSpace(*me.raw.OrgRole))
			if role != "owner" && role != "member" && role != "emeritus" {
				c.add(nodeFieldPos(me.file, me.node, "org_role"), "Invalid org_role",
					fmt.Sprintf("member %q org_role %q must be one of owner, member, emeritus", me.key, role))
			} else {
				m.OrgRole = role
			}
		}
		m.Bio = me.raw.Bio
		for k, v := range me.raw.Identities {
			m.Identities[k] = v
		}
		if login != "" {
			if existing, dup := loginToMemberKey[login]; dup && existing != me.key {
				c.add(nodeFieldPos(me.file, me.node, "github"), "Duplicate github login",
					fmt.Sprintf("members %q and %q both map to github login %q", existing, me.key, login))
			} else {
				loginToMemberKey[login] = me.key
			}
		}
		membersByKey[me.key] = m
		memberLoginByKey[me.key] = login
	}

	// ---- Groups & GitHub teams ----
	groupKeys := map[string]bool{}
	for _, ge := range c.groups {
		groupKeys[ge.key] = true
	}
	compiledGroups := map[string]Group{}
	teamSlugOwners := map[string]string{}
	type teamInfo struct {
		slug   string
		parent string
		group  string
		file   string
		node   *yaml.Node
	}
	var teams []teamInfo
	for _, ge := range c.groups {
		g := Group{
			Key:         ge.key,
			Kind:        "team",
			Description: ge.raw.Description,
			Leads:       []string{},
			Members:     []string{},
		}
		if ge.raw.Kind != nil {
			kind := strings.ToLower(strings.TrimSpace(*ge.raw.Kind))
			if kind != "committee" && kind != "sig" && kind != "wg" && kind != "team" {
				c.add(nodeFieldPos(ge.file, ge.node, "kind"), "Invalid group kind",
					fmt.Sprintf("group %q kind %q must be one of committee, sig, wg, team", ge.key, kind))
			} else {
				g.Kind = kind
			}
		}
		if ge.raw.GitHubTeam != nil {
			rt := ge.raw.GitHubTeam
			teamNode := fieldNode(ge.node, "github_team")
			slug := strings.ToLower(strings.TrimSpace(rt.Slug))
			if slug == "" {
				slug = strings.ToLower(ge.key)
			}
			privacy := "closed"
			if rt.Privacy != nil {
				privacy = strings.ToLower(strings.TrimSpace(*rt.Privacy))
				if privacy != "closed" && privacy != "secret" {
					c.add(nodeFieldPos(ge.file, teamNode, "privacy"), "Invalid team privacy",
						fmt.Sprintf("group %q github_team privacy %q must be closed or secret", ge.key, privacy))
				}
			}
			parent := strings.ToLower(strings.TrimSpace(rt.ParentTeam))
			if prev, exists := teamSlugOwners[slug]; exists && prev != ge.key {
				c.add(nodeFieldPos(ge.file, teamNode, "slug"), "Duplicate github_team slug",
					fmt.Sprintf("groups %q and %q both map to github_team slug %q", prev, ge.key, slug))
			} else {
				teamSlugOwners[slug] = ge.key
			}
			g.GitHubTeam = &GitHubTeam{Slug: slug, Privacy: privacy, ParentTeam: parent}
			teams = append(teams, teamInfo{slug: slug, parent: parent, group: ge.key, file: ge.file, node: teamNode})
		}

		resolveRefs := func(field string, refs []string) []string {
			out := make([]string, 0, len(refs))
			seen := map[string]bool{}
			listNode := fieldNode(ge.node, field)
			for i, ref := range refs {
				key := strings.TrimSpace(ref)
				itemNode := sequenceItemNode(listNode, i)
				pos := nodePos(ge.file, itemNode)
				if itemNode == nil {
					pos = nodeFieldPos(ge.file, ge.node, field)
				}
				if key == "" {
					c.add(pos, "Invalid member reference", fmt.Sprintf("%s contains an empty member key", field))
					continue
				}
				if _, ok := membersByKey[key]; !ok {
					c.add(pos, "Unknown member reference",
						fmt.Sprintf("%s references member %q which is not declared", field, key))
					continue
				}
				login := memberLoginByKey[key]
				if login == "" {
					continue
				}
				if seen[login] {
					continue
				}
				seen[login] = true
				out = append(out, login)
			}
			sort.Strings(out)
			return out
		}
		g.Leads = resolveRefs("leads", ge.raw.Leads)
		g.Members = resolveRefs("members", ge.raw.Members)
		compiledGroups[ge.key] = g
	}

	// Validate parent_team references and detect cycles.
	parentBySlug := map[string]string{}
	for _, t := range teams {
		parentBySlug[t.slug] = t.parent
	}
	// deterministic parent existence checks
	sortedTeams := append([]teamInfo(nil), teams...)
	sort.SliceStable(sortedTeams, func(i, j int) bool {
		if sortedTeams[i].slug != sortedTeams[j].slug {
			return sortedTeams[i].slug < sortedTeams[j].slug
		}
		return sortedTeams[i].group < sortedTeams[j].group
	})
	for _, t := range sortedTeams {
		if t.parent == "" {
			continue
		}
		// Ensure parent_team references an existing declared github_team slug.
		if _, exists := teamSlugOwners[t.parent]; !exists {
			c.add(nodeFieldPos(t.file, t.node, "parent_team"), "Unknown parent_team",
				fmt.Sprintf("github_team %q parent_team %q is not a declared github_team slug", t.slug, t.parent))
		}
	}
	for _, t := range sortedTeams {
		parent := t.parent
		if parent == "" {
			continue
		}
		if parent == t.slug {
			c.add(nodeFieldPos(t.file, t.node, "parent_team"), "Invalid parent_team",
				fmt.Sprintf("github_team %q cannot be its own parent", t.slug))
			continue
		}
		visited := map[string]bool{t.slug: true}
		cur := parent
		for cur != "" {
			if visited[cur] {
				c.add(nodeFieldPos(t.file, t.node, "parent_team"), "Team parent cycle",
					fmt.Sprintf("github_team %q parent_team chain forms a cycle", t.slug))
				break
			}
			visited[cur] = true
			next, exists := parentBySlug[cur]
			if !exists {
				break
			}
			cur = next
		}
	}

	// ---- Sources ----
	decodedSources := make([]Source, 0, len(c.sources))
	sourceKeys := map[string]bool{}
	sourceTriples := map[string]string{}
	for _, se := range c.sources {
		raw := se.raw
		provider := strings.ToLower(strings.TrimSpace(raw.Provider))
		name := strings.TrimSpace(raw.Name)
		if provider == "" {
			c.add(nodeFieldPos(se.file, se.node, "provider"), "Missing source provider",
				"source must declare a non-empty provider")
		} else if strings.ContainsAny(provider, " \t\r\n") {
			c.add(nodeFieldPos(se.file, se.node, "provider"), "Invalid source provider",
				fmt.Sprintf("source provider %q must be a lowercase identifier", raw.Provider))
		}
		if name == "" {
			c.add(nodeFieldPos(se.file, se.node, "name"), "Missing source name",
				"source must declare a non-empty name")
		}
		s := Source{Provider: provider, Name: name}

		dupKey := provider + "/" + name
		if sourceKeys[dupKey] {
			c.add(nodePos(se.file, se.node), "Duplicate source",
				fmt.Sprintf("source %s %q is already declared", provider, name))
		}
		sourceKeys[dupKey] = true

		if strings.TrimSpace(raw.SpaceID) == "" {
			c.add(nodeFieldPos(se.file, se.node, "space_id"), "Missing source space_id",
				fmt.Sprintf("source %s %q must declare a non-empty space_id", provider, name))
		}
		if strings.TrimSpace(raw.ChannelID) == "" {
			c.add(nodeFieldPos(se.file, se.node, "channel_id"), "Missing source channel_id",
				fmt.Sprintf("source %s %q must declare a non-empty channel_id", provider, name))
		}
		s.SpaceID = strings.TrimSpace(raw.SpaceID)
		s.ChannelID = strings.TrimSpace(raw.ChannelID)

		kind := strings.ToLower(strings.TrimSpace(raw.Kind))
		if kind == "" {
			c.add(nodeFieldPos(se.file, se.node, "kind"), "Missing source kind",
				fmt.Sprintf("source %s %q must declare kind (forum|channel)", provider, name))
		} else if kind != "forum" && kind != "channel" {
			c.add(nodeFieldPos(se.file, se.node, "kind"), "Invalid source kind",
				fmt.Sprintf("source %s %q kind %q must be forum or channel", provider, name, kind))
		}
		s.Kind = kind

		if groupVal := strings.TrimSpace(raw.Group); groupVal != "" {
			if !groupKeys[groupVal] {
				c.add(nodeFieldPos(se.file, se.node, "group"), "Unknown group reference",
					fmt.Sprintf("source %s %q group %q is not declared", provider, name, groupVal))
			} else {
				s.GroupKey = groupVal
			}
		} else if hasField(se.node, "group") {
			c.add(nodeFieldPos(se.file, se.node, "group"), "Invalid group reference",
				"source group must reference a declared group key")
		}

		triple := s.Provider + "\x00" + s.SpaceID + "\x00" + s.ChannelID
		if prev, exists := sourceTriples[triple]; exists && prev != name {
			c.add(nodePos(se.file, se.node), "Duplicate source channel",
				fmt.Sprintf("sources %q and %q both target provider=%s space_id=%s channel_id=%s",
					prev, name, s.Provider, s.SpaceID, s.ChannelID))
		} else {
			sourceTriples[triple] = name
		}
		decodedSources = append(decodedSources, s)
	}

	// ---- Repos ----
	teamSlugsDeclared := map[string]bool{}
	for slug := range teamSlugOwners {
		teamSlugsDeclared[slug] = true
	}
	validPermissions := map[string]bool{
		"pull": true, "triage": true, "push": true, "maintain": true, "admin": true,
	}
	decodedRepos := make([]Repo, 0, len(c.repos))
	for _, re := range c.repos {
		raw := re.raw
		r := Repo{
			Name:        re.name,
			FullName:    strings.ToLower(orgName + "/" + re.name),
			Description: raw.Description,
			Homepage:    raw.Homepage,
			Topics:      []string{},
			Archived:    raw.Archived,
			OwnerGroups: []string{},
			Settings: applyRawSettings(defaults.settings, settingPtrs{
				hasIssues:           raw.HasIssues,
				hasDiscussions:      raw.HasDiscussions,
				hasWiki:             raw.HasWiki,
				hasProjects:         raw.HasProjects,
				allowSquashMerge:    raw.AllowSquashMerge,
				allowMergeCommit:    raw.AllowMergeCommit,
				allowRebaseMerge:    raw.AllowRebaseMerge,
				deleteBranchOnMerge: raw.DeleteBranchOnMerge,
			}),
			Labels:          []Label{},
			TeamPermissions: map[string]string{},
		}

		if len(raw.Topics) > 0 {
			r.Topics = append(r.Topics, raw.Topics...)
		}
		sort.Strings(r.Topics)

		// Owners
		ownersNode := fieldNode(re.node, "owners")
		seenOwners := map[string]bool{}
		for i, ref := range raw.Owners {
			key := strings.TrimSpace(ref)
			itemNode := sequenceItemNode(ownersNode, i)
			pos := nodePos(re.file, itemNode)
			if itemNode == nil {
				pos = nodeFieldPos(re.file, re.node, "owners")
			}
			if key == "" {
				c.add(pos, "Invalid group reference", "owners contains an empty group key")
				continue
			}
			if !groupKeys[key] {
				c.add(pos, "Unknown group reference", fmt.Sprintf("group %q is not declared", key))
				continue
			}
			if seenOwners[key] {
				continue
			}
			seenOwners[key] = true
			r.OwnerGroups = append(r.OwnerGroups, key)
		}
		sort.Strings(r.OwnerGroups)

		// Label sets: explicit repo.label_sets overrides repo_defaults.
		labelSetRefs := defaults.labelSets
		if raw.LabelSets != nil {
			labelSetRefs = nil
			lsNode := fieldNode(re.node, "label_sets")
			for i, ref := range *raw.LabelSets {
				name := strings.TrimSpace(ref)
				itemNode := sequenceItemNode(lsNode, i)
				pos := nodePos(re.file, itemNode)
				if itemNode == nil {
					pos = nodeFieldPos(re.file, re.node, "label_sets")
				}
				if name == "" {
					c.add(pos, "Invalid label_set reference", "label_sets entries must be non-empty label set names")
					continue
				}
				if !labelSetDeclared[name] {
					c.add(pos, "Unknown label_set reference", fmt.Sprintf("label_set %q is not declared", name))
					continue
				}
				labelSetRefs = append(labelSetRefs, name)
			}
		}

		// Flatten labels deterministically: later label sets override earlier
		// ones by label name, and repo-specific labels override all sets.
		labelByName := map[string]Label{}
		for _, setName := range labelSetRefs {
			for _, lbl := range labelSetLabels[setName] {
				key := strings.ToLower(lbl.Name)
				labelByName[key] = lbl
			}
		}
		repoLabels := c.decodeRepoSpecificLabels(re.file, fieldNode(re.node, "labels"), raw.Labels)
		for _, lbl := range repoLabels {
			key := strings.ToLower(lbl.Name)
			labelByName[key] = lbl
		}
		labelKeys := make([]string, 0, len(labelByName))
		for k := range labelByName {
			labelKeys = append(labelKeys, k)
		}
		sort.Strings(labelKeys)
		for _, k := range labelKeys {
			r.Labels = append(r.Labels, labelByName[k])
		}

		// Team permissions
		permsNode := fieldNode(re.node, "team_permissions")
		permKeys := sortedKeys(raw.TeamPermissions)
		seenPermSlugs := map[string]string{}
		for _, rawSlug := range permKeys {
			slug := strings.ToLower(strings.TrimSpace(rawSlug))
			perm := strings.ToLower(strings.TrimSpace(raw.TeamPermissions[rawSlug]))
			keyNode, valNode := mappingValue(permsNode, rawSlug)
			pos := nodePos(re.file, valNode)
			if valNode == nil {
				pos = nodePos(re.file, keyNode)
			}
			if keyNode == nil {
				pos = nodeFieldPos(re.file, re.node, "team_permissions")
			}
			if slug == "" {
				c.add(pos, "Invalid team slug", "team_permissions keys must be non-empty team slugs")
				continue
			}
			if prev, dup := seenPermSlugs[slug]; dup {
				c.add(pos, "Duplicate team_permissions key",
					fmt.Sprintf("team_permissions key %q duplicates %q", rawSlug, prev))
				continue
			}
			seenPermSlugs[slug] = rawSlug
			valid := true
			if !validPermissions[perm] {
				c.add(pos, "Invalid team permission",
					fmt.Sprintf("team permission %q for %q must be one of pull, triage, push, maintain, admin", perm, slug))
				valid = false
			}
			if !teamSlugsDeclared[slug] {
				c.add(pos, "Unknown github_team reference",
					fmt.Sprintf("team_permissions references team slug %q which is not declared", slug))
				valid = false
			}
			if valid {
				r.TeamPermissions[slug] = perm
			}
		}

		// Rulesets inherit by name from organization.repo_defaults.rulesets;
		// declaring the same ruleset name on a repo overrides that ruleset.
		rulesetMap := make(map[string]RepoRuleset, len(defaults.rulesets))
		for name, rs := range defaults.rulesets {
			rulesetMap[name] = rs
		}
		repoRulesets := c.decodeRulesets(re.file, fieldNode(re.node, "rulesets"), raw.Rulesets, fmt.Sprintf("repo %q rulesets", re.name))
		for name, rs := range repoRulesets {
			rulesetMap[name] = rs
		}
		if len(rulesetMap) > 0 {
			names := sortedKeys(rulesetMap)
			r.Rulesets = make([]RepoRuleset, 0, len(names))
			for _, name := range names {
				r.Rulesets = append(r.Rulesets, rulesetMap[name])
			}
		}

		decodedRepos = append(decodedRepos, r)
	}

	if len(c.diags) > 0 {
		return nil, false
	}

	// ---- Assemble deterministic canonical IR ----
	commitSHA := strings.TrimSpace(opts.CommitSHA)
	if commitSHA == "" {
		commitSHA = DetectCommitSHA(c.dir)
	}
	if commitSHA == "" {
		commitSHA = "local-uncommitted"
	}
	compiledAt := opts.CompiledAt
	if compiledAt.IsZero() {
		compiledAt = time.Now()
	}

	membersList := make([]Member, 0, len(membersByKey))
	memberKeys := make([]string, 0, len(membersByKey))
	for k := range membersByKey {
		memberKeys = append(memberKeys, k)
	}
	sort.Strings(memberKeys)
	for _, k := range memberKeys {
		membersList = append(membersList, membersByKey[k])
	}

	groupsList := make([]Group, 0, len(compiledGroups))
	groupKeyList := make([]string, 0, len(compiledGroups))
	for k := range compiledGroups {
		groupKeyList = append(groupKeyList, k)
	}
	sort.Strings(groupKeyList)
	for _, k := range groupKeyList {
		g := compiledGroups[k]
		if g.Leads == nil {
			g.Leads = []string{}
		}
		if g.Members == nil {
			g.Members = []string{}
		}
		groupsList = append(groupsList, g)
	}

	sort.Slice(decodedSources, func(i, j int) bool {
		if decodedSources[i].Provider != decodedSources[j].Provider {
			return decodedSources[i].Provider < decodedSources[j].Provider
		}
		return decodedSources[i].Name < decodedSources[j].Name
	})
	sort.Slice(decodedRepos, func(i, j int) bool {
		li := strings.ToLower(decodedRepos[i].Name)
		lj := strings.ToLower(decodedRepos[j].Name)
		if li != lj {
			return li < lj
		}
		return decodedRepos[i].Name < decodedRepos[j].Name
	})

	ir := &IR{
		SchemaVersion: 1,
		GitHubOrg:     orgName,
		CommitSHA:     commitSHA,
		CompiledAt:    compiledAt.UnixMilli(),
		Organization:  org,
		Sources:       decodedSources,
		Members:       membersList,
		Groups:        groupsList,
		Repos:         decodedRepos,
	}
	return ir, true
}

func (c *compiler) decodeLabelEntities(file string, mapNode *yaml.Node, entities []labelEntity, context string) []Label {
	labels := make([]Label, 0, len(entities))
	seenLower := map[string]string{}
	for _, le := range entities {
		name := le.name
		if name == "" {
			c.add(nodePos(file, le.keyNode), "Invalid label name", fmt.Sprintf("label name in %s must not be empty", context))
			continue
		}
		lower := strings.ToLower(name)
		if prev, dup := seenLower[lower]; dup {
			c.add(nodePos(file, le.keyNode), "Duplicate label",
				fmt.Sprintf("label %q is declared more than once in %s (duplicates %q)", name, context, prev))
			continue
		}
		seenLower[lower] = name
		lbl := c.decodeLabel(file, le.node, name, le.raw)
		if lbl != nil {
			labels = append(labels, *lbl)
		}
	}
	sort.Slice(labels, func(i, j int) bool {
		li := strings.ToLower(labels[i].Name)
		lj := strings.ToLower(labels[j].Name)
		if li != lj {
			return li < lj
		}
		return labels[i].Name < labels[j].Name
	})
	return labels
}

func (c *compiler) decodeRepoSpecificLabels(file string, mapNode *yaml.Node, raw map[string]rawLabel) []Label {
	labels := make([]Label, 0, len(raw))
	seenLower := map[string]string{}
	for _, rawName := range sortedKeys(raw) {
		name := strings.TrimSpace(rawName)
		keyNode, valNode := mappingValue(mapNode, rawName)
		if name == "" {
			c.add(nodePos(file, keyNode), "Invalid label name", "repo label name must not be empty")
			continue
		}
		lower := strings.ToLower(name)
		if prev, dup := seenLower[lower]; dup {
			c.add(nodePos(file, keyNode), "Duplicate label",
				fmt.Sprintf("label %q is declared more than once in repo labels (duplicates %q)", name, prev))
			continue
		}
		seenLower[lower] = name
		lbl := c.decodeLabel(file, valNode, name, raw[rawName])
		if lbl != nil {
			labels = append(labels, *lbl)
		}
	}
	return labels
}

func (c *compiler) decodeLabel(file string, labelNode *yaml.Node, name string, raw rawLabel) *Label {
	lbl := Label{Name: name}
	rawColor := strings.TrimSpace(raw.Color)
	lbl.Color = strings.ToLower(strings.TrimPrefix(rawColor, "#"))
	lbl.Description = raw.Description
	colorPos := nodeFieldPos(file, labelNode, "color")
	if !hasField(labelNode, "color") {
		colorPos = nodePos(file, labelNode)
	}
	if lbl.Color == "" {
		c.add(colorPos, "Missing label color",
			fmt.Sprintf("label %q must declare a non-empty color", name))
	} else if !isHexColor6(lbl.Color) {
		c.add(colorPos, "Invalid label color",
			fmt.Sprintf("label %q color %q must be 6 hexadecimal digits (e.g. d73a4a)", name, lbl.Color))
	}
	return &lbl
}

// ---- Ruleset decoding ----

func (c *compiler) decodeRulesets(file string, mapNode *yaml.Node, raw map[string]rawRepoRuleset, context string) map[string]RepoRuleset {
	out := map[string]RepoRuleset{}
	seenLower := map[string]string{}
	for _, rawName := range sortedKeys(raw) {
		name := strings.TrimSpace(rawName)
		keyNode, valNode := mappingValue(mapNode, rawName)
		pos := nodePos(file, keyNode)
		if keyNode == nil {
			pos = nodePos(file, mapNode)
		}
		if name == "" {
			c.add(pos, "Invalid ruleset name", fmt.Sprintf("%s contains an empty ruleset name", context))
			continue
		}
		lower := strings.ToLower(name)
		if prev, dup := seenLower[lower]; dup {
			c.add(pos, "Duplicate ruleset", fmt.Sprintf("%s ruleset %q duplicates %q", context, name, prev))
			continue
		}
		seenLower[lower] = name
		out[name] = c.decodeRepoRuleset(file, valNode, name, raw[rawName], context+"."+name)
	}
	return out
}

func (c *compiler) decodeRepoRuleset(file string, node *yaml.Node, name string, raw rawRepoRuleset, context string) RepoRuleset {
	rs := RepoRuleset{
		Name:         name,
		Target:       "branch",
		Enforcement:  "active",
		Include:      []string{},
		Exclude:      []string{},
		BypassActors: []RulesetBypassActor{},
	}

	if raw.Target != nil {
		target := strings.ToLower(strings.TrimSpace(*raw.Target))
		if target != "branch" && target != "tag" {
			c.add(nodeFieldPos(file, node, "target"), "Invalid ruleset target",
				fmt.Sprintf("ruleset %q target %q must be branch or tag", name, target))
		} else {
			rs.Target = target
		}
	}
	if raw.Enforcement != nil {
		enforcement := strings.ToLower(strings.TrimSpace(*raw.Enforcement))
		if enforcement != "active" && enforcement != "evaluate" && enforcement != "disabled" {
			c.add(nodeFieldPos(file, node, "enforcement"), "Invalid ruleset enforcement",
				fmt.Sprintf("ruleset %q enforcement %q must be active, evaluate, or disabled", name, enforcement))
		} else {
			rs.Enforcement = enforcement
		}
	}

	if raw.Include == nil {
		rs.Include = RulesetIncludeDefault(rs.Target)
	} else {
		includeNode := fieldNode(node, "include")
		include := make([]string, 0, len(*raw.Include))
		for i, value := range *raw.Include {
			trimmed := strings.TrimSpace(value)
			if trimmed == "" {
				item := sequenceItemNode(includeNode, i)
				pos := nodePos(file, item)
				if item == nil {
					pos = nodeFieldPos(file, node, "include")
				}
				c.add(pos, "Invalid ruleset include", fmt.Sprintf("ruleset %q include entries must be non-empty strings", name))
				continue
			}
			include = append(include, trimmed)
		}
		rs.Include = canonicalStringList(include)
	}

	excludeNode := fieldNode(node, "exclude")
	exclude := make([]string, 0, len(raw.Exclude))
	for i, value := range raw.Exclude {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			item := sequenceItemNode(excludeNode, i)
			pos := nodePos(file, item)
			if item == nil {
				pos = nodeFieldPos(file, node, "exclude")
			}
			c.add(pos, "Invalid ruleset exclude", fmt.Sprintf("ruleset %q exclude entries must be non-empty strings", name))
			continue
		}
		exclude = append(exclude, trimmed)
	}
	rs.Exclude = canonicalStringList(exclude)

	actorsNode := fieldNode(node, "bypass_actors")
	for i, ra := range raw.BypassActors {
		var actorNode *yaml.Node
		if actorsNode != nil && actorsNode.Kind == yaml.SequenceNode && i < len(actorsNode.Content) {
			actorNode = actorsNode.Content[i]
		}
		actorType := strings.TrimSpace(ra.ActorType)
		if actorType == "" {
			c.add(nodeFieldPos(file, actorNode, "actor_type"), "Missing ruleset actor_type",
				fmt.Sprintf("ruleset %q bypass actor must declare actor_type", name))
			continue
		}
		if !IsValidRulesetActorType(actorType) {
			c.add(nodeFieldPos(file, actorNode, "actor_type"), "Invalid ruleset actor_type",
				fmt.Sprintf("ruleset %q actor_type %q must be RepositoryRole, Team, Integration, or OrganizationAdmin", name, actorType))
			continue
		}
		actor := RulesetBypassActor{
			ActorType:  CanonicalRulesetActorType(actorType),
			BypassMode: "always",
		}
		if ra.ActorID != nil {
			actor.ActorID = *ra.ActorID
		}
		if ra.BypassMode != nil {
			mode := strings.ToLower(strings.TrimSpace(*ra.BypassMode))
			if mode != "always" && mode != "pull_request" {
				c.add(nodeFieldPos(file, actorNode, "bypass_mode"), "Invalid ruleset bypass_mode",
					fmt.Sprintf("ruleset %q bypass_mode %q must be always or pull_request", name, mode))
				continue
			}
			actor.BypassMode = mode
		}
		rs.BypassActors = append(rs.BypassActors, actor)
	}

	rs.Rules = RulesetRules{
		Deletion:              raw.Rules.Deletion,
		NonFastForward:        raw.Rules.NonFastForward,
		RequiredLinearHistory: raw.Rules.RequiredLinearHistory,
		RequiredSignatures:    raw.Rules.RequiredSignatures,
	}
	if raw.Rules.PullRequest != nil {
		pr := raw.Rules.PullRequest
		prNode := fieldNode(fieldNode(node, "rules"), "pull_request")
		count := 0
		if pr.RequiredApprovingReviewCount != nil {
			count = *pr.RequiredApprovingReviewCount
			if count < 0 || count > 10 {
				c.add(nodeFieldPos(file, prNode, "required_approving_review_count"), "Invalid required_approving_review_count",
					fmt.Sprintf("ruleset %q required_approving_review_count %d must be between 0 and 10", name, count))
			}
		}
		rs.Rules.PullRequest = &RulesetPullRequest{
			RequiredApprovingReviewCount:   count,
			DismissStaleReviewsOnPush:      pr.DismissStaleReviewsOnPush,
			RequireCodeOwnerReview:         pr.RequireCodeOwnerReview,
			RequireLastPushApproval:        pr.RequireLastPushApproval,
			RequiredReviewThreadResolution: pr.RequiredReviewThreadResolution,
		}
	}
	if raw.Rules.RequiredStatusChecks != nil {
		sc := raw.Rules.RequiredStatusChecks
		scNode := fieldNode(fieldNode(node, "rules"), "required_status_checks")
		checksNode := fieldNode(scNode, "checks")
		checks := make([]string, 0, len(sc.Checks))
		for i, value := range sc.Checks {
			trimmed := strings.TrimSpace(value)
			if trimmed == "" {
				item := sequenceItemNode(checksNode, i)
				pos := nodePos(file, item)
				if item == nil {
					pos = nodeFieldPos(file, scNode, "checks")
				}
				c.add(pos, "Invalid required status check", fmt.Sprintf("ruleset %q checks entries must be non-empty strings", name))
				continue
			}
			checks = append(checks, trimmed)
		}
		rs.Rules.RequiredStatusChecks = &RulesetStatusChecks{
			StrictRequiredStatusChecksPolicy: sc.StrictRequiredStatusChecksPolicy,
			Checks:                           canonicalStringList(checks),
		}
	}
	return CanonicalizeRepoRuleset(rs)
}

// ---- Repo settings helpers ----

type settingPtrs struct {
	hasIssues           *bool
	hasDiscussions      *bool
	hasWiki             *bool
	hasProjects         *bool
	allowSquashMerge    *bool
	allowMergeCommit    *bool
	allowRebaseMerge    *bool
	deleteBranchOnMerge *bool
}

func applyRawSettings(base RepoSettings, p settingPtrs) RepoSettings {
	if p.hasIssues != nil {
		base.HasIssues = *p.hasIssues
	}
	if p.hasDiscussions != nil {
		base.HasDiscussions = *p.hasDiscussions
	}
	if p.hasWiki != nil {
		base.HasWiki = *p.hasWiki
	}
	if p.hasProjects != nil {
		base.HasProjects = *p.hasProjects
	}
	if p.allowSquashMerge != nil {
		base.AllowSquashMerge = *p.allowSquashMerge
	}
	if p.allowMergeCommit != nil {
		base.AllowMergeCommit = *p.allowMergeCommit
	}
	if p.allowRebaseMerge != nil {
		base.AllowRebaseMerge = *p.allowRebaseMerge
	}
	if p.deleteBranchOnMerge != nil {
		base.DeleteBranchOnMerge = *p.deleteBranchOnMerge
	}
	return base
}

// ---- YAML node helpers ----

func documentMapping(doc *yaml.Node) *yaml.Node {
	if doc == nil {
		return nil
	}
	n := doc
	if n.Kind == yaml.DocumentNode {
		if len(n.Content) == 0 {
			return nil
		}
		n = n.Content[0]
	}
	if n.Kind == yaml.AliasNode {
		n = n.Alias
	}
	if n.Kind != yaml.MappingNode {
		return nil
	}
	return n
}

func mappingValue(node *yaml.Node, key string) (*yaml.Node, *yaml.Node) {
	if node == nil {
		return nil, nil
	}
	if node.Kind == yaml.AliasNode {
		node = node.Alias
	}
	if node == nil || node.Kind != yaml.MappingNode {
		return nil, nil
	}
	for i := 0; i+1 < len(node.Content); i += 2 {
		if node.Content[i].Value == key {
			return node.Content[i], node.Content[i+1]
		}
	}
	return nil, nil
}

func nestedMapValue(root *yaml.Node, section, key string) (*yaml.Node, *yaml.Node) {
	_, secNode := mappingValue(root, section)
	if secNode == nil {
		return nil, nil
	}
	return mappingValue(secNode, key)
}

func fieldNode(parent *yaml.Node, field string) *yaml.Node {
	if parent == nil {
		return nil
	}
	_, val := mappingValue(parent, field)
	return val
}

func hasField(parent *yaml.Node, field string) bool {
	if parent == nil {
		return false
	}
	k, _ := mappingValue(parent, field)
	return k != nil
}

func sequenceItemNode(seq *yaml.Node, index int) *yaml.Node {
	if seq == nil || seq.Kind != yaml.SequenceNode {
		return nil
	}
	if index < 0 || index >= len(seq.Content) {
		return nil
	}
	return seq.Content[index]
}

func nodePos(file string, node *yaml.Node) position {
	if node == nil {
		return position{file: file, line: 1, col: 1}
	}
	line := node.Line
	if line <= 0 {
		line = 1
	}
	col := node.Column
	if col <= 0 {
		col = 1
	}
	return position{file: file, line: line, col: col}
}

func nodeFieldPos(file string, parent *yaml.Node, field string) position {
	if parent == nil {
		return position{file: file, line: 1, col: 1}
	}
	if parent.Kind == yaml.MappingNode {
		for i := 0; i+1 < len(parent.Content); i += 2 {
			if parent.Content[i].Value == field {
				return nodePos(file, parent.Content[i+1])
			}
		}
	}
	return nodePos(file, parent)
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// ---- Validation helpers ----

func isHexColor6(s string) bool {
	if len(s) != 6 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') {
			continue
		}
		return false
	}
	return true
}

func isValidGitHubLogin(s string) bool {
	if len(s) < 1 || len(s) > 39 {
		return false
	}
	if s[0] == '-' || s[len(s)-1] == '-' {
		return false
	}
	prevHyphen := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= '0' && c <= '9':
			prevHyphen = false
		case c == '-':
			if prevHyphen {
				return false
			}
			prevHyphen = true
		default:
			return false
		}
	}
	return true
}

// ---- File discovery ----

func findYAMLFiles(dir string) ([]string, error) {
	info, err := os.Stat(dir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%s is not a directory", dir)
	}
	root := filepath.Clean(dir)
	var files []string
	err = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if filepath.Clean(path) == root {
				return nil
			}
			name := d.Name()
			if strings.HasPrefix(name, ".") || name == "infra" || name == "terraform" || name == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if ext == ".yaml" || ext == ".yml" {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(files)
	return files, nil
}

// ---- YAML error formatting ----

var (
	lineRe       = regexp.MustCompile(`line (\d+)`)
	linePrefixRe = regexp.MustCompile(`^line \d+:\s*`)
	knownFieldRe = regexp.MustCompile(`^field (.+) not found in type .+$`)
)

func yamlErrorDiags(file string, err error) []Diagnostic {
	var te *yaml.TypeError
	if errors.As(err, &te) {
		diags := make([]Diagnostic, 0, len(te.Errors))
		for _, msg := range te.Errors {
			diags = append(diags, yamlMessageDiag(file, msg))
		}
		if len(diags) > 0 {
			return diags
		}
	}
	return []Diagnostic{yamlMessageDiag(file, err.Error())}
}

func yamlMessageDiag(file, msg string) Diagnostic {
	clean := strings.TrimSpace(msg)
	clean = strings.TrimPrefix(clean, "yaml: ")
	line := 1
	if m := lineRe.FindStringSubmatch(clean); len(m) == 2 {
		if n, err := strconv.Atoi(m[1]); err == nil && n > 0 {
			line = n
		}
	}
	clean = strings.TrimSpace(linePrefixRe.ReplaceAllString(clean, ""))

	summary := "Invalid YAML"
	detail := clean
	switch {
	case strings.Contains(clean, "already defined"):
		summary = "Duplicate key"
	case strings.Contains(clean, "not found in type"):
		summary = "Unknown field"
		if m := knownFieldRe.FindStringSubmatch(clean); len(m) == 2 {
			detail = fmt.Sprintf("unknown field %q", m[1])
		}
	case strings.Contains(clean, "cannot unmarshal"):
		summary = "Invalid value"
	case strings.Contains(clean, "did not find expected") || strings.Contains(clean, "found character that cannot start"):
		summary = "Invalid YAML syntax"
	}
	return Diagnostic{
		File:    file,
		Line:    line,
		Column:  1,
		Summary: summary,
		Detail:  detail,
	}
}

func errorFromDiags(diags []Diagnostic) error {
	sorted := append([]Diagnostic(nil), diags...)
	sort.SliceStable(sorted, func(i, j int) bool {
		a, b := sorted[i], sorted[j]
		if a.File != b.File {
			return a.File < b.File
		}
		if a.Line != b.Line {
			return a.Line < b.Line
		}
		if a.Column != b.Column {
			return a.Column < b.Column
		}
		if a.Summary != b.Summary {
			return a.Summary < b.Summary
		}
		return a.Detail < b.Detail
	})
	deduped := make([]Diagnostic, 0, len(sorted))
	for _, d := range sorted {
		if len(deduped) > 0 && deduped[len(deduped)-1] == d {
			continue
		}
		deduped = append(deduped, d)
	}
	return &Error{Diags: deduped}
}

// DetectCommitSHA attempts to read git HEAD for dir, returning "" on failure.
func DetectCommitSHA(dir string) string {
	cmd := exec.Command("git", "-C", dir, "rev-parse", "HEAD")
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}
