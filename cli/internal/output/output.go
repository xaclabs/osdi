// Package output implements OSDI's dual-mode renderer: styled human TTY output
// and ANSI-free machine/AI output (md, json, jsonl) with a --max-chars guard.
package output

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"reflect"
	"regexp"
	"strings"

	"charm.land/lipgloss/v2"
)

// Format is an output format name.
type Format string

const (
	FormatHuman Format = "human"
	FormatMD    Format = "md"
	FormatJSON  Format = "json"
	FormatJSONL Format = "jsonl"
)

// Options controls format selection, TTY detection and truncation.
type Options struct {
	Format   string // raw --format flag (empty = auto)
	MaxChars int    // <=0 disables truncation
	TTY      bool
}

// NormalizeFormat resolves auto detection and aliases.
// Empty format selects human on TTY, Markdown otherwise.
func NormalizeFormat(flagFormat string, tty bool) (Format, error) {
	f := strings.ToLower(strings.TrimSpace(flagFormat))
	if f == "" {
		if tty {
			return FormatHuman, nil
		}
		return FormatMD, nil
	}
	switch f {
	case "human", "text", "table":
		return FormatHuman, nil
	case "md", "markdown":
		return FormatMD, nil
	case "json":
		return FormatJSON, nil
	case "jsonl", "ndjson":
		return FormatJSONL, nil
	default:
		return "", fmt.Errorf("unsupported --format %q (expected md, json, jsonl, or human)", flagFormat)
	}
}

// IsTTY reports whether w is a character device (terminal).
func IsTTY(w io.Writer) bool {
	f, ok := w.(*os.File)
	if !ok {
		return false
	}
	fi, err := f.Stat()
	if err != nil {
		return false
	}
	return fi.Mode()&os.ModeCharDevice != 0
}

var (
	ansiCSI   = regexp.MustCompile("\x1b\\[[0-9;?]*[ -/]*[@-~]")
	ansiOSC   = regexp.MustCompile("\x1b\\][^\x07\x1b]*(?:\x07|\x1b\\\\)")
	ansiOther = regexp.MustCompile("\x1b[@-Z\\\\-_]")
)

// Sanitize strips all ANSI escape sequences.
func Sanitize(s string) string {
	s = ansiOSC.ReplaceAllString(s, "")
	s = ansiCSI.ReplaceAllString(s, "")
	s = ansiOther.ReplaceAllString(s, "")
	return s
}

// Truncate hard-limits s to maxChars runes, appending a truncation marker.
// maxChars <= 0 disables truncation.
func Truncate(s string, maxChars int) string {
	if maxChars <= 0 {
		return s
	}
	runes := []rune(s)
	if len(runes) <= maxChars {
		return s
	}
	marker := []rune("\n… [truncated]")
	if maxChars <= len(marker) {
		return string(runes[:maxChars])
	}
	keep := maxChars - len(marker)
	return string(runes[:keep]) + string(marker)
}

// StyleMarkdown applies lipgloss/v2 styling to Markdown headings and bullets
// for human TTY presentation. It is never used in machine formats.
func StyleMarkdown(md string) string {
	heading := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("6"))
	subheading := lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("5"))
	bullet := lipgloss.NewStyle().Foreground(lipgloss.Color("4"))
	dim := lipgloss.NewStyle().Foreground(lipgloss.Color("#D1D5DB"))
	lines := strings.Split(md, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		trim := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(trim, "### "):
			out = append(out, subheading.Render(trim))
		case strings.HasPrefix(trim, "## "), strings.HasPrefix(trim, "# "):
			out = append(out, heading.Render(strings.TrimLeft(trim, "# ")))
		case strings.HasPrefix(trim, "- ") || strings.HasPrefix(trim, "* "):
			body := strings.TrimSpace(trim[2:])
			out = append(out, bullet.Render("  •")+" "+body)
		case strings.HasPrefix(trim, "|"):
			out = append(out, dim.Render(line))
		default:
			out = append(out, line)
		}
	}
	return strings.Join(out, "\n")
}

// Emit encodes payload/markdown according to opts. markdown must be plain text
// (ANSI-free); machine modes guarantee zero ANSI escape codes. --max-chars is
// applied only to Markdown/human text output so JSON and JSONL remain valid.
func Emit(w io.Writer, payload any, markdown string, opts Options) error {
	format, err := NormalizeFormat(opts.Format, opts.TTY)
	if err != nil {
		return err
	}
	switch format {
	case FormatHuman:
		if !opts.TTY {
			// Never leak ANSI escape codes when stdout is not a terminal, even
			// if human mode was requested explicitly.
			out := Sanitize(markdown)
			if !strings.HasSuffix(out, "\n") {
				out += "\n"
			}
			out = Truncate(out, opts.MaxChars)
			_, err := io.WriteString(w, out)
			return err
		}
		plain := Sanitize(markdown)
		if !strings.HasSuffix(plain, "\n") {
			plain += "\n"
		}
		if opts.MaxChars > 0 {
			plain = Truncate(plain, opts.MaxChars)
		}
		out := StyleMarkdown(plain)
		if !strings.HasSuffix(out, "\n") {
			out += "\n"
		}
		_, err := io.WriteString(w, out)
		return err
	case FormatMD:
		out := Sanitize(markdown)
		if !strings.HasSuffix(out, "\n") {
			out += "\n"
		}
		out = Truncate(out, opts.MaxChars)
		_, err := io.WriteString(w, out)
		return err
	case FormatJSON:
		out, err := encodeJSON(payload)
		if err != nil {
			return err
		}
		out = Sanitize(out) + "\n"
		_, err = io.WriteString(w, out)
		return err
	case FormatJSONL:
		out, err := encodeJSONL(payload)
		if err != nil {
			return err
		}
		out = Sanitize(out)
		if out != "" && !strings.HasSuffix(out, "\n") {
			out += "\n"
		}
		_, err = io.WriteString(w, out)
		return err
	}
	return fmt.Errorf("unsupported format %q", format)
}

func encodeJSON(v any) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return "", err
	}
	return strings.TrimRight(buf.String(), "\n"), nil
}

func encodeJSONL(v any) (string, error) {
	rv := reflect.ValueOf(v)
	for rv.IsValid() && (rv.Kind() == reflect.Pointer || rv.Kind() == reflect.Interface) {
		if rv.IsNil() {
			break
		}
		rv = rv.Elem()
	}
	if rv.IsValid() && (rv.Kind() == reflect.Slice || rv.Kind() == reflect.Array) {
		if rv.Kind() == reflect.Slice && rv.Type().Elem().Kind() == reflect.Uint8 {
			// []byte is not a list of lines.
			return encodeJSON(v)
		}
		var lines []string
		for i := 0; i < rv.Len(); i++ {
			line, err := encodeJSON(rv.Index(i).Interface())
			if err != nil {
				return "", err
			}
			lines = append(lines, line)
		}
		return strings.Join(lines, "\n"), nil
	}
	return encodeJSON(v)
}
