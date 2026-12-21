package cmd

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/osdi-dev/osdi/cli/internal/client"
	"github.com/osdi-dev/osdi/cli/internal/output"
)

func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func derefInt64(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

func mapString(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprint(v)
}

func cleanInline(s string) string {
	s = output.Sanitize(s)
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func cleanBlock(s string) string {
	s = output.Sanitize(s)
	s = strings.ReplaceAll(s, "\r\n", "\n")
	return strings.TrimSpace(s)
}

func fmtMillis(ms int64) string {
	if ms <= 0 {
		return ""
	}
	return time.UnixMilli(ms).UTC().Format(time.RFC3339)
}

func snippet(s string, max int) string {
	s = cleanInline(s)
	r := []rune(s)
	if max > 0 && len(r) > max {
		return string(r[:max]) + "…"
	}
	return s
}

func threadSummaryLines(t client.Thread) []string {
	var lines []string
	title := cleanInline(t.Title)
	if title == "" {
		title = "(untitled)"
	}
	kind := cleanInline(t.Kind)
	if kind == "" {
		kind = "thread"
	}
	uri := cleanInline(t.URI)
	lines = append(lines, fmt.Sprintf("- `[%s]` **%s** — `%s`", kind, title, uri))
	meta := []string{}
	if t.State != "" {
		meta = append(meta, "state="+cleanInline(t.State))
	}
	if t.CommentCount > 0 {
		meta = append(meta, fmt.Sprintf("comments=%d", t.CommentCount))
	}
	author := t.AuthorHandle
	if author == "" {
		author = derefString(t.AuthorGitHubLogin)
	}
	if author != "" {
		meta = append(meta, "author=@"+cleanInline(author))
	}
	if repo := derefString(t.RepoFullName); repo != "" {
		meta = append(meta, "repo="+cleanInline(repo))
	} else if t.GitHubOrg != "" {
		meta = append(meta, "org="+cleanInline(t.GitHubOrg))
	}
	if len(t.Labels) > 0 {
		meta = append(meta, "labels="+cleanInline(strings.Join(t.Labels, ", ")))
	}
	if ts := fmtMillis(t.UpdatedAt); ts != "" {
		meta = append(meta, "updated="+ts)
	}
	if len(meta) > 0 {
		lines = append(lines, "  - "+strings.Join(meta, " · "))
	}
	if t.URL != "" {
		lines = append(lines, "  - url: "+cleanInline(t.URL))
	}
	if sn := snippet(t.Body, 180); sn != "" {
		lines = append(lines, "  - body: "+sn)
	}
	return lines
}

func renderThreadsMarkdown(title string, resp *client.ThreadsResponse) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# %s\n\n", cleanInline(title))
	if resp == nil || len(resp.Threads) == 0 {
		b.WriteString("No threads found.\n")
		return b.String()
	}
	fmt.Fprintf(&b, "Total: %d thread(s) · showing %d\n\n", resp.Total, len(resp.Threads))
	for _, t := range resp.Threads {
		b.WriteString(strings.Join(threadSummaryLines(t), "\n"))
		b.WriteString("\n")
	}
	return b.String()
}

func renderContextMarkdown(resp *client.ContextResponse) string {
	var b strings.Builder
	t := resp.Thread
	uri := t.URI
	fmt.Fprintf(&b, "# Context: `%s`\n\n", cleanInline(uri))
	b.WriteString("## Thread\n\n")
	if t.URI == "" && t.Title == "" {
		b.WriteString("No thread metadata returned.\n\n")
	} else {
		fields := []string{
			"- uri: `" + cleanInline(t.URI) + "`",
		}
		if t.Kind != "" {
			fields = append(fields, "- kind: "+cleanInline(t.Kind))
		}
		if t.Title != "" {
			fields = append(fields, "- title: "+cleanInline(t.Title))
		}
		if t.State != "" {
			fields = append(fields, "- state: "+cleanInline(t.State))
		}
		author := t.AuthorHandle
		if author == "" {
			author = derefString(t.AuthorGitHubLogin)
		}
		if author != "" {
			fields = append(fields, "- author: @"+cleanInline(author))
		}
		if repo := derefString(t.RepoFullName); repo != "" {
			fields = append(fields, "- repo: "+cleanInline(repo))
		}
		if t.Number != nil && *t.Number > 0 {
			fields = append(fields, fmt.Sprintf("- number: %d", *t.Number))
		}
		if len(t.Labels) > 0 {
			fields = append(fields, "- labels: "+cleanInline(strings.Join(t.Labels, ", ")))
		}
		if len(t.Labels) == 0 {
			fields = append(fields, "- labels: (none)")
		}
		if ts := fmtMillis(t.CreatedAt); ts != "" {
			fields = append(fields, "- created: "+ts)
		}
		if ts := fmtMillis(t.UpdatedAt); ts != "" {
			fields = append(fields, "- updated: "+ts)
		}
		if ts := fmtMillis(derefInt64(t.ClosedAt)); ts != "" {
			fields = append(fields, "- closed: "+ts)
		}
		if t.URL != "" {
			fields = append(fields, "- url: "+cleanInline(t.URL))
		}
		b.WriteString(strings.Join(fields, "\n"))
		b.WriteString("\n\n")
		if body := cleanBlock(t.Body); body != "" {
			b.WriteString("### Body\n\n")
			b.WriteString(body)
			b.WriteString("\n\n")
		}
	}

	links := resp.AllLinks()
	if len(links) > 0 {
		fmt.Fprintf(&b, "## Links (%d)\n\n", len(links))
		for _, l := range links {
			fmt.Fprintf(&b, "- `%s` -[%s]-> `%s`\n", cleanInline(l.FromURI), cleanInline(l.Relation), cleanInline(l.ToURI))
		}
		b.WriteString("\n")
	}
	if len(resp.ResponsibleGroups) > 0 {
		heading := "## Responsible group"
		if len(resp.ResponsibleGroups) > 1 {
			heading = "## Responsible groups"
		}
		b.WriteString(heading + "\n\n")
		for i := range resp.ResponsibleGroups {
			group := &resp.ResponsibleGroups[i]
			line := fmt.Sprintf("- **%s**", cleanInline(group.Key))
			if group.Kind != "" {
				line += fmt.Sprintf(" (%s)", cleanInline(group.Kind))
			}
			if group.Description != "" {
				line += " — " + cleanInline(group.Description)
			}
			b.WriteString(line + "\n")
			if len(group.Leads) > 0 {
				b.WriteString("  - leads: " + cleanInline(strings.Join(group.Leads, ", ")) + "\n")
			}
			if len(group.Members) > 0 {
				b.WriteString("  - members: " + cleanInline(strings.Join(group.Members, ", ")) + "\n")
			}
		}
		b.WriteString("\n")
	} else {
		b.WriteString("## Responsible group\n\n")
		b.WriteString("No responsible SIG/group mapped.\n\n")
	}
	fmt.Fprintf(&b, "## Comments (%d)\n\n", len(resp.Comments))
	if len(resp.Comments) == 0 {
		b.WriteString("No comments.\n")
		return b.String()
	}
	for _, c := range resp.Comments {
		author := c.AuthorHandle
		if author == "" {
			author = derefString(c.AuthorGitHubLogin)
		}
		head := fmt.Sprintf("- @%s", cleanInline(author))
		if c.Kind != "" {
			head += " [" + cleanInline(c.Kind) + "]"
		}
		if c.ReviewState != nil {
			head += " review=" + cleanInline(*c.ReviewState)
		}
		if c.IsAnswer {
			head += " (answer)"
		}
		if ts := fmtMillis(c.CreatedAt); ts != "" {
			head += " · " + ts
		}
		b.WriteString(head + "\n")
		if body := cleanBlock(c.Body); body != "" {
			for _, line := range strings.Split(body, "\n") {
				b.WriteString("  " + line + "\n")
			}
		}
	}
	return b.String()
}

func renderTriageMarkdown(resp *client.TriageResponse) string {
	var b strings.Builder
	b.WriteString("# Triage\n\n")
	sections := []struct {
		title string
		items []client.Thread
	}{
		{"Unanswered community threads", resp.UnansweredCommunity},
		{"Unlabeled issues", resp.UnlabeledIssues},
		{"Pending PRs", resp.PendingReviews},
	}
	for _, sec := range sections {
		fmt.Fprintf(&b, "## %s (%d)\n\n", sec.title, len(sec.items))
		if len(sec.items) == 0 {
			b.WriteString("None.\n\n")
			continue
		}
		for _, t := range sec.items {
			b.WriteString(strings.Join(threadSummaryLines(t), "\n"))
			b.WriteString("\n")
		}
		b.WriteString("\n")
	}
	return b.String()
}

func renderOrgInfoMarkdown(snap *client.OrgSnapshotResponse) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Organization: %s\n\n", cleanInline(snap.GitHubOrg))
	if org := snap.Organization; len(org) > 0 {
		if v := mapString(org, "display_name"); v != "" {
			fmt.Fprintf(&b, "- display_name: %s\n", cleanInline(v))
		}
		if v := mapString(org, "description"); v != "" {
			fmt.Fprintf(&b, "- description: %s\n", cleanInline(v))
		}
		if v := mapString(org, "website"); v != "" {
			fmt.Fprintf(&b, "- website: %s\n", cleanInline(v))
		}
		if v := mapString(org, "discussion_repo"); v != "" {
			fmt.Fprintf(&b, "- discussion_repo: %s\n", cleanInline(v))
		}
	}
	if snap.CommitSHA != "" {
		fmt.Fprintf(&b, "- commit_sha: %s\n", cleanInline(snap.CommitSHA))
	}
	fmt.Fprintf(&b, "- members: %d\n- groups: %d\n- repos: %d\n- sources: %d\n", len(snap.Members), len(snap.Groups), len(snap.Repos), len(snap.Sources))
	if len(snap.Groups) > 0 {
		b.WriteString("\n## Groups\n\n")
		for _, g := range snap.Groups {
			line := fmt.Sprintf("- **%s** (%s)", cleanInline(g.Key), cleanInline(nonEmptyValue(g.Kind, "group")))
			if g.Description != "" {
				line += " — " + cleanInline(g.Description)
			}
			b.WriteString(line + "\n")
		}
	}
	if len(snap.Repos) > 0 {
		b.WriteString("\n## Repositories\n\n")
		for _, r := range snap.Repos {
			name := r.FullName
			if name == "" {
				name = snap.GitHubOrg + "/" + r.Name
			}
			line := "- `" + cleanInline(name) + "`"
			if desc := derefString(r.Description); desc != "" {
				line += " — " + cleanInline(desc)
			}
			if len(r.OwnerGroups) > 0 {
				line += " (owners: " + cleanInline(strings.Join(r.OwnerGroups, ", ")) + ")"
			}
			b.WriteString(line + "\n")
		}
	}
	if len(snap.Sources) > 0 {
		b.WriteString("\n## Sources\n\n")
		for _, s := range snap.Sources {
			fmt.Fprintf(&b, "- `%s/%s` — space=%s channel=%s kind=%s group=%s\n",
				cleanInline(s.Provider), cleanInline(s.Name), cleanInline(s.SpaceID), cleanInline(s.ChannelID), cleanInline(s.Kind), cleanInline(derefString(s.GroupKey)))
		}
	}
	return b.String()
}

func renderMembersMarkdown(snap *client.OrgSnapshotResponse) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Members — %s\n\n", cleanInline(snap.GitHubOrg))
	if len(snap.Members) == 0 {
		b.WriteString("No members declared.\n")
		return b.String()
	}
	for _, m := range snap.Members {
		name := cleanInline(derefString(m.Name))
		if name == "" {
			name = cleanInline(m.Key)
		}
		fmt.Fprintf(&b, "- **%s** (@%s, %s)", name, cleanInline(derefString(m.GitHubLogin)), cleanInline(nonEmptyValue(m.OrgRole, "member")))
		if bio := derefString(m.Bio); bio != "" {
			b.WriteString(" — " + cleanInline(bio))
		}
		b.WriteString("\n")
		if len(m.Identities) > 0 {
			keys := make([]string, 0, len(m.Identities))
			for k := range m.Identities {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			parts := make([]string, 0, len(keys))
			for _, k := range keys {
				parts = append(parts, k+"="+cleanInline(fmt.Sprint(m.Identities[k])))
			}
			b.WriteString("  - identities: " + strings.Join(parts, ", ") + "\n")
		}
	}
	return b.String()
}

func renderGroupsMarkdown(snap *client.OrgSnapshotResponse) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Groups — %s\n\n", cleanInline(snap.GitHubOrg))
	if len(snap.Groups) == 0 {
		b.WriteString("No groups declared.\n")
		return b.String()
	}
	for _, g := range snap.Groups {
		fmt.Fprintf(&b, "- **%s** (%s)", cleanInline(g.Key), cleanInline(nonEmptyValue(g.Kind, "group")))
		if g.Description != "" {
			b.WriteString(" — " + cleanInline(g.Description))
		}
		b.WriteString("\n")
		if len(g.Leads) > 0 {
			b.WriteString("  - leads: " + cleanInline(strings.Join(g.Leads, ", ")) + "\n")
		}
		if len(g.Members) > 0 {
			b.WriteString("  - members: " + cleanInline(strings.Join(g.Members, ", ")) + "\n")
		}
	}
	return b.String()
}

func renderRepoOwnersMarkdown(snap *client.OrgSnapshotResponse, repoName string, payload map[string]any) string {
	var b strings.Builder
	fullName, _ := payload["repo_full_name"].(string)
	if fullName == "" {
		fullName = strings.ToLower(snap.GitHubOrg + "/" + repoName)
	}
	fmt.Fprintf(&b, "# Repository owners: `%s`\n\n", cleanInline(fullName))
	found, _ := payload["found"].(bool)
	if !found {
		fmt.Fprintf(&b, "Repository `%s` was not found in org %s.\n", cleanInline(repoName), cleanInline(snap.GitHubOrg))
		return b.String()
	}
	if desc, _ := payload["description"].(string); desc != "" {
		fmt.Fprintf(&b, "- description: %s\n", cleanInline(desc))
	}
	groupsByKey := map[string]client.OrgGroup{}
	for _, g := range snap.Groups {
		groupsByKey[strings.ToLower(g.Key)] = g
	}
	var foundRepo *client.OrgRepo
	for i := range snap.Repos {
		if strings.EqualFold(snap.Repos[i].FullName, fullName) || strings.EqualFold(snap.Repos[i].Name, repoName) {
			r := snap.Repos[i]
			foundRepo = &r
			break
		}
	}
	if foundRepo == nil || len(foundRepo.OwnerGroups) == 0 {
		b.WriteString("- owners: (none)\n")
		return b.String()
	}
	b.WriteString("- owners:\n")
	for _, key := range foundRepo.OwnerGroups {
		g, ok := groupsByKey[strings.ToLower(key)]
		if !ok {
			fmt.Fprintf(&b, "  - **%s**\n", cleanInline(key))
			continue
		}
		line := fmt.Sprintf("  - **%s** (%s)", cleanInline(g.Key), cleanInline(nonEmptyValue(g.Kind, "group")))
		if g.Description != "" {
			line += " — " + cleanInline(g.Description)
		}
		b.WriteString(line + "\n")
		if len(g.Leads) > 0 {
			b.WriteString("    - leads: " + cleanInline(strings.Join(g.Leads, ", ")) + "\n")
		}
		if len(g.Members) > 0 {
			b.WriteString("    - members: " + cleanInline(strings.Join(g.Members, ", ")) + "\n")
		}
	}
	return b.String()
}

func renderWhoisMarkdown(handle string, m client.OrgMember) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Whois: %s\n\n", cleanInline(handle))
	fmt.Fprintf(&b, "- key: %s\n", cleanInline(m.Key))
	fmt.Fprintf(&b, "- name: %s\n", cleanInline(derefString(m.Name)))
	fmt.Fprintf(&b, "- github_login: @%s\n", cleanInline(derefString(m.GitHubLogin)))
	fmt.Fprintf(&b, "- org_role: %s\n", cleanInline(nonEmptyValue(m.OrgRole, "member")))
	if bio := derefString(m.Bio); bio != "" {
		fmt.Fprintf(&b, "- bio: %s\n", cleanInline(bio))
	}
	if len(m.Identities) > 0 {
		keys := make([]string, 0, len(m.Identities))
		for k := range m.Identities {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		b.WriteString("- identities:\n")
		for _, k := range keys {
			fmt.Fprintf(&b, "  - %s: %s\n", cleanInline(k), cleanInline(fmt.Sprint(m.Identities[k])))
		}
	}
	return b.String()
}

func renderContributorMarkdown(d *client.ContributorDetailResponse) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Contributor: %s\n\n", cleanInline(d.Login))
	if d.Found {
		b.WriteString("- found: true\n")
	}
	if d.IsBot {
		b.WriteString("- is_bot: true\n")
	}
	if d.AvatarURL != nil && *d.AvatarURL != "" {
		fmt.Fprintf(&b, "- avatar_url: %s\n", cleanInline(*d.AvatarURL))
	}
	b.WriteString("\n## Metrics\n\n")
	fmt.Fprintf(&b, "- prs_opened: %d\n- prs_merged: %d\n- prs_reviewed: %d\n- issues_opened: %d\n- discussions_opened: %d\n- discussions_answered: %d\n",
		d.Totals.PRsOpened, d.Totals.PRsMerged, d.Totals.PRsReviewed, d.Totals.IssuesOpened, d.Totals.DiscussionsOpened, d.Totals.DiscussionsAnswered)
	fmt.Fprintf(&b, "- total_additions: %d\n- total_deletions: %d\n", d.Totals.TotalAdditions, d.Totals.TotalDeletions)
	if ts := fmtMillis(d.FirstSeenAt); ts != "" {
		fmt.Fprintf(&b, "- first_seen_at: %s\n", ts)
	}
	if ts := fmtMillis(d.LastActiveAt); ts != "" {
		fmt.Fprintf(&b, "- last_active_at: %s\n", ts)
	}
	if len(d.Roles) > 0 {
		b.WriteString("\n## Roles\n\n")
		for _, r := range d.Roles {
			line := "- " + cleanInline(nonEmptyValue(r.OrgRole, "member"))
			if r.GitHubOrg != "" {
				line += " @ " + cleanInline(r.GitHubOrg)
			}
			if r.Key != "" {
				line += " / " + cleanInline(r.Key)
			}
			if name := derefString(r.Name); name != "" {
				line += " — " + cleanInline(name)
			}
			if bio := derefString(r.Bio); bio != "" {
				line += " (" + cleanInline(bio) + ")"
			}
			b.WriteString(strings.TrimSpace(line) + "\n")
		}
	}
	if len(d.Orgs) > 0 {
		fmt.Fprintf(&b, "\n## Organizations (%d)\n\n", len(d.Orgs))
		for _, o := range d.Orgs {
			line := fmt.Sprintf("- **%s**", cleanInline(o.GitHubOrg))
			if role := derefString(o.Role); role != "" {
				line += " · role=" + cleanInline(role)
			}
			line += fmt.Sprintf(" · prs_opened=%d · prs_merged=%d · prs_reviewed=%d · issues_opened=%d · discussions_opened=%d · discussions_answered=%d · additions=%d · deletions=%d",
				o.PRsOpened, o.PRsMerged, o.PRsReviewed, o.IssuesOpened, o.DiscussionsOpened, o.DiscussionsAnswered, o.TotalAdditions, o.TotalDeletions)
			b.WriteString(line + "\n")
		}
	}
	if len(d.Recent.Threads) > 0 || len(d.Recent.MergedPRs) > 0 {
		b.WriteString("\n## Recent\n\n")
		for _, t := range d.Recent.Threads {
			line := "- "
			if t.Kind != "" {
				line += "[" + cleanInline(t.Kind) + "] "
			}
			line += cleanInline(t.Title)
			if t.URI != "" {
				line += " — `" + cleanInline(t.URI) + "`"
			}
			if t.URL != "" {
				line += " " + cleanInline(t.URL)
			}
			b.WriteString(strings.TrimSpace(line) + "\n")
		}
		for _, mp := range d.Recent.MergedPRs {
			line := fmt.Sprintf("- [pr] %s — `%s` +%d/-%d (%d files)",
				cleanInline(mp.Title), cleanInline(mp.ThreadURI), mp.Additions, mp.Deletions, mp.ChangedFiles)
			if mp.URL != "" {
				line += " " + cleanInline(mp.URL)
			}
			b.WriteString(strings.TrimSpace(line) + "\n")
		}
	}
	return b.String()
}

func renderContributorsMarkdown(resp *client.ContributorsResponse) string {
	var b strings.Builder
	b.WriteString("# Contributors\n\n")
	if resp == nil || len(resp.Contributors) == 0 {
		b.WriteString("No contributors found.\n")
		return b.String()
	}
	if resp.Org != nil && *resp.Org != "" {
		fmt.Fprintf(&b, "Org: %s · Total: %d · showing %d\n\n", cleanInline(*resp.Org), resp.Total, len(resp.Contributors))
	} else {
		fmt.Fprintf(&b, "Total: %d · showing %d\n\n", resp.Total, len(resp.Contributors))
	}
	for _, c := range resp.Contributors {
		fmt.Fprintf(&b, "- **%s** — merged=%d opened=%d reviewed=%d issues=%d discussions=%d/%d additions=%d deletions=%d",
			cleanInline(c.GitHubLogin), c.PRsMerged, c.PRsOpened, c.PRsReviewed, c.IssuesOpened,
			c.DiscussionsOpened, c.DiscussionsAnswered, c.TotalAdditions, c.TotalDeletions)
		if len(c.Orgs) > 0 {
			b.WriteString(" · orgs=" + cleanInline(strings.Join(c.Orgs, ", ")))
		}
		if c.IsBot {
			b.WriteString(" (bot)")
		}
		b.WriteString("\n")
	}
	return b.String()
}

func renderEventsMarkdown(resp *client.EventsResponse) string {
	var b strings.Builder
	b.WriteString("# Events\n\n")
	if !resp.Enabled {
		b.WriteString("Event audit is disabled on this endpoint (events.mode = \"off\").\n")
		return b.String()
	}
	if len(resp.Events) == 0 {
		b.WriteString("No events found.\n")
		return b.String()
	}
	for _, e := range resp.Events {
		line := fmt.Sprintf("- `%s` **%s**", cleanInline(e.EventType), cleanInline(e.Summary))
		if e.GitHubOrg != "" {
			line += " · org=" + cleanInline(e.GitHubOrg)
		}
		if actor := derefString(e.Actor); actor != "" {
			line += " · actor=" + cleanInline(actor)
		}
		if target := derefString(e.TargetURI); target != "" {
			line += " · target=`" + cleanInline(target) + "`"
		}
		if ts := fmtMillis(e.OccurredAt); ts != "" {
			line += " · " + ts
		}
		b.WriteString(line + "\n")
	}
	return b.String()
}

func renderHealthMarkdown(h *client.HealthResponse) string {
	var b strings.Builder
	b.WriteString("# Health\n\n")
	fmt.Fprintf(&b, "- ok: %t\n", h.Ok)
	if h.SiteName != "" {
		fmt.Fprintf(&b, "- site_name: %s\n", cleanInline(h.SiteName))
	}
	if h.D1 != "" {
		fmt.Fprintf(&b, "- d1: %s\n", cleanInline(h.D1))
	}
	if h.EventsMode != "" {
		fmt.Fprintf(&b, "- events_mode: %s\n", cleanInline(h.EventsMode))
	}
	if ts := fmtMillis(h.GeneratedAt); ts != "" {
		fmt.Fprintf(&b, "- generated_at: %s\n", ts)
	}
	if ts := fmtMillis(derefInt64(h.WebhookLastReceivedAt)); ts != "" {
		fmt.Fprintf(&b, "- webhook_last_received_at: %s\n", ts)
	}
	fmt.Fprintf(&b, "- org_configs: %d\n- sync_tasks: %d\n- errors: %d\n", len(h.OrgConfigs), len(h.SyncTasks), len(h.Errors))
	if len(h.OrgConfigs) > 0 {
		b.WriteString("\n## Org configs\n\n")
		for _, oc := range h.OrgConfigs {
			fmt.Fprintf(&b, "- `%s` — commit `%s` (pushed %s)\n", cleanInline(oc.GitHubOrg), cleanInline(oc.CommitSHA), fmtMillis(oc.PushedAt))
		}
	}
	if len(h.SyncTasks) > 0 {
		b.WriteString("\n## Sync tasks\n\n")
		for _, t := range h.SyncTasks {
			line := fmt.Sprintf("- `%s` (%s) status=%s errors=%d", cleanInline(t.TaskKey), cleanInline(t.GitHubOrg), cleanInline(t.Status), t.ErrorCount)
			if le := derefString(t.LastError); le != "" {
				line += " last_error=" + cleanInline(le)
			}
			b.WriteString(line + "\n")
		}
	}
	if len(h.Errors) > 0 {
		b.WriteString("\n## Errors\n\n")
		for _, t := range h.Errors {
			fmt.Fprintf(&b, "- `%s` (%s): %s\n", cleanInline(t.TaskKey), cleanInline(t.GitHubOrg), cleanInline(derefString(t.LastError)))
		}
	}
	return b.String()
}
