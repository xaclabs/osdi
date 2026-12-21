// Package cmd contains the OSDI Cobra command tree.
package cmd

import (
	"bufio"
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

	osdiconfig "github.com/osdi-dev/osdi/cli/internal/config"
	"github.com/osdi-dev/osdi/cli/internal/ops"
	"github.com/osdi-dev/osdi/cli/internal/output"
	"github.com/osdi-dev/osdi/cli/internal/tui"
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

	root.AddCommand(newValidateCmd())
	root.AddCommand(newPlanCmd())
	root.AddCommand(newApplyCmd())
	root.AddCommand(newInitCmd())
	root.AddCommand(newSetupCmd())
	root.AddCommand(newBackfillCmd())
	root.AddCommand(newTUICmd())
	root.AddCommand(newLLMGuideCmd())
	root.AddCommand(newSearchCmd())
	root.AddCommand(newContextCmd())
	root.AddCommand(newTriageCmd())
	root.AddCommand(newListKindCmd("issues", "issue", "List GitHub issues"))
	root.AddCommand(newListKindCmd("prs", "pr", "List GitHub pull requests"))
	root.AddCommand(newListKindCmd("discussions", "discussion", "List GitHub discussions"))
	root.AddCommand(newListKindCmd("discord", "discord_post", "List Discord forum posts/threads"))
	root.AddCommand(newOrgCmd())
	root.AddCommand(newContributorCmd())
	root.AddCommand(newContributorsCmd())
	root.AddCommand(newEventsCmd())
	root.AddCommand(newHealthCmd())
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
			interactive := !nonInteractive && readerIsTerminal(cmd.InOrStdin())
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
				prompter := &initPrompter{
					reader: bufio.NewReader(cmd.InOrStdin()),
					out:    cmd.OutOrStdout(),
					styled: styled,
				}
				if styled {
					title := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6")).Render("OSDI project setup")
					if _, err := fmt.Fprintf(cmd.OutOrStdout(), "%s\n\n", title); err != nil {
						return err
					}
				}
				var err error
				if !orgSpecified {
					opts.Org, err = prompter.askRequired("GitHub organization", opts.Org)
					if err != nil {
						return err
					}
				}
				if opts.Org == "" {
					return fmt.Errorf("organization name is required: osdi init <org>")
				}
				opts.Org = strings.ToLower(strings.TrimSpace(opts.Org))
				if opts.DisplayName == "" {
					opts.DisplayName, err = prompter.ask("Display name", opts.Org)
					if err != nil {
						return err
					}
				}
				if opts.Website == "" {
					opts.Website, err = prompter.ask("Website", "https://github.com/"+opts.Org)
					if err != nil {
						return err
					}
				}
				if opts.Deploy == "" {
					opts.Deploy = "cloudflare"
				}
				opts.Deploy, err = prompter.askChoice("Deploy target (cloudflare/none)", opts.Deploy, []string{"cloudflare", "none"})
				if err != nil {
					return err
				}
				if opts.Deploy == "cloudflare" {
					if opts.Domain == "" {
						opts.Domain = "open." + opts.Org + ".dev"
					}
					opts.Domain, err = prompter.ask("Custom domain", opts.Domain)
					if err != nil {
						return err
					}
					if opts.Backend == "" {
						opts.Backend = "s3"
					}
					opts.Backend, err = prompter.askChoice("Terraform state backend (s3/hcp/local)", opts.Backend, []string{"s3", "hcp", "local"})
					if err != nil {
						return err
					}
					defEndpoint := opts.Endpoint
					if defEndpoint == "" {
						defEndpoint = "https://" + strings.ToLower(strings.TrimSpace(opts.Domain))
					}
					opts.Endpoint, err = prompter.ask("OSDI endpoint URL", defEndpoint)
					if err != nil {
						return err
					}
				} else {
					defEndpoint := opts.Endpoint
					if defEndpoint == "" {
						defEndpoint = "https://osdi.example.com"
					}
					opts.Endpoint, err = prompter.ask("OSDI endpoint URL", defEndpoint)
					if err != nil {
						return err
					}
					opts.Domain = ""
					opts.Backend = ""
				}
				if opts.OSDIVersion == "" {
					opts.OSDIVersion = "v0.1.0"
				}
				opts.DiscordGuildID, err = prompter.ask("Discord Guild ID (optional)", opts.DiscordGuildID)
				if err != nil {
					return err
				}
				if opts.DiscordGuildID != "" {
					opts.DiscordChannelID, err = prompter.ask("Discord Channel ID", opts.DiscordChannelID)
					if err != nil {
						return err
					}
				} else {
					opts.DiscordChannelID = ""
				}
			} else {
				if opts.Org == "" {
					return fmt.Errorf("organization name is required: osdi init <org>")
				}
				if opts.Deploy == "" {
					if opts.Endpoint != "" {
						opts.Deploy = "none"
					} else {
						opts.Deploy = "cloudflare"
					}
				}
				if opts.Deploy != "none" && opts.Deploy != "cloudflare" {
					return fmt.Errorf("invalid --deploy %q (expected none or cloudflare)", opts.Deploy)
				}
				if opts.Deploy == "cloudflare" && opts.Domain == "" {
					opts.Domain = "open." + opts.Org + ".dev"
				}
				if opts.Deploy == "cloudflare" && opts.Backend == "" {
					opts.Backend = "s3"
				}
				if opts.Endpoint == "" {
					if opts.Deploy == "cloudflare" {
						opts.Endpoint = "https://" + opts.Domain
					} else {
						opts.Endpoint = "https://osdi.example.com"
					}
				}
				if opts.OSDIVersion == "" {
					opts.OSDIVersion = "v0.1.0"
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
	cmd.Flags().String("endpoint", "", "Public OSDI endpoint URL (default: https://<domain> for cloudflare, else https://osdi.example.com)")
	cmd.Flags().String("deploy", "", "Deployment target: cloudflare or none (default: cloudflare, or none when --endpoint is given without --deploy)")
	cmd.Flags().String("domain", "", "Custom domain for cloudflare deployments (default: open.<org>.dev)")
	cmd.Flags().String("backend", "", "Terraform state backend: s3, hcp, or local (default: s3 for cloudflare)")
	cmd.Flags().String("osdi-version", "v0.1.0", "OSDI release version for the Cloudflare Terraform module source")
	cmd.Flags().String("discord-guild-id", "", "Optional Discord Guild ID written into sources.yaml")
	cmd.Flags().String("discord-channel-id", "", "Optional Discord Channel ID written into sources.yaml")
	cmd.Flags().Bool("force", false, "Overwrite existing scaffold files")
	cmd.Flags().Bool("non-interactive", false, "Disable interactive prompts and use flags/defaults")
	return cmd
}

type initPrompter struct {
	reader *bufio.Reader
	out    io.Writer
	styled bool
}

func (p *initPrompter) ask(label, def string) (string, error) {
	labelText := label
	if p.styled {
		labelText = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6")).Render(label)
	}
	if def != "" {
		defText := "[" + def + "]"
		if p.styled {
			defText = lipgloss.NewStyle().Faint(true).Render(defText)
		}
		if _, err := fmt.Fprintf(p.out, "%s %s: ", labelText, defText); err != nil {
			return "", err
		}
	} else {
		if _, err := fmt.Fprintf(p.out, "%s: ", labelText); err != nil {
			return "", err
		}
	}
	line, err := p.reader.ReadString('\n')
	if err != nil && err != io.EOF {
		return "", err
	}
	if strings.TrimSpace(line) == "" {
		return def, nil
	}
	return strings.TrimSpace(line), nil
}

func (p *initPrompter) askRequired(label, def string) (string, error) {
	val, err := p.ask(label, def)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(val) == "" {
		return "", fmt.Errorf("%s is required", strings.ToLower(label))
	}
	return val, nil
}

func (p *initPrompter) askChoice(label, def string, choices []string) (string, error) {
	val, err := p.ask(label, def)
	if err != nil {
		return "", err
	}
	val = strings.ToLower(strings.TrimSpace(val))
	for _, choice := range choices {
		if val == choice {
			return val, nil
		}
	}
	return "", fmt.Errorf("invalid choice %q (expected one of %s)", val, strings.Join(choices, ", "))
}

func printInitNextSteps(out io.Writer, opts ops.InitOptions, styled bool) error {
	heading := "Next steps:"
	if styled {
		heading = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6")).Render(heading)
	}
	if _, err := fmt.Fprintf(out, "\n%s\n", heading); err != nil {
		return err
	}
	step := 1
	next := func(format string, args ...any) error {
		line := fmt.Sprintf(format, args...)
		if styled {
			line = lipgloss.NewStyle().Foreground(lipgloss.Color("2")).Render(strconv.Itoa(step)+".") + " " + line
		} else {
			line = fmt.Sprintf("%d. %s", step, line)
		}
		_, err := fmt.Fprintf(out, "  %s\n", line)
		step++
		return err
	}
	type stepLine struct {
		format string
		args   []any
	}
	lines := []stepLine{
		{format: "Review the generated YAML files and replace placeholder member/repo details."},
		{format: "Validate locally with `osdi validate %s` (or `mise run validate`).", args: []any{opts.Dir}},
		{format: "Commit .github/workflows and configure the OSDI_PLAN_TOKEN repository secret for PR plan previews."},
		{format: "Commit and push YAML changes to your <org>/.osdi repository main branch; the OSDI platform syncs them automatically via the GitHub App push webhook (no config push needed)."},
	}
	if opts.Deploy == "cloudflare" {
		tfvarsExample := filepath.Join(opts.Dir, "infra", "terraform.tfvars.example")
		lines = append(lines, stepLine{format: "Copy %s to terraform.tfvars (gitignored) and fill in cloudflare_account_id and zone_id.", args: []any{tfvarsExample}})
		switch opts.Backend {
		case "hcp":
			lines = append(lines, stepLine{format: "Uncomment and configure the HCP Terraform `cloud` block in %s, then run `terraform -chdir=%s init`.", args: []any{filepath.Join(opts.Dir, "infra", "versions.tf"), filepath.Join(opts.Dir, "infra")}})
		case "local":
			lines = append(lines, stepLine{format: "Initialize local Terraform state with `terraform -chdir=%s init` (development/testing only; never commit terraform.tfstate).", args: []any{filepath.Join(opts.Dir, "infra")}})
		default:
			lines = append(lines, stepLine{format: "Create the gitignored %s for your S3-compatible state bucket, then run `terraform -chdir=%s init -backend-config=backend.hcl`.", args: []any{filepath.Join(opts.Dir, "infra", "backend.hcl"), filepath.Join(opts.Dir, "infra")}})
		}
		lines = append(lines, stepLine{format: "Run `terraform -chdir=%s apply`, then run `terraform -chdir=%s output -raw d1_wrangler_config > .d1.wrangler.toml && wrangler d1 migrations apply osdi --remote -c .d1.wrangler.toml` to initialize D1.", args: []any{filepath.Join(opts.Dir, "infra"), filepath.Join(opts.Dir, "infra")}})
	}
	lines = append(lines,
		stepLine{format: "Preview governance changes with `osdi plan` (locally or in PRs) and apply them locally with `osdi apply`."},
		stepLine{format: "Configure GitHub App and optional Discord credentials with `osdi setup --endpoint %s`.", args: []any{opts.Endpoint}},
	)
	for _, spec := range lines {
		if err := next(spec.format, spec.args...); err != nil {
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
