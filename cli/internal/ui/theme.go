// Package ui provides the shared OSDI terminal visual language: the huh theme,
// explicit check-status rendering and Neo-Brutalist header/summary cards.
package ui

import (
	"fmt"
	"io"
	"os"
	"strings"

	"charm.land/huh/v2"
	"charm.land/huh/v2/spinner"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/term"
)

// OSDI Neo-Brutalist palette.
const (
	ColorViolet      = "#8B5CF6"
	ColorVioletDark  = "#6D28D9"
	ColorCoral       = "#FF5E3A"
	ColorSignalGreen = "#22C55E"
	ColorAmber       = "#F59E0B"
	ColorInk         = "#0D0D0D"
	ColorPaper       = "#FFFDF5"
	ColorMuted       = "#94A3B8"
	ColorMutedLight  = "#4B5563"
)

// CheckStatus is the explicit result of a single setup/setup-adjacent check.
type CheckStatus int

const (
	// CheckPass renders [✓] in Signal Green.
	CheckPass CheckStatus = iota
	// CheckFail renders [✗] in Coral.
	CheckFail
	// CheckPending renders [○] dimmed.
	CheckPending
	// CheckWarn renders [!] in Amber.
	CheckWarn
)

// Marker returns the literal status marker for the check.
func (s CheckStatus) Marker() string {
	switch s {
	case CheckPass:
		return "[✓]"
	case CheckFail:
		return "[✗]"
	case CheckWarn:
		return "[!]"
	default:
		return "[○]"
	}
}

func (s CheckStatus) markerColor() string {
	switch s {
	case CheckPass:
		return ColorSignalGreen
	case CheckFail:
		return ColorCoral
	case CheckWarn:
		return ColorAmber
	default:
		return ColorMuted
	}
}

// IsTTY reports whether w is connected to a terminal.
func IsTTY(w io.Writer) bool {
	f, ok := w.(*os.File)
	return ok && term.IsTerminal(f.Fd())
}

// IsTerminalReader reports whether r is a terminal input stream.
func IsTerminalReader(r io.Reader) bool {
	f, ok := r.(*os.File)
	return ok && term.IsTerminal(f.Fd())
}

// CheckPrinter writes visible, explicit check results to out. Every check in
// `osdi setup` must go through this printer: silent probes are forbidden.
type CheckPrinter struct {
	out io.Writer
}

// NewCheckPrinter constructs a CheckPrinter writing to out (stdout if nil).
func NewCheckPrinter(out io.Writer) *CheckPrinter {
	if out == nil {
		out = os.Stdout
	}
	return &CheckPrinter{out: out}
}

// Out returns the underlying writer.
func (p *CheckPrinter) Out() io.Writer {
	if p == nil || p.out == nil {
		return os.Stdout
	}
	return p.out
}

// Check writes one explicit status line: `[✓] label` or `[✓] label — detail`.
func (p *CheckPrinter) Check(status CheckStatus, label, detail string) {
	if p == nil {
		return
	}
	marker := status.Marker()
	markerOut := marker
	labelOut := label
	detailOut := detail
	if IsTTY(p.out) {
		markerOut = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(status.markerColor())).Render(marker)
		labelOut = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(ColorPaper)).Render(label)
		if detail != "" {
			detailOut = lipgloss.NewStyle().Foreground(lipgloss.Color(ColorMuted)).Render(detail)
		}
	}
	line := markerOut + " " + labelOut
	if strings.TrimSpace(detail) != "" {
		line += " — " + detailOut
	}
	_, _ = fmt.Fprintln(p.out, line)
}

// Pass prints a passing check line.
func (p *CheckPrinter) Pass(label, detail string) { p.Check(CheckPass, label, detail) }

// Fail prints a failing check line.
func (p *CheckPrinter) Fail(label, detail string) { p.Check(CheckFail, label, detail) }

// Pending prints a pending/not-configured check line.
func (p *CheckPrinter) Pending(label, detail string) { p.Check(CheckPending, label, detail) }

// Warn prints a warning check line.
func (p *CheckPrinter) Warn(label, detail string) { p.Check(CheckWarn, label, detail) }

// Line prints a plain informational line.
func (p *CheckPrinter) Line(format string, args ...any) {
	if p == nil {
		return
	}
	_, _ = fmt.Fprintf(p.out, format+"\n", args...)
}

// OSDITheme returns the crisp OSDI Neo-Brutalist huh theme:
// Violet focus, Coral errors, Signal Green success and high-contrast labels.
func OSDITheme() huh.Theme {
	return huh.ThemeFunc(func(isDark bool) *huh.Styles {
		t := huh.ThemeBase(isDark)

		violet := lipgloss.Color(ColorViolet)
		coral := lipgloss.Color(ColorCoral)
		green := lipgloss.Color(ColorSignalGreen)
		label := lipgloss.Color(ColorPaper)
		muted := lipgloss.Color(ColorMuted)
		if !isDark {
			label = lipgloss.Color("#111827")
			muted = lipgloss.Color(ColorMutedLight)
		}

		t.Focused.Base = t.Focused.Base.
			BorderStyle(lipgloss.ThickBorder()).
			BorderForeground(violet).
			PaddingLeft(1)
		t.Focused.Card = t.Focused.Base
		t.Focused.Title = lipgloss.NewStyle().Bold(true).Foreground(violet)
		t.Focused.NoteTitle = lipgloss.NewStyle().Bold(true).Foreground(violet).MarginBottom(1)
		t.Focused.Description = lipgloss.NewStyle().Foreground(muted)
		t.Focused.ErrorIndicator = lipgloss.NewStyle().SetString(" *").Foreground(coral).Bold(true)
		t.Focused.ErrorMessage = lipgloss.NewStyle().SetString(" *").Foreground(coral).Bold(true)
		t.Focused.SelectSelector = lipgloss.NewStyle().SetString("▸ ").Foreground(violet).Bold(true)
		t.Focused.NextIndicator = lipgloss.NewStyle().MarginLeft(1).SetString("→").Foreground(violet)
		t.Focused.PrevIndicator = lipgloss.NewStyle().MarginRight(1).SetString("←").Foreground(violet)
		t.Focused.Option = lipgloss.NewStyle().Foreground(label).Bold(true)
		t.Focused.SelectedOption = lipgloss.NewStyle().Foreground(green).Bold(true)
		t.Focused.UnselectedOption = lipgloss.NewStyle().Foreground(label)
		t.Focused.SelectedPrefix = lipgloss.NewStyle().SetString("[✓] ").Foreground(green).Bold(true)
		t.Focused.UnselectedPrefix = lipgloss.NewStyle().SetString("[ ] ").Foreground(muted)
		t.Focused.MultiSelectSelector = lipgloss.NewStyle().SetString("▸ ").Foreground(violet).Bold(true)
		t.Focused.FocusedButton = lipgloss.NewStyle().
			Bold(true).
			Foreground(lipgloss.Color(ColorInk)).
			Background(violet).
			Padding(0, 2)
		t.Focused.BlurredButton = lipgloss.NewStyle().
			Foreground(label).
			Background(lipgloss.Color("#1F2937")).
			Padding(0, 2)
		t.Focused.TextInput.Cursor = lipgloss.NewStyle().Foreground(violet)
		t.Focused.TextInput.CursorText = lipgloss.NewStyle()
		t.Focused.TextInput.Text = lipgloss.NewStyle().Foreground(label)
		t.Focused.TextInput.Placeholder = lipgloss.NewStyle().Foreground(muted)
		t.Focused.TextInput.Prompt = lipgloss.NewStyle().Foreground(violet).Bold(true)
		t.Focused.Directory = lipgloss.NewStyle().Foreground(violet)
		t.Focused.File = lipgloss.NewStyle().Foreground(label)

		t.Blurred = t.Focused
		t.Blurred.Base = t.Focused.Base.BorderStyle(lipgloss.HiddenBorder())
		t.Blurred.Card = t.Blurred.Base
		t.Blurred.NextIndicator = lipgloss.NewStyle()
		t.Blurred.PrevIndicator = lipgloss.NewStyle()
		t.Blurred.MultiSelectSelector = lipgloss.NewStyle().SetString("  ")

		t.Group.Title = lipgloss.NewStyle().Bold(true).Foreground(violet)
		t.Group.Description = lipgloss.NewStyle().Foreground(muted)
		t.FieldSeparator = lipgloss.NewStyle().SetString("\n\n")

		return t
	})
}

// OSDISpinnerTheme returns the huh spinner theme matching the OSDI palette.
func OSDISpinnerTheme() spinner.Theme {
	return spinner.ThemeFunc(func(isDark bool) *spinner.Styles {
		title := lipgloss.Color(ColorPaper)
		if !isDark {
			title = lipgloss.Color("#111827")
		}
		return &spinner.Styles{
			Spinner: lipgloss.NewStyle().Foreground(lipgloss.Color(ColorViolet)).Bold(true),
			Title:   lipgloss.NewStyle().Foreground(title),
		}
	})
}

// RenderHeader renders the phase progress header box for `osdi setup`.
func RenderHeader(mode string, phases []string) string {
	color := IsTTY(os.Stdout)
	accent := func(s string) string {
		if !color {
			return s
		}
		return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(ColorViolet)).Render(s)
	}
	title := "OSDI SETUP · " + mode
	lines := []string{accent(title)}
	if len(phases) > 0 {
		lines = append(lines, strings.Join(phases, "  →  "))
	}
	width := 0
	for _, line := range lines {
		plain := lipgloss.Width(line)
		if color {
			// Approximate width using rune count for the header; ANSI styling is
			// only applied on TTYs.
			plain = len([]rune(stripANSI(line)))
		}
		if plain > width {
			width = plain
		}
	}
	if width < len(title) {
		width = len(title)
	}
	border := "+" + strings.Repeat("-", width+2) + "+"
	var b strings.Builder
	b.WriteString(border)
	b.WriteByte('\n')
	for _, line := range lines {
		pad := width - len([]rune(stripANSI(line)))
		if pad < 0 {
			pad = 0
		}
		if color {
			// Recompute with visible width.
			pad = width - lipgloss.Width(line)
			if pad < 0 {
				pad = 0
			}
		}
		b.WriteString("| ")
		b.WriteString(line)
		b.WriteString(strings.Repeat(" ", pad))
		b.WriteString(" |\n")
	}
	b.WriteString(border)
	return b.String()
}

func stripANSI(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == 0x1b && i+1 < len(s) && s[i+1] == '[' {
			j := i + 2
			for j < len(s) && (s[j] < 0x40 || s[j] > 0x7e) {
				j++
			}
			if j < len(s) {
				i = j
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// CardField is one key/value row in the final summary card.
type CardField struct {
	Label string
	Value string
}

// RenderSummaryCard renders the final Neo-Brutalist summary card.
func RenderSummaryCard(title string, fields []CardField, footer []string) string {
	color := IsTTY(os.Stdout)
	width := len([]rune(title)) + 4
	for _, f := range fields {
		w := len([]rune(f.Label)) + 2 + len([]rune(f.Value))
		if w+2 > width {
			width = w + 2
		}
	}
	for _, line := range footer {
		for _, part := range strings.Split(line, "\n") {
			w := len([]rune(part)) + 2
			if w > width {
				width = w
			}
		}
	}
	if width < 40 {
		width = 40
	}
	accent := func(s string) string {
		if !color {
			return s
		}
		return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(ColorViolet)).Render(s)
	}
	ok := func(s string) string {
		if !color {
			return s
		}
		return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(ColorSignalGreen)).Render(s)
	}
	border := "+" + strings.Repeat("=", width) + "+"
	var b strings.Builder
	b.WriteString(border)
	b.WriteByte('\n')
	b.WriteString("| " + padRight(accent(title), width-2) + " |\n")
	b.WriteString("+" + strings.Repeat("-", width) + "+")
	b.WriteByte('\n')
	for _, f := range fields {
		row := f.Label + " : " + f.Value
		b.WriteString("| " + padRight(row, width-2) + " |\n")
	}
	if len(footer) > 0 {
		b.WriteString("+" + strings.Repeat("-", width) + "+")
		b.WriteByte('\n')
		for _, line := range footer {
			for _, part := range strings.Split(line, "\n") {
				b.WriteString("| " + padRight(ok(part), width-2) + " |\n")
			}
		}
	}
	b.WriteString(border)
	return b.String()
}

func padRight(s string, width int) string {
	w := len([]rune(stripANSI(s)))
	if IsTTY(os.Stdout) {
		w = lipgloss.Width(s)
	}
	if w >= width {
		return s
	}
	return s + strings.Repeat(" ", width-w)
}
