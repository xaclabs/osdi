package cmd

import (
	"fmt"
	"strings"

	"github.com/spf13/cobra"

	"github.com/xaclabs/osdi/cli/internal/deploy"
	"github.com/xaclabs/osdi/cli/internal/output"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

func newSetupCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "setup",
		Short: "Provision Cloudflare infrastructure or connect to an existing OSDI server",
		Long: `Interactive v0.2.1 setup wizard with explicit, visible check-by-check reporting.

Choose one of three modes:
  - Self-hosted · Cloudflare: verifies the mise toolchain, collects zone_id,
    cloudflare_account_id and a disposable 3-permission Cloudflare API Token,
    runs Terraform apply and D1 migrations, registers a read-only GitHub App,
    generates an Ed25519 signing key, optionally connects a Discord bot, and
    pushes all secrets atomically to Cloudflare Worker Secrets.
  - OSDI Cloud: managed hosting (coming soon).
  - Custom · Connect to existing server: probes an existing OSDI server and
    optionally exports credentials as JSON or env (0600 file).

Every probe and command prints an explicit [✓]/[✗]/[○]/[!] check line. The
Cloudflare API token and all collected secrets stay in Go process memory and are
never written to disk (except an explicitly requested 0600 export/backup).`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			nonInteractive := flagBool(cmd, "non-interactive")
			interactive := !nonInteractive && readerIsTerminal(cmd.InOrStdin()) && output.IsTTY(cmd.OutOrStdout())

			mode := strings.ToLower(strings.TrimSpace(flagString(cmd, "mode")))
			if mode == "" {
				if !interactive {
					return fmt.Errorf("--mode is required in non-interactive mode (self-hosted, cloud, or custom)")
				}
				prompter := ui.NewHuhPrompter(cmd.InOrStdin(), cmd.OutOrStdout())
				selected, err := prompter.Select(
					"How do you want to run OSDI?",
					"Every check is printed as it runs; no silent probes.",
					[]ui.SelectOption{
						{Label: "Self-hosted · Cloudflare", Value: "self-hosted", Description: "Provision D1 + Worker on your Cloudflare account"},
						{Label: "OSDI Cloud [Coming soon]", Value: "cloud", Description: "Managed OSDI Cloud hosting"},
						{Label: "Custom · Connect to existing server", Value: "custom", Description: "Probe an existing server; optional credential export"},
					},
					"self-hosted",
				)
				if err != nil {
					return err
				}
				mode = selected
			}
			switch mode {
			case "self-hosted", "cloud", "custom":
			default:
				return fmt.Errorf("invalid --mode %q (expected self-hosted, cloud, or custom)", mode)
			}

			if mode == "cloud" {
				_, _ = fmt.Fprintln(cmd.OutOrStdout(), ui.RenderHeader("OSDI Cloud", []string{"Coming soon"}))
				_, _ = fmt.Fprintln(cmd.OutOrStdout(), "OSDI Cloud managed hosting is coming soon.")
				_, _ = fmt.Fprintln(cmd.OutOrStdout(), "Use --mode self-hosted to deploy on your Cloudflare account, or --mode custom to connect to an existing server.")
				return nil
			}

			dir := strings.TrimSpace(flagString(cmd, "dir"))
			if dir == "" {
				dir = "."
			}
			endpoint := strings.TrimSpace(flagString(cmd, "endpoint"))
			org := strings.TrimSpace(flagString(cmd, "org"))
			format := strings.TrimSpace(flagString(cmd, "format"))
			outPath := strings.TrimSpace(flagString(cmd, "out"))

			if mode == "custom" {
				return deploy.RunCustom(cmd.Context(), deploy.CustomOptions{
					Dir:                 dir,
					Endpoint:            endpoint,
					Org:                 org,
					NonInteractive:      nonInteractive,
					NoBrowser:           flagBool(cmd, "no-browser"),
					SkipGitHub:          flagBool(cmd, "skip-github"),
					GitHubAppID:         flagString(cmd, "github-app-id"),
					GitHubAppKeyFile:    flagString(cmd, "github-app-key-file"),
					GitHubWebhookSecret: flagString(cmd, "github-webhook-secret"),
					DiscordToken:        flagString(cmd, "discord-token"),
					RotateSigningKey:    flagBool(cmd, "rotate-signing-key"),
					WithAdminToken:      flagBool(cmd, "with-admin-token"),
					Format:              format,
					OutFile:             outPath,
					In:                  cmd.InOrStdin(),
					Out:                 cmd.OutOrStdout(),
					Err:                 cmd.ErrOrStderr(),
				})
			}

			return deploy.RunCloudflare(cmd.Context(), deploy.CloudflareOptions{
				Dir:                 dir,
				Org:                 org,
				Endpoint:            endpoint,
				NonInteractive:      nonInteractive,
				NoBrowser:           flagBool(cmd, "no-browser"),
				Reconfigure:         flagBool(cmd, "reconfigure"),
				SkipGitHub:          flagBool(cmd, "skip-github"),
				GitHubAppID:         flagString(cmd, "github-app-id"),
				GitHubAppKeyFile:    flagString(cmd, "github-app-key-file"),
				GitHubWebhookSecret: flagString(cmd, "github-webhook-secret"),
				DiscordToken:        flagString(cmd, "discord-token"),
				CloudflareAPIToken:  flagString(cmd, "cloudflare-api-token"),
				RotateSigningKey:    flagBool(cmd, "rotate-signing-key"),
				WithAdminToken:      flagBool(cmd, "with-admin-token"),
				In:                  cmd.InOrStdin(),
				Out:                 cmd.OutOrStdout(),
				Err:                 cmd.ErrOrStderr(),
			})
		},
	}
	cmd.Flags().String("mode", "", "Setup mode: self-hosted, cloud, or custom (prompts interactively when omitted)")
	cmd.Flags().String("dir", ".", "Project directory containing .osdi files (and infra/ for self-hosted)")
	cmd.Flags().String("endpoint", "", "Existing OSDI endpoint URL (custom mode; default: osdi_endpoint from osdi.yaml)")
	cmd.Flags().String("org", "", "GitHub organization (default: github_org from osdi.yaml)")
	cmd.Flags().Bool("non-interactive", false, "Disable interactive prompts and fail if required inputs are missing")
	cmd.Flags().Bool("reconfigure", false, "Force credential reconfiguration even when the instance is already healthy")
	cmd.Flags().Bool("no-browser", false, "Do not auto-open a browser; print the local loopback URL only")
	cmd.Flags().Bool("skip-github", false, "Skip the GitHub App Manifest flow")
	cmd.Flags().String("github-app-id", "", "Manually provide an existing GitHub App ID (skips Manifest flow)")
	cmd.Flags().String("github-app-key-file", "", "Path to an existing GitHub App PEM private key file")
	cmd.Flags().String("github-webhook-secret", "", "Manually provide an existing GitHub App webhook secret")
	cmd.Flags().String("discord-token", "", "Optional Discord Bot Token to configure")
	cmd.Flags().Bool("rotate-signing-key", false, "Generate and apply a fresh Ed25519 signing key")
	cmd.Flags().Bool("with-admin-token", false, "Generate a temporary 64-character OSDI_ADMIN_TOKEN for `osdi backfill`")
	cmd.Flags().String("format", "", "Credential export format for custom mode: json or env")
	cmd.Flags().String("out", "", "Write exported credentials to this path with 0600 permissions")
	cmd.Flags().String("cloudflare-api-token", "", "Disposable 3-permission Cloudflare API Token (default: $CLOUDFLARE_API_TOKEN, then hidden prompt)")
	return cmd
}
