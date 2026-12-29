package dx

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spf13/cobra"

	osdicmd "github.com/xaclabs/osdi/cli/internal/cmd"
)

func TestRunDocsGenGeneratesPrunesAndChecks(t *testing.T) {
	root := t.TempDir()
	docsDir := filepath.Join(root, filepath.FromSlash(cliDocsDir))
	if err := os.MkdirAll(docsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(docsDir, "stale.mdx"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer
	if err := RunDocsGen(context.Background(), DocsGenOptions{Root: root, Stdout: &out}); err != nil {
		t.Fatalf("RunDocsGen generate: %v", err)
	}
	if _, err := os.Stat(filepath.Join(docsDir, "stale.mdx")); !os.IsNotExist(err) {
		t.Fatalf("stale.mdx should have been pruned, stat err=%v", err)
	}
	if !strings.Contains(out.String(), "Pruned") {
		t.Fatalf("expected prune output, got %q", out.String())
	}

	index, err := os.ReadFile(filepath.Join(docsDir, "index.mdx"))
	if err != nil {
		t.Fatal(err)
	}
	indexText := string(index)
	for _, want := range []string{
		`title: "CLI Reference"`,
		`description: "Auto-generated command reference for the osdi CLI."`,
		"mise run docs:gen",
		"--format md|json|jsonl|human",
		"--max-chars",
		"[`osdi init`](./init)",
		"## Global Flags",
		"`--endpoint`",
	} {
		if !strings.Contains(indexText, want) {
			t.Fatalf("index.mdx missing %q:\n%s", want, indexText)
		}
	}

	metaBytes, err := os.ReadFile(filepath.Join(docsDir, "meta.json"))
	if err != nil {
		t.Fatal(err)
	}
	var meta struct {
		Title string   `json:"title"`
		Pages []string `json:"pages"`
	}
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		t.Fatal(err)
	}
	if meta.Title != "CLI Reference" {
		t.Fatalf("meta title = %q", meta.Title)
	}
	if len(meta.Pages) < 2 || meta.Pages[0] != "index" {
		t.Fatalf("unexpected meta pages: %v", meta.Pages)
	}
	for i := 2; i < len(meta.Pages); i++ {
		if meta.Pages[i-1] >= meta.Pages[i] {
			t.Fatalf("meta pages not sorted: %v", meta.Pages)
		}
	}
	wantPages := map[string]bool{"init": false, "validate": false, "org": false, "plan": false, "apply": false, "llm-guide": false}
	for _, p := range meta.Pages[1:] {
		if _, ok := wantPages[p]; ok {
			wantPages[p] = true
		}
	}
	for page, seen := range wantPages {
		if !seen {
			t.Fatalf("meta pages missing %q: %v", page, meta.Pages)
		}
	}

	for _, removed := range []string{"compile.mdx", "config.mdx"} {
		if _, err := os.Stat(filepath.Join(docsDir, removed)); !os.IsNotExist(err) {
			t.Fatalf("%s should not be generated, stat err=%v", removed, err)
		}
	}

	org, err := os.ReadFile(filepath.Join(docsDir, "org.mdx"))
	if err != nil {
		t.Fatal(err)
	}
	orgText := string(org)
	if !strings.Contains(orgText, "## osdi org info") {
		t.Fatalf("org.mdx missing org info section:\n%s", orgText)
	}
	infoSection := orgText[strings.Index(orgText, "## osdi org info"):]
	if !strings.Contains(infoSection, "`--org`") {
		t.Fatalf("org info section missing inherited --org flag:\n%s", infoSection)
	}

	// Second generation is a no-op.
	out.Reset()
	if err := RunDocsGen(context.Background(), DocsGenOptions{Root: root, Stdout: &out}); err != nil {
		t.Fatalf("RunDocsGen second generate: %v", err)
	}
	if !strings.Contains(out.String(), "already up to date") {
		t.Fatalf("expected no-op output, got %q", out.String())
	}

	// Check mode passes on clean output.
	out.Reset()
	if err := RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out}); err != nil {
		t.Fatalf("RunDocsGen check should pass: %v", err)
	}
	if !strings.Contains(out.String(), "up to date") {
		t.Fatalf("check output unexpected: %q", out.String())
	}

	// Modified file drift.
	initPath := filepath.Join(docsDir, "init.mdx")
	originalInit, err := os.ReadFile(initPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(initPath, []byte("modified\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	errOut := &bytes.Buffer{}
	err = RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out, Stderr: errOut})
	if err == nil {
		t.Fatal("expected drift error for modified file")
	}
	if !strings.Contains(err.Error(), "mise run docs:gen") || !strings.Contains(err.Error(), "init.mdx") {
		t.Fatalf("drift error not actionable: %v", err)
	}
	if !strings.Contains(errOut.String(), "init.mdx") {
		t.Fatalf("drift stderr missing filename: %q", errOut.String())
	}
	if err := os.WriteFile(initPath, originalInit, 0o644); err != nil {
		t.Fatal(err)
	}

	// Missing file drift.
	if err := os.Remove(initPath); err != nil {
		t.Fatal(err)
	}
	err = RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out, Stderr: errOut})
	if err == nil || !strings.Contains(err.Error(), "missing") {
		t.Fatalf("expected missing file drift error, got %v", err)
	}
	if err := os.WriteFile(initPath, originalInit, 0o644); err != nil {
		t.Fatal(err)
	}

	// Unexpected extra .mdx drift.
	if err := os.WriteFile(filepath.Join(docsDir, "extra.mdx"), []byte("extra"), 0o644); err != nil {
		t.Fatal(err)
	}
	err = RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out, Stderr: errOut})
	if err == nil || !strings.Contains(err.Error(), "extra.mdx") {
		t.Fatalf("expected extra file drift error, got %v", err)
	}
}

func TestGenerateCLISpecStructureAndMappings(t *testing.T) {
	first, err := GenerateCLISpec(osdicmd.NewRootCmd())
	if err != nil {
		t.Fatalf("GenerateCLISpec: %v", err)
	}
	second, err := GenerateCLISpec(osdicmd.NewRootCmd())
	if err != nil {
		t.Fatalf("GenerateCLISpec second: %v", err)
	}
	if !bytes.Equal(first, second) {
		t.Fatal("GenerateCLISpec is not deterministic")
	}
	if !bytes.HasSuffix(first, []byte("\n")) {
		t.Fatal("cli-spec.json must end with a trailing newline")
	}
	if !bytes.Contains(first, []byte("\n  \"commands\": [")) {
		t.Fatal("cli-spec.json must be indented with two spaces")
	}

	var spec CLISpecFile
	if err := json.Unmarshal(first, &spec); err != nil {
		t.Fatalf("unmarshal cli-spec.json: %v", err)
	}
	if spec.Version != 1 {
		t.Fatalf("spec version = %d, want 1", spec.Version)
	}
	wantSlugs := []string{
		"apply", "backfill", "context", "contributor",
		"contributors", "discord", "discussions", "events", "health", "import", "init",
		"issues", "llm-guide", "org", "plan", "prs", "search", "setup",
		"triage", "tui", "validate",
	}
	if len(spec.Commands) != len(wantSlugs) {
		t.Fatalf("got %d commands, want %d", len(spec.Commands), len(wantSlugs))
	}
	bySlug := map[string]CLICommandSpec{}
	for i, cmd := range spec.Commands {
		if cmd.Slug != wantSlugs[i] {
			t.Fatalf("command[%d].slug = %q, want %q (commands must be sorted by slug)", i, cmd.Slug, wantSlugs[i])
		}
		bySlug[cmd.Slug] = cmd
		switch cmd.Category {
		case "governance", "query", "ops":
		default:
			t.Fatalf("%s has invalid category %q", cmd.Slug, cmd.Category)
		}
		switch cmd.Safety {
		case "read-only", "local-write", "network-write":
		default:
			t.Fatalf("%s has invalid safety %q", cmd.Slug, cmd.Safety)
		}
		switch cmd.Mode {
		case "live-api", "sandbox":
		default:
			t.Fatalf("%s has invalid mode %q", cmd.Slug, cmd.Mode)
		}
		if cmd.Args == nil || cmd.Flags == nil || cmd.SampleFlags == nil {
			t.Fatalf("%s must encode empty args/flags/sampleFlags as JSON objects/arrays, not null", cmd.Slug)
		}
		if cmd.Path == "" || cmd.Use == "" || cmd.Short == "" || cmd.Long == "" {
			t.Fatalf("%s has incomplete metadata: %+v", cmd.Slug, cmd)
		}
		if strings.Contains(cmd.SampleOutput, "\x1b") {
			t.Fatalf("%s sampleOutput contains ANSI escapes", cmd.Slug)
		}
		if strings.TrimSpace(cmd.SampleOutput) == "" {
			t.Fatalf("%s sampleOutput is empty", cmd.Slug)
		}
		for j, flag := range cmd.Flags {
			if flag.Name == "help" {
				t.Fatalf("%s exposes help flag", cmd.Slug)
			}
			if j > 0 {
				prev := cmd.Flags[j-1]
				if prev.Inherited && !flag.Inherited {
					t.Fatalf("%s flags not sorted by inherited first: %+v", cmd.Slug, cmd.Flags)
				}
				if prev.Inherited == flag.Inherited && prev.Name >= flag.Name {
					t.Fatalf("%s flags not sorted by name: %+v", cmd.Slug, cmd.Flags)
				}
			}
		}
		if cmd.Mode == "sandbox" {
			if cmd.API != nil {
				t.Fatalf("%s sandbox command must omit api: %+v", cmd.Slug, cmd.API)
			}
			lines := strings.Split(cmd.SampleOutput, "\n")
			if len(lines) < 5 || len(lines) > 10 {
				t.Fatalf("%s sandbox sampleOutput has %d lines, want 5-10", cmd.Slug, len(lines))
			}
		}
	}

	type apiWant struct {
		path        string
		queryArg    string
		pathArg     string
		fixedParams map[string]string
	}
	wantAPI := map[string]apiWant{
		"search":       {path: "/api/v1/threads", queryArg: "q"},
		"prs":          {path: "/api/v1/threads", fixedParams: map[string]string{"kind": "pr"}},
		"issues":       {path: "/api/v1/threads", fixedParams: map[string]string{"kind": "issue"}},
		"discussions":  {path: "/api/v1/threads", fixedParams: map[string]string{"kind": "discussion"}},
		"discord":      {path: "/api/v1/threads", fixedParams: map[string]string{"kind": "discord_post"}},
		"context":      {path: "/api/v1/context", queryArg: "uri"},
		"triage":       {path: "/api/v1/triage"},
		"events":       {path: "/api/v1/events"},
		"contributors": {path: "/api/v1/contributors"},
		"contributor":  {path: "/api/v1/contributors/{login}", pathArg: "login"},
		"health":       {path: "/api/v1/health"},
	}
	liveCount := 0
	for slug, cmd := range bySlug {
		if cmd.Mode == "live-api" {
			liveCount++
			want, ok := wantAPI[slug]
			if !ok {
				t.Fatalf("unexpected live-api command %q", slug)
			}
			if cmd.API == nil || cmd.API.Method != "GET" {
				t.Fatalf("%s missing GET api mapping: %+v", slug, cmd.API)
			}
			if cmd.API.Path != want.path || cmd.API.QueryArg != want.queryArg || cmd.API.PathArg != want.pathArg {
				t.Fatalf("%s api = %+v, want path=%q queryArg=%q pathArg=%q", slug, cmd.API, want.path, want.queryArg, want.pathArg)
			}
			if len(cmd.API.FixedParams) != len(want.fixedParams) {
				t.Fatalf("%s fixedParams = %v, want %v", slug, cmd.API.FixedParams, want.fixedParams)
			}
			for k, v := range want.fixedParams {
				if cmd.API.FixedParams[k] != v {
					t.Fatalf("%s fixedParams[%q] = %q, want %q", slug, k, cmd.API.FixedParams[k], v)
				}
			}
		}
	}
	if liveCount != len(wantAPI) {
		t.Fatalf("got %d live-api commands, want %d", liveCount, len(wantAPI))
	}

	search := bySlug["search"]
	if search.Category != "query" || search.Safety != "read-only" || search.Mode != "live-api" {
		t.Fatalf("search classification = %s/%s/%s", search.Category, search.Safety, search.Mode)
	}
	if len(search.Args) != 1 || search.Args[0] != (CLIArgSpec{Name: "query", Required: true, Placeholder: "scheduler timeout"}) {
		t.Fatalf("search args = %+v", search.Args)
	}
	if got := search.SampleArgs; len(got) != 1 || got[0] != "scheduler timeout" {
		t.Fatalf("search sampleArgs = %v", got)
	}
	if search.SampleFlags["org"] != "acme-core" || search.SampleFlags["format"] != "md" {
		t.Fatalf("search sampleFlags = %v", search.SampleFlags)
	}
	if !hasFlag(search.Flags, "org", false) || !hasFlag(search.Flags, "format", true) {
		t.Fatalf("search flags = %+v", search.Flags)
	}

	contextCmd := bySlug["context"]
	if len(contextCmd.Args) != 1 || contextCmd.Args[0] != (CLIArgSpec{Name: "uri", Required: true, Placeholder: "gh:acme-core/engine#42"}) {
		t.Fatalf("context args = %+v", contextCmd.Args)
	}
	contributorCmd := bySlug["contributor"]
	if len(contributorCmd.Args) != 1 || contributorCmd.Args[0] != (CLIArgSpec{Name: "login", Required: true, Placeholder: "alice-gh"}) {
		t.Fatalf("contributor args = %+v", contributorCmd.Args)
	}

	checks := []struct {
		slug, category, safety string
	}{
		{"init", "governance", "local-write"},
		{"validate", "governance", "read-only"},
		{"plan", "governance", "read-only"},
		{"apply", "governance", "network-write"},
		{"llm-guide", "query", "read-only"},
		{"setup", "ops", "network-write"},
		{"backfill", "ops", "network-write"},
		{"tui", "ops", "read-only"},
	}
	for _, tc := range checks {
		cmd := bySlug[tc.slug]
		if cmd.Category != tc.category || cmd.Safety != tc.safety {
			t.Fatalf("%s = %s/%s, want %s/%s", tc.slug, cmd.Category, cmd.Safety, tc.category, tc.safety)
		}
	}
}

func hasFlag(flags []CLIFlagSpec, name string, inherited bool) bool {
	for _, f := range flags {
		if f.Name == name {
			return f.Inherited == inherited
		}
	}
	return false
}

func TestGenerateCLISpecSyntheticDefaults(t *testing.T) {
	root := &cobra.Command{Use: "osdi", Short: "Root"}
	root.PersistentFlags().String("format", "", "Output format")
	hidden := &cobra.Command{Use: "hidden", Short: "Hidden", Hidden: true}
	help := &cobra.Command{Use: "help", Short: "Help"}
	cmd := &cobra.Command{
		Use:   "mystery [target]",
		Short: "A synthetic command",
	}
	cmd.Flags().BoolP("loud", "l", false, "Be loud")
	root.AddCommand(cmd, hidden, help)

	data, err := GenerateCLISpec(root)
	if err != nil {
		t.Fatalf("GenerateCLISpec: %v", err)
	}
	var spec CLISpecFile
	if err := json.Unmarshal(data, &spec); err != nil {
		t.Fatal(err)
	}
	if len(spec.Commands) != 1 {
		t.Fatalf("commands = %+v", spec.Commands)
	}
	got := spec.Commands[0]
	if got.Slug != "mystery" || got.Category != "ops" || got.Safety != "read-only" || got.Mode != "sandbox" || got.API != nil {
		t.Fatalf("unexpected synthetic defaults: %+v", got)
	}
	if len(got.Args) != 1 || got.Args[0].Name != "target" || got.Args[0].Required {
		t.Fatalf("synthetic args = %+v", got.Args)
	}
	if len(got.Flags) != 2 || got.Flags[0].Name != "loud" || got.Flags[0].Inherited || got.Flags[1].Name != "format" || !got.Flags[1].Inherited {
		t.Fatalf("synthetic flags = %+v", got.Flags)
	}
	if strings.Contains(got.SampleOutput, "\x1b") || strings.TrimSpace(got.SampleOutput) == "" {
		t.Fatalf("synthetic sampleOutput = %q", got.SampleOutput)
	}
}

func TestRunDocsGenChecksCLISpecDrift(t *testing.T) {
	root := t.TempDir()
	var out, errOut bytes.Buffer
	if err := RunDocsGen(context.Background(), DocsGenOptions{Root: root, Stdout: &out, Stderr: &errOut}); err != nil {
		t.Fatalf("RunDocsGen: %v", err)
	}
	if !strings.Contains(out.String(), cliSpecPath) {
		t.Fatalf("generate output should name %s: %q", cliSpecPath, out.String())
	}
	specPath := filepath.Join(root, filepath.FromSlash(cliSpecPath))
	original, err := os.ReadFile(specPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out, Stderr: &errOut}); err != nil {
		t.Fatalf("check should pass: %v", err)
	}

	if err := os.WriteFile(specPath, []byte(`{"version":1,"commands":[]}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	errOut.Reset()
	err = RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out, Stderr: &errOut})
	if err == nil {
		t.Fatal("expected drift error for modified cli-spec.json")
	}
	if !strings.Contains(err.Error(), "mise run docs:gen") || !strings.Contains(err.Error(), "cli-spec.json") {
		t.Fatalf("drift error not actionable: %v", err)
	}
	if !strings.Contains(errOut.String(), "cli-spec.json") {
		t.Fatalf("drift stderr missing cli-spec.json: %q", errOut.String())
	}

	if err := os.WriteFile(specPath, original, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(specPath); err != nil {
		t.Fatal(err)
	}
	err = RunDocsGen(context.Background(), DocsGenOptions{Root: root, Check: true, Stdout: &out, Stderr: &errOut})
	if err == nil || !strings.Contains(err.Error(), "missing") || !strings.Contains(err.Error(), "cli-spec.json") {
		t.Fatalf("expected missing cli-spec.json drift error, got %v", err)
	}
	if err := os.WriteFile(specPath, original, 0o644); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := RunDocsGen(context.Background(), DocsGenOptions{Root: root, Stdout: &out}); err != nil {
		t.Fatalf("regenerate after restore: %v", err)
	}
	if !strings.Contains(out.String(), "already up to date") {
		t.Fatalf("expected no-op regenerate, got %q", out.String())
	}
}

func TestEscapeMDXLinePreservesInlineCode(t *testing.T) {
	got := escapeMDXLine("Use `<org>` and <dir> {value} | pipe")
	want := "Use `<org>` and &lt;dir&gt; &#123;value&#125; | pipe"
	if got != want {
		t.Fatalf("escapeMDXLine = %q, want %q", got, want)
	}
	cell := escapeTableCell("Path <org>/.osdi | {x}")
	wantCell := "Path &lt;org&gt;/.osdi \\| &#123;x&#125;"
	if cell != wantCell {
		t.Fatalf("escapeTableCell = %q, want %q", cell, wantCell)
	}
}

func TestEscapeMDXLineWrapsURLTemplates(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{
			in:   "Organization website URL (default: https://github.com/<org>)",
			want: "Organization website URL (default: `https://github.com/<org>`)",
		},
		{
			in:   "Public OSDI endpoint URL (default: https://<domain> for cloudflare, else https://osdi.example.com)",
			want: "Public OSDI endpoint URL (default: `https://<domain>` for cloudflare, else https://osdi.example.com)",
		},
		{
			in:   "Target directory (default: ./<org>/.osdi)",
			want: "Target directory (default: `./<org>/.osdi`)",
		},
	}
	for _, tc := range cases {
		got := escapeMDXLine(tc.in)
		if got != tc.want {
			t.Fatalf("escapeMDXLine(%q) = %q, want %q", tc.in, got, tc.want)
		}
		if strings.Contains(got, "&lt;") {
			t.Fatalf("escapeMDXLine(%q) left an escaped placeholder outside code: %q", tc.in, got)
		}
	}
}

func TestGeneratedDocsMDXSafetyAndSyntheticTree(t *testing.T) {
	root := &cobra.Command{Use: "osdi", Short: "Root"}
	root.PersistentFlags().String("format", "", "Output format: md|json")
	parent := &cobra.Command{
		Use:   "parent",
		Short: "Parent <short> with | pipe",
		Long:  "Parent prose with <placeholders>, {braces}, and `inline <code>`.\n\n```bash\nosdi <raw>\n```",
	}
	parent.Flags().StringP("out", "o", "file.txt", "Output path for <file>")
	child := &cobra.Command{
		Use:   "child [name]",
		Short: "Child command",
		Long:  "Child description with <name> and {x}.",
	}
	child.Flags().Bool("force", false, "Overwrite | existing")
	hidden := &cobra.Command{Use: "hidden", Short: "Hidden", Hidden: true}
	help := &cobra.Command{Use: "help", Short: "Help"}
	parent.AddCommand(child, hidden, help)
	root.AddCommand(parent)

	files, err := GenerateDocs(root)
	if err != nil {
		t.Fatalf("GenerateDocs: %v", err)
	}
	if _, ok := files["hidden.mdx"]; ok {
		t.Fatal("hidden command should not be generated")
	}
	if _, ok := files["help.mdx"]; ok {
		t.Fatal("built-in help command should not be generated")
	}
	page := string(files["parent.mdx"])
	for _, want := range []string{
		`title: "osdi parent"`,
		`description: "Parent <short> with | pipe"`,
		`Parent prose with &lt;placeholders&gt;, &#123;braces&#125;, and ` + "`inline <code>`" + `.`,
		"## osdi parent child",
		"`--force`",
		"Overwrite \\| existing",
		"`--out`",
	} {
		if !strings.Contains(page, want) {
			t.Fatalf("parent.mdx missing %q:\n%s", want, page)
		}
	}
	// Parent's own page includes its persistent/own flags but not global root flags.
	topFlags := page[strings.Index(page, "## Flags"):strings.Index(page, "\n## osdi parent child")]
	if strings.Contains(topFlags, "`--format`") {
		t.Fatalf("global root flag should not be repeated in command flags table:\n%s", topFlags)
	}
	index := string(files["index.mdx"])
	if !strings.Contains(index, "Parent &lt;short&gt; with \\| pipe") {
		t.Fatalf("index table cell not escaped:\n%s", index)
	}

	// Verify every real generated page keeps raw <, >, {, } out of MDX prose.
	realFiles, err := GenerateDocs(osdicmd.NewRootCmd())
	if err != nil {
		t.Fatalf("GenerateDocs(real): %v", err)
	}
	for name, data := range realFiles {
		if !strings.HasSuffix(name, ".mdx") {
			continue
		}
		assertMDXSafe(t, name, string(data))
	}

	initPage := string(realFiles["init.mdx"])
	if !strings.Contains(initPage, "`https://github.com/<org>`") {
		t.Fatalf("init.mdx should wrap the --website URL template in inline code:\n%s", initPage)
	}
	if strings.Contains(initPage, "https://github.com/&lt;org") || strings.Contains(initPage, "github.com/&lt;org") {
		t.Fatalf("init.mdx still contains an escaped URL placeholder:\n%s", initPage)
	}
	if !strings.Contains(initPage, "`./<org>/.osdi`") {
		t.Fatalf("init.mdx should wrap the --dir path template in inline code:\n%s", initPage)
	}
}

func assertMDXSafe(t *testing.T, name, content string) {
	t.Helper()
	lines := strings.Split(content, "\n")
	inFrontmatter := false
	inFence := false
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if i == 0 && trimmed == "---" {
			inFrontmatter = true
			continue
		}
		if inFrontmatter {
			if trimmed == "---" {
				inFrontmatter = false
				continue
			}
			if strings.HasPrefix(trimmed, "title:") || strings.HasPrefix(trimmed, "description:") {
				value := strings.TrimSpace(strings.SplitN(trimmed, ":", 2)[1])
				if !strings.HasPrefix(value, `"`) || !strings.HasSuffix(value, `"`) {
					t.Fatalf("%s:%d frontmatter value must be double-quoted: %s", name, i+1, line)
				}
			}
			continue
		}
		if strings.HasPrefix(trimmed, "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		// Strip inline code spans before scanning for raw JSX/expression chars.
		stripped := stripInlineCode(line)
		for j := 0; j < len(stripped); j++ {
			c := stripped[j]
			if c == '<' || c == '>' || c == '{' || c == '}' {
				if j > 0 && stripped[j-1] == '\\' {
					continue
				}
				t.Fatalf("%s:%d contains raw MDX-sensitive %q outside code: %s", name, i+1, string(c), line)
			}
		}
	}
}

func stripInlineCode(line string) string {
	var b strings.Builder
	for i := 0; i < len(line); {
		if line[i] == '`' {
			j := i
			for j < len(line) && line[j] == '`' {
				j++
			}
			run := line[i:j]
			if k := strings.Index(line[j:], run); k >= 0 {
				i = j + k + len(run)
				continue
			}
		}
		b.WriteByte(line[i])
		i++
	}
	return b.String()
}
