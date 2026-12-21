package output

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestNormalizeFormat(t *testing.T) {
	cases := []struct {
		flag string
		tty  bool
		want Format
	}{
		{"", false, FormatMD},
		{"", true, FormatHuman},
		{"md", false, FormatMD},
		{"markdown", true, FormatMD},
		{"json", false, FormatJSON},
		{"jsonl", true, FormatJSONL},
		{"ndjson", false, FormatJSONL},
		{"human", true, FormatHuman},
		{"text", false, FormatHuman},
	}
	for _, c := range cases {
		got, err := NormalizeFormat(c.flag, c.tty)
		if err != nil {
			t.Fatalf("NormalizeFormat(%q,%v) error: %v", c.flag, c.tty, err)
		}
		if got != c.want {
			t.Fatalf("NormalizeFormat(%q,%v)=%q want %q", c.flag, c.tty, got, c.want)
		}
	}
	if _, err := NormalizeFormat("xml", false); err == nil {
		t.Fatal("expected unsupported format error")
	}
}

func TestIsTTYOnNonFile(t *testing.T) {
	if IsTTY(&bytes.Buffer{}) {
		t.Fatal("bytes.Buffer must not be a TTY")
	}
}

func TestEmitMachineModesZeroANSI(t *testing.T) {
	md := "# Threads\n\n- `gh:acme/engine#1` **Fix bug**\n"
	// Deliberately include ANSI in source markdown to verify stripping.
	mdWithANSI := "\x1b[31m" + md + "\x1b[0m"
	payload := map[string]any{"threads": []string{"gh:acme/engine#1"}, "total": 1}

	var buf bytes.Buffer
	if err := Emit(&buf, payload, mdWithANSI, Options{TTY: false}); err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	if strings.Contains(out, "\x1b") || strings.Contains(out, "\x1b[") {
		t.Fatalf("auto machine md output must have zero ANSI codes: %q", out)
	}
	if !strings.Contains(out, "gh:acme/engine#1") || !strings.HasPrefix(out, "# Threads") {
		t.Fatalf("unexpected md output: %q", out)
	}

	buf.Reset()
	if err := Emit(&buf, payload, mdWithANSI, Options{Format: "md", TTY: true}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "\x1b") {
		t.Fatalf("--format md must be ANSI-free even on TTY: %q", buf.String())
	}

	buf.Reset()
	if err := Emit(&buf, payload, md, Options{Format: "json", TTY: false}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "\x1b") {
		t.Fatalf("json must be ANSI-free: %q", buf.String())
	}
	var decoded map[string]any
	if err := json.Unmarshal(buf.Bytes(), &decoded); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if decoded["total"].(float64) != 1 {
		t.Fatalf("decoded json = %+v", decoded)
	}
	if strings.Contains(buf.String(), "\n\n") {
		t.Fatalf("json should be compact single line: %q", buf.String())
	}

	buf.Reset()
	items := []map[string]any{{"uri": "a"}, {"uri": "b"}}
	if err := Emit(&buf, items, md, Options{Format: "jsonl", TTY: false}); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("jsonl should have 2 lines, got %q", buf.String())
	}
	for _, line := range lines {
		if strings.Contains(line, "\x1b") {
			t.Fatalf("jsonl ANSI leak: %q", line)
		}
		var m map[string]string
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("jsonl line invalid: %q: %v", line, err)
		}
	}
}

func TestMaxCharsTruncation(t *testing.T) {
	md := "# Title\n\n" + strings.Repeat("- item line with plenty of words\n", 40)
	var buf bytes.Buffer
	if err := Emit(&buf, map[string]any{"ok": true}, md, Options{Format: "md", MaxChars: 120}); err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	if got := len([]rune(out)); got > 120 {
		t.Fatalf("output length %d exceeds max-chars 120: %q", got, out)
	}
	if !strings.Contains(out, "[truncated]") {
		t.Fatalf("expected truncation marker: %q", out)
	}
	// JSON/JSONL must never be corrupted by --max-chars truncation.
	buf.Reset()
	big := map[string]any{"data": strings.Repeat("x", 500)}
	if err := Emit(&buf, big, md, Options{Format: "json", MaxChars: 50}); err != nil {
		t.Fatal(err)
	}
	var decodedBig map[string]string
	if err := json.Unmarshal(buf.Bytes(), &decodedBig); err != nil {
		t.Fatalf("json with max-chars must remain valid JSON: %v", err)
	}
	if len(decodedBig["data"]) != 500 {
		t.Fatalf("json was truncated by max-chars: len=%d", len(decodedBig["data"]))
	}
	buf.Reset()
	if err := Emit(&buf, []map[string]any{{"data": strings.Repeat("y", 300)}}, md, Options{Format: "jsonl", MaxChars: 50}); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(strings.TrimSpace(buf.String())), &decodedBig); err != nil {
		t.Fatalf("jsonl with max-chars must remain valid JSON: %v", err)
	}
	// Tiny max-chars still never exceeds limit.
	if got := Truncate("abcdefghij", 4); len([]rune(got)) > 4 {
		t.Fatalf("tiny truncate exceeded: %q", got)
	}
	if got := Truncate("short", 100); got != "short" {
		t.Fatalf("no-truncate should be identity: %q", got)
	}
	if got := Truncate("short", 0); got != "short" {
		t.Fatalf("maxChars <=0 should disable truncation: %q", got)
	}
}

func TestHumanTTYStyling(t *testing.T) {
	md := "# Threads\n\n### Recent\n\n- one thread\n"
	var buf bytes.Buffer
	if err := Emit(&buf, map[string]any{}, md, Options{TTY: true}); err != nil {
		t.Fatal(err)
	}
	out := buf.String()
	if !strings.Contains(out, "one thread") {
		t.Fatalf("human output missing content: %q", out)
	}
	if !strings.Contains(out, "\x1b[") {
		t.Fatalf("human TTY output should be styled with ANSI: %q", out)
	}
	// Explicit --format md on a TTY opts out of styling.
	buf.Reset()
	if err := Emit(&buf, map[string]any{}, md, Options{Format: "md", TTY: true}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "\x1b[") {
		t.Fatalf("explicit md on TTY must have zero ANSI: %q", buf.String())
	}
}

func TestSanitizeAndStyleMarkdown(t *testing.T) {
	in := "\x1b[1;31mred\x1b[0m and \x1b]8;;https://example.com\x07link\x1b]8;;\x07"
	clean := Sanitize(in)
	if clean != "red and link" {
		t.Fatalf("Sanitize=%q", clean)
	}
	styled := StyleMarkdown("# Heading\n\n- bullet\n")
	if !strings.Contains(styled, "Heading") || !strings.Contains(styled, "•") {
		t.Fatalf("StyleMarkdown lost content: %q", styled)
	}
}
