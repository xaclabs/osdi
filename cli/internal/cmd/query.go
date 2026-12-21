package cmd

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/osdi-dev/osdi/cli/internal/client"
)

func newPublicClient(endpoint string) (*client.Client, error) {
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	u, err := url.Parse(endpoint)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("invalid OSDI endpoint %q (expected http(s)://host)", endpoint)
	}
	return client.New(endpoint), nil
}

func orgFrom(cmd *cobra.Command) string {
	org := strings.TrimSpace(flagString(cmd, "org"))
	if org == "" {
		org = strings.TrimSpace(os.Getenv("OSDI_ORG"))
	}
	return strings.ToLower(org)
}

func sourceToKinds(source string) string {
	if strings.TrimSpace(source) == "" {
		return ""
	}
	seen := map[string]bool{}
	var out []string
	for _, part := range strings.Split(source, ",") {
		s := strings.ToLower(strings.TrimSpace(part))
		if s == "" {
			continue
		}
		switch s {
		case "issues":
			s = "issue"
		case "prs":
			s = "pr"
		case "discussions":
			s = "discussion"
		case "discord":
			s = "discord_post"
		}
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return strings.Join(out, ",")
}

func newSearchCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "search <query>",
		Short: "Full-text search across issues, PRs, discussions and Discord posts",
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
			resp, err := c.ListThreads(context.Background(), client.ThreadParams{
				Q:      args[0],
				Org:    orgFrom(cmd),
				Repo:   flagString(cmd, "repo"),
				Kind:   sourceToKinds(flagString(cmd, "source")),
				State:  flagString(cmd, "state"),
				Label:  flagString(cmd, "label"),
				Author: flagString(cmd, "author"),
				Since:  client.NormalizeSince(flagString(cmd, "since")),
				Limit:  flagInt(cmd, "limit"),
				Offset: flagInt(cmd, "offset"),
			})
			if err != nil {
				return err
			}
			return emitListResult(cmd, resp, resp.Threads, renderThreadsMarkdown(fmt.Sprintf("Search: %s", args[0]), resp))
		},
	}
	cmd.Flags().String("org", "", "Filter by GitHub org (or $OSDI_ORG)")
	cmd.Flags().String("repo", "", "Filter by repository")
	cmd.Flags().String("source", "", "Comma-separated sources: issue,pr,discussion,discord")
	cmd.Flags().String("state", "", "Filter by state (open, closed, merged, ...)")
	cmd.Flags().String("label", "", "Filter by label")
	cmd.Flags().String("author", "", "Filter by author handle/login")
	cmd.Flags().String("since", "", "Only results updated since (e.g. 14d, 48h, YYYY-MM-DD)")
	cmd.Flags().Int("limit", 50, "Maximum number of threads to return")
	cmd.Flags().Int("offset", 0, "Result offset for pagination")
	return cmd
}

func newTriageCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "triage",
		Short: "Loop Engineering inspection: unanswered posts, unlabeled issues, pending PRs",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			resp, err := c.GetTriage(context.Background(), client.TriageParams{
				Org:        orgFrom(cmd),
				Repo:       flagString(cmd, "repo"),
				Since:      client.NormalizeSince(flagString(cmd, "since")),
				Unanswered: flagBool(cmd, "unanswered"),
				Limit:      flagInt(cmd, "limit"),
			})
			if err != nil {
				return err
			}
			return emitResult(cmd, resp, renderTriageMarkdown(resp))
		},
	}
	cmd.Flags().String("org", "", "Filter by GitHub org (or $OSDI_ORG)")
	cmd.Flags().String("repo", "", "Filter by repository")
	cmd.Flags().String("since", "48h", "Only items updated since (e.g. 48h, 14d, YYYY-MM-DD)")
	cmd.Flags().Bool("unanswered", false, "Focus on unanswered community threads")
	cmd.Flags().Int("limit", 0, "Maximum items per section")
	return cmd
}

func newListKindCmd(use, kind, short string) *cobra.Command {
	cmd := &cobra.Command{
		Use:   use,
		Short: short,
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			resp, err := c.ListThreads(context.Background(), client.ThreadParams{
				Org:    orgFrom(cmd),
				Repo:   flagString(cmd, "repo"),
				Kind:   kind,
				State:  flagString(cmd, "state"),
				Label:  flagString(cmd, "label"),
				Author: flagString(cmd, "author"),
				Since:  client.NormalizeSince(flagString(cmd, "since")),
				Limit:  flagInt(cmd, "limit"),
				Offset: flagInt(cmd, "offset"),
			})
			if err != nil {
				return err
			}
			return emitListResult(cmd, resp, resp.Threads, renderThreadsMarkdown(strings.ToUpper(use[:1])+use[1:], resp))
		},
	}
	cmd.Flags().String("org", "", "Filter by GitHub org (or $OSDI_ORG)")
	cmd.Flags().String("repo", "", "Filter by repository")
	cmd.Flags().String("state", "", "Filter by state (open, closed, merged, ...)")
	cmd.Flags().String("label", "", "Filter by label")
	cmd.Flags().String("author", "", "Filter by author handle/login")
	cmd.Flags().String("since", "", "Only results updated since (e.g. 14d, 48h, YYYY-MM-DD)")
	cmd.Flags().Int("limit", 50, "Maximum number of threads to return")
	cmd.Flags().Int("offset", 0, "Result offset for pagination")
	return cmd
}

func newOrgCmd() *cobra.Command {
	orgCmd := &cobra.Command{
		Use:   "org",
		Short: "Inspect an organization's governance snapshot (info|members|groups|owns|whois)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			if orgFrom(cmd) != "" {
				return runOrgInfo(cmd)
			}
			return cmd.Help()
		},
	}
	orgCmd.PersistentFlags().String("org", "", "GitHub organization (or $OSDI_ORG)")

	infoCmd := &cobra.Command{
		Use:   "info",
		Short: "Show organization metadata and governance summary",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runOrgInfo(cmd)
		},
	}
	membersCmd := &cobra.Command{
		Use:   "members",
		Short: "List registered organization members and identities",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			org := orgFrom(cmd)
			if org == "" {
				return fmt.Errorf("--org is required")
			}
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			snap, err := c.GetOrg(context.Background(), org)
			if err != nil {
				return err
			}
			return emitListResult(cmd, snap.Members, snap.Members, renderMembersMarkdown(snap))
		},
	}
	groupsCmd := &cobra.Command{
		Use:   "groups",
		Short: "List organization groups, leads and members",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			org := orgFrom(cmd)
			if org == "" {
				return fmt.Errorf("--org is required")
			}
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			snap, err := c.GetOrg(context.Background(), org)
			if err != nil {
				return err
			}
			return emitListResult(cmd, snap.Groups, snap.Groups, renderGroupsMarkdown(snap))
		},
	}
	ownsCmd := &cobra.Command{
		Use:   "owns <repo>",
		Short: "Show which groups own a repository",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			org := orgFrom(cmd)
			if org == "" {
				return fmt.Errorf("--org is required")
			}
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			snap, err := c.GetOrg(context.Background(), org)
			if err != nil {
				return err
			}
			result := buildRepoOwners(snap, args[0])
			return emitResult(cmd, result, renderRepoOwnersMarkdown(snap, args[0], result))
		},
	}
	whoisCmd := &cobra.Command{
		Use:   "whois <handle>",
		Short: "Resolve a GitHub or external platform handle to a member",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			org := orgFrom(cmd)
			if org == "" {
				return fmt.Errorf("--org is required")
			}
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			snap, err := c.GetOrg(context.Background(), org)
			if err != nil {
				return err
			}
			member, found := findMemberByHandle(snap, args[0])
			if !found {
				return fmt.Errorf("no member found for handle %q in org %s", args[0], org)
			}
			payload := map[string]any{"handle": args[0], "member": member, "github_org": snap.GitHubOrg}
			return emitResult(cmd, payload, renderWhoisMarkdown(args[0], member))
		},
	}
	orgCmd.AddCommand(infoCmd, membersCmd, groupsCmd, ownsCmd, whoisCmd)
	return orgCmd
}

func runOrgInfo(cmd *cobra.Command) error {
	org := orgFrom(cmd)
	if org == "" {
		return fmt.Errorf("--org is required")
	}
	ep, err := requireEndpoint(cmd)
	if err != nil {
		return err
	}
	c, err := newPublicClient(ep)
	if err != nil {
		return err
	}
	snap, err := c.GetOrg(context.Background(), org)
	if err != nil {
		return err
	}
	return emitResult(cmd, snap, renderOrgInfoMarkdown(snap))
}

func newContributorCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "contributor <github-login>",
		Short: "Show a contributor's multi-dimensional stats, roles and facts",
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
			detail, err := c.GetContributor(context.Background(), args[0], orgFrom(cmd))
			if err != nil {
				return err
			}
			return emitResult(cmd, detail, renderContributorMarkdown(detail))
		},
	}
	cmd.Flags().String("org", "", "Filter by GitHub org")
	return cmd
}

func newContributorsCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "contributors",
		Short: "List the public contributor leaderboard",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			resp, err := c.ListContributors(context.Background(), client.ContributorsParams{
				Org:         orgFrom(cmd),
				Q:           flagString(cmd, "q"),
				IncludeBots: flagBool(cmd, "include-bots"),
				Limit:       flagInt(cmd, "limit"),
				Offset:      flagInt(cmd, "offset"),
			})
			if err != nil {
				return err
			}
			return emitListResult(cmd, resp, resp.Contributors, renderContributorsMarkdown(resp))
		},
	}
	cmd.Flags().String("org", "", "Filter by GitHub org (or $OSDI_ORG)")
	cmd.Flags().String("q", "", "Filter by login substring")
	cmd.Flags().Bool("include-bots", false, "Include bot accounts")
	cmd.Flags().Int("limit", 20, "Maximum contributors to return")
	cmd.Flags().Int("offset", 0, "Result offset for pagination")
	return cmd
}

func newEventsCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "events",
		Short: "List optional governance/collaboration audit events",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			resp, err := c.GetEvents(context.Background(), client.EventsParams{
				Org:    orgFrom(cmd),
				Type:   flagString(cmd, "type"),
				Since:  client.NormalizeSince(flagString(cmd, "since")),
				Limit:  flagInt(cmd, "limit"),
				Offset: flagInt(cmd, "offset"),
			})
			if err != nil {
				return err
			}
			return emitListResult(cmd, resp, resp.Events, renderEventsMarkdown(resp))
		},
	}
	cmd.Flags().String("org", "", "Filter by GitHub org (or $OSDI_ORG)")
	cmd.Flags().String("type", "", "Filter by event_type")
	cmd.Flags().String("since", "", "Only events since (e.g. 24h, 7d, YYYY-MM-DD)")
	cmd.Flags().Int("limit", 50, "Maximum events to return")
	cmd.Flags().Int("offset", 0, "Result offset for pagination")
	return cmd
}

func newHealthCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "health",
		Short: "Show OSDI sync watermarks, webhook heartbeat and task errors",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			ep, err := requireEndpoint(cmd)
			if err != nil {
				return err
			}
			c, err := newPublicClient(ep)
			if err != nil {
				return err
			}
			resp, err := c.GetHealth(context.Background())
			if err != nil {
				return err
			}
			return emitResult(cmd, resp, renderHealthMarkdown(resp))
		},
	}
}

// buildRepoOwners resolves the owning groups of a repository from an org snapshot.
func buildRepoOwners(snap *client.OrgSnapshotResponse, repoName string) map[string]any {
	target := strings.ToLower(strings.TrimSpace(repoName))
	var foundRepo *client.OrgRepo
	for i := range snap.Repos {
		r := snap.Repos[i]
		if strings.ToLower(r.Name) == target || strings.ToLower(r.FullName) == target ||
			strings.ToLower(snap.GitHubOrg+"/"+r.Name) == target {
			copyR := r
			foundRepo = &copyR
			break
		}
	}
	groupsByKey := map[string]client.OrgGroup{}
	for _, g := range snap.Groups {
		groupsByKey[strings.ToLower(g.Key)] = g
	}
	type ownerGroup struct {
		Key         string   `json:"key"`
		Kind        string   `json:"kind"`
		Description string   `json:"description"`
		Leads       []string `json:"leads"`
		Members     []string `json:"members"`
	}
	owners := []ownerGroup{}
	repoFullName := strings.ToLower(snap.GitHubOrg + "/" + repoName)
	if foundRepo != nil {
		repoName = foundRepo.Name
		if foundRepo.FullName != "" {
			repoFullName = strings.ToLower(foundRepo.FullName)
		}
		for _, key := range foundRepo.OwnerGroups {
			g, ok := groupsByKey[strings.ToLower(key)]
			if ok {
				owners = append(owners, ownerGroup{Key: g.Key, Kind: g.Kind, Description: g.Description, Leads: g.Leads, Members: g.Members})
			} else {
				owners = append(owners, ownerGroup{Key: key})
			}
		}
	}
	payload := map[string]any{
		"github_org":     snap.GitHubOrg,
		"repo":           repoName,
		"repo_full_name": repoFullName,
		"found":          foundRepo != nil,
		"owners":         owners,
	}
	if foundRepo != nil {
		payload["description"] = derefString(foundRepo.Description)
		payload["team_permissions"] = foundRepo.TeamPermissions
	}
	return payload
}

func findMemberByHandle(snap *client.OrgSnapshotResponse, handle string) (client.OrgMember, bool) {
	h := strings.ToLower(strings.TrimSpace(handle))
	for _, m := range snap.Members {
		if strings.ToLower(derefString(m.GitHubLogin)) == h || strings.ToLower(m.Key) == h || strings.ToLower(derefString(m.Name)) == h {
			return m, true
		}
	}
	for _, m := range snap.Members {
		for _, v := range m.Identities {
			if strings.ToLower(strings.TrimSpace(fmt.Sprint(v))) == h {
				return m, true
			}
		}
	}
	return client.OrgMember{}, false
}
