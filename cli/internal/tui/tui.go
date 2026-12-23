// Package tui implements a lightweight bubbletea/v2 terminal explorer for OSDI
// orgs and unified threads.
package tui

import (
	"context"
	"fmt"
	"strings"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/ansi"

	"github.com/xaclabs/osdi/cli/internal/client"
)

type orgsLoadedMsg struct {
	orgs []OrgSummary
	err  error
}

// OrgSummary is one org row displayed by the explorer.
type OrgSummary struct {
	CommitSHA *string
	GitHubOrg string
	PushedAt  *int64
}

type threadsLoadedMsg struct {
	org     string
	threads []client.Thread
	total   int64
	err     error
}

type contextLoadedMsg struct {
	uri     string
	context *client.ContextResponse
	err     error
}

// Model is the Bubble Tea model.
type Model struct {
	endpoint string
	api      *client.Client

	screen    string // "orgs" | "threads" | "context"
	orgs      []OrgSummary
	threads   []client.Thread
	total     int64
	selected  string
	threadURI string
	context   *client.ContextResponse
	ctxOffset int
	cursor    int
	loading   bool
	err       string
	width     int
	height    int
}

// New creates a TUI model for endpoint.
func New(endpoint string) *Model {
	return &Model{
		endpoint: strings.TrimRight(strings.TrimSpace(endpoint), "/"),
		api:      client.New(endpoint),
		screen:   "orgs",
		loading:  true,
		width:    80,
		height:   24,
	}
}

func (m *Model) Init() tea.Cmd {
	return m.loadOrgsCmd()
}

func (m *Model) loadOrgsCmd() tea.Cmd {
	api := m.api
	return func() tea.Msg {
		meta, err := api.GetMeta(context.Background())
		if err != nil {
			return orgsLoadedMsg{err: err}
		}
		orgs := make([]OrgSummary, 0, len(meta.Orgs))
		for _, o := range meta.Orgs {
			orgs = append(orgs, OrgSummary{GitHubOrg: o.GitHubOrg, CommitSHA: o.CommitSHA, PushedAt: o.PushedAt})
		}
		return orgsLoadedMsg{orgs: orgs}
	}
}

func (m *Model) loadThreadsCmd(org string) tea.Cmd {
	api := m.api
	return func() tea.Msg {
		resp, err := api.ListThreads(context.Background(), client.ThreadParams{Org: org, Limit: 100})
		if err != nil {
			return threadsLoadedMsg{org: org, err: err}
		}
		return threadsLoadedMsg{org: org, threads: resp.Threads, total: resp.Total}
	}
}

func (m *Model) loadContextCmd(uri string) tea.Cmd {
	api := m.api
	return func() tea.Msg {
		resp, err := api.GetContext(context.Background(), uri)
		if err != nil {
			return contextLoadedMsg{uri: uri, err: err}
		}
		return contextLoadedMsg{uri: uri, context: resp}
	}
}

func (m *Model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case tea.WindowSizeMsg:
		if msg.Width > 0 {
			m.width = msg.Width
		}
		if msg.Height > 0 {
			m.height = msg.Height
		}
		return m, nil
	case orgsLoadedMsg:
		m.loading = false
		if msg.err != nil {
			m.err = msg.err.Error()
		} else {
			m.err = ""
			m.orgs = msg.orgs
			m.cursor = 0
		}
		return m, nil
	case threadsLoadedMsg:
		m.loading = false
		if msg.err != nil {
			m.err = msg.err.Error()
		} else {
			m.err = ""
			m.threads = msg.threads
			m.total = msg.total
			m.selected = msg.org
			m.cursor = 0
		}
		return m, nil
	case contextLoadedMsg:
		m.loading = false
		if msg.err != nil {
			m.err = msg.err.Error()
		} else {
			m.err = ""
			m.context = msg.context
			m.threadURI = msg.uri
			m.ctxOffset = 0
		}
		return m, nil
	case tea.KeyPressMsg:
		key := msg.String()
		switch key {
		case "ctrl+c", "q":
			return m, func() tea.Msg { return tea.Quit() }
		case "up", "k":
			if m.screen == "context" {
				if m.ctxOffset > 0 {
					m.ctxOffset--
				}
				return m, nil
			}
			if m.cursor > 0 {
				m.cursor--
			}
			return m, nil
		case "down", "j":
			if m.screen == "context" {
				m.ctxOffset++
				return m, nil
			}
			max := 0
			if m.screen == "orgs" {
				max = len(m.orgs)
			} else {
				max = len(m.threads)
			}
			if m.cursor < max-1 {
				m.cursor++
			}
			return m, nil
		case "r":
			m.loading = true
			m.err = ""
			switch m.screen {
			case "orgs":
				return m, m.loadOrgsCmd()
			case "threads":
				if m.selected != "" {
					return m, m.loadThreadsCmd(m.selected)
				}
				// No org selected (e.g. previous load failed): reload org list
				// instead of leaving the loading spinner frozen.
				m.screen = "orgs"
				return m, m.loadOrgsCmd()
			case "context":
				if m.threadURI != "" {
					return m, m.loadContextCmd(m.threadURI)
				}
				m.screen = "threads"
				if m.selected != "" {
					return m, m.loadThreadsCmd(m.selected)
				}
				m.screen = "orgs"
				return m, m.loadOrgsCmd()
			}
			return m, nil
		case "enter":
			if m.screen == "orgs" && m.cursor >= 0 && m.cursor < len(m.orgs) {
				org := m.orgs[m.cursor].GitHubOrg
				m.selected = org
				m.screen = "threads"
				m.loading = true
				m.err = ""
				m.threads = nil
				m.cursor = 0
				return m, m.loadThreadsCmd(org)
			}
			if m.screen == "threads" && m.cursor >= 0 && m.cursor < len(m.threads) {
				th := m.threads[m.cursor]
				if th.URI != "" {
					m.threadURI = th.URI
					m.screen = "context"
					m.loading = true
					m.err = ""
					m.context = nil
					m.ctxOffset = 0
					return m, m.loadContextCmd(th.URI)
				}
			}
			return m, nil
		case "esc", "b", "backspace":
			if m.screen == "context" {
				m.screen = "threads"
				m.loading = false
				m.err = ""
				m.context = nil
				m.ctxOffset = 0
				return m, nil
			}
			if m.screen == "threads" {
				m.screen = "orgs"
				m.loading = false
				m.selected = ""
				m.cursor = 0
				m.err = ""
				return m, nil
			}
			return m, nil
		}
	}
	return m, nil
}

func (m *Model) View() tea.View {
	var lines []string
	title := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6"))
	selected := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("2"))
	dim := lipgloss.NewStyle().Foreground(lipgloss.Color("#CBD5E1"))
	errStyle := lipgloss.NewStyle().Foreground(lipgloss.Color("1")).Bold(true)

	lines = append(lines, title.Render("OSDI Terminal Explorer"))
	lines = append(lines, dim.Render("Endpoint: "+nonEmpty(m.endpoint, "(not configured)")))
	if m.err != "" {
		lines = append(lines, errStyle.Render("Error: "+m.err))
	}
	lines = append(lines, "")

	switch m.screen {
	case "orgs":
		lines = append(lines, lipgloss.NewStyle().Bold(true).Render("Organizations"))
		if m.loading {
			lines = append(lines, dim.Render("Loading organizations…"))
		} else if len(m.orgs) == 0 {
			lines = append(lines, dim.Render("No organizations found. Press r to reload, q to quit."))
		}
		for i, org := range m.orgs {
			name := org.GitHubOrg
			if name == "" {
				name = "(unknown)"
			}
			commit := ""
			if org.CommitSHA != nil && *org.CommitSHA != "" {
				short := *org.CommitSHA
				if len(short) > 10 {
					short = short[:10]
				}
				commit = "commit " + short
			}
			if i == m.cursor {
				plain := name
				if commit != "" {
					plain += "  " + commit
				}
				lines = append(lines, selected.Render("> "+plain))
			} else if commit != "" {
				lines = append(lines, "  "+name+"  "+dim.Render(commit))
			} else {
				lines = append(lines, "  "+name)
			}
		}
		lines = append(lines, "")
		lines = append(lines, dim.Render("↑/k ↓/j move · enter browse threads · r reload · q quit"))
	case "threads":
		header := fmt.Sprintf("Threads — %s", nonEmpty(m.selected, "all"))
		if m.total > 0 {
			header += fmt.Sprintf(" (%d)", m.total)
		}
		lines = append(lines, lipgloss.NewStyle().Bold(true).Render(header))
		if m.loading {
			lines = append(lines, dim.Render("Loading threads…"))
		} else if len(m.threads) == 0 {
			lines = append(lines, dim.Render("No threads found. Press esc to go back, r to reload, q to quit."))
		}
		visible := m.height - 8
		if visible < 4 {
			visible = 4
		}
		start := 0
		if m.cursor >= visible {
			start = m.cursor - visible + 1
		}
		end := start + visible
		if end > len(m.threads) {
			end = len(m.threads)
		}
		for i := start; i < end; i++ {
			th := m.threads[i]
			plain := fmt.Sprintf("[%s] %s — %s", nonEmpty(th.Kind, "thread"), th.Title, th.URI)
			if i == m.cursor {
				lines = append(lines, selected.Render("> "+plain))
			} else {
				lines = append(lines, "  "+plain)
			}
		}
		lines = append(lines, "")
		lines = append(lines, dim.Render("↑/k ↓/j move · enter view thread · esc back · r reload · q quit"))
	case "context":
		header := fmt.Sprintf("Thread — %s", nonEmpty(m.threadURI, "unknown"))
		lines = append(lines, lipgloss.NewStyle().Bold(true).Render(header))
		if m.loading {
			lines = append(lines, dim.Render("Loading context…"))
		} else {
			lines = append(lines, m.contextLines()...)
		}
		lines = append(lines, "")
		lines = append(lines, dim.Render("↑/k ↓/j scroll · esc/b back · r reload · q quit"))
	}

	// Apply scroll offset in context view for the content body.
	if m.screen == "context" && !m.loading && m.ctxOffset > 0 && len(lines) > 0 {
		headerCount := 4 + 2 // title/endpoint/error/blank/header + blank
		contentStart := headerCount
		if contentStart < len(lines)-1 {
			maxOffset := len(lines) - 1 - contentStart
			if maxOffset < 0 {
				maxOffset = 0
			}
			off := m.ctxOffset
			if off > maxOffset {
				off = maxOffset
				m.ctxOffset = maxOffset
			}
			if off > 0 && contentStart+off < len(lines)-1 {
				lines = append(lines[:contentStart], lines[contentStart+off:]...)
			}
		}
	}

	width := m.width
	if width <= 0 {
		width = 80
	}
	var b strings.Builder
	for _, line := range lines {
		b.WriteString(ansi.Truncate(line, width, "…"))
		b.WriteString("\n")
	}
	v := tea.NewView(b.String())
	v.AltScreen = true
	return v
}

func (m *Model) contextLines() []string {
	if m.context == nil {
		return []string{"No context returned."}
	}
	var lines []string
	th := m.context.Thread
	if th.Title != "" {
		lines = append(lines, "Title: "+strings.ReplaceAll(th.Title, "\n", " "))
	}
	if th.State != "" {
		lines = append(lines, "State: "+th.State)
	}
	author := th.AuthorHandle
	if author == "" && th.AuthorGitHubLogin != nil {
		author = *th.AuthorGitHubLogin
	}
	if author != "" {
		lines = append(lines, "Author: @"+author)
	}
	if len(th.Labels) > 0 {
		lines = append(lines, "Labels: "+strings.Join(th.Labels, ", "))
	}
	if th.URL != "" {
		lines = append(lines, "URL: "+th.URL)
	}
	if th.Body != "" {
		lines = append(lines, "")
		lines = append(lines, "Body:")
		for _, line := range strings.Split(strings.ReplaceAll(th.Body, "\r\n", "\n"), "\n") {
			lines = append(lines, "  "+line)
		}
	}
	if len(m.context.ResponsibleGroups) > 0 {
		lines = append(lines, "")
		lines = append(lines, "Responsible groups:")
		for _, g := range m.context.ResponsibleGroups {
			line := "  - " + g.Key
			if g.Kind != "" {
				line += " (" + g.Kind + ")"
			}
			lines = append(lines, line)
		}
	}
	links := m.context.AllLinks()
	if len(links) > 0 {
		lines = append(lines, "")
		lines = append(lines, fmt.Sprintf("Links (%d):", len(links)))
		for _, l := range links {
			lines = append(lines, fmt.Sprintf("  - %s -[%s]-> %s", l.FromURI, l.Relation, l.ToURI))
		}
	}
	lines = append(lines, "")
	lines = append(lines, fmt.Sprintf("Comments (%d):", len(m.context.Comments)))
	for _, c := range m.context.Comments {
		who := c.AuthorHandle
		if who == "" && c.AuthorGitHubLogin != nil {
			who = *c.AuthorGitHubLogin
		}
		body := strings.ReplaceAll(c.Body, "\r\n", "\n")
		body = strings.ReplaceAll(body, "\n", " ")
		lines = append(lines, fmt.Sprintf("  - @%s: %s", who, body))
	}
	return lines
}

func nonEmpty(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return s
}

// Run starts the interactive explorer.
func Run(endpoint string) error {
	p := tea.NewProgram(New(endpoint))
	_, err := p.Run()
	return err
}
