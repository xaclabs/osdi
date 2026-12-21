package cmd

import (
	"github.com/spf13/cobra"

	"github.com/osdi-dev/osdi/cli/internal/ops"
)

func newSetupCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "setup",
		Short: "Configure GitHub App and Discord credentials through a local loopback flow",
		Long: `Interactively configure an OSDI instance without any cloud-provider coupling.

The command verifies the instance via GET /api/internal/bootstrap, runs a
local 127.0.0.1 GitHub App Manifest flow (or accepts manual credentials), asks
for an optional Discord Bot Token, and persists everything through
POST /api/internal/bootstrap using the admin token.`,
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			endpoint, _ := cmd.Flags().GetString("endpoint")
			token, _ := cmd.Flags().GetString("token")
			dir, _ := cmd.Flags().GetString("dir")
			org, _ := cmd.Flags().GetString("org")
			skipGitHub, _ := cmd.Flags().GetBool("skip-github")
			appID, _ := cmd.Flags().GetString("github-app-id")
			keyFile, _ := cmd.Flags().GetString("github-app-key-file")
			webhookSecret, _ := cmd.Flags().GetString("github-webhook-secret")
			discordToken, _ := cmd.Flags().GetString("discord-token")
			noBrowser, _ := cmd.Flags().GetBool("no-browser")
			nonInteractive, _ := cmd.Flags().GetBool("non-interactive")
			return ops.RunSetup(cmd.Context(), ops.SetupOptions{
				Endpoint:            endpoint,
				Token:               token,
				Dir:                 dir,
				Org:                 org,
				SkipGitHub:          skipGitHub,
				GitHubAppID:         appID,
				GitHubAppKeyFile:    keyFile,
				GitHubWebhookSecret: webhookSecret,
				DiscordToken:        discordToken,
				NoBrowser:           noBrowser,
				NonInteractive:      nonInteractive,
				In:                  cmd.InOrStdin(),
				Out:                 cmd.OutOrStdout(),
				Err:                 cmd.ErrOrStderr(),
			})
		},
	}
	cmd.Flags().String("endpoint", "", "OSDI endpoint URL (default: osdi_endpoint from osdi.yaml, then prompt)")
	cmd.Flags().String("token", "", "Admin token (default: $OSDI_ADMIN_TOKEN, then hidden prompt)")
	cmd.Flags().String("dir", ".", "Project directory used to discover osdi.yaml defaults")
	cmd.Flags().String("org", "", "GitHub organization for the App Manifest (default: github_org from osdi.yaml, else personal account)")
	cmd.Flags().Bool("skip-github", false, "Skip the GitHub App Manifest flow")
	cmd.Flags().String("github-app-id", "", "Manually provide an existing GitHub App ID (skips Manifest flow)")
	cmd.Flags().String("github-app-key-file", "", "Path to an existing GitHub App PEM private key file")
	cmd.Flags().String("github-webhook-secret", "", "Manually provide an existing GitHub App webhook secret")
	cmd.Flags().String("discord-token", "", "Optional Discord Bot Token to configure")
	cmd.Flags().Bool("no-browser", false, "Do not auto-open a browser; print the local loopback URL only")
	cmd.Flags().Bool("non-interactive", false, "Disable interactive prompts and fail if required inputs are missing")
	return cmd
}
