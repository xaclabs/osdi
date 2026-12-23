package ops

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/charmbracelet/x/term"
	"gopkg.in/yaml.v3"

	"github.com/xaclabs/osdi/cli/internal/httpx"
)

// BootstrapStatus is the non-secret state returned by
// GET <endpoint>/api/internal/bootstrap.
type BootstrapStatus struct {
	SiteName            string   `json:"site_name"`
	PublicURL           string   `json:"public_url"`
	WebhookURL          string   `json:"webhook_url"`
	Orgs                []string `json:"orgs"`
	GitHubAppConfigured bool     `json:"github_app_configured"`
	DiscordConfigured   bool     `json:"discord_configured"`
	SigningKeyReady     bool     `json:"signing_key_ready"`
}

// SetupOptions configures RunSetup. Setup is cloud-agnostic: it only talks to
// the OSDI bootstrap API, GitHub App Manifest API and (optionally) Discord.
type SetupOptions struct {
	Endpoint string
	Token    string
	Dir      string
	Org      string

	SkipGitHub          bool
	GitHubAppID         string
	GitHubAppKeyFile    string
	GitHubWebhookSecret string

	DiscordToken   string
	NoBrowser      bool
	NonInteractive bool

	In   io.Reader
	Out  io.Writer
	Err  io.Writer
	HTTP *http.Client

	Getenv        func(string) string
	GitHubAPIBase string
	OpenBrowser   func(string) error
	OnStartURL    func(string)
	ManifestTO    time.Duration
}

// GitHubAppManifest is the read-only Public GitHub App Manifest payload.
type GitHubAppManifest struct {
	Name                  string            `json:"name"`
	URL                   string            `json:"url"`
	HookAttributes        GitHubHookAttrs   `json:"hook_attributes"`
	RedirectURL           string            `json:"redirect_url"`
	Public                bool              `json:"public"`
	DefaultPermissions    map[string]string `json:"default_permissions"`
	DefaultEvents         []string          `json:"default_events"`
	RequestOAuthOnInstall bool              `json:"request_oauth_on_install"`
	SetupOnUpdate         bool              `json:"setup_on_update"`
}

type GitHubHookAttrs struct {
	URL    string `json:"url"`
	Active bool   `json:"active"`
}

// GitHubAppManifestEvents is the fixed read-only webhook event subscription.
var GitHubAppManifestEvents = []string{
	"installation",
	"installation_repositories",
	"issues",
	"issue_comment",
	"pull_request",
	"pull_request_review",
	"pull_request_review_comment",
	"discussion",
	"discussion_comment",
	"release",
	"repository",
	"push",
	"label",
	"team",
	"membership",
	"organization",
}

// GitHubAppManifestPermissions is the fixed read-only permission set.
func GitHubAppManifestPermissions() map[string]string {
	return map[string]string{
		"metadata":      "read",
		"issues":        "read",
		"pull_requests": "read",
		"discussions":   "read",
		"contents":      "read",
		"members":       "read",
	}
}

type bootstrapRequest struct {
	GitHubAppID         string `json:"github_app_id,omitempty"`
	GitHubAppPrivateKey string `json:"github_app_private_key,omitempty"`
	GitHubWebhookSecret string `json:"github_webhook_secret,omitempty"`
	DiscordBotToken     string `json:"discord_bot_token,omitempty"`
}

type manifestConversion struct {
	ID            json.RawMessage `json:"id"`
	Slug          string          `json:"slug"`
	PEM           string          `json:"pem"`
	WebhookSecret string          `json:"webhook_secret"`
	HTMLURL       string          `json:"html_url"`
}

type manifestCredentials struct {
	ID            string
	Slug          string
	PEM           string
	WebhookSecret string
	HTMLURL       string
}

type osdiYAMLDefaults struct {
	Endpoint  string
	GitHubOrg string
}

// RunSetup runs the cloud-agnostic interactive setup flow:
//  1. GET /api/internal/bootstrap to verify reachability/auth/state
//  2. Local 127.0.0.1 GitHub App Manifest flow (or manual flags / skip)
//  3. Optional Discord Bot Token prompt
//  4. POST /api/internal/bootstrap to persist credentials server-side
func RunSetup(ctx context.Context, opts SetupOptions) error {
	out := opts.Out
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Err
	if errOut == nil {
		errOut = os.Stderr
	}
	in := opts.In
	if in == nil {
		in = os.Stdin
	}
	hc := opts.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	getenv := opts.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	dir := strings.TrimSpace(opts.Dir)
	if dir == "" {
		dir = "."
	}
	defaults := discoverOsdiYAMLDefaults(dir)
	prompter := &setupPrompter{in: in, out: out}
	canPrompt := !opts.NonInteractive

	endpoint := strings.TrimSpace(opts.Endpoint)
	if endpoint == "" {
		endpoint = defaults.Endpoint
	}
	if endpoint == "" && canPrompt {
		val, err := prompter.readLine("OSDI endpoint URL: ")
		if err != nil && err != io.EOF {
			return err
		}
		endpoint = strings.TrimSpace(val)
	}
	if endpoint == "" {
		return fmt.Errorf("OSDI endpoint is required: pass --endpoint or set organization.osdi_endpoint in osdi.yaml")
	}
	endpoint = strings.TrimRight(endpoint, "/")
	if !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
		return fmt.Errorf("invalid endpoint %q: expected an http:// or https:// URL", endpoint)
	}

	token := strings.TrimSpace(opts.Token)
	if token == "" {
		token = strings.TrimSpace(getenv("OSDI_ADMIN_TOKEN"))
	}
	if token == "" && canPrompt {
		val, err := prompter.readSecret("Admin token (hidden): ")
		if err != nil && err != io.EOF {
			return err
		}
		token = strings.TrimSpace(val)
	}
	if token == "" {
		return fmt.Errorf("admin token is required: pass --token or set OSDI_ADMIN_TOKEN")
	}

	org := strings.TrimSpace(opts.Org)
	if org == "" {
		org = defaults.GitHubOrg
	}

	status, err := FetchBootstrapStatus(ctx, endpoint, token, hc)
	if err != nil {
		return err
	}

	publicURL := strings.TrimRight(strings.TrimSpace(status.PublicURL), "/")
	if publicURL == "" {
		publicURL = endpoint
	}
	webhookURL := strings.TrimSpace(status.WebhookURL)
	if webhookURL == "" {
		webhookURL = publicURL + "/webhooks/github"
	}
	siteName := strings.TrimSpace(status.SiteName)
	if siteName == "" {
		siteName = "OSDI"
	}

	var creds *manifestCredentials
	var req bootstrapRequest
	manualGitHub := strings.TrimSpace(opts.GitHubAppID) != "" ||
		strings.TrimSpace(opts.GitHubAppKeyFile) != "" ||
		strings.TrimSpace(opts.GitHubWebhookSecret) != ""

	if !opts.SkipGitHub && !manualGitHub {
		githubAPIBase := strings.TrimSpace(opts.GitHubAPIBase)
		if githubAPIBase == "" {
			githubAPIBase = strings.TrimSpace(getenv("GITHUB_API_URL"))
		}
		creds, err = runGitHubManifestFlow(ctx, manifestFlowOptions{
			Endpoint:      endpoint,
			PublicURL:     publicURL,
			WebhookURL:    webhookURL,
			SiteName:      siteName,
			Org:           org,
			GitHubAPIBase: githubAPIBase,
			HTTP:          hc,
			Out:           out,
			Err:           errOut,
			NoBrowser:     opts.NoBrowser,
			OpenBrowser:   opts.OpenBrowser,
			OnStartURL:    opts.OnStartURL,
			Timeout:       opts.ManifestTO,
		})
		if err != nil {
			return err
		}
		req.GitHubAppID = creds.ID
		req.GitHubAppPrivateKey = creds.PEM
		req.GitHubWebhookSecret = creds.WebhookSecret
	} else if !opts.SkipGitHub && manualGitHub {
		appID := strings.TrimSpace(opts.GitHubAppID)
		if appID != "" {
			req.GitHubAppID = appID
		}
		if keyFile := strings.TrimSpace(opts.GitHubAppKeyFile); keyFile != "" {
			keyData, readErr := os.ReadFile(keyFile)
			if readErr != nil {
				return fmt.Errorf("read GitHub App private key %s: %w", keyFile, readErr)
			}
			req.GitHubAppPrivateKey = string(keyData)
		}
		if secret := strings.TrimSpace(opts.GitHubWebhookSecret); secret != "" {
			req.GitHubWebhookSecret = secret
		}
	}

	discordToken := strings.TrimSpace(opts.DiscordToken)
	if discordToken == "" && canPrompt {
		val, promptErr := prompter.readSecret("Discord Bot Token (optional; enable the MESSAGE_CONTENT Intent in the Discord Developer Portal; press Enter to skip): ")
		if promptErr != nil && promptErr != io.EOF {
			return promptErr
		}
		discordToken = strings.TrimSpace(val)
	}
	if discordToken != "" {
		req.DiscordBotToken = discordToken
	}

	if err := PostBootstrap(ctx, endpoint, token, req, hc); err != nil {
		return err
	}

	var b strings.Builder
	fmt.Fprintf(&b, "Setup complete.\n")
	if creds != nil && strings.TrimSpace(creds.Slug) != "" {
		fmt.Fprintf(&b, "  GitHub App install: https://github.com/apps/%s/installations/new\n", creds.Slug)
	} else if creds != nil && strings.TrimSpace(creds.HTMLURL) != "" {
		fmt.Fprintf(&b, "  GitHub App:         %s\n", creds.HTMLURL)
	} else if opts.SkipGitHub {
		fmt.Fprintf(&b, "  GitHub App:         skipped\n")
	} else if manualGitHub {
		fmt.Fprintf(&b, "  GitHub App:         configured from flags\n")
	}
	if status.GitHubAppConfigured {
		fmt.Fprintf(&b, "  GitHub App status:  configured\n")
	}
	if status.DiscordConfigured || discordToken != "" {
		fmt.Fprintf(&b, "  Discord:            configured\n")
	}
	fmt.Fprintf(&b, "  Public JWK:         %s/.well-known/osdi-pubkey.json\n", publicURL)
	fmt.Fprintf(&b, "  Status page:        %s/status\n", publicURL)
	if _, err := fmt.Fprint(out, b.String()); err != nil {
		return err
	}
	return nil
}

// FetchBootstrapStatus calls GET /api/internal/bootstrap with the admin token.
func FetchBootstrapStatus(ctx context.Context, endpoint, token string, hc *http.Client) (*BootstrapStatus, error) {
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	targetURL := endpoint + "/api/internal/bootstrap"
	resp, err := httpx.Do(ctx, httpx.Request{
		Method: http.MethodGet,
		URL:    targetURL,
		Headers: map[string]string{
			"Authorization": "Bearer " + token,
			"Accept":        "application/json",
			"User-Agent":    "osdi-cli",
		},
		Client: hc,
	})
	if err != nil {
		return nil, fmt.Errorf("fetch bootstrap status from %s: %w", targetURL, err)
	}
	if resp.Status == http.StatusServiceUnavailable {
		return nil, fmt.Errorf("OSDI server returned 503 database_not_migrated: run `mise run migrate` (or `cf d1 migrations apply <database_id> --dir <migrations_dir>`) first, then retry `osdi setup`")
	}
	if resp.Status < 200 || resp.Status >= 300 {
		err := httpx.StatusError("fetch bootstrap status failed", resp.Status, resp.Body)
		if resp.Status == http.StatusUnauthorized {
			return nil, fmt.Errorf("%w (verify the admin token via --token or OSDI_ADMIN_TOKEN)", err)
		}
		return nil, err
	}
	var status BootstrapStatus
	if err := json.Unmarshal(resp.Body, &status); err != nil {
		return nil, fmt.Errorf("decode bootstrap status response: %w", err)
	}
	return &status, nil
}

// PostBootstrap writes the configured credentials via POST
// /api/internal/bootstrap.
func PostBootstrap(ctx context.Context, endpoint, token string, payload bootstrapRequest, hc *http.Client) error {
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	endpoint = strings.TrimRight(strings.TrimSpace(endpoint), "/")
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encode bootstrap request: %w", err)
	}
	targetURL := endpoint + "/api/internal/bootstrap"
	resp, err := httpx.Do(ctx, httpx.Request{
		Method: http.MethodPost,
		URL:    targetURL,
		Body:   body,
		Headers: map[string]string{
			"Authorization": "Bearer " + token,
			"Content-Type":  "application/json",
			"Accept":        "application/json",
			"User-Agent":    "osdi-cli",
		},
		Client: hc,
	})
	if err != nil {
		return fmt.Errorf("post bootstrap configuration to %s: %w", targetURL, err)
	}
	if resp.Status == http.StatusServiceUnavailable {
		return fmt.Errorf("OSDI server returned 503 database_not_migrated: run `mise run migrate` (or `cf d1 migrations apply <database_id> --dir <migrations_dir>`) first, then retry `osdi setup`")
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return httpx.StatusError("bootstrap failed", resp.Status, resp.Body)
	}
	return nil
}

type manifestFlowOptions struct {
	Endpoint      string
	PublicURL     string
	WebhookURL    string
	SiteName      string
	Org           string
	GitHubAPIBase string
	HTTP          *http.Client
	Out           io.Writer
	Err           io.Writer
	NoBrowser     bool
	OpenBrowser   func(string) error
	OnStartURL    func(string)
	Timeout       time.Duration
}

func runGitHubManifestFlow(ctx context.Context, opts manifestFlowOptions) (*manifestCredentials, error) {
	out := opts.Out
	if out == nil {
		out = os.Stdout
	}
	errOut := opts.Err
	if errOut == nil {
		errOut = os.Stderr
	}
	hc := opts.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}

	stateBytes := make([]byte, 32)
	if _, err := rand.Read(stateBytes); err != nil {
		return nil, fmt.Errorf("generate CSRF state: %w", err)
	}
	state := hex.EncodeToString(stateBytes)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("start local loopback callback listener: %w", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	base := fmt.Sprintf("http://127.0.0.1:%d", port)
	startURL := base + "/start"
	redirectURL := base + "/callback?state=" + url.QueryEscape(state)

	manifest := GitHubAppManifest{
		Name: fmt.Sprintf("%s OSDI", opts.SiteName),
		URL:  opts.PublicURL,
		HookAttributes: GitHubHookAttrs{
			URL:    opts.WebhookURL,
			Active: true,
		},
		RedirectURL:           redirectURL,
		Public:                true,
		DefaultPermissions:    GitHubAppManifestPermissions(),
		DefaultEvents:         append([]string(nil), GitHubAppManifestEvents...),
		RequestOAuthOnInstall: false,
		SetupOnUpdate:         true,
	}
	manifestJSON, err := json.Marshal(manifest)
	if err != nil {
		_ = ln.Close()
		return nil, fmt.Errorf("encode GitHub App manifest: %w", err)
	}

	var actionURL string
	if org := strings.TrimSpace(opts.Org); org != "" {
		actionURL = fmt.Sprintf("https://github.com/organizations/%s/settings/apps/new?state=%s", url.PathEscape(org), url.QueryEscape(state))
	} else {
		actionURL = fmt.Sprintf("https://github.com/settings/apps/new?state=%s", url.QueryEscape(state))
	}

	startHTML := fmt.Sprintf(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OSDI GitHub App Manifest</title></head>
<body>
<p>Redirecting to GitHub to create your OSDI GitHub App…</p>
<form id="manifest-form" method="post" action="%s">
<input type="hidden" name="manifest" value="%s">
<noscript><button type="submit">Continue to GitHub</button></noscript>
</form>
<script>document.getElementById("manifest-form").submit();</script>
</body>
</html>
`, html.EscapeString(actionURL), html.EscapeString(string(manifestJSON)))

	confirmationHTML := `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OSDI Setup Complete</title></head>
<body>
<h1>GitHub App created</h1>
<p>You can close this tab and return to your terminal.</p>
</body>
</html>
`

	errorHTML := func(message string) string {
		return fmt.Sprintf(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>OSDI Setup Error</title></head>
<body>
<h1>Setup failed</h1>
<p>%s</p>
</body>
</html>
`, html.EscapeString(message))
	}

	codeCh := make(chan string, 1)
	var mu sync.Mutex
	consumed := false

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			http.Redirect(w, r, "/start", http.StatusFound)
			return
		}
		http.NotFound(w, r)
	})
	mux.HandleFunc("/start", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, startHTML)
	})
	mux.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		gotState := r.URL.Query().Get("state")
		if subtle.ConstantTimeCompare([]byte(gotState), []byte(state)) != 1 {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, errorHTML("Invalid or missing state parameter."))
			return
		}
		mu.Lock()
		if consumed {
			mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, errorHTML("This callback has already been used."))
			return
		}
		code := strings.TrimSpace(r.URL.Query().Get("code"))
		if code == "" {
			mu.Unlock()
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, errorHTML("Missing code parameter."))
			return
		}
		consumed = true
		mu.Unlock()
		select {
		case codeCh <- code:
		default:
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, confirmationHTML)
	})

	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	go func() {
		_ = srv.Serve(ln)
	}()
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
		_ = ln.Close()
	}()

	if opts.OnStartURL != nil {
		opts.OnStartURL(startURL)
	}
	if _, err := fmt.Fprintf(out, "Open this URL to create the GitHub App: %s\n", startURL); err != nil {
		return nil, err
	}
	if !opts.NoBrowser {
		open := opts.OpenBrowser
		if open == nil {
			open = defaultOpenBrowser
		}
		if err := open(startURL); err != nil {
			_, _ = fmt.Fprintf(errOut, "Could not open browser automatically: %v\n", err)
		}
	}

	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Minute
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	var code string
	select {
	case code = <-codeCh:
	case <-timer.C:
		return nil, fmt.Errorf("timed out waiting for GitHub App Manifest callback on %s", redirectURL)
	case <-ctx.Done():
		return nil, ctx.Err()
	}

	return exchangeManifestCode(ctx, opts.GitHubAPIBase, code, hc)
}

func exchangeManifestCode(ctx context.Context, apiBase, code string, hc *http.Client) (*manifestCredentials, error) {
	apiBase = strings.TrimRight(strings.TrimSpace(apiBase), "/")
	if apiBase == "" {
		if envBase := strings.TrimRight(strings.TrimSpace(os.Getenv("GITHUB_API_URL")), "/"); envBase != "" {
			apiBase = envBase
		} else {
			apiBase = "https://api.github.com"
		}
	}
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	targetURL := apiBase + "/app-manifests/" + url.PathEscape(code) + "/conversions"
	resp, err := httpx.Do(ctx, httpx.Request{
		Method: http.MethodPost,
		URL:    targetURL,
		Headers: map[string]string{
			"Accept":               "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent":           "osdi-cli",
		},
		Client: hc,
	})
	if err != nil {
		return nil, fmt.Errorf("exchange GitHub App Manifest code: %w", err)
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return nil, httpx.StatusError("exchange GitHub App Manifest code failed", resp.Status, resp.Body)
	}
	var conv manifestConversion
	dec := json.NewDecoder(bytes.NewReader(resp.Body))
	dec.UseNumber()
	if err := dec.Decode(&conv); err != nil {
		return nil, fmt.Errorf("decode GitHub App Manifest conversion response: %w", err)
	}
	id := rawJSONID(conv.ID)
	if id == "" || strings.TrimSpace(conv.PEM) == "" || strings.TrimSpace(conv.WebhookSecret) == "" {
		return nil, fmt.Errorf("GitHub App Manifest conversion response is missing id, pem, or webhook_secret")
	}
	return &manifestCredentials{
		ID:            id,
		Slug:          strings.TrimSpace(conv.Slug),
		PEM:           conv.PEM,
		WebhookSecret: conv.WebhookSecret,
		HTMLURL:       strings.TrimSpace(conv.HTMLURL),
	}, nil
}

func rawJSONID(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return ""
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err == nil {
		return strings.TrimSpace(s)
	}
	var n json.Number
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&n); err == nil {
		return strings.TrimSpace(n.String())
	}
	return strings.TrimSpace(string(trimmed))
}

func defaultOpenBrowser(targetURL string) error {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", targetURL)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", targetURL)
	default:
		cmd = exec.Command("xdg-open", targetURL)
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

type setupPrompter struct {
	in     io.Reader
	out    io.Writer
	reader *bufio.Reader
}

func (p *setupPrompter) ensureReader() *bufio.Reader {
	if p.reader == nil {
		p.reader = bufio.NewReader(p.in)
	}
	return p.reader
}

func (p *setupPrompter) readLine(promptText string) (string, error) {
	if _, err := fmt.Fprint(p.out, promptText); err != nil {
		return "", err
	}
	r := p.ensureReader()
	line, err := r.ReadString('\n')
	if err != nil && err != io.EOF {
		return "", err
	}
	line = strings.TrimRight(line, "\r\n")
	if err == io.EOF && line == "" {
		return "", io.EOF
	}
	return strings.TrimSpace(line), nil
}

func (p *setupPrompter) readSecret(promptText string) (string, error) {
	if f, ok := p.in.(*os.File); ok && term.IsTerminal(f.Fd()) {
		if _, err := fmt.Fprint(p.out, promptText); err != nil {
			return "", err
		}
		data, err := term.ReadPassword(f.Fd())
		_, _ = fmt.Fprintln(p.out)
		if err != nil {
			return "", err
		}
		return strings.TrimSpace(string(data)), nil
	}
	return p.readLine(promptText)
}

type rawOsdiYAML struct {
	Organization struct {
		GitHubOrg    string `yaml:"github_org"`
		OsdiEndpoint string `yaml:"osdi_endpoint"`
	} `yaml:"organization"`
}

func discoverOsdiYAMLDefaults(dir string) osdiYAMLDefaults {
	var candidates []string
	if strings.TrimSpace(dir) != "" {
		candidates = append(candidates, dir)
	}
	if wd, err := os.Getwd(); err == nil {
		candidates = append(candidates, wd)
	}
	for _, start := range candidates {
		cur, err := filepath.Abs(start)
		if err != nil {
			continue
		}
		if info, statErr := os.Stat(cur); statErr == nil && !info.IsDir() {
			cur = filepath.Dir(cur)
		}
		for {
			if defaults, ok := readOsdiYAMLDefaults(cur); ok {
				return defaults
			}
			parent := filepath.Dir(cur)
			if parent == cur {
				break
			}
			cur = parent
		}
	}
	return osdiYAMLDefaults{}
}

func readOsdiYAMLDefaults(dir string) (osdiYAMLDefaults, bool) {
	candidates := []string{
		filepath.Join(dir, "osdi.yaml"),
		filepath.Join(dir, "osdi.yml"),
		filepath.Join(dir, ".osdi", "osdi.yaml"),
		filepath.Join(dir, ".osdi", "osdi.yml"),
	}
	for _, candidate := range candidates {
		info, err := os.Stat(candidate)
		if err != nil || info.IsDir() {
			continue
		}
		data, err := os.ReadFile(candidate)
		if err != nil {
			continue
		}
		var raw rawOsdiYAML
		if err := yaml.Unmarshal(data, &raw); err != nil {
			continue
		}
		defaults := osdiYAMLDefaults{
			Endpoint:  strings.TrimSpace(raw.Organization.OsdiEndpoint),
			GitHubOrg: strings.TrimSpace(raw.Organization.GitHubOrg),
		}
		if defaults.Endpoint != "" || defaults.GitHubOrg != "" {
			return defaults, true
		}
		return defaults, true
	}
	return osdiYAMLDefaults{}, false
}
