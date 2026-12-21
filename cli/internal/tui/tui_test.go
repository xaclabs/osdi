package tui

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"

	"github.com/osdi-dev/osdi/cli/internal/client"
)

func newTestTUIServer(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/meta":
			_, _ = w.Write([]byte(`{"site_name":"Acme","public_url":"https://osdi.acme.dev","events_mode":"governance","generated_at":1,"orgs":[{"github_org":"acme-core","commit_sha":"abcdef1234567890","pushed_at":1}]}`))
		case "/api/v1/threads":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"threads": []any{map[string]any{
					"uri": "gh:acme-core/engine#1", "kind": "issue", "title": "A very long thread title that should be truncated to terminal width",
					"labels": []string{},
				}},
				"total": 1, "query": map[string]any{}, "limit": 100, "offset": 0,
			})
		case "/api/v1/context":
			_, _ = w.Write([]byte(`{"thread":{"uri":"gh:acme-core/engine#1","kind":"issue","title":"Bug thread","body":"Thread body content","state":"open","author_handle":"alice","labels":["bug"],"url":"https://github.com/acme-core/engine/issues/1"},"comments":[{"id":"c1","thread_uri":"gh:acme-core/engine#1","kind":"comment","author_handle":"bob","body":"Reply body","created_at":1,"updated_at":1}],"links":{"outbound":[],"inbound":[]},"responsible_groups":[{"key":"sig-runtime","kind":"sig"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func pressKey(m *Model, code rune, text string) (tea.Model, tea.Cmd) {
	return m.Update(tea.KeyPressMsg{Code: code, Text: text})
}

func TestNavigationThreadViewAndReload(t *testing.T) {
	srv := newTestTUIServer(t)
	m := New(srv.URL)
	updated, cmd := m.Update(m.Init()())
	if updated.(*Model) != m || cmd != nil {
		t.Fatalf("orgs load update unexpected")
	}
	if m.screen != "orgs" || len(m.orgs) != 1 || m.loading {
		t.Fatalf("after org load: %+v", m)
	}

	// Enter org -> threads.
	_, cmd = pressKey(m, tea.KeyEnter, "")
	if cmd == nil || m.screen != "threads" || m.selected != "acme-core" {
		t.Fatalf("enter org did not navigate: screen=%q selected=%q cmd=%v", m.screen, m.selected, cmd)
	}
	msg := cmd()
	updated, _ = m.Update(msg)
	if updated.(*Model) == nil || m.loading || len(m.threads) != 1 {
		t.Fatalf("threads load failed: %+v", m)
	}

	// Enter thread -> context view.
	_, cmd = pressKey(m, tea.KeyEnter, "")
	if cmd == nil || m.screen != "context" || m.threadURI != "gh:acme-core/engine#1" {
		t.Fatalf("enter thread did not open context: screen=%q uri=%q cmd=%v", m.screen, m.threadURI, cmd)
	}
	_, _ = m.Update(cmd())
	if m.loading || m.context == nil {
		t.Fatalf("context load failed: %+v", m)
	}
	view := m.View().Content
	for _, want := range []string{"Bug thread", "Thread body content", "Reply body", "sig-runtime"} {
		if !strings.Contains(view, want) {
			t.Fatalf("context view missing %q:\n%s", want, view)
		}
	}
	// Esc/b returns from context to threads.
	pressKey(m, tea.KeyEscape, "")
	if m.screen != "threads" {
		t.Fatalf("esc did not return to threads: %q", m.screen)
	}
	_, cmd = pressKey(m, tea.KeyEnter, "")
	_, _ = m.Update(cmd())
	if m.screen != "context" {
		t.Fatalf("re-enter context failed")
	}
	pressKey(m, 'b', "b")
	if m.screen != "threads" {
		t.Fatalf("b did not return to threads: %q", m.screen)
	}
	pressKey(m, tea.KeyEscape, "")
	if m.screen != "orgs" {
		t.Fatalf("esc did not return to orgs: %q", m.screen)
	}
}

func TestReloadWithEmptySelectionDoesNotFreeze(t *testing.T) {
	srv := newTestTUIServer(t)
	m := New(srv.URL)
	// Simulate a failed thread load where selected never got populated.
	m.screen = "threads"
	m.selected = ""
	m.loading = true
	m.err = "boom"
	_, cmd := pressKey(m, 'r', "r")
	if cmd == nil {
		t.Fatal("pressing r with empty selection must return a reload command, not freeze")
	}
	if !m.loading {
		t.Fatal("reload should set loading state")
	}
	updated, _ := m.Update(cmd())
	if updated.(*Model) != m || m.loading {
		t.Fatalf("reload command did not settle loading: %+v", m)
	}
	if m.screen != "orgs" || len(m.orgs) != 1 {
		t.Fatalf("fallback reload should load orgs: screen=%q orgs=%d", m.screen, len(m.orgs))
	}
}

func TestViewTruncatesLongLinesAndAvoidsNestedResets(t *testing.T) {
	m := New("http://example.invalid")
	m.width = 30
	m.height = 10
	m.loading = false
	m.orgs = []OrgSummary{{GitHubOrg: "acme-core", CommitSHA: stringPtr("abcdef1234567890")}}
	m.View()
	m.cursor = 0

	m.screen = "threads"
	m.selected = "acme-core"
	m.loading = false
	m.threads = []client.Thread{{URI: "gh:acme-core/engine#1", Kind: "issue", Title: "A very long thread title that should be truncated to terminal width"}}
	view := m.View()
	for _, line := range strings.Split(view.Content, "\n") {
		if ansi.StringWidth(line) > m.width {
			t.Fatalf("line exceeds terminal width %d (width=%d): %q", m.width, ansi.StringWidth(line), line)
		}
	}
	// Selected org line must not contain a nested reset caused by styling the
	// inner commit fragment separately.
	m.screen = "orgs"
	m.cursor = 0
	orgView := m.View()
	for _, line := range strings.Split(orgView.Content, "\n") {
		if strings.Contains(line, "> acme-core") && strings.Count(line, "\x1b[0m") > 1 {
			t.Fatalf("selected line has nested ANSI resets: %q", line)
		}
	}
	_ = view
}

func stringPtr(s string) *string { return &s }
