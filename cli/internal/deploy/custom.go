package deploy

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

// CustomOptions configures `osdi setup --mode custom` (connect to an existing
// server and optionally export credentials for non-Cloudflare infrastructure).
type CustomOptions struct {
	Dir            string
	Endpoint       string
	Org            string
	NonInteractive bool
	NoBrowser      bool
	SkipGitHub     bool

	GitHubAppID         string
	GitHubAppKeyFile    string
	GitHubWebhookSecret string
	DiscordToken        string
	RotateSigningKey    bool
	WithAdminToken      bool

	Format  string // "" | "json" | "env"
	OutFile string

	In     io.Reader
	Out    io.Writer
	Err    io.Writer
	HTTP   *http.Client
	Getenv func(string) string

	GitHubAPIBase  string
	DiscordAPIBase string

	Prompter       ui.Prompter
	OpenBrowser    func(string) error
	ManifestFlow   func(context.Context, ops.GitHubAppManifestOptions) (*ops.GitHubAppCredentials, error)
	Sleep          func(context.Context, time.Duration) error
	InstallWaitMax time.Duration
}

type customRuntime struct {
	*runtime
	skipGitHub       bool
	githubAppID      string
	githubAppKeyFile string
	webhookSecret    string
	discordToken     string
	rotateSigningKey bool
	withAdminToken   bool
	format           string
	outFile          string
}

func newCustomRuntime(opts CustomOptions) *customRuntime {
	dir, in, out, errOut, hc, getenv, prompter, execFn, sleepFn, poll, healthWait, verifyWait := normalizeCommonDefaults(
		opts.Dir, opts.In, opts.Out, opts.Err, opts.HTTP, opts.Getenv,
		opts.Prompter, nil, opts.Sleep, 0, 0, 0,
	)
	_ = poll
	_ = healthWait
	_ = verifyWait
	rt := &runtime{
		dir:            dir,
		endpoint:       strings.TrimRight(strings.TrimSpace(opts.Endpoint), "/"),
		nonInteractive: opts.NonInteractive,
		noBrowser:      opts.NoBrowser,
		out:            out,
		errOut:         errOut,
		in:             in,
		http:           hc,
		getenv:         getenv,
		prompter:       prompter,
		execFn:         execFn,
		openBrowser:    opts.OpenBrowser,
		manifestFlow:   opts.ManifestFlow,
		sleepFn:        sleepFn,
		installWaitMax: opts.InstallWaitMax,
		discordAPIBase: strings.TrimRight(strings.TrimSpace(opts.DiscordAPIBase), "/"),
	}
	if rt.installWaitMax <= 0 {
		rt.installWaitMax = 3 * time.Minute
	}
	if rt.discordAPIBase == "" {
		rt.discordAPIBase = strings.TrimRight(strings.TrimSpace(getenv("DISCORD_API_BASE")), "/")
	}
	if rt.discordAPIBase == "" {
		rt.discordAPIBase = "https://discord.com/api/v10"
	}
	rt.githubAPIBase = githubAPIBaseOrDefault(getenv, opts.GitHubAPIBase)
	if rt.manifestFlow == nil {
		rt.manifestFlow = ops.RunGitHubAppManifestFlow
	}
	rt.cp = ui.NewCheckPrinter(out)
	rt.discoverDefaults()
	return &customRuntime{
		runtime:          rt,
		skipGitHub:       opts.SkipGitHub,
		githubAppID:      strings.TrimSpace(opts.GitHubAppID),
		githubAppKeyFile: strings.TrimSpace(opts.GitHubAppKeyFile),
		webhookSecret:    strings.TrimSpace(opts.GitHubWebhookSecret),
		discordToken:     strings.TrimSpace(opts.DiscordToken),
		rotateSigningKey: opts.RotateSigningKey,
		withAdminToken:   opts.WithAdminToken,
		format:           strings.ToLower(strings.TrimSpace(opts.Format)),
		outFile:          strings.TrimSpace(opts.OutFile),
	}
}

// RunCustom executes the Custom mode flow: visible health/meta/allowlist/
// install-URL/visibility checks plus optional credential export (json|env).
func RunCustom(ctx context.Context, opts CustomOptions) error {
	rt := newCustomRuntime(opts)

	format := rt.format
	if format == "" && rt.outFile != "" {
		format = "json"
	}
	if format != "" && format != "json" && format != "env" {
		return fmt.Errorf("invalid --format %q for custom mode (expected json or env)", opts.Format)
	}
	exporting := format != "" || rt.outFile != ""
	exportToStdout := exporting && rt.outFile == ""
	checkOut := rt.out
	if exportToStdout {
		checkOut = rt.errOut
		if opts.Prompter == nil {
			rt.prompter = ui.NewHuhPrompter(rt.in, rt.errOut)
		}
	}
	rt.cp = ui.NewCheckPrinter(checkOut)
	cp := rt.cp

	if _, err := fmt.Fprintln(checkOut, ui.RenderHeader("Custom · Connect to existing server", []string{
		"Probe server",
		"Verify org & integrations",
		"Export credentials",
	})); err != nil {
		return err
	}
	if _, err := fmt.Fprintln(checkOut); err != nil {
		return err
	}

	endpoint := strings.TrimRight(strings.TrimSpace(opts.Endpoint), "/")
	prefillEndpoint := endpoint
	if prefillEndpoint == "" {
		prefillEndpoint = strings.TrimRight(strings.TrimSpace(rt.endpoint), "/")
	}
	if !rt.nonInteractive && endpoint == "" {
		value, err := rt.prompter.Input("OSDI endpoint URL", "Public URL of the existing OSDI server to connect to (pre-filled from osdi.yaml when present).", "https://osdi.example.com", prefillEndpoint, false, func(v string) error {
			if strings.TrimSpace(v) == "" {
				return fmt.Errorf("endpoint is required")
			}
			if !strings.HasPrefix(strings.TrimSpace(v), "http://") && !strings.HasPrefix(strings.TrimSpace(v), "https://") {
				return fmt.Errorf("endpoint must start with http:// or https://")
			}
			return nil
		})
		if err != nil {
			return err
		}
		endpoint = strings.TrimRight(strings.TrimSpace(value), "/")
	}
	if endpoint == "" {
		endpoint = prefillEndpoint
	}
	if endpoint == "" {
		cp.Fail("Target endpoint", "missing — pass --endpoint or set organization.osdi_endpoint in osdi.yaml")
		return fmt.Errorf("OSDI endpoint is required: pass --endpoint or set organization.osdi_endpoint in osdi.yaml")
	}
	if !strings.HasPrefix(endpoint, "http://") && !strings.HasPrefix(endpoint, "https://") {
		return fmt.Errorf("invalid endpoint %q: expected an http:// or https:// URL", endpoint)
	}

	org := strings.ToLower(strings.TrimSpace(opts.Org))
	prefillOrg := org
	if prefillOrg == "" {
		prefillOrg = strings.ToLower(strings.TrimSpace(rt.defaults.GitHubOrg))
	}
	if !rt.nonInteractive && org == "" {
		value, err := rt.prompter.Input("GitHub organization", "Organization whose <org>/.osdi config this server serves (pre-filled from osdi.yaml when present).", "acme-core", prefillOrg, false, func(v string) error {
			if strings.TrimSpace(v) == "" {
				return fmt.Errorf("organization is required")
			}
			return nil
		})
		if err != nil {
			return err
		}
		org = strings.ToLower(strings.TrimSpace(value))
	}
	if org == "" {
		org = prefillOrg
	}
	if org == "" {
		cp.Fail("Organization", "missing — pass --org or set organization.github_org in osdi.yaml")
		return fmt.Errorf("organization is required: pass --org or set organization.github_org in osdi.yaml")
	}

	// Probe health and meta, printing every single check visibly.
	health, healthErr := ops.FetchHealth(ctx, endpoint, rt.http)
	if healthErr != nil {
		switch {
		case ops.StatusCode(healthErr) == 503:
			cp.Fail("Target server reachable & D1 migrated", "database_not_migrated (503)")
		case ops.StatusCode(healthErr) > 0:
			cp.Fail("Target server reachable & D1 migrated", fmt.Sprintf("HTTP %d", ops.StatusCode(healthErr)))
		default:
			cp.Fail("Target server reachable & D1 migrated", "unreachable: "+conciseError(healthErr))
		}
	} else if health == nil || !health.OK || (health.D1 != "" && health.D1 != "ok") {
		detail := "health ok=false"
		if health != nil {
			detail = fmt.Sprintf("ok=%v d1=%s", health.OK, health.D1)
		}
		cp.Fail("Target server reachable & D1 migrated", detail)
	} else {
		cp.Pass("Target server reachable & D1 migrated", endpoint)
	}

	meta, metaErr := ops.FetchMeta(ctx, endpoint, rt.http)
	if metaErr != nil {
		cp.Fail("Server metadata (/api/v1/meta)", conciseError(metaErr))
	} else {
		cp.Pass("Server metadata (/api/v1/meta)", strings.TrimSpace(meta.SiteName))
	}

	allowed := meta != nil && meta.Allowed(org)
	if !allowed && meta == nil && health != nil {
		_, allowed = health.OrgHealth(org)
	}
	if allowed {
		cp.Pass(fmt.Sprintf("Org %s allowed in server orgs allowlist", org), "")
	} else {
		allowlist := ""
		if meta != nil {
			names := make([]string, 0, len(meta.Orgs))
			for _, entry := range meta.Orgs {
				names = append(names, entry.GitHubOrg)
			}
			allowlist = strings.Join(names, ", ")
		}
		detail := "not allowed"
		if allowlist != "" {
			detail += " (server allowlist: " + allowlist + ")"
		}
		cp.Fail(fmt.Sprintf("Org %s allowed in server orgs allowlist", org), detail)
		cp.Line("  Ask the server admin to add %q to orgs in infra/main.tf and run `mise run apply`.", org)
	}

	var orgHealth ops.OrgHealth
	var hasOrgHealth bool
	if health != nil {
		orgHealth, hasOrgHealth = health.OrgHealth(org)
	}
	slug := ""
	if health != nil {
		slug = strings.TrimSpace(health.Instance.GitHubAppSlug)
	}
	installed := hasOrgHealth && orgHealth.GitHubAppInstalled
	if allowed && slug != "" {
		health, _, _ = rt.verifyGitHubAppInstallation(ctx, endpoint, org, slug, health)
		if health != nil {
			orgHealth, hasOrgHealth = health.OrgHealth(org)
		}
	} else if installed {
		cp.Pass(fmt.Sprintf("GitHub App installed on %s", org), "")
	} else {
		cp.Pending(fmt.Sprintf("GitHub App installed on %s", org), "not installed yet")
		if slug != "" {
			cp.Line("  Install the GitHub App: https://github.com/apps/%s/installations/new", slug)
		} else {
			cp.Line("  Install the GitHub App from the server admin's GitHub App page (github_app_slug is not reported yet).")
		}
	}

	publicRepo, publicErr := ops.CheckDotOsdiPublic(ctx, org, rt.githubAPIBase, rt.http)
	synced := false
	if meta != nil {
		if entry, ok := meta.Org(org); ok && entry.CommitSHA != nil && strings.TrimSpace(*entry.CommitSHA) != "" {
			synced = true
		}
	}
	if hasOrgHealth && orgHealth.ConfigSynced {
		synced = true
	}
	syncedPublicLabel := fmt.Sprintf("%s/.osdi config synced & publicly visible on GitHub", org)
	switch {
	case publicErr != nil:
		cp.Pending(syncedPublicLabel, "could not verify GitHub visibility: "+conciseError(publicErr))
	case synced && publicRepo:
		cp.Pass(syncedPublicLabel, "")
	case publicRepo && !synced:
		cp.Pending(syncedPublicLabel, "repository is public but no config has synced yet — push/merge to main")
	case !publicRepo && synced:
		cp.Pending(syncedPublicLabel, "config synced but repository is private or missing — make it Public on GitHub")
	default:
		cp.Pending(syncedPublicLabel, "repository is private/missing and no config has synced yet")
	}

	if rt.defaults.DiscordSources {
		botConfigured := health != nil && health.Instance.DiscordBotConfigured
		orgDiscord := hasOrgHealth && orgHealth.DiscordSources > 0
		if botConfigured && orgDiscord {
			cp.Pass("Discord sources configured", fmt.Sprintf("bot configured; %s has Discord sources", org))
		} else {
			reasons := make([]string, 0, 2)
			if !botConfigured {
				reasons = append(reasons, "instance.discord_bot_configured=false")
			}
			if !orgDiscord {
				reasons = append(reasons, fmt.Sprintf("orgs[%s].discord_sources=0", org))
			}
			cp.Warn("Discord sources declared locally but not fully configured", strings.Join(reasons, "; "))
		}
	} else {
		cp.Pending("Discord sources", "none declared in local sources.yaml — check skipped")
	}

	if !exporting {
		return nil
	}

	creds, err := rt.collectExportCredentials(ctx, health, org)
	if err != nil {
		return err
	}
	data, err := ops.FormatCredentialExport(format, creds)
	if err != nil {
		return err
	}
	if rt.outFile != "" {
		if err := ops.WriteCredentialFile(rt.outFile, data); err != nil {
			cp.Fail("Credential export failed", conciseError(err))
			return err
		}
		cp.Pass("Credentials exported", rt.outFile+" (0600)")
		return nil
	}
	if _, err := rt.out.Write(data); err != nil {
		return err
	}
	return nil
}

func (rt *customRuntime) readManualGitHub() (manualGitHubCreds, bool, error) {
	anyProvided := rt.githubAppID != "" || rt.githubAppKeyFile != "" || rt.webhookSecret != ""
	if !anyProvided {
		return manualGitHubCreds{}, false, nil
	}
	if rt.githubAppID == "" || rt.githubAppKeyFile == "" || rt.webhookSecret == "" {
		return manualGitHubCreds{}, true, fmt.Errorf("manual GitHub App credentials require --github-app-id, --github-app-key-file, and --github-webhook-secret together")
	}
	data, err := os.ReadFile(rt.githubAppKeyFile)
	if err != nil {
		return manualGitHubCreds{}, true, fmt.Errorf("read GitHub App private key %s: %w", rt.githubAppKeyFile, err)
	}
	if strings.TrimSpace(string(data)) == "" {
		return manualGitHubCreds{}, true, fmt.Errorf("GitHub App private key %s is empty", rt.githubAppKeyFile)
	}
	return manualGitHubCreds{
		appID:         rt.githubAppID,
		pem:           string(data),
		webhookSecret: rt.webhookSecret,
	}, true, nil
}

func (rt *customRuntime) collectExportCredentials(ctx context.Context, health *ops.HealthStatus, org string) (ops.ExportedCredentials, error) {
	cp := rt.cp
	var creds ops.ExportedCredentials
	manual, manualProvided, err := rt.readManualGitHub()
	if err != nil {
		cp.Fail("GitHub App credentials", conciseError(err))
		return creds, err
	}
	switch {
	case rt.skipGitHub:
		cp.Pending("GitHub App credentials", "skipped via --skip-github")
	case manualProvided:
		creds.GitHubAppID = manual.appID
		creds.GitHubAppPrivateKey = manual.pem
		creds.GitHubWebhookSecret = manual.webhookSecret
		cp.Pass("GitHub App credentials", "included from flags")
	case !rt.nonInteractive:
		credsManifest, manifestErr := rt.runManifest(ctx, "", strings.TrimSpace(org)+" OSDI")
		if manifestErr != nil {
			cp.Fail("GitHub App Manifest", conciseError(manifestErr))
			return creds, manifestErr
		}
		creds.GitHubAppID = credsManifest.ID
		creds.GitHubAppPrivateKey = credsManifest.PEM
		creds.GitHubWebhookSecret = credsManifest.WebhookSecret
		creds.GitHubAppSlug = credsManifest.Slug
		cp.Pass("GitHub App registered", fmt.Sprintf("app_id=%s slug=%s", credsManifest.ID, credsManifest.Slug))
	default:
		cp.Pending("GitHub App credentials", "not provided (pass --github-app-id/--github-app-key-file/--github-webhook-secret or run interactively)")
	}

	needSigningKey := rt.rotateSigningKey || health == nil || !health.Instance.SigningKeyConfigured
	if needSigningKey {
		privateJWK, _, genErr := ops.GenerateEd25519JWK()
		if genErr != nil {
			return creds, genErr
		}
		creds.Ed25519PrivateKey = privateJWK
		cp.Pass("Generated Ed25519 signing key", "OKP/Ed25519 (private JWK included in export)")
	} else {
		cp.Pass("Ed25519 signing key", "server already configured — not re-exported (use --rotate-signing-key to generate a new key)")
	}

	if rt.discordToken != "" {
		username, validateErr := ops.ValidateDiscordBotToken(ctx, rt.discordToken, rt.discordAPIBase, rt.http)
		if validateErr != nil {
			cp.Fail("Discord Bot token rejected", conciseError(validateErr))
			return creds, validateErr
		}
		cp.Pass("Discord Bot verified (@"+username+")", "")
		creds.DiscordBotToken = rt.discordToken
	} else if !rt.nonInteractive {
		for {
			value, inputErr := rt.prompter.Input(
				"Discord Bot Token (optional)",
				"Optional. Enable the MESSAGE_CONTENT Privileged Intent in the Discord Developer Portal. Press Enter to skip.",
				"Paste token (hidden)",
				"",
				true,
				nil,
			)
			if inputErr != nil {
				return creds, inputErr
			}
			value = strings.TrimSpace(value)
			if value == "" {
				cp.Pending("Discord Bot Token", "skipped")
				break
			}
			username, validateErr := ops.ValidateDiscordBotToken(ctx, value, rt.discordAPIBase, rt.http)
			if validateErr != nil {
				cp.Fail("Discord Bot token rejected", conciseError(validateErr))
				continue
			}
			cp.Pass("Discord Bot verified (@"+username+")", "")
			creds.DiscordBotToken = value
			break
		}
	} else {
		cp.Pending("Discord Bot Token", "not provided (pass --discord-token to include it)")
	}

	if rt.withAdminToken {
		token, genErr := ops.GenerateAdminToken()
		if genErr != nil {
			return creds, genErr
		}
		creds.OSDIAdminToken = token
		cp.Pass("Generated temporary OSDI_ADMIN_TOKEN", "included in export")
	}
	return creds, nil
}
