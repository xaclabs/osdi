// Package ui provides the shared OSDI terminal visual language: the huh theme,
// explicit check-status rendering and Neo-Brutalist header/summary cards.
package ui

import (
	"fmt"
	"io"
	"os"
	"strings"
	"sync"

	"charm.land/huh/v2"
	"charm.land/huh/v2/spinner"
	"charm.land/lipgloss/v2"
	"github.com/charmbracelet/x/term"
)

// High-contrast dark/light palette shared by OSDITheme, CheckPrinter,
// OSDISpinnerTheme and the card/header renderers. Dark terminal text must stay
// clearly readable: never use Faint or #555/#666 mid-grays on dark backgrounds.
const (
	ColorPrimaryDark      = "#F4F4F5"
	ColorPrimaryLight     = "#111827"
	ColorSecondaryDark    = "#D1D5DB"
	ColorSecondaryLight   = "#374151"
	ColorPlaceholderDark  = "#9CA3AF"
	ColorPlaceholderLight = "#6B7280"
	ColorAccentDark       = "#A78BFA"
	ColorAccentLight      = "#7C3AED"
	ColorSuccessDark      = "#4ADE80"
	ColorSuccessLight     = "#16A34A"
	ColorErrorDark        = "#FB7185"
	ColorErrorLight       = "#DC2626"
	ColorWarningDark      = "#FBBF24"
	ColorWarningLight     = "#D97706"
	ColorPendingDark      = "#CBD5E1"
	ColorPendingLight     = "#4B5563"
)

// Legacy exported palette names kept for the rest of the CLI.
const (
	ColorViolet      = ColorAccentDark
	ColorVioletDark  = ColorAccentLight
	ColorCoral       = ColorErrorDark
	ColorSignalGreen = ColorSuccessDark
	ColorAmber       = ColorWarningDark
	ColorInk         = "#0D0D0D"
	ColorPaper       = ColorPrimaryDark
	ColorMuted       = ColorSecondaryDark
	ColorMutedLight  = ColorSecondaryLight
)

// Responsive banner bounds.
const (
	minHeaderTerminalWidth = 48
	maxHeaderTerminalWidth = 88
	defaultTerminalWidth   = 76
)

var (
	darkOnce sync.Once
	darkBG   bool
)

func primaryColor(isDark bool) string {
	if isDark {
		return ColorPrimaryDark
	}
	return ColorPrimaryLight
}

func secondaryColor(isDark bool) string {
	if isDark {
		return ColorSecondaryDark
	}
	return ColorSecondaryLight
}

func placeholderColor(isDark bool) string {
	if isDark {
		return ColorPlaceholderDark
	}
	return ColorPlaceholderLight
}

func accentColor(isDark bool) string {
	if isDark {
		return ColorAccentDark
	}
	return ColorAccentLight
}

func successColor(isDark bool) string {
	if isDark {
		return ColorSuccessDark
	}
	return ColorSuccessLight
}

func errorColor(isDark bool) string {
	if isDark {
		return ColorErrorDark
	}
	return ColorErrorLight
}

func warningColor(isDark bool) string {
	if isDark {
		return ColorWarningDark
	}
	return ColorWarningLight
}

func pendingColor(isDark bool) string {
	if isDark {
		return ColorPendingDark
	}
	return ColorPendingLight
}

func terminalIsDark() bool {
	darkOnce.Do(func() {
		darkBG = true
		if IsTTY(os.Stdout) {
			darkBG = lipgloss.HasDarkBackground(os.Stdin, os.Stdout)
		}
	})
	return darkBG
}

// Hyperlink renders label as a clickable OSC 8 terminal hyperlink on TTYs so
// Ghostty, iTerm2, Kitty, WezTerm and VSCode can Cmd+Click / Ctrl+Click it. On
// non-TTYs it falls back to the full, copy-pasteable "label (url)" form.
func Hyperlink(targetURL, label string, tty bool) string {
	if !tty {
		return fmt.Sprintf("%s (%s)", label, targetURL)
	}
	styled := lipgloss.NewStyle().
		Bold(true).
		Underline(true).
		Foreground(lipgloss.Color(ColorAccentDark)).
		Render(label)
	return fmt.Sprintf("\x1b]8;;%s\x1b\\%s\x1b]8;;\x1b\\", targetURL, styled)
}

// CheckStatus is the explicit result of a single setup/setup-adjacent check.
type CheckStatus int

const (
	// CheckPass renders [✓] in Signal Green.
	CheckPass CheckStatus = iota
	// CheckFail renders [✗] in Coral.
	CheckFail
	// CheckPending renders [○] in readable pending text.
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

func (s CheckStatus) markerColor(isDark bool) string {
	switch s {
	case CheckPass:
		return successColor(isDark)
	case CheckFail:
		return errorColor(isDark)
	case CheckWarn:
		return warningColor(isDark)
	default:
		return pendingColor(isDark)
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
		dark := terminalIsDark()
		markerOut = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(status.markerColor(dark))).Render(marker)
		labelOut = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(primaryColor(dark))).Render(label)
		if detail != "" {
			detailOut = lipgloss.NewStyle().Foreground(lipgloss.Color(secondaryColor(dark))).Render(detail)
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
// high-contrast primary/secondary text, bright violet focus, coral errors,
// Signal Green success and readable blurred fields.
func OSDITheme() huh.Theme {
	return huh.ThemeFunc(func(isDark bool) *huh.Styles {
		t := huh.ThemeBase(isDark)

		accent := lipgloss.Color(accentColor(isDark))
		primary := lipgloss.Color(primaryColor(isDark))
		secondary := lipgloss.Color(secondaryColor(isDark))
		placeholder := lipgloss.Color(placeholderColor(isDark))
		success := lipgloss.Color(successColor(isDark))
		errColor := lipgloss.Color(errorColor(isDark))
		pending := lipgloss.Color(pendingColor(isDark))
		buttonFG := ColorInk
		if !isDark {
			buttonFG = "#FFFFFF"
		}
		blurredBG := "#1F2937"
		if !isDark {
			blurredBG = "#E5E7EB"
		}

		t.Focused.Base = t.Focused.Base.
			BorderStyle(lipgloss.ThickBorder()).
			BorderForeground(accent).
			PaddingLeft(1)
		t.Focused.Card = t.Focused.Base
		t.Focused.Title = lipgloss.NewStyle().Bold(true).Foreground(primary)
		t.Focused.NoteTitle = lipgloss.NewStyle().Bold(true).Foreground(primary).MarginBottom(1)
		t.Focused.Description = lipgloss.NewStyle().Foreground(secondary)
		t.Focused.ErrorIndicator = lipgloss.NewStyle().SetString(" *").Foreground(errColor).Bold(true)
		t.Focused.ErrorMessage = lipgloss.NewStyle().SetString(" *").Foreground(errColor).Bold(true)
		t.Focused.SelectSelector = lipgloss.NewStyle().SetString("▸ ").Foreground(accent).Bold(true)
		t.Focused.NextIndicator = lipgloss.NewStyle().MarginLeft(1).SetString("→").Foreground(accent)
		t.Focused.PrevIndicator = lipgloss.NewStyle().MarginRight(1).SetString("←").Foreground(accent)
		t.Focused.Option = lipgloss.NewStyle().Foreground(primary).Bold(true)
		t.Focused.SelectedOption = lipgloss.NewStyle().Foreground(success).Bold(true)
		t.Focused.UnselectedOption = lipgloss.NewStyle().Foreground(primary)
		t.Focused.SelectedPrefix = lipgloss.NewStyle().SetString("[✓] ").Foreground(success).Bold(true)
		t.Focused.UnselectedPrefix = lipgloss.NewStyle().SetString("[ ] ").Foreground(pending)
		t.Focused.MultiSelectSelector = lipgloss.NewStyle().SetString("▸ ").Foreground(accent).Bold(true)
		t.Focused.FocusedButton = lipgloss.NewStyle().
			Bold(true).
			Foreground(lipgloss.Color(buttonFG)).
			Background(accent).
			Padding(0, 2)
		t.Focused.BlurredButton = lipgloss.NewStyle().
			Foreground(secondary).
			Background(lipgloss.Color(blurredBG)).
			Padding(0, 2)
		t.Focused.TextInput.Cursor = lipgloss.NewStyle().Foreground(accent)
		t.Focused.TextInput.CursorText = lipgloss.NewStyle().Foreground(primary)
		t.Focused.TextInput.Text = lipgloss.NewStyle().Foreground(primary)
		t.Focused.TextInput.Placeholder = lipgloss.NewStyle().Foreground(placeholder)
		t.Focused.TextInput.Prompt = lipgloss.NewStyle().Foreground(accent).Bold(true)
		t.Focused.Directory = lipgloss.NewStyle().Foreground(accent)
		t.Focused.File = lipgloss.NewStyle().Foreground(primary)

		t.Blurred = t.Focused
		t.Blurred.Base = t.Focused.Base.BorderStyle(lipgloss.HiddenBorder())
		t.Blurred.Card = t.Blurred.Base
		t.Blurred.NextIndicator = lipgloss.NewStyle()
		t.Blurred.PrevIndicator = lipgloss.NewStyle()
		t.Blurred.MultiSelectSelector = lipgloss.NewStyle().SetString("  ")
		// Blurred/unfocused fields stay clearly readable, never dimmed out.
		blurredText := lipgloss.NewStyle().Foreground(secondary)
		t.Blurred.Title = lipgloss.NewStyle().Bold(true).Foreground(secondary)
		t.Blurred.NoteTitle = lipgloss.NewStyle().Bold(true).Foreground(secondary).MarginBottom(1)
		t.Blurred.Description = blurredText
		t.Blurred.Option = blurredText
		t.Blurred.UnselectedOption = blurredText
		t.Blurred.SelectedOption = lipgloss.NewStyle().Foreground(success).Bold(true)
		t.Blurred.SelectedPrefix = lipgloss.NewStyle().SetString("[✓] ").Foreground(success).Bold(true)
		t.Blurred.UnselectedPrefix = lipgloss.NewStyle().SetString("[ ] ").Foreground(secondary)
		t.Blurred.SelectSelector = lipgloss.NewStyle().SetString("  ").Foreground(secondary)
		t.Blurred.TextInput.Cursor = blurredText
		t.Blurred.TextInput.CursorText = blurredText
		t.Blurred.TextInput.Text = blurredText
		t.Blurred.TextInput.Placeholder = lipgloss.NewStyle().Foreground(placeholder)
		t.Blurred.TextInput.Prompt = blurredText
		t.Blurred.Directory = blurredText
		t.Blurred.File = blurredText

		t.Group.Title = lipgloss.NewStyle().Bold(true).Foreground(primary)
		t.Group.Description = lipgloss.NewStyle().Foreground(secondary)
		t.FieldSeparator = lipgloss.NewStyle().SetString("\n\n")

		return t
	})
}

// OSDISpinnerTheme returns the huh spinner theme matching the high-contrast
// OSDI palette.
func OSDISpinnerTheme() spinner.Theme {
	return spinner.ThemeFunc(func(isDark bool) *spinner.Styles {
		return &spinner.Styles{
			Spinner: lipgloss.NewStyle().Foreground(lipgloss.Color(accentColor(isDark))).Bold(true),
			Title:   lipgloss.NewStyle().Foreground(lipgloss.Color(primaryColor(isDark))),
		}
	})
}

// terminalWidth returns the detected stdout terminal width, clamped to
// [48, 88] columns, or 76 when stdout is not a TTY.
func terminalWidth() int {
	width, _, err := term.GetSize(os.Stdout.Fd())
	if err != nil || width <= 0 {
		return defaultTerminalWidth
	}
	if width < minHeaderTerminalWidth {
		width = minHeaderTerminalWidth
	}
	if width > maxHeaderTerminalWidth {
		width = maxHeaderTerminalWidth
	}
	return width
}

func visibleWidth(s string) int {
	if IsTTY(os.Stdout) {
		return lipgloss.Width(s)
	}
	return lipgloss.Width(stripANSI(s))
}

func truncateVisible(s string, maxWidth int) string {
	if maxWidth <= 0 {
		return ""
	}
	if lipgloss.Width(s) <= maxWidth {
		return s
	}
	ellipsis := "…"
	ew := lipgloss.Width(ellipsis)
	if maxWidth <= ew {
		return ellipsis
	}
	var b strings.Builder
	w := 0
	for _, r := range s {
		rw := lipgloss.Width(string(r))
		if w+rw > maxWidth-ew {
			break
		}
		b.WriteRune(r)
		w += rw
	}
	b.WriteString(ellipsis)
	return b.String()
}

func wrapPhaseLines(phases []string, sep string, maxWidth int) []string {
	clean := make([]string, 0, len(phases))
	for _, phase := range phases {
		phase = strings.TrimSpace(phase)
		if phase != "" {
			clean = append(clean, truncateVisible(phase, maxWidth))
		}
	}
	if len(clean) == 0 {
		return nil
	}
	sepW := lipgloss.Width(sep)
	lines := make([]string, 0, 2)
	cur := ""
	curW := 0
	for _, phase := range clean {
		pw := lipgloss.Width(phase)
		if cur == "" {
			cur, curW = phase, pw
			continue
		}
		if curW+sepW+pw <= maxWidth {
			cur += sep + phase
			curW += sepW + pw
			continue
		}
		lines = append(lines, cur)
		cur, curW = phase, pw
	}
	if cur != "" {
		lines = append(lines, cur)
	}
	return lines
}

// RenderHeader renders the responsive phase progress header box for `osdi
// setup`. It never exceeds the terminal width (or clips the right border) and
// wraps the phase breadcrumb onto compact lines on narrower terminals.
func RenderHeader(mode string, phases []string) string {
	color := IsTTY(os.Stdout)
	termW := terminalWidth()
	contentW := termW - 4
	if contentW < 16 {
		contentW = 16
	}
	dark := terminalIsDark()
	accent := func(s string) string {
		if !color {
			return s
		}
		return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(accentColor(dark))).Render(s)
	}
	titlePlain := truncateVisible("OSDI SETUP · "+strings.TrimSpace(mode), contentW)
	lines := []string{accent(titlePlain)}
	if len(phases) > 0 {
		sep := "  →  "
		if termW < 72 {
			sep = "→"
		}
		lines = append(lines, wrapPhaseLines(phases, sep, contentW)...)
	}
	width := 0
	for _, line := range lines {
		if w := visibleWidth(line); w > width {
			width = w
		}
	}
	if width > contentW {
		width = contentW
	}
	if width < 16 {
		width = 16
	}
	border := "+" + strings.Repeat("-", width+2) + "+"
	var b strings.Builder
	b.WriteString(border)
	b.WriteByte('\n')
	for _, line := range lines {
		pad := width - visibleWidth(line)
		if pad < 0 {
			pad = 0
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
	for i := 0; i < len(s); {
		if s[i] == 0x1b && i+1 < len(s) {
			switch s[i+1] {
			case '[': // CSI
				j := i + 2
				for j < len(s) && (s[j] < 0x40 || s[j] > 0x7e) {
					j++
				}
				if j < len(s) {
					i = j + 1
					continue
				}
			case ']': // OSC, terminated by BEL or ST (ESC \)
				j := i + 2
				done := false
				for j < len(s) {
					if s[j] == 0x07 {
						j++
						done = true
						break
					}
					if s[j] == 0x1b && j+1 < len(s) && s[j+1] == '\\' {
						j += 2
						done = true
						break
					}
					j++
				}
				if done {
					i = j
					continue
				}
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}

// CardField is one key/value row in the final summary card.
type CardField struct {
	Label string
	Value string
}

// RenderSummaryCard renders the final Neo-Brutalist summary card. Values
// (including long URLs) are rendered as complete, unwrapped single lines.
func RenderSummaryCard(title string, fields []CardField, footer []string) string {
	color := IsTTY(os.Stdout)
	dark := terminalIsDark()
	width := len([]rune(title)) + 4
	for _, f := range fields {
		w := len([]rune(f.Label)) + 3 + len([]rune(f.Value))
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
		return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(accentColor(dark))).Render(s)
	}
	ok := func(s string) string {
		if !color {
			return s
		}
		return lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color(successColor(dark))).Render(s)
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
