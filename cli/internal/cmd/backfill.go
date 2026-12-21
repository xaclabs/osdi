package cmd

import (
	"context"
	"fmt"
	"os"

	"charm.land/bubbles/v2/progress"
	"github.com/spf13/cobra"

	"github.com/osdi-dev/osdi/cli/internal/backfill"
	"github.com/osdi-dev/osdi/cli/internal/ops"
	"github.com/osdi-dev/osdi/cli/internal/output"
)

func newBackfillCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "backfill",
		Short: "Local historical backfill from GitHub GraphQL and Discord REST with checkpoint resume",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := context.Background()
			org := orgFrom(cmd)
			if org == "" {
				return fmt.Errorf("--org or OSDI_ORG is required")
			}
			endpoint := endpointFrom(cmd)
			if endpoint == "" {
				return fmt.Errorf("OSDI endpoint is required: pass --endpoint or set OSDI_ENDPOINT")
			}
			token, _, err := ops.ResolveAdminToken(ctx, ops.AdminTokenOptions{
				FlagToken:      flagString(cmd, "token"),
				Endpoint:       endpoint,
				Getenv:         os.Getenv,
				PreferEnvToken: true,
			})
			if err != nil {
				return err
			}
			cfg := backfill.Config{
				Org:            org,
				Since:          flagString(cmd, "since"),
				Repo:           flagString(cmd, "repo"),
				Discord:        flagBool(cmd, "discord"),
				Endpoint:       endpoint,
				Token:          token,
				CheckpointPath: flagString(cmd, "checkpoint"),
				Resume:         flagBool(cmd, "resume"),
				Dir:            flagString(cmd, "dir"),
			}
			runner, err := backfill.NewRunner(cfg)
			if err != nil {
				return err
			}
			out := cmd.OutOrStdout()
			var bar progress.Model
			tty := output.IsTTY(out)
			if tty {
				bar = progress.New(progress.WithWidth(28), progress.WithDefaultBlend())
			}
			progressFn := func(ev backfill.ProgressEvent) {
				if tty {
					frac := 0.25
					switch ev.Stage {
					case "batch":
						frac = 1 - 1/float64(ev.Current+2)
						if frac > 0.85 {
							frac = 0.85
						}
					case "recompute":
						frac = 1
					case "resume":
						frac = 0.1
					}
					_, _ = fmt.Fprintf(out, "%s %s\n", bar.ViewAs(frac), ev.Message)
					return
				}
				_, _ = fmt.Fprintf(out, "%s: %s\n", ev.Stage, ev.Message)
			}
			cp, err := runner.Run(ctx, progressFn)
			if err != nil {
				return err
			}
			if _, err := fmt.Fprintf(out, "Backfill complete for %s: %d batch(es) sent, checkpoint=%s, recompute=%v\n",
				org, cp.BatchesSent, nonEmptyValue(cfg.CheckpointPath, ".osdi-backfill-"+org+".json"), cp.RecomputeDone); err != nil {
				return err
			}
			return nil
		},
	}
	cmd.Flags().String("org", "", "GitHub organization (or $OSDI_ORG)")
	cmd.Flags().String("since", "", "Only fetch history since YYYY-MM-DD")
	cmd.Flags().String("repo", "", "Limit GitHub history backfill to one repository")
	cmd.Flags().Bool("discord", false, "Also backfill Discord sources from sources.yaml / DISCORD_BOT_TOKEN")
	cmd.Flags().String("token", "", "Admin token (default: OSDI_ADMIN_TOKEN, then GitHub Actions OIDC)")
	cmd.Flags().Bool("resume", false, "Resume from the local JSON checkpoint")
	cmd.Flags().String("checkpoint", "", "Checkpoint JSON path (default: .osdi-backfill-<org>.json)")
	cmd.Flags().String("dir", ".", "Path to <org>/.osdi (used to discover Discord sources with --discord)")
	return cmd
}
