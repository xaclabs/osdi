package dx

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"

	osdicmd "github.com/xaclabs/osdi/cli/internal/cmd"
)

// DocsGenOptions controls RunDocsGen.
type DocsGenOptions struct {
	Root   string
	Check  bool
	Stdout io.Writer
	Stderr io.Writer
}

const (
	cliDocsDir  = "packages/docs/content/docs/cli"
	cliSpecPath = "packages/docs/src/data/cli-spec.json"
)

// RunDocsGen deterministically generates the CLI reference MDX pages from the
// osdi Cobra command tree. In check mode it fails when any generated file is
// missing, modified, or stale (extra .mdx files are present).
func RunDocsGen(ctx context.Context, opts DocsGenOptions) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	out := opts.Stdout
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Stderr
	if errOut == nil {
		errOut = os.Stderr
	}

	rootDir := strings.TrimSpace(opts.Root)
	if rootDir == "" {
		wd, err := os.Getwd()
		if err != nil {
			return err
		}
		rootDir = wd
	}
	absRoot, err := filepath.Abs(rootDir)
	if err != nil {
		return err
	}
	repoRoot, err := FindRepoRoot(absRoot)
	if err != nil {
		// Explicit Root overrides may point at a plain directory (for example
		// a temporary directory in tests); accept it as long as it exists.
		if strings.TrimSpace(opts.Root) != "" {
			if info, statErr := os.Stat(absRoot); statErr == nil && info.IsDir() {
				repoRoot = absRoot
			} else {
				return err
			}
		} else {
			return err
		}
	}

	targetDir := filepath.Join(repoRoot, filepath.FromSlash(cliDocsDir))
	rootCmd := osdicmd.NewRootCmd()
	generated, err := GenerateDocs(rootCmd)
	if err != nil {
		return err
	}
	specData, err := GenerateCLISpec(rootCmd)
	if err != nil {
		return err
	}
	specAbsPath := filepath.Join(repoRoot, filepath.FromSlash(cliSpecPath))

	if opts.Check {
		var problems []string
		for _, name := range sortedKeys(generated) {
			path := filepath.Join(targetDir, name)
			current, readErr := os.ReadFile(path)
			if readErr != nil {
				if os.IsNotExist(readErr) {
					problems = append(problems, fmt.Sprintf("missing %s", filepath.ToSlash(filepath.Join(cliDocsDir, name))))
					continue
				}
				return fmt.Errorf("read %s: %w", path, readErr)
			}
			if !bytes.Equal(current, generated[name]) {
				problems = append(problems, fmt.Sprintf("%s is out of sync with the Cobra command tree", filepath.ToSlash(filepath.Join(cliDocsDir, name))))
			}
		}
		if entries, readErr := os.ReadDir(targetDir); readErr == nil {
			for _, entry := range entries {
				if entry.IsDir() {
					continue
				}
				name := entry.Name()
				if !strings.HasSuffix(name, ".mdx") {
					continue
				}
				if _, ok := generated[name]; ok {
					continue
				}
				problems = append(problems, fmt.Sprintf("unexpected extra file %s", filepath.ToSlash(filepath.Join(cliDocsDir, name))))
			}
		} else if !os.IsNotExist(readErr) {
			return fmt.Errorf("read %s: %w", targetDir, readErr)
		}
		currentSpec, readErr := os.ReadFile(specAbsPath)
		if readErr != nil {
			if os.IsNotExist(readErr) {
				problems = append(problems, fmt.Sprintf("missing %s", cliSpecPath))
			} else {
				return fmt.Errorf("read %s: %w", specAbsPath, readErr)
			}
		} else if !bytes.Equal(currentSpec, specData) {
			problems = append(problems, fmt.Sprintf("%s is out of sync with the Cobra command tree", cliSpecPath))
		}

		if len(problems) > 0 {
			sort.Strings(problems)
			for _, p := range problems {
				if _, err := fmt.Fprintf(errOut, "drift: %s\n", p); err != nil {
					return err
				}
			}
			return fmt.Errorf("CLI reference docs drift detected: %s; run `mise run docs:gen` (or `go -C cli run ./cmd/dx docs-gen`) to regenerate", strings.Join(problems, "; "))
		}
		if _, err := fmt.Fprintf(out, "CLI reference docs are up to date (%s).\n", cliDocsDir); err != nil {
			return err
		}
		return nil
	}

	if err := os.MkdirAll(targetDir, 0o755); err != nil {
		return err
	}

	changed := 0
	for _, name := range sortedKeys(generated) {
		if err := ctx.Err(); err != nil {
			return err
		}
		path := filepath.Join(targetDir, name)
		current, readErr := os.ReadFile(path)
		if readErr == nil && bytes.Equal(current, generated[name]) {
			continue
		}
		if readErr != nil && !os.IsNotExist(readErr) {
			return fmt.Errorf("read %s: %w", path, readErr)
		}
		if err := os.WriteFile(path, generated[name], 0o644); err != nil {
			return fmt.Errorf("write %s: %w", path, err)
		}
		if _, err := fmt.Fprintf(out, "Generated %s\n", filepath.ToSlash(filepath.Join(cliDocsDir, name))); err != nil {
			return err
		}
		changed++
	}

	pruned, err := pruneStaleDocs(targetDir, generated)
	if err != nil {
		return err
	}
	for _, name := range pruned {
		if _, err := fmt.Fprintf(out, "Pruned %s\n", filepath.ToSlash(filepath.Join(cliDocsDir, name))); err != nil {
			return err
		}
		changed++
	}

	if err := ctx.Err(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(specAbsPath), 0o755); err != nil {
		return err
	}
	currentSpec, readErr := os.ReadFile(specAbsPath)
	if readErr != nil && !os.IsNotExist(readErr) {
		return fmt.Errorf("read %s: %w", specAbsPath, readErr)
	}
	if readErr != nil || !bytes.Equal(currentSpec, specData) {
		if err := os.WriteFile(specAbsPath, specData, 0o644); err != nil {
			return fmt.Errorf("write %s: %w", specAbsPath, err)
		}
		if _, err := fmt.Fprintf(out, "Generated %s\n", cliSpecPath); err != nil {
			return err
		}
		changed++
	}
	if changed == 0 {
		if _, err := fmt.Fprintf(out, "CLI reference docs are already up to date.\n"); err != nil {
			return err
		}
	}
	return nil
}

func pruneStaleDocs(targetDir string, generated map[string][]byte) ([]string, error) {
	entries, err := os.ReadDir(targetDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var stale []string
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(name, ".mdx") {
			continue
		}
		if _, ok := generated[name]; ok {
			continue
		}
		stale = append(stale, name)
	}
	sort.Strings(stale)
	for _, name := range stale {
		if err := os.Remove(filepath.Join(targetDir, name)); err != nil {
			return nil, fmt.Errorf("remove stale %s: %w", name, err)
		}
	}
	return stale, nil
}

func sortedKeys(m map[string][]byte) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// GenerateDocs builds every generated CLI reference file keyed by filename.
func GenerateDocs(root *cobra.Command) (map[string][]byte, error) {
	if root == nil {
		return nil, fmt.Errorf("generate CLI reference docs: nil root command")
	}
	commands := visibleCommands(root)
	files := make(map[string][]byte, len(commands)+2)

	index, err := renderIndexPage(root, commands)
	if err != nil {
		return nil, err
	}
	files["index.mdx"] = index

	pages := []string{"index"}
	for _, cmd := range commands {
		name := cmd.Name()
		files[name+".mdx"] = renderCommandPage(cmd)
		pages = append(pages, name)
	}

	meta, err := renderMetaJSON(pages)
	if err != nil {
		return nil, err
	}
	files["meta.json"] = meta
	return files, nil
}

// CLISpecFile is the top-level structured manifest consumed by the docs CLI
// Playground.
type CLISpecFile struct {
	Version  int              `json:"version"`
	Commands []CLICommandSpec `json:"commands"`
}

// CLICommandSpec describes one osdi CLI command for the CLI Playground.
type CLICommandSpec struct {
	Slug         string            `json:"slug"`
	Name         string            `json:"name"`
	Path         string            `json:"path"`
	Use          string            `json:"use"`
	Category     string            `json:"category"`
	Short        string            `json:"short"`
	Long         string            `json:"long"`
	Safety       string            `json:"safety"`
	Mode         string            `json:"mode"`
	API          *CLIAPISpec       `json:"api,omitempty"`
	Args         []CLIArgSpec      `json:"args"`
	Flags        []CLIFlagSpec     `json:"flags"`
	SampleArgs   []string          `json:"sampleArgs"`
	SampleFlags  map[string]string `json:"sampleFlags"`
	SampleOutput string            `json:"sampleOutput"`
}

// CLIAPISpec maps a live-api command to its public HTTP endpoint.
type CLIAPISpec struct {
	Method      string            `json:"method"`
	Path        string            `json:"path"`
	QueryArg    string            `json:"queryArg"`
	PathArg     string            `json:"pathArg"`
	FixedParams map[string]string `json:"fixedParams"`
}

// CLIArgSpec describes a positional argument.
type CLIArgSpec struct {
	Name        string `json:"name"`
	Required    bool   `json:"required"`
	Placeholder string `json:"placeholder"`
}

// CLIFlagSpec describes a local or inherited persistent flag.
type CLIFlagSpec struct {
	Name        string `json:"name"`
	Shorthand   string `json:"shorthand"`
	Type        string `json:"type"`
	Default     string `json:"default"`
	Description string `json:"description"`
	Inherited   bool   `json:"inherited"`
}

func getAPI(path, queryArg, pathArg string, fixed map[string]string) CLIAPISpec {
	if fixed == nil {
		fixed = map[string]string{}
	}
	return CLIAPISpec{
		Method:      "GET",
		Path:        path,
		QueryArg:    queryArg,
		PathArg:     pathArg,
		FixedParams: fixed,
	}
}

var liveAPIMappings = map[string]CLIAPISpec{
	"search":       getAPI("/api/v1/threads", "q", "", nil),
	"prs":          getAPI("/api/v1/threads", "", "", map[string]string{"kind": "pr"}),
	"issues":       getAPI("/api/v1/threads", "", "", map[string]string{"kind": "issue"}),
	"discussions":  getAPI("/api/v1/threads", "", "", map[string]string{"kind": "discussion"}),
	"discord":      getAPI("/api/v1/threads", "", "", map[string]string{"kind": "discord_post"}),
	"context":      getAPI("/api/v1/context", "uri", "", nil),
	"triage":       getAPI("/api/v1/triage", "", "", nil),
	"events":       getAPI("/api/v1/events", "", "", nil),
	"contributors": getAPI("/api/v1/contributors", "", "", nil),
	"contributor":  getAPI("/api/v1/contributors/{login}", "", "login", nil),
	"health":       getAPI("/api/v1/health", "", "", nil),
}

var sampleFlagValues = map[string]map[string]string{
	"search":       {"org": "acme-core"},
	"context":      {},
	"triage":       {"org": "acme-core", "since": "48h"},
	"prs":          {"org": "acme-core", "state": "open"},
	"issues":       {"org": "acme-core", "state": "open"},
	"discussions":  {"org": "acme-core"},
	"discord":      {"org": "acme-core"},
	"events":       {"org": "acme-core", "since": "7d"},
	"contributors": {"org": "acme-core", "limit": "10"},
	"contributor":  {"org": "acme-core"},
	"health":       {},
	"llm-guide":    {},
	"init":         {"org": "acme-core", "deploy": "none", "non-interactive": "true"},
	"validate":     {"dir": "acme-core/.osdi"},
	"plan":         {"dir": "acme-core/.osdi"},
	"apply":        {"dir": "acme-core/.osdi"},
	"setup":        {"mode": "self-hosted", "dir": "acme-core/.osdi", "org": "acme-core", "non-interactive": "true"},
	"backfill":     {"org": "acme-core", "since": "2026-01-01"},
	"tui":          {"endpoint": "https://open.acme-core.dev"},
	"org":          {"org": "acme-core"},
}

var cliSampleOutputs = map[string]string{
	"search": `# Search: scheduler timeout

Total: 2 thread(s) · showing 2

- [issue] **Scheduler timeout under burst load** — gh:acme-core/engine#42
  - state=open · comments=7 · author=@alice-gh · repo=acme-core/engine
- [pr] **Fix scheduler timeout when queue drains** — gh:acme-core/engine#57
  - state=merged · comments=3 · author=@bob-gh · repo=acme-core/engine`,
	"context": `# Context: gh:acme-core/engine#42

## Thread
- uri: gh:acme-core/engine#42
- kind: issue
- title: Scheduler timeout under burst load
- state: open
- author: @alice-gh
- repo: acme-core/engine
- labels: bug, scheduler
- responsible group: SIG-Scheduler`,
	"triage": `# Triage (acme-core, since 48h)

## Unanswered (1)
- gh:acme-core/engine#61 How do I configure federation? (updated 3d ago)

## Unlabeled issues (1)
- gh:acme-core/engine#64 Panic in worker pool

## Pending PRs (1)
- gh:acme-core/engine#57 Fix scheduler timeout (awaiting review)`,
	"prs": `# PRs

Total: 1 thread(s) · showing 1

- [pr] **Fix scheduler timeout when queue drains** — gh:acme-core/engine#57
  - state=merged · comments=3 · author=@bob-gh · repo=acme-core/engine
  - updated=2026-03-11T09:30:00Z`,
	"issues": `# Issues

Total: 1 thread(s) · showing 1

- [issue] **Scheduler timeout under burst load** — gh:acme-core/engine#42
  - state=open · comments=7 · author=@alice-gh · repo=acme-core/engine
  - labels=bug, scheduler`,
	"discussions": `# Discussions

Total: 1 thread(s) · showing 1

- [discussion] **RFC: federation URI conventions** — disc:acme-core/engine#12
  - state=open · comments=4 · author=@carol-gh · repo=acme-core/engine
  - labels=proposal, federation`,
	"discord": `# Discord

Total: 1 thread(s) · showing 1

- [discord_post] **Anyone else seeing webhook retries?** — discord:987654321
  - state=open · comments=5 · author=@dave · repo=acme-core
  - updated=2026-03-11T09:12:00Z`,
	"events": `# Events

Total: 2 event(s) · showing 2

- 2026-03-11T09:10:00Z label.added repo=acme-core/engine target=#42
- 2026-03-11T09:30:00Z pr.merged repo=acme-core/engine target=#57 by @bob-gh
- 2026-03-11T09:42:00Z member.joined org=acme-core member=@erin-gh`,
	"contributors": `# Contributors

Total: 2 contributor(s) · showing 2

- @alice-gh — score 92 · issues 18 · prs 7 · reviews 14
- @bob-gh — score 71 · issues 6 · prs 11 · reviews 9
- @carol-gh — score 58 · issues 9 · prs 4 · reviews 6`,
	"contributor": `# Contributor: @alice-gh

- login: alice-gh
- display name: Alice Nguyen
- org: acme-core
- roles: SIG-Scheduler lead, maintainer
- score: 92 (issues 18, prs 7, reviews 14)
- first contribution: 2025-06-02
- facts: 4 verified · 2 pending`,
	"health": `# Health

- status: ok
- last_sync: 2026-03-11T09:45:00Z (2m ago)
- webhook_heartbeat: 2026-03-11T09:44:30Z
- threads_indexed: 1284
- events_indexed: 3917
- task_errors: 0`,
	"llm-guide": `# OSDI AI Agent Guide

URI formats: gh:<org>/<repo>#<number>, disc:<org>/<repo>#<number>, discord:<thread_id>

1. Search with: osdi search "<query>" --format md
2. Pack context with: osdi context "<uri>"
3. Cite thread URIs and responsible SIGs in answers.
4. Set OSDI_ENDPOINT to target a specific instance.`,
	"init": `Scaffolded ./acme-core/.osdi (9 files):
  .gitignore
  mise.toml
  osdi.yaml
  sources.yaml
  members.yaml
  groups.yaml
  labels.yaml
  repos/core.yaml
  .github/workflows/osdi-plan.yml`,
	"validate": `Validating acme-core/.osdi ...
  osdi.yaml: ok
  sources.yaml: ok
  members.yaml: ok
Config is valid: acme-core/.osdi`,
	"plan": `Plan: acme-core

+ create team sig-scheduler
~ update repo acme-core/engine settings [SAFE]
~ add member alice-gh -> sig-scheduler [SAFE]
- remove label legacy-triage [MODERATE]

2 safe, 1 moderate, 0 destructive · 4 change(s)`,
	"apply": `Plan: acme-core

+ create team sig-scheduler
~ update repo acme-core/engine settings [SAFE]
~ add member alice-gh -> sig-scheduler [SAFE]

Apply these 3 change(s)? [y/N] y
Applied 3 change(s) to acme-core.`,
	"setup": `OSDI setup · Self-hosted · Cloudflare
[✓] mise on PATH · /home/dev/.local/share/mise/shims/mise
[✓] zone_id · 0123456789abcdef0123456789abcdef
[✓] Cloudflare API token valid · all 3 permissions verified live
[✓] Terraform apply complete
[✓] D1 migrations applied
[✓] Worker Secrets pushed atomically · 5 change(s) via single secrets-bulk PATCH
[✓] acme-core/.osdi is public
OSDI is live: https://contrib.acme-core.dev`,
	"backfill": `batch: fetched GitHub issues and PRs (page 1/3)
batch: fetched GitHub issues and PRs (page 3/3)
batch: fetched Discord forum posts (page 2/2)
recompute: rebuilding contributor and thread indexes
Backfill complete for acme-core: 4 batch(es) sent, checkpoint=.osdi-backfill-acme-core.json, recompute=true`,
	"tui": `OSDI Explorer · acme-core · https://open.acme-core.dev

Threads (1284)        Filters: all
> [issue] Scheduler timeout under burst load        @alice-gh
  [pr] Fix scheduler timeout when queue drains      @bob-gh
  [discussion] RFC: federation URI conventions      @carol-gh

? help  / search  q quit`,
	"org": `# Organization: acme-core

- display_name: Acme Core
- endpoint: https://open.acme-core.dev
- members: 12
- groups: 4
- repos: 3
- labels: 8`,
}

// GenerateCLISpec builds the deterministic structured CLI manifest consumed by
// the docs CLI Playground.
func GenerateCLISpec(root *cobra.Command) ([]byte, error) {
	if root == nil {
		return nil, fmt.Errorf("generate CLI spec: nil root command")
	}
	commands := visibleCommands(root)
	specs := make([]CLICommandSpec, 0, len(commands))
	for _, cmd := range commands {
		specs = append(specs, buildCLICommandSpec(cmd))
	}
	sort.Slice(specs, func(i, j int) bool {
		return specs[i].Slug < specs[j].Slug
	})
	file := CLISpecFile{Version: 1, Commands: specs}

	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(file); err != nil {
		return nil, fmt.Errorf("encode cli-spec.json: %w", err)
	}
	return buf.Bytes(), nil
}

func buildCLICommandSpec(cmd *cobra.Command) CLICommandSpec {
	slug := cmd.Name()
	category, safety := classifyCLICommand(slug)
	mode := "sandbox"
	var api *CLIAPISpec
	if mapping, ok := liveAPIMappings[slug]; ok {
		mode = "live-api"
		cloned := mapping
		cloned.FixedParams = cloneStringMap(mapping.FixedParams)
		api = &cloned
	}

	args := buildCLIArgs(cmd, slug)
	flags := buildCLIFlagSpecs(cmd)
	sampleArgs := make([]string, 0, len(args))
	for _, arg := range args {
		sampleArgs = append(sampleArgs, arg.Placeholder)
	}
	sampleFlags := buildSampleFlags(slug, flags)
	output := strings.TrimSpace(cliSampleOutputs[slug])
	if output == "" {
		output = fallbackSampleOutput(cmd)
	}

	short := strings.TrimSpace(cmd.Short)
	long := strings.TrimSpace(cmd.Long)
	if long == "" {
		long = short
	}

	return CLICommandSpec{
		Slug:         slug,
		Name:         cmd.Name(),
		Path:         cmd.CommandPath(),
		Use:          strings.TrimSpace(cmd.Use),
		Category:     category,
		Short:        short,
		Long:         long,
		Safety:       safety,
		Mode:         mode,
		API:          api,
		Args:         args,
		Flags:        flags,
		SampleArgs:   sampleArgs,
		SampleFlags:  sampleFlags,
		SampleOutput: output,
	}
}

func classifyCLICommand(name string) (category, safety string) {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "init":
		return "governance", "local-write"
	case "validate", "plan":
		return "governance", "read-only"
	case "apply":
		return "governance", "network-write"
	case "search", "context", "triage", "prs", "issues", "discussions", "discord", "events", "contributor", "contributors", "health", "llm-guide", "org":
		return "query", "read-only"
	case "setup", "backfill":
		return "ops", "network-write"
	case "tui":
		return "ops", "read-only"
	default:
		return "ops", "read-only"
	}
}

func buildCLIArgs(cmd *cobra.Command, slug string) []CLIArgSpec {
	args := make([]CLIArgSpec, 0)
	fields := strings.Fields(strings.TrimSpace(cmd.Use))
	if len(fields) <= 1 {
		return args
	}
	for _, token := range fields[1:] {
		token = strings.TrimSpace(token)
		token = strings.TrimSuffix(token, "...")
		required := false
		var name string
		switch {
		case strings.HasPrefix(token, "<") && strings.HasSuffix(token, ">"):
			name = strings.TrimSpace(token[1 : len(token)-1])
			required = true
		case strings.HasPrefix(token, "[") && strings.HasSuffix(token, "]"):
			name = strings.TrimSpace(token[1 : len(token)-1])
		default:
			continue
		}
		if name == "" || strings.EqualFold(name, "flags") {
			continue
		}
		name = normalizeArgName(slug, name)
		args = append(args, CLIArgSpec{
			Name:        name,
			Required:    required,
			Placeholder: placeholderForArg(slug, name),
		})
	}
	return args
}

func normalizeArgName(slug, name string) string {
	if slug == "contributor" && (name == "github-login" || name == "github_login") {
		return "login"
	}
	if name == "github-login" {
		return "login"
	}
	return name
}

func placeholderForArg(slug, name string) string {
	switch slug + ":" + name {
	case "search:query":
		return "scheduler timeout"
	case "context:uri":
		return "gh:acme-core/engine#42"
	case "contributor:login":
		return "alice-gh"
	case "validate:dir":
		return "acme-core/.osdi"
	case "init:org":
		return "acme-core"
	}
	switch name {
	case "dir":
		return "acme-core/.osdi"
	case "org":
		return "acme-core"
	case "uri":
		return "gh:acme-core/engine#42"
	case "query":
		return "scheduler timeout"
	case "login":
		return "alice-gh"
	case "repo":
		return "engine"
	case "name":
		return "example"
	default:
		return name
	}
}

func buildCLIFlagSpecs(cmd *cobra.Command) []CLIFlagSpec {
	specs := make([]CLIFlagSpec, 0)
	seen := map[string]bool{}
	add := func(set *pflag.FlagSet, inherited bool) {
		if set == nil {
			return
		}
		set.VisitAll(func(f *pflag.Flag) {
			if f == nil || f.Hidden || f.Name == "help" || (f.Shorthand == "h" && f.Name == "help") {
				return
			}
			if seen[f.Name] {
				return
			}
			seen[f.Name] = true
			flagType := ""
			if f.Value != nil {
				flagType = f.Value.Type()
			}
			specs = append(specs, CLIFlagSpec{
				Name:        f.Name,
				Shorthand:   f.Shorthand,
				Type:        flagType,
				Default:     f.DefValue,
				Description: f.Usage,
				Inherited:   inherited,
			})
		})
	}
	add(cmd.LocalFlags(), false)
	add(cmd.InheritedFlags(), true)
	sort.SliceStable(specs, func(i, j int) bool {
		if specs[i].Inherited != specs[j].Inherited {
			return !specs[i].Inherited
		}
		return specs[i].Name < specs[j].Name
	})
	return specs
}

func buildSampleFlags(slug string, flags []CLIFlagSpec) map[string]string {
	available := make(map[string]bool, len(flags))
	for _, flag := range flags {
		available[flag.Name] = true
	}
	sample := map[string]string{}
	if available["format"] && slug != "setup" {
		sample["format"] = "md"
	}
	for name, value := range sampleFlagValues[slug] {
		if available[name] {
			sample[name] = value
		}
	}
	return sample
}

func fallbackSampleOutput(cmd *cobra.Command) string {
	path := strings.TrimSpace(cmd.CommandPath())
	short := strings.TrimSpace(cmd.Short)
	if short == "" {
		short = "Command completed successfully."
	}
	return strings.Join([]string{
		"$ " + path,
		short,
		"status: ok",
		"format: md",
		"completed successfully",
	}, "\n")
}

func cloneStringMap(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func visibleCommands(parent *cobra.Command) []*cobra.Command {
	var commands []*cobra.Command
	for _, cmd := range parent.Commands() {
		if !isVisibleCommand(cmd) {
			continue
		}
		commands = append(commands, cmd)
	}
	sort.Slice(commands, func(i, j int) bool {
		return commands[i].Name() < commands[j].Name()
	})
	return commands
}

func isVisibleCommand(cmd *cobra.Command) bool {
	if cmd == nil || cmd.Hidden {
		return false
	}
	name := cmd.Name()
	switch name {
	case "help", "completion":
		return false
	}
	return !strings.HasPrefix(name, "__")
}

func renderIndexPage(root *cobra.Command, commands []*cobra.Command) ([]byte, error) {
	var b strings.Builder
	writeFrontmatter(&b, "CLI Reference", "Auto-generated command reference for the osdi CLI.")
	b.WriteString("Auto-generated reference for the `osdi` CLI, generated from the Cobra command tree in `cmd/osdi`. Regenerate it with `mise run docs:gen` and verify drift with `mise run docs:gen:check`.\n\n")
	b.WriteString("Unless noted otherwise, commands support dual-mode output with `--format md|json|jsonl|human` and optional `--max-chars` truncation for LLM context budgets.\n\n")

	b.WriteString("## Commands\n\n")
	b.WriteString("| Command | Description |\n")
	b.WriteString("| --- | --- |\n")
	for _, cmd := range commands {
		name := cmd.Name()
		fmt.Fprintf(&b, "| [`osdi %s`](./%s) | %s |\n", name, name, escapeTableCell(cmd.Short))
	}

	b.WriteString("\n## Global Flags\n\n")
	flags := persistentFlags(root)
	if len(flags) == 0 {
		b.WriteString("This CLI has no global flags.\n")
	} else {
		renderFlagsTable(&b, flags)
	}
	return []byte(b.String()), nil
}

func renderMetaJSON(pages []string) ([]byte, error) {
	meta := struct {
		Title string   `json:"title"`
		Pages []string `json:"pages"`
	}{
		Title: "CLI Reference",
		Pages: pages,
	}
	data, err := json.MarshalIndent(meta, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("encode CLI reference meta.json: %w", err)
	}
	return append(data, '\n'), nil
}

func renderCommandPage(cmd *cobra.Command) []byte {
	var b strings.Builder
	writeFrontmatter(&b, "osdi "+cmd.Name(), cmd.Short)

	description := strings.TrimSpace(cmd.Long)
	if description != "" && description != strings.TrimSpace(cmd.Short) {
		b.WriteString(escapeMDXProse(description))
		b.WriteString("\n\n")
	}

	b.WriteString("## Usage\n\n")
	writeUsageBlock(&b, cmd)

	b.WriteString("\n## Flags\n\n")
	flags := commandFlags(cmd)
	if len(flags) == 0 {
		b.WriteString("This command has no command-specific flags.\n")
	} else {
		renderFlagsTable(&b, flags)
	}

	for _, sub := range visibleCommands(cmd) {
		renderSubcommandSection(&b, sub)
	}
	return []byte(b.String())
}

func renderSubcommandSection(b *strings.Builder, sub *cobra.Command) {
	fmt.Fprintf(b, "\n## %s\n\n", sub.CommandPath())
	subDescription := strings.TrimSpace(sub.Long)
	if subDescription == "" {
		subDescription = strings.TrimSpace(sub.Short)
	}
	if subDescription != "" {
		b.WriteString(escapeMDXProse(subDescription))
		b.WriteString("\n\n")
	}
	b.WriteString("### Usage\n\n")
	writeUsageBlock(b, sub)
	b.WriteString("\n### Flags\n\n")
	subFlags := commandFlags(sub)
	if len(subFlags) == 0 {
		b.WriteString("This command has no command-specific flags.\n")
	} else {
		renderFlagsTable(b, subFlags)
	}
	for _, child := range visibleCommands(sub) {
		renderSubcommandSection(b, child)
	}
}

func writeFrontmatter(b *strings.Builder, title, description string) {
	b.WriteString("---\n")
	fmt.Fprintf(b, "title: %s\n", strconv.Quote(title))
	fmt.Fprintf(b, "description: %s\n", strconv.Quote(description))
	b.WriteString("---\n\n")
}

func writeUsageBlock(b *strings.Builder, cmd *cobra.Command) {
	usage := strings.TrimSpace(cmd.UseLine())
	if len(commandFlags(cmd)) > 0 && !strings.Contains(usage, "[flags]") {
		usage += " [flags]"
	}
	b.WriteString("```bash\n")
	b.WriteString(usage)
	b.WriteString("\n```\n")
}

func persistentFlags(cmd *cobra.Command) []*pflag.Flag {
	flags := map[string]*pflag.Flag{}
	collectFlagSet(flags, cmd.PersistentFlags())
	return sortedFlags(flags)
}

func commandFlags(cmd *cobra.Command) []*pflag.Flag {
	flags := map[string]*pflag.Flag{}
	collectFlagSet(flags, cmd.NonInheritedFlags())
	for parent := cmd.Parent(); parent != nil && parent.Parent() != nil; parent = parent.Parent() {
		collectFlagSet(flags, parent.PersistentFlags())
	}
	return sortedFlags(flags)
}

func collectFlagSet(flags map[string]*pflag.Flag, set *pflag.FlagSet) {
	if set == nil {
		return
	}
	set.VisitAll(func(f *pflag.Flag) {
		if f == nil || f.Hidden || f.Name == "help" || (f.Shorthand == "h" && f.Name == "help") {
			return
		}
		if _, exists := flags[f.Name]; !exists {
			flags[f.Name] = f
		}
	})
}

func sortedFlags(flags map[string]*pflag.Flag) []*pflag.Flag {
	names := make([]string, 0, len(flags))
	for name := range flags {
		names = append(names, name)
	}
	sort.Strings(names)
	sorted := make([]*pflag.Flag, 0, len(names))
	for _, name := range names {
		sorted = append(sorted, flags[name])
	}
	return sorted
}

func renderFlagsTable(b *strings.Builder, flags []*pflag.Flag) {
	b.WriteString("| Flag | Shorthand | Default | Description |\n")
	b.WriteString("| --- | --- | --- | --- |\n")
	for _, f := range flags {
		shorthand := ""
		if f.Shorthand != "" {
			shorthand = "`-" + f.Shorthand + "`"
		}
		fmt.Fprintf(b, "| `--%s` | %s | %s | %s |\n",
			f.Name,
			shorthand,
			formatDefaultValue(f.DefValue),
			escapeTableCell(f.Usage),
		)
	}
}

func formatDefaultValue(def string) string {
	if def == "" {
		return "`\"\"`"
	}
	return "`" + escapeCodeCell(def) + "`"
}

func escapeCodeCell(s string) string {
	return strings.ReplaceAll(s, "|", "\\|")
}

// escapeMDXProse escapes JSX-sensitive characters in prose while leaving
// fenced code blocks untouched.
func escapeMDXProse(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	inFence := false
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		lines[i] = escapeMDXLine(line)
	}
	return strings.Join(lines, "\n")
}

var urlTemplatePlaceholder = regexp.MustCompile(`<[^<>\s]+>`)

// wrapURLTemplatePrefix wraps a URL template containing <...> placeholders in
// inline code so GFM autolinking never turns the escaped placeholder into a
// broken link (for example https://github.com/<org>).
func wrapURLTemplatePrefix(s string) (string, int) {
	if !strings.HasPrefix(s, "https://") &&
		!strings.HasPrefix(s, "http://") &&
		!strings.HasPrefix(s, "./") &&
		!strings.HasPrefix(s, "../") {
		return "", 0
	}
	end := 0
	for end < len(s) {
		c := s[end]
		switch c {
		case ' ', '\t', '\n', '\r', '`', ')', ']', '"', '\'':
			goto scanDone
		}
		end++
	}
scanDone:
	token := strings.TrimRight(s[:end], ".,;:")
	if token == "" || !urlTemplatePlaceholder.MatchString(token) {
		return "", 0
	}
	return "`" + token + "`", len(token)
}

// escapeMDXLine escapes <, >, { and } outside inline code spans so Astro's
// MDX parser never mistakes command placeholders for JSX or expressions. URL
// templates with <...> placeholders are wrapped in code spans first.
func escapeMDXLine(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		if s[i] == '`' {
			j := i
			for j < len(s) && s[j] == '`' {
				j++
			}
			run := s[i:j]
			if k := strings.Index(s[j:], run); k >= 0 {
				end := j + k + len(run)
				b.WriteString(s[i:end])
				i = end
				continue
			}
			b.WriteString(run)
			i = j
			continue
		}
		if wrapped, n := wrapURLTemplatePrefix(s[i:]); n > 0 {
			b.WriteString(wrapped)
			i += n
			continue
		}
		c := s[i]
		switch c {
		case '<':
			b.WriteString("&lt;")
		case '>':
			b.WriteString("&gt;")
		case '{':
			b.WriteString("&#123;")
		case '}':
			b.WriteString("&#125;")
		default:
			b.WriteByte(c)
		}
		i++
	}
	return b.String()
}

// escapeTableCell escapes MDX-sensitive characters and table column pipes.
func escapeTableCell(s string) string {
	normalized := strings.Join(strings.Fields(s), " ")
	escaped := escapeMDXLine(normalized)
	return strings.ReplaceAll(escaped, "|", "\\|")
}
