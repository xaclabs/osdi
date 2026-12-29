package cmd

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/xaclabs/osdi/cli/internal/github"
	"github.com/xaclabs/osdi/cli/internal/ops"
)

func newImportCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "import <org>",
		Short: "Reverse-scaffold an <org>/.osdi YAML repository from a live GitHub organization",
		Long: `Discover a live GitHub organization's public repositories, labels, teams,
members and memberships (read-only) and generate a complete, schema-valid
<org>/.osdi YAML repository. Team and organization member discovery degrade
gracefully with warnings when the token lacks read:org scope.`,
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			org := strings.ToLower(strings.TrimSpace(args[0]))
			if org == "" || !ops.ValidOrgName(org) {
				return fmt.Errorf("invalid organization name %q", args[0])
			}
			auth, err := github.ResolveAuthToken(flagString(cmd, "token"))
			if err != nil {
				return err
			}
			client := github.NewClient(auth.Token, strings.TrimSpace(os.Getenv("GITHUB_API_URL")))
			result, err := ops.ImportOrg(context.Background(), client, ops.ImportOptions{
				Org:             org,
				Dir:             strings.TrimSpace(flagString(cmd, "dir")),
				Endpoint:        strings.TrimSpace(flagString(cmd, "endpoint")),
				IncludeArchived: flagBool(cmd, "include-archived"),
				Force:           flagBool(cmd, "force"),
			})
			if err != nil {
				return err
			}
			return printImportSummary(cmd, result)
		},
	}
	cmd.Flags().String("dir", ".", "Target output directory")
	cmd.Flags().String("token", "", "GitHub token override (default: GH_TOKEN/GITHUB_TOKEN, then gh auth token)")
	cmd.Flags().String("endpoint", "", "OSDI public endpoint URL (default: https://<org>.osdi.cloud)")
	cmd.Flags().Bool("include-archived", false, "Include archived public repositories")
	cmd.Flags().Bool("force", false, "Overwrite existing files in --dir")
	return cmd
}

func printImportSummary(cmd *cobra.Command, result *ops.ImportResult) error {
	out := cmd.OutOrStdout()
	if _, err := fmt.Fprintf(out, "Imported %s into %s (%d files)\n\n", result.Org, result.Dir, len(result.Files)); err != nil {
		return err
	}
	rows := []struct {
		label string
		value int
	}{
		{"Repos", result.Repos},
		{"Teams", result.Teams},
		{"Members", result.Members},
		{"Labels", result.Labels},
		{"Warnings", len(result.Warnings)},
	}
	for _, row := range rows {
		if _, err := fmt.Fprintf(out, "  %-9s %d\n", row.label+":", row.value); err != nil {
			return err
		}
	}
	if len(result.Warnings) > 0 {
		if _, err := fmt.Fprint(out, "\nWarnings:\n"); err != nil {
			return err
		}
		for _, warning := range result.Warnings {
			if _, err := fmt.Fprintf(out, "  - %s\n", warning); err != nil {
				return err
			}
		}
	}
	if _, err := fmt.Fprintf(out, "\nNext steps:\n  cd %s\n  osdi validate\n  osdi plan\n  osdi apply\n", result.Dir); err != nil {
		return err
	}
	return nil
}
