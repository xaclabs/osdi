package reconcile

import (
	"fmt"
	"strings"

	"charm.land/lipgloss/v2"
)

// RenderMarkdown renders a plan as a clean Markdown diff table suitable for PR comments.
func RenderMarkdown(p *Plan) string {
	if p == nil {
		return "## OSDI Plan\n\nNo changes detected.\n"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "## OSDI Plan: %s\n\n", p.Org)
	safe, moderate, destructive, unmanaged := p.Counts()
	total := safe + moderate + destructive
	if total == 0 {
		b.WriteString("**No changes detected.**")
	} else {
		fmt.Fprintf(&b, "**%d change(s):** %d SAFE, %d MODERATE, %d DESTRUCTIVE", total, safe, moderate, destructive)
	}
	if unmanaged > 0 {
		fmt.Fprintf(&b, " · %d unmanaged informational", unmanaged)
	}
	b.WriteString("\n")
	for _, w := range p.Warnings {
		fmt.Fprintf(&b, "\n> Warning: %s\n", mdCell(w))
	}

	var changes, infos []Action
	for _, a := range p.Actions {
		if a.Risk == RiskUnmanaged {
			infos = append(infos, a)
		} else {
			changes = append(changes, a)
		}
	}
	if len(changes) > 0 {
		b.WriteString("\n| Risk | Resource | Target | Change | Before | After |\n")
		b.WriteString("| --- | --- | --- | --- | --- | --- |\n")
		for _, a := range changes {
			fmt.Fprintf(&b, "| %s | %s | `%s` | %s | %s | %s |\n",
				a.Risk.Tag(), mdCell(a.Resource), mdCell(a.Target), mdCell(a.Summary),
				mdValue(a.Before), mdValue(a.After))
		}
	}
	if len(infos) > 0 {
		b.WriteString("\n### Unmanaged resources (informational only)\n\n")
		for _, a := range infos {
			fmt.Fprintf(&b, "- `unmanaged` `%s` `%s` — %s\n", mdCell(a.Resource), mdCell(a.Target), mdCell(a.Summary))
		}
	}
	return b.String()
}

func mdCell(s string) string {
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "|", "\\|")
	return s
}

func mdValue(s string) string {
	if s == "" {
		return "—"
	}
	return "`" + strings.ReplaceAll(mdCell(s), "`", "'") + "`"
}

// RenderTree renders the plan as a Terraform-style diff tree. When color is
// true lipgloss styling is applied; when false the output is plain text with
// zero ANSI escape codes.
func RenderTree(p *Plan, color bool) string {
	if p == nil {
		return "OSDI Plan: no changes detected\n"
	}
	styleFor := func(risk Risk) lipgloss.Style {
		if !color {
			return lipgloss.NewStyle()
		}
		switch risk {
		case RiskSafe:
			return lipgloss.NewStyle().Foreground(lipgloss.Color("2")).Bold(true)
		case RiskModerate:
			return lipgloss.NewStyle().Foreground(lipgloss.Color("3")).Bold(true)
		case RiskDestructive:
			return lipgloss.NewStyle().Foreground(lipgloss.Color("1")).Bold(true)
		default:
			return lipgloss.NewStyle().Foreground(lipgloss.Color("8")).Faint(true)
		}
	}
	title := fmt.Sprintf("OSDI Plan: %s", p.Org)
	if color {
		title = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6")).Render(title)
	}
	riskTag := func(a Action) string {
		if !color {
			return a.Risk.Tag()
		}
		return styleFor(a.Risk).Render(a.Risk.Tag())
	}
	var b strings.Builder
	b.WriteString(title)
	b.WriteString("\n")
	safe, moderate, destructive, unmanaged := p.Counts()
	total := safe + moderate + destructive
	if total == 0 {
		b.WriteString("No changes detected.")
	} else {
		fmt.Fprintf(&b, "%d change(s): %d SAFE, %d MODERATE, %d DESTRUCTIVE", total, safe, moderate, destructive)
	}
	if unmanaged > 0 {
		fmt.Fprintf(&b, " (%d unmanaged informational)", unmanaged)
	}
	b.WriteString("\n")
	for _, w := range p.Warnings {
		fmt.Fprintf(&b, "Warning: %s\n", w)
	}

	var changes, infos []Action
	for _, a := range p.Actions {
		if a.Risk == RiskUnmanaged {
			infos = append(infos, a)
		} else {
			changes = append(changes, a)
		}
	}
	if len(changes) == 0 {
		b.WriteString("\nNo changes detected.\n")
	}
	for i, a := range changes {
		branch := "├─"
		child := "│  "
		if i == len(changes)-1 && len(infos) == 0 {
			branch = "└─"
			child = "   "
		}
		fmt.Fprintf(&b, "%s %s %s `%s`\n", branch, riskTag(a), a.Resource, a.Target)
		fmt.Fprintf(&b, "%s└─ %s\n", child, a.Summary)
		if a.Before != "" || a.After != "" {
			if a.Before != "" && a.Before != a.After {
				fmt.Fprintf(&b, "%s   - %s\n", child, a.Before)
			}
			if a.After != "" && a.Before != a.After {
				fmt.Fprintf(&b, "%s   + %s\n", child, a.After)
			}
		}
	}
	if len(infos) > 0 {
		unmanagedHeader := "unmanaged (informational only)"
		if color {
			unmanagedHeader = styleFor(RiskUnmanaged).Render(unmanagedHeader)
		}
		fmt.Fprintf(&b, "├─ %s\n", unmanagedHeader)
		for i, a := range infos {
			branch := "│  ├─"
			if i == len(infos)-1 {
				branch = "│  └─"
			}
			fmt.Fprintf(&b, "%s %s `%s`: %s\n", branch, a.Resource, a.Target, a.Summary)
		}
	}
	return b.String()
}
