// Package cmd contains the OSDI Cobra command tree.
package cmd

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/term"
	"github.com/spf13/cobra"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/output"
	"github.com/xaclabs/osdi/cli/internal/tui"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

var lastExitCode int

// LastExitCode returns the process exit code requested by the last command
// (for example plan --detailed-exitcode drift => 2).
func LastExitCode() int { return lastExitCode }

func setExitCode(code int) { lastExitCode = code }

// NewRootCmd constructs the full osdi command tree.
func NewRootCmd() *cobra.Command {
	lastExitCode = 0
	root := &cobra.Command{
		Use:   "osdi",
		Short: "OSDI — Open-Source Developer Infrastructure CLI",
		Long: `OSDI is a federated, self-hostable organization governance and observation hub.

The CLI validates and plans OSDI YAML governance against GitHub, applies changes
locally with human-in-the-loop safety, and queries the public AI-first API with
dual-mode human/machine output.`,
		Example: `  osdi search "scheduler panic" --org acme-core --since 14d --format md
  osdi context 'gh:acme-core/engine#42' --max-chars 12000 --format md
  osdi triage --org acme-core --since 48h --unanswered
  osdi validate
  osdi plan --format md --detailed-exitcode
  osdi apply
  osdi llm-guide`,
		SilenceUsage: true,
		PersistentPreRun: func(cmd *cobra.Command, args []string) {
			lastExitCode = 0
		},
	}
	root.PersistentFlags().String("endpoint", "", "OSDI endpoint URL (default: $OSDI_ENDPOINT or osdi_endpoint in osdi.yaml)")
	root.PersistentFlags().String("format", "", "Output format: md, json, jsonl, human (auto-detects TTY)")
	root.PersistentFlags().Int("max-chars", 0, "Hard truncate output to at most N characters for LLM context budgets (0 = off)")

	root.AddGroup(
		&cobra.Group{ID: "governance", Title: "Governance"},
		&cobra.Group{ID: "query", Title: "Query & AI"},
		&cobra.Group{ID: "ops", Title: "Operations"},
	)

	addGrouped := func(groupID string, commands ...*cobra.Command) {
		for _, command := range commands {
			command.GroupID = groupID
			root.AddCommand(command)
		}
	}

	addGrouped("governance",
		newInitCmd(),
		newImportCmd(),
		newValidateCmd(),
		newPlanCmd(),
		newApplyCmd(),
		newSetupCmd(),
	)
	addGrouped("query",
		newSearchCmd(),
		newContextCmd(),
		newTriageCmd(),
		newListKindCmd("issues", "issue", "List GitHub issues"),
		newListKindCmd("prs", "pr", "List GitHub pull requests"),
		newListKindCmd("discussions", "discussion", "List GitHub discussions"),
		newListKindCmd("discord", "discord_post", "List Discord forum posts/threads"),
		newOrgCmd(),
		newContributorsCmd(),
		newContributorCmd(),
		newEventsCmd(),
		newLLMGuideCmd(),
		newTUICmd(),
	)
	addGrouped("ops",
		newBackfillCmd(),
		newHealthCmd(),
	)
	return root
}

func flagString(cmd *cobra.Command, name string) string {
	f := cmd.Flag(name)
	if f == nil {
		return ""
	}
	return f.Value.String()
}

func flagInt(cmd *cobra.Command, name string) int {
	f := cmd.Flag(name)
	if f == nil {
		return 0
	}
	n, _ := strconv.Atoi(f.Value.String())
	return n
}

func flagBool(cmd *cobra.Command, name string) bool {
	f := cmd.Flag(name)
	if f == nil {
		return false
	}
	return f.Value.String() == "true"
}

func endpointFrom(cmd *cobra.Command) string {
	ep := strings.TrimSpace(flagString(cmd, "endpoint"))
	if ep == "" {
		ep = strings.TrimSpace(os.Getenv("OSDI_ENDPOINT"))
	}
	if ep == "" && cmd != nil {
		if dir := strings.TrimSpace(flagString(cmd, "dir")); dir != "" {
			ep = discoverOsdiEndpoint(dir)
		}
	}
	if ep == "" {
		ep = discoverOsdiEndpoint("")
	}
	return strings.TrimRight(ep, "/")
}

func hasOsdiYAML(dir string) bool {
	for _, name := range []string{"osdi.yaml", "osdi.yml"} {
		if info, err := os.Stat(filepath.Join(dir, name)); err == nil && !info.IsDir() {
			return true
		}
	}
	return false
}

// discoverOsdiEndpoint locates an osdi.yaml/osdi.yml starting at dir (or the
// current working directory and its parents) and returns its
// organization.osdi_endpoint.
func discoverOsdiEndpoint(dir string) string {
	var candidates []string
	if strings.TrimSpace(dir) != "" {
		candidates = append(candidates, dir)
	}
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates, wd)
	}
	for _, start := range candidates {
		cur, err := filepath.Abs(start)
		if err != nil {
			continue
		}
		for {
			if hasOsdiYAML(cur) {
				if ir, err := osdiconfig.CompileDir(cur, osdiconfig.CompileOptions{CompiledAt: time.Now()}); err == nil {
					if ep := strings.TrimSpace(ir.Organization.OsdiEndpoint); ep != "" {
						return ep
					}
				}
				break
			}
			parent := filepath.Dir(cur)
			if parent == cur {
				break
			}
			cur = parent
		}
	}
	return ""
}

func requireEndpoint(cmd *cobra.Command) (string, error) {
	ep := endpointFrom(cmd)
	if ep == "" {
		return "", fmt.Errorf("OSDI endpoint is required: pass --endpoint or set OSDI_ENDPOINT")
	}
	return ep, nil
}

func emitResult(cmd *cobra.Command, payload any, markdown string) error {
	return output.Emit(cmd.OutOrStdout(), payload, markdown, output.Options{
		Format:   flagString(cmd, "format"),
		MaxChars: flagInt(cmd, "max-chars"),
		TTY:      output.IsTTY(cmd.OutOrStdout()),
	})
}

// emitListResult keeps the full response envelope for --format json while
// --format jsonl streams one JSON object per list item line.
func emitListResult(cmd *cobra.Command, payload any, items any, markdown string) error {
	format, err := output.NormalizeFormat(flagString(cmd, "format"), output.IsTTY(cmd.OutOrStdout()))
	if err == nil && format == output.FormatJSONL {
		return emitResult(cmd, items, markdown)
	}
	return emitResult(cmd, payload, markdown)
}

func resolveDir(cmd *cobra.Command, args []string) string {
	if len(args) > 0 && strings.TrimSpace(args[0]) != "" {
		return args[0]
	}
	dir := flagString(cmd, "dir")
	if strings.TrimSpace(dir) == "" {
		return "."
	}
	return dir
}

func newValidateCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "validate [dir]",
		Short: "Validate OSDI YAML syntax, schema and cross-file references",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			dir := resolveDir(cmd, args)
			if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CompiledAt: time.Now()}); err != nil {
				return err
			}
			if _, err := fmt.Fprintf(cmd.OutOrStdout(), "Config is valid: %s\n", dir); err != nil {
				return err
			}
			return nil
		},
	}
	cmd.Flags().String("dir", ".", "Path to the <org>/.osdi directory")
	return cmd
}

func newInitCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "init [org]",
		Short: "Scaffold a complete <org>/.osdi project and (optionally) Terraform infra",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			org := strings.ToLower(strings.TrimSpace(flagString(cmd, "org")))
			if org == "" && len(args) > 0 {
				org = strings.ToLower(strings.TrimSpace(args[0]))
			}
			orgSpecified := org != ""
			dir := strings.TrimSpace(flagString(cmd, "dir"))
			inDotOsdi := false
			if wd, err := os.Getwd(); err == nil && filepath.Base(wd) == ".osdi" {
				inDotOsdi = true
				if org == "" {
					org = filepath.Base(filepath.Dir(wd))
				}
			}
			if org == "" && dir != "" {
				clean := filepath.Clean(dir)
				if filepath.Base(clean) == ".osdi" {
					org = filepath.Base(filepath.Dir(clean))
				} else {
					org = filepath.Base(clean)
				}
			}
			if org == "" {
				org = inferOrgFromGitRemote()
			}
			if dir == "" {
				if inDotOsdi {
					dir = "."
				} else {
					dir = filepath.Join(".", org, ".osdi")
				}
			}

			nonInteractive, _ := cmd.Flags().GetBool("non-interactive")
			interactive := !nonInteractive && readerIsTerminal(cmd.InOrStdin()) && output.IsTTY(cmd.OutOrStdout())
			opts := ops.InitOptions{
				Dir:              dir,
				Org:              org,
				DisplayName:      strings.TrimSpace(flagString(cmd, "display-name")),
				Website:          strings.TrimSpace(flagString(cmd, "website")),
				Endpoint:         strings.TrimSpace(flagString(cmd, "endpoint")),
				Deploy:           strings.ToLower(strings.TrimSpace(flagString(cmd, "deploy"))),
				Domain:           strings.ToLower(strings.TrimSpace(flagString(cmd, "domain"))),
				Backend:          strings.ToLower(strings.TrimSpace(flagString(cmd, "backend"))),
				OSDIVersion:      strings.TrimSpace(flagString(cmd, "osdi-version")),
				DiscordGuildID:   strings.TrimSpace(flagString(cmd, "discord-guild-id")),
				DiscordChannelID: strings.TrimSpace(flagString(cmd, "discord-channel-id")),
				Force:            flagBool(cmd, "force"),
			}
			styled := interactive && output.IsTTY(cmd.OutOrStdout())
			if interactive {
				if err := runInitHuhForm(cmd.InOrStdin(), cmd.OutOrStdout(), &opts, orgSpecified); err != nil {
					return err
				}
				if opts.Org == "" {
					return fmt.Errorf("organization name is required: osdi init <org>")
				}
			} else {
				if opts.Org == "" {
					return fmt.Errorf("organization name is required: osdi init <org>")
				}
				if opts.Deploy == "" {
					opts.Deploy = "none"
				}
				if opts.Deploy != "none" && opts.Deploy != "cloudflare" {
					return fmt.Errorf("invalid --deploy %q (expected none or cloudflare)", opts.Deploy)
				}
				if opts.Deploy == "cloudflare" && opts.Domain == "" {
					opts.Domain = "contrib." + opts.Org + ".dev"
				}
				if opts.Deploy == "cloudflare" && opts.Backend == "" {
					opts.Backend = "local"
				}
				if opts.Endpoint == "" {
					if opts.Deploy == "cloudflare" {
						opts.Endpoint = "https://" + opts.Domain
					} else {
						opts.Endpoint = "https://" + opts.Org + ".osdi.cloud"
					}
				}
				if opts.OSDIVersion == "" {
					opts.OSDIVersion = ops.DefaultOSDIVersion()
				}
			}

			created, err := ops.ScaffoldWithOptions(opts)
			if err != nil {
				return err
			}
			if _, err := fmt.Fprintf(cmd.OutOrStdout(), "Scaffolded %s (%d files):\n", opts.Dir, len(created)); err != nil {
				return err
			}
			for _, p := range created {
				if _, err := fmt.Fprintf(cmd.OutOrStdout(), "  - %s\n", p); err != nil {
					return err
				}
			}
			if err := printInitNextSteps(cmd.OutOrStdout(), opts, styled); err != nil {
				return err
			}
			return nil
		},
	}
	cmd.Flags().String("org", "", "GitHub organization name")
	cmd.Flags().String("dir", "", "Target directory (default: ./<org>/.osdi)")
	cmd.Flags().String("display-name", "", "Human-readable organization display name (default: org)")
	cmd.Flags().String("website", "", "Organization website URL (default: https://github.com/<org>)")
	cmd.Flags().String("endpoint", "", "Public OSDI endpoint URL (default: https://<org>.osdi.cloud, or https://<domain> for cloudflare)")
	cmd.Flags().String("deploy", "", "Deployment target: none (default, OSDI Cloud / YAML only) or cloudflare (self-hosted)")
	cmd.Flags().String("domain", "", "Custom domain for cloudflare deployments (default: contrib.<org>.dev)")
	cmd.Flags().String("backend", "", "Terraform state backend: s3, hcp, or local (default: local for cloudflare)")
	cmd.Flags().String("osdi-version", ops.DefaultOSDIVersion(), "OSDI release version for the Cloudflare Terraform module source")
	cmd.Flags().String("discord-guild-id", "", "Optional Discord Guild ID written into sources.yaml")
	cmd.Flags().String("discord-channel-id", "", "Optional Discord Channel ID written into sources.yaml")
	cmd.Flags().Bool("force", false, "Overwrite existing scaffold files")
	cmd.Flags().Bool("non-interactive", false, "Disable interactive prompts and use flags/defaults")
	return cmd
}

func printInitNextSteps(out io.Writer, opts ops.InitOptions, styled bool) error {
	heading := "Next steps:"
	if styled {
		heading = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(ui.ColorViolet)).Render(heading)
	}
	if _, err := fmt.Fprintf(out, "\n%s\n", heading); err != nil {
		return err
	}
	var steps []string
	if opts.Deploy == "cloudflare" {
		steps = []string{
			"Review the generated public YAML, commit them, and push to your <org>/.osdi repository main branch (make it Public on GitHub; OSDI syncs them automatically via push webhooks).",
			"Run `osdi setup` to configure credentials and finish deployment.",
		}
	} else {
		steps = []string{
			"Review the generated public YAML, commit, and push to your `<org>/.osdi` repository `main` branch (make it Public on GitHub; zero repository secrets required).",
			"Connect your organization in OSDI Cloud (`https://app.osdi.cloud`) — or point your existing OSDI hub at `<org>/.osdi`.",
		}
	}
	for i, step := range steps {
		line := fmt.Sprintf("%d. %s", i+1, step)
		if styled {
			line = lipgloss.NewStyle().Foreground(lipgloss.Color(ui.ColorSignalGreen)).Bold(true).Render(strconv.Itoa(i+1)+".") + " " + step
		}
		if _, err := fmt.Fprintf(out, "  %s\n", line); err != nil {
			return err
		}
	}
	return nil
}

func readerIsTerminal(r io.Reader) bool {
	f, ok := r.(*os.File)
	return ok && term.IsTerminal(f.Fd())
}

func newLLMGuideCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "llm-guide",
		Short: "Print the minimal AI Agent operating manual and URI conventions",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			guide := ops.LLMGuide()
			payload := map[string]any{
				"guide": guide,
				"uri_formats": []string{
					"gh:<org>/<repo>#<number>",
					"disc:<org>/<repo>#<number>",
					"discord:<thread_id>",
					"slack:<workspace>:<channel>:<timestamp>",
				},
				"env": []string{"OSDI_ENDPOINT"},
			}
			return emitResult(cmd, payload, guide)
		},
	}
}

func newTUICmd() *cobra.Command {
	return &cobra.Command{
		Use:   "tui",
		Short: "Interactive terminal explorer for OSDI orgs and threads",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			return tui.Run(ep)
		},
	}
}

func newContextCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "context <uri>",
		Short: "Pack one thread with comments, links and responsible SIG for AI reasoning",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			resp, err := c.GetContext(context.Background(), args[0])
			if err != nil {
				return err
			}
			maxChars := flagInt(cmd, "max-chars")
			if f := cmd.Flag("max-chars"); f == nil || !f.Changed {
				// AI context packs default to a 12k character budget.
				maxChars = 12000
			}
			return output.Emit(cmd.OutOrStdout(), resp, renderContextMarkdown(resp), output.Options{
				Format:   flagString(cmd, "format"),
				MaxChars: maxChars,
				TTY:      output.IsTTY(cmd.OutOrStdout()),
			})
		},
	}
}

func nonEmptyValue(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return s
}

// inferOrgFromGitRemote guesses the org name from the origin remote when
// running `osdi init` inside an existing repository.
func inferOrgFromGitRemote() string {
	out, err := exec.Command("git", "config", "--get", "remote.origin.url").Output()
	if err != nil {
		return ""
	}
	raw := strings.TrimSpace(string(out))
	raw = strings.TrimRight(raw, "/")
	raw = strings.TrimSuffix(raw, ".git")
	raw = strings.ReplaceAll(raw, ":", "/")
	parts := strings.Split(raw, "/")
	if len(parts) < 2 {
		return ""
	}
	last := parts[len(parts)-1]
	if last == ".osdi" && len(parts) >= 3 {
		return strings.ToLower(parts[len(parts)-2])
	}
	if last != "" && last != ".osdi" {
		return strings.ToLower(last)
	}
	return ""
}
