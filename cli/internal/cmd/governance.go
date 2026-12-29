package cmd

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/spf13/cobra"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/github"
	"github.com/xaclabs/osdi/cli/internal/output"
	"github.com/xaclabs/osdi/cli/internal/reconcile"
)

func compileForGovernance(dir string) (*osdiconfig.IR, error) {
	return osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CompiledAt: time.Now()})
}

func githubClientFor(cmd *cobra.Command) (*github.Client, error) {
	auth, err := github.ResolveAuthToken(flagString(cmd, "token"))
	if err != nil {
		return nil, err
	}
	baseURL := strings.TrimSpace(os.Getenv("GITHUB_API_URL"))
	client := github.NewClient(auth.Token, baseURL)
	return client, nil
}

func managedTargetsFor(ir *osdiconfig.IR) github.ManagedTargets {
	targets := github.ManagedTargets{
		IncludeOrgMember: ir.Organization.ManageOrgMembers,
		RepoRulesets:     map[string][]string{},
	}
	for _, r := range ir.Repos {
		targets.Repos = append(targets.Repos, r.Name)
		if len(r.Rulesets) > 0 {
			names := make([]string, 0, len(r.Rulesets))
			for _, rs := range r.Rulesets {
				names = append(names, rs.Name)
			}
			targets.RepoRulesets[strings.ToLower(r.Name)] = names
		}
	}
	for _, g := range ir.Groups {
		if g.GitHubTeam != nil {
			targets.Teams = append(targets.Teams, g.GitHubTeam.Slug)
		}
	}
	return targets
}

func filterPlanTargets(cmd *cobra.Command, plan *reconcile.Plan) (*reconcile.Plan, error) {
	targets, err := cmd.Flags().GetStringSlice("target")
	if err != nil {
		return nil, err
	}
	if len(targets) == 0 {
		return plan, nil
	}
	return plan.FilterTargets(targets)
}

// livePlanFor compiles OSDI YAML and reads live GitHub state without requiring
// write scopes, so read-only tokens can run `osdi plan`.
func livePlanFor(ctx context.Context, cmd *cobra.Command) (*osdiconfig.IR, *reconcile.Plan, *github.Client, error) {
	return compileAndReadLive(ctx, cmd, false)
}

func compileAndReadLive(ctx context.Context, cmd *cobra.Command, checkScopes bool) (*osdiconfig.IR, *reconcile.Plan, *github.Client, error) {
	dir := resolveDir(cmd, nil)
	ir, err := compileForGovernance(dir)
	if err != nil {
		return nil, nil, nil, err
	}
	client, err := githubClientFor(cmd)
	if err != nil {
		return nil, nil, nil, err
	}
	if checkScopes {
		if err := client.CheckScopes(ctx); err != nil {
			return nil, nil, nil, err
		}
	}
	live, err := client.ReadLiveState(ctx, ir.GitHubOrg, managedTargetsFor(ir))
	if err != nil {
		return nil, nil, nil, err
	}
	return ir, reconcile.Compute(ir, live), client, nil
}

func runGitIn(dir string, args ...string) ([]byte, error) {
	fullArgs := append([]string{"-C", dir}, args...)
	cmd := exec.Command("git", fullArgs...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, fmt.Errorf("%s", msg)
	}
	return out, nil
}

func skipBaseYAMLPath(rel string) bool {
	for _, part := range strings.Split(filepath.ToSlash(rel), "/") {
		if part == "" || part == "." {
			continue
		}
		if strings.HasPrefix(part, ".") || part == "infra" || part == "terraform" || part == "node_modules" {
			return true
		}
	}
	return false
}

// loadBaseIR compiles the base configuration for offline semantic config diff.
// --base may be an existing directory on disk or a git ref resolved relative
// to the repository containing dir. When the ref has no YAML files under that
// subdirectory, it returns nil IR plus an informative warning.
func loadBaseIR(dir, base string) (*osdiconfig.IR, string, error) {
	base = strings.TrimSpace(base)
	if info, err := os.Stat(base); err == nil && info.IsDir() {
		ir, err := compileForGovernance(base)
		if err != nil {
			return nil, "", err
		}
		return ir, "", nil
	}

	rootBytes, err := runGitIn(dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return nil, "", fmt.Errorf("resolve base %q: directory does not exist and %q is not inside a git repository: %w", base, dir, err)
	}
	repoRoot := strings.TrimSpace(string(rootBytes))
	if _, err := runGitIn(repoRoot, "rev-parse", "--verify", base+"^{commit}"); err != nil {
		return nil, "", fmt.Errorf("base git ref %q not found: %w", base, err)
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return nil, "", err
	}
	relSubdir, err := filepath.Rel(repoRoot, absDir)
	if err != nil || relSubdir == ".." || strings.HasPrefix(relSubdir, ".."+string(filepath.Separator)) {
		return nil, "", fmt.Errorf("directory %q is outside git repository %q", dir, repoRoot)
	}
	relSubdir = filepath.ToSlash(relSubdir)
	prefix := ""
	if relSubdir != "." && relSubdir != "" {
		prefix = strings.TrimSuffix(relSubdir, "/") + "/"
	}

	listArgs := []string{"ls-tree", "-r", "--name-only", base}
	if relSubdir != "" {
		listArgs = append(listArgs, "--", relSubdir)
	}
	listOut, err := runGitIn(repoRoot, listArgs...)
	if err != nil {
		return nil, "", fmt.Errorf("list base files at %q: %w", base, err)
	}
	var files []string
	for _, raw := range strings.Split(string(listOut), "\n") {
		path := strings.TrimSpace(raw)
		if path == "" {
			continue
		}
		if prefix != "" && !strings.HasPrefix(path, prefix) {
			continue
		}
		ext := strings.ToLower(filepath.Ext(path))
		if ext != ".yaml" && ext != ".yml" {
			continue
		}
		rel := path
		if prefix != "" {
			rel = strings.TrimPrefix(path, prefix)
		}
		if skipBaseYAMLPath(rel) {
			continue
		}
		files = append(files, path)
	}
	if len(files) == 0 {
		location := relSubdir
		if location == "" {
			location = "."
		}
		warning := fmt.Sprintf("base ref %q has no OSDI YAML files under %q; treating base configuration as empty", base, location)
		return nil, warning, nil
	}

	tmpDir, err := os.MkdirTemp("", "osdi-base-*")
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = os.RemoveAll(tmpDir) }()
	for _, path := range files {
		data, err := runGitIn(repoRoot, "show", base+":"+path)
		if err != nil {
			return nil, "", fmt.Errorf("read %s at %q: %w", path, base, err)
		}
		rel := path
		if prefix != "" {
			rel = strings.TrimPrefix(path, prefix)
		}
		dest := filepath.Join(tmpDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return nil, "", err
		}
		if err := os.WriteFile(dest, data, 0o644); err != nil {
			return nil, "", err
		}
	}
	ir, err := compileForGovernance(tmpDir)
	if err != nil {
		return nil, "", err
	}
	return ir, "", nil
}

func newPlanCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "plan",
		Short: "Read-only live diff between OSDI YAML and GitHub (never modifies GitHub)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			refresh := flagBool(cmd, "refresh")
			base := strings.TrimSpace(flagString(cmd, "base"))
			if !refresh && base == "" {
				return fmt.Errorf("--refresh=false requires --base <git-ref-or-dir>")
			}
			if refresh && base != "" {
				return fmt.Errorf("--base can only be used with --refresh=false")
			}
			var plan *reconcile.Plan
			if refresh {
				ctx := context.Background()
				_, livePlan, _, err := livePlanFor(ctx, cmd)
				if err != nil {
					return err
				}
				plan = livePlan
			} else {
				dir := resolveDir(cmd, nil)
				headIR, err := compileForGovernance(dir)
				if err != nil {
					return err
				}
				baseIR, warning, err := loadBaseIR(dir, base)
				if err != nil {
					return err
				}
				plan = reconcile.ComputeConfigDiff(baseIR, headIR)
				if warning != "" {
					plan.Warnings = append(plan.Warnings, warning)
				}
			}
			var err error
			plan, err = filterPlanTargets(cmd, plan)
			if err != nil {
				return err
			}
			format := strings.ToLower(strings.TrimSpace(flagString(cmd, "format")))
			out := cmd.OutOrStdout()
			tty := output.IsTTY(out)
			switch format {
			case "", "human", "text", "table":
				if format == "" && !tty {
					if err := output.Emit(out, plan, reconcile.RenderMarkdown(plan), output.Options{
						Format:   "md",
						MaxChars: flagInt(cmd, "max-chars"),
						TTY:      false,
					}); err != nil {
						return err
					}
					break
				}
				color := tty
				text := reconcile.RenderTree(plan, color)
				if maxChars := flagInt(cmd, "max-chars"); maxChars > 0 && !color {
					text = output.Truncate(text, maxChars)
				}
				if !strings.HasSuffix(text, "\n") {
					text += "\n"
				}
				if _, err := fmt.Fprint(out, text); err != nil {
					return err
				}
			case "md", "markdown", "json", "jsonl", "ndjson":
				normalized := format
				switch format {
				case "markdown":
					normalized = "md"
				case "ndjson":
					normalized = "jsonl"
				}
				payload := any(plan)
				if normalized == "jsonl" {
					payload = plan.Actions
				}
				if err := output.Emit(out, payload, reconcile.RenderMarkdown(plan), output.Options{
					Format:   normalized,
					MaxChars: flagInt(cmd, "max-chars"),
					TTY:      false,
				}); err != nil {
					return err
				}
			default:
				return fmt.Errorf("unsupported --format %q (expected md, json, jsonl, or human)", format)
			}
			if flagBool(cmd, "detailed-exitcode") && plan.HasChanges() {
				setExitCode(2)
			}
			return nil
		},
	}
	cmd.Flags().String("dir", ".", "Path to the <org>/.osdi directory")
	cmd.Flags().String("token", "", "GitHub token override (default: GH_TOKEN/GITHUB_TOKEN, then gh auth token)")
	cmd.Flags().Bool("refresh", true, "Read live GitHub state before computing the plan; set --refresh=false with --base for offline semantic config diff")
	cmd.Flags().String("base", "", "Base git ref (e.g. origin/main) or directory path to compare against when --refresh=false")
	cmd.Flags().StringSlice("target", nil, "Filter plan to matching targets (repo:<name>, team:<slug>, org_profile, org_member, or resource type); repeatable")
	cmd.Flags().Bool("detailed-exitcode", false, "Exit 2 when drift/changes are detected (0 = no changes, 1 = error)")
	return cmd
}

func newApplyCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "apply",
		Short: "Apply OSDI YAML governance to GitHub locally with human-in-the-loop confirmation",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := context.Background()
			ir, plan, ghClient, err := compileAndReadLive(ctx, cmd, true)
			if err != nil {
				return err
			}
			plan, err = filterPlanTargets(cmd, plan)
			if err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			if flagBool(cmd, "only-safe") {
				_, moderate, destructive, _ := plan.Counts()
				skipped := moderate + destructive
				filtered := &reconcile.Plan{Org: plan.Org, Warnings: append([]string{}, plan.Warnings...)}
				for _, a := range plan.Actions {
					if a.Risk == reconcile.RiskSafe {
						filtered.Actions = append(filtered.Actions, a)
					}
				}
				plan = filtered
				if skipped > 0 {
					if _, err := fmt.Fprintf(out, "Skipping %d non-safe action(s) (--only-safe).\n", skipped); err != nil {
						return err
					}
				}
			}
			tree := reconcile.RenderTree(plan, output.IsTTY(out))
			if !strings.HasSuffix(tree, "\n") {
				tree += "\n"
			}
			if _, err := fmt.Fprint(out, tree); err != nil {
				return err
			}
			if !plan.HasChanges() {
				return nil
			}
			confirmed, err := reconcile.PromptConfirmation(plan, cmd.InOrStdin(), out)
			if err != nil {
				return err
			}
			if !confirmed {
				return fmt.Errorf("aborted: no changes were applied")
			}
			applied, err := reconcile.ApplyWithProgress(ctx, plan, ghClient, func(index, total int, action reconcile.Action, stepErr error) {
				if stepErr != nil {
					_, _ = fmt.Fprintf(out, "[%d/%d] ✗ %s %s %s — %s: %v\n",
						index, total, action.Risk.Tag(), action.Resource, action.Target, action.Summary, stepErr)
					return
				}
				_, _ = fmt.Fprintf(out, "[%d/%d] ✓ %s %s %s — %s\n",
					index, total, action.Risk.Tag(), action.Resource, action.Target, action.Summary)
			})
			if err != nil {
				if _, writeErr := fmt.Fprintf(out, "Applied %d change(s) before failure.\n", applied); writeErr != nil {
					return writeErr
				}
				return err
			}
			if _, err := fmt.Fprintf(out, "Applied %d change(s) to %s.\n", applied, ir.GitHubOrg); err != nil {
				return err
			}
			return nil
		},
	}
	cmd.Flags().String("dir", ".", "Path to the <org>/.osdi directory")
	cmd.Flags().String("token", "", "GitHub token override (default: GH_TOKEN/GITHUB_TOKEN, then gh auth token)")
	cmd.Flags().StringSlice("target", nil, "Filter apply to matching targets (repo:<name>, team:<slug>, org_profile, org_member, or resource type); repeatable")
	cmd.Flags().Bool("only-safe", false, "Only apply SAFE-risk changes and skip MODERATE/DESTRUCTIVE actions")
	return cmd
}
