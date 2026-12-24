package deploy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

// CloudflareOptions configures the self-hosted Cloudflare setup flow.
type CloudflareOptions struct {
	Dir            string
	Org            string
	Endpoint       string
	NonInteractive bool
	NoBrowser      bool
	Reconfigure    bool
	SkipGitHub     bool

	GitHubAppID         string
	GitHubAppKeyFile    string
	GitHubWebhookSecret string
	DiscordToken        string
	CloudflareAPIToken  string
	RotateSigningKey    bool
	WithAdminToken      bool

	In     io.Reader
	Out    io.Writer
	Err    io.Writer
	HTTP   *http.Client
	Getenv func(string) string

	CloudflareAPIBase string
	GitHubAPIBase     string
	DiscordAPIBase    string

	Prompter     ui.Prompter
	LookPath     func(string) (string, error)
	Exec         ExecFunc
	OpenBrowser  func(string) error
	ManifestFlow func(context.Context, ops.GitHubAppManifestOptions) (*ops.GitHubAppCredentials, error)
	Sleep        func(context.Context, time.Duration) error

	RetryDelay     time.Duration
	HealthWaitMax  time.Duration
	VerifyWaitMax  time.Duration
	InstallWaitMax time.Duration
	PollInterval   time.Duration
	BackupPath     string
}

type cloudflareRuntime struct {
	*runtime
	apiToken         string
	reconfigure      bool
	skipGitHub       bool
	githubAppID      string
	githubAppKeyFile string
	webhookSecret    string
	discordToken     string
	rotateSigningKey bool
	withAdminToken   bool
}

func newCloudflareRuntime(opts CloudflareOptions) *cloudflareRuntime {
	dir, in, out, errOut, hc, getenv, prompter, execFn, sleepFn, poll, healthWait, verifyWait := normalizeCommonDefaults(
		opts.Dir, opts.In, opts.Out, opts.Err, opts.HTTP, opts.Getenv,
		opts.Prompter, opts.Exec, opts.Sleep,
		opts.PollInterval, opts.HealthWaitMax, opts.VerifyWaitMax,
	)
	rt := &runtime{
		dir:               dir,
		org:               strings.TrimSpace(opts.Org),
		endpoint:          strings.TrimRight(strings.TrimSpace(opts.Endpoint), "/"),
		nonInteractive:    opts.NonInteractive,
		noBrowser:         opts.NoBrowser,
		out:               out,
		errOut:            errOut,
		in:                in,
		http:              hc,
		getenv:            getenv,
		prompter:          prompter,
		lookPath:          opts.LookPath,
		execFn:            execFn,
		openBrowser:       opts.OpenBrowser,
		manifestFlow:      opts.ManifestFlow,
		sleepFn:           sleepFn,
		cloudflareAPIBase: strings.TrimRight(strings.TrimSpace(opts.CloudflareAPIBase), "/"),
		discordAPIBase:    strings.TrimRight(strings.TrimSpace(opts.DiscordAPIBase), "/"),
		retryDelay:        opts.RetryDelay,
		healthWaitMax:     healthWait,
		verifyWaitMax:     verifyWait,
		installWaitMax:    opts.InstallWaitMax,
		pollInterval:      poll,
		backupPath:        strings.TrimSpace(opts.BackupPath),
	}
	if rt.installWaitMax <= 0 {
		rt.installWaitMax = 3 * time.Minute
	}
	if rt.cloudflareAPIBase == "" {
		rt.cloudflareAPIBase = strings.TrimRight(strings.TrimSpace(getenv("CLOUDFLARE_API_BASE")), "/")
	}
	if rt.cloudflareAPIBase == "" {
		rt.cloudflareAPIBase = DefaultCloudflareAPIBase
	}
	if rt.discordAPIBase == "" {
		rt.discordAPIBase = strings.TrimRight(strings.TrimSpace(getenv("DISCORD_API_BASE")), "/")
	}
	if rt.discordAPIBase == "" {
		rt.discordAPIBase = "https://discord.com/api/v10"
	}
	rt.githubAPIBase = githubAPIBaseOrDefault(getenv, opts.GitHubAPIBase)
	if rt.lookPath == nil {
		rt.lookPath = exec.LookPath
	}
	if rt.manifestFlow == nil {
		rt.manifestFlow = ops.RunGitHubAppManifestFlow
	}
	if rt.retryDelay <= 0 {
		rt.retryDelay = 250 * time.Millisecond
	}
	if rt.backupPath == "" {
		rt.backupPath = filepath.Join(rt.dir, ".osdi-secrets-emergency.json")
	}
	rt.cp = ui.NewCheckPrinter(out)
	rt.discoverDefaults()
	return &cloudflareRuntime{
		runtime:          rt,
		apiToken:         strings.TrimSpace(opts.CloudflareAPIToken),
		reconfigure:      opts.Reconfigure,
		skipGitHub:       opts.SkipGitHub,
		githubAppID:      strings.TrimSpace(opts.GitHubAppID),
		githubAppKeyFile: strings.TrimSpace(opts.GitHubAppKeyFile),
		webhookSecret:    strings.TrimSpace(opts.GitHubWebhookSecret),
		discordToken:     strings.TrimSpace(opts.DiscordToken),
		rotateSigningKey: opts.RotateSigningKey,
		withAdminToken:   opts.WithAdminToken,
	}
}

// RunCloudflare executes the full self-hosted Cloudflare orchestration:
// S1 toolchain → S2 IDs + live 3-permission token check → S3 Terraform apply →
// S4 D1 migrations → S5 serial credentials + single secrets-bulk PATCH →
// S6 live verification and visibility check.
func RunCloudflare(ctx context.Context, opts CloudflareOptions) error {
	rt := newCloudflareRuntime(opts)
	_, _ = fmt.Fprintln(rt.out, ui.RenderHeader("Self-hosted · Cloudflare", []string{
		"S1 Toolchain",
		"S2 IDs & Token",
		"S3 Terraform",
		"S4 Migrations",
		"S5 Credentials",
		"S6 App & Verify",
	}))
	_, _ = fmt.Fprintln(rt.out)

	tc, err := rt.checkToolchain(ctx)
	if err != nil {
		return err
	}
	zoneID, accountID, cfToken, err := rt.checkCloudflareCredentials(ctx, tc)
	if err != nil {
		return err
	}
	_ = zoneID
	outputs, publicURL, err := rt.provisionTerraform(ctx, tc, cfToken)
	if err != nil {
		return err
	}
	if err := rt.runD1Migrations(ctx, tc, cfToken, outputs, publicURL); err != nil {
		return err
	}
	outcome, err := rt.configureCredentials(ctx, tc, cfToken, accountID, publicURL)
	if err != nil {
		return err
	}
	return rt.verifyLive(ctx, publicURL, outcome)
}

func (rt *runtime) section(title string) {
	_, _ = fmt.Fprintf(rt.out, "\n── %s ──\n", title)
}

func (rt *cloudflareRuntime) miseWhich(ctx context.Context, tool string) (string, error) {
	out, err := rt.execFn(ctx, ExecSpec{Name: "mise", Args: []string{"which", tool}, Dir: rt.dir})
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// S1 · Toolchain check.
func (rt *cloudflareRuntime) checkToolchain(ctx context.Context) (toolchain, error) {
	cp := rt.cp
	rt.section("S1 · Toolchain")
	tc := toolchain{}

	misePath, miseErr := rt.lookPath("mise")
	hasMise := miseErr == nil && strings.TrimSpace(misePath) != ""
	if hasMise {
		cp.Pass("mise on PATH", strings.TrimSpace(misePath))
	} else {
		cp.Fail("mise on PATH", "not found — install from https://mise.jdx.dev")
	}

	miseTOML := filepath.Join(rt.dir, "mise.toml")
	hasMiseTOML := fileExists(miseTOML)
	if hasMiseTOML {
		cp.Pass("mise.toml present", miseTOML)
	} else {
		cp.Fail("mise.toml present", "not found — run `osdi init` first")
	}

	terraformOK := false
	cfOK := false
	if hasMise {
		if path, err := rt.miseWhich(ctx, "terraform"); err == nil && path != "" {
			terraformOK = true
			cp.Pass("mise which terraform", path)
		} else {
			cp.Fail("mise which terraform", "not installed (run `mise install`)")
		}
		if path, err := rt.miseWhich(ctx, "cf"); err == nil && path != "" {
			cfOK = true
			cp.Pass("mise which cf", path)
		} else {
			cp.Fail("mise which cf", "not installed (run `mise install`)")
		}
	} else {
		if path, err := rt.lookPath("terraform"); err == nil && strings.TrimSpace(path) != "" {
			terraformOK = true
			cp.Warn("terraform on PATH", strings.TrimSpace(path)+" (mise unavailable; using direct binary)")
		} else {
			cp.Fail("mise which terraform", "mise unavailable and terraform not on PATH")
		}
		if path, err := rt.lookPath("cf"); err == nil && strings.TrimSpace(path) != "" {
			cfOK = true
			cp.Warn("cf on PATH", strings.TrimSpace(path)+" (mise unavailable; using direct binary)")
		} else {
			cp.Fail("mise which cf", "mise unavailable and cf not on PATH")
		}
	}

	if hasMise && hasMiseTOML && terraformOK && cfOK {
		tc.useMise = true
		return tc, nil
	}
	if !hasMise && hasMiseTOML && terraformOK && cfOK {
		cp.Warn("Toolchain", "mise not found — continuing with direct terraform and cf binaries")
		tc.useMise = false
		return tc, nil
	}

	if rt.nonInteractive {
		cp.Fail("Toolchain", "incomplete — install mise and run `mise install` in "+rt.dir)
		return tc, fmt.Errorf("toolchain incomplete: install mise and run `mise install` in %s", rt.dir)
	}
	cp.Warn("Toolchain incomplete", "mise trust && mise install installs the pinned terraform and cf versions")
	ok, err := rt.prompter.Confirm(
		"Install the pinned toolchain now?",
		"Runs `mise trust && mise install` with live terminal output.",
		true,
	)
	if err != nil {
		return tc, err
	}
	if !ok {
		return tc, fmt.Errorf("toolchain is required; install mise/terraform/cf and re-run `osdi setup`")
	}
	if !hasMise {
		return tc, fmt.Errorf("mise is not installed; install it from https://mise.jdx.dev and re-run `osdi setup`")
	}
	if !hasMiseTOML {
		return tc, fmt.Errorf("mise.toml not found in %s; run `osdi init` first", rt.dir)
	}
	cp.Line("Running: mise trust")
	if _, err := rt.execFn(ctx, ExecSpec{Name: "mise", Args: []string{"trust"}, Dir: rt.dir, TTY: true}); err != nil {
		cp.Fail("mise trust", conciseError(err))
		return tc, err
	}
	cp.Pass("mise trust", "complete")
	cp.Line("Running: mise install")
	if _, err := rt.execFn(ctx, ExecSpec{Name: "mise", Args: []string{"install"}, Dir: rt.dir, TTY: true}); err != nil {
		cp.Fail("mise install", conciseError(err))
		return tc, err
	}
	cp.Pass("mise install", "complete")

	terraformOK = false
	cfOK = false
	if path, err := rt.miseWhich(ctx, "terraform"); err == nil && path != "" {
		terraformOK = true
		cp.Pass("mise which terraform", path)
	} else {
		cp.Fail("mise which terraform", "still not installed after `mise install`")
	}
	if path, err := rt.miseWhich(ctx, "cf"); err == nil && path != "" {
		cfOK = true
		cp.Pass("mise which cf", path)
	} else {
		cp.Fail("mise which cf", "still not installed after `mise install`")
	}
	if !terraformOK || !cfOK {
		return tc, fmt.Errorf("toolchain still incomplete after `mise install`; check mise.toml and network access")
	}
	tc.useMise = true
	return tc, nil
}

type tfvarsState struct {
	Path      string
	Exists    bool
	ZoneID    string
	AccountID string
}

func validateCloudflareID(value string) string {
	v := strings.TrimSpace(value)
	if v == "" {
		return "missing"
	}
	lower := strings.ToLower(v)
	if strings.HasPrefix(lower, "your-") || strings.Contains(lower, "your-") {
		return "placeholder value — replace it with your real Cloudflare ID"
	}
	if len(v) != 32 {
		return "expected a 32-character hexadecimal Cloudflare ID"
	}
	for i := 0; i < len(v); i++ {
		c := v[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			continue
		}
		return "expected a 32-character hexadecimal Cloudflare ID"
	}
	return ""
}

var tfvarsLineRe = regexp.MustCompile(`^\s*(zone_id|cloudflare_account_id)\s*=\s*"([^"]*)"`)

func readTfvarsState(path string) tfvarsState {
	state := tfvarsState{Path: path}
	data, err := os.ReadFile(path)
	if err != nil {
		return state
	}
	state.Exists = true
	for _, line := range strings.Split(string(data), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "//") {
			continue
		}
		if m := tfvarsLineRe.FindStringSubmatch(line); len(m) == 3 {
			switch m[1] {
			case "zone_id":
				state.ZoneID = strings.TrimSpace(m[2])
			case "cloudflare_account_id":
				state.AccountID = strings.TrimSpace(m[2])
			}
		}
	}
	return state
}

func failureDetail(value, reason string) string {
	if strings.TrimSpace(value) == "" {
		return reason
	}
	return fmt.Sprintf("%s (current: %q)", reason, value)
}

func printTfvarsChecks(cp *ui.CheckPrinter, state tfvarsState) {
	if state.Exists {
		cp.Pass("infra/terraform.tfvars", state.Path)
	} else {
		cp.Fail("infra/terraform.tfvars", "missing — run `osdi init` first")
	}
	if reason := validateCloudflareID(state.ZoneID); reason == "" {
		cp.Pass("zone_id", state.ZoneID)
	} else {
		cp.Fail("zone_id", failureDetail(state.ZoneID, reason))
	}
	if reason := validateCloudflareID(state.AccountID); reason == "" {
		cp.Pass("cloudflare_account_id", state.AccountID)
	} else {
		cp.Fail("cloudflare_account_id", failureDetail(state.AccountID, reason))
	}
}

func (rt *cloudflareRuntime) writeTfvars(zoneID, accountID string) (tfvarsState, error) {
	path := filepath.Join(rt.dir, "infra", "terraform.tfvars")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return tfvarsState{}, fmt.Errorf("create infra directory: %w", err)
	}
	content := "# Generated by osdi setup (gitignored).\n" +
		"# Order matches the Cloudflare Dashboard domain Overview -> API panel.\n" +
		"zone_id               = " + strconv.Quote(strings.TrimSpace(zoneID)) + "\n" +
		"cloudflare_account_id = " + strconv.Quote(strings.TrimSpace(accountID)) + "\n"
	if err := ops.WriteCredentialFile(path, []byte(content)); err != nil {
		return tfvarsState{}, err
	}
	state := readTfvarsState(path)
	rt.cp.Pass("infra/terraform.tfvars written", path)
	return state, nil
}

func idValidator(label string) func(string) error {
	return func(value string) error {
		if reason := validateCloudflareID(value); reason != "" {
			return fmt.Errorf("%s %s", label, reason)
		}
		return nil
	}
}

func (rt *cloudflareRuntime) editTfvars(ctx context.Context, state tfvarsState) (tfvarsState, error) {
	if rt.nonInteractive {
		return state, fmt.Errorf("infra/terraform.tfvars has missing or invalid Cloudflare IDs; fix %s and re-run", state.Path)
	}
	values, err := rt.prompter.FormInputs(
		"Cloudflare Zone & Account IDs",
		"Paste from Cloudflare Dashboard → your domain → Overview → API panel. Zone ID first, Account ID second.",
		[]ui.FormInput{
			{
				Key:         "zone_id",
				Title:       "Zone ID",
				Description: "Cloudflare Dashboard → domain Overview → API panel (Zone ID, 32 hex characters).",
				Placeholder: "32-character zone id",
				Value:       state.ZoneID,
				Validate:    idValidator("zone_id"),
			},
			{
				Key:         "cloudflare_account_id",
				Title:       "Account ID",
				Description: "Cloudflare Dashboard → domain Overview → API panel (Account ID, 32 hex characters).",
				Placeholder: "32-character account id",
				Value:       state.AccountID,
				Validate:    idValidator("cloudflare_account_id"),
			},
		},
	)
	if err != nil {
		return state, err
	}
	zoneID := strings.TrimSpace(values["zone_id"])
	accountID := strings.TrimSpace(values["cloudflare_account_id"])
	if reason := validateCloudflareID(zoneID); reason != "" {
		return state, fmt.Errorf("invalid zone_id: %s", reason)
	}
	if reason := validateCloudflareID(accountID); reason != "" {
		return state, fmt.Errorf("invalid cloudflare_account_id: %s", reason)
	}
	return rt.writeTfvars(zoneID, accountID)
}

func (rt *cloudflareRuntime) promptCloudflareToken(accountID, zoneID string) (string, error) {
	cp := rt.cp
	tokenURL := BuildCloudflareTokenTemplateURL(accountID, zoneID)
	cp.Line("Create a disposable 3-permission token (Account D1: Edit, Account Workers Scripts: Edit, Zone Workers Routes: Edit):")
	cp.Line("  -> %s", ui.Hyperlink(tokenURL, "Open Cloudflare API Token page (pre-filled for your Account & Zone) ↗", ui.IsTTY(rt.out)))
	if !rt.nonInteractive && !rt.noBrowser {
		openNow, err := rt.prompter.Confirm(
			"Open Cloudflare API Token creation page in your browser now?",
			"Opens the pre-filled Cloudflare Dashboard link for your Account & Zone in your default browser.",
			true,
		)
		if err != nil {
			return "", err
		}
		if openNow {
			open := rt.openBrowser
			if open == nil && ui.IsTTY(rt.out) {
				open = defaultOpenBrowser
			}
			if open != nil {
				if openErr := open(tokenURL); openErr != nil {
					cp.Warn("Could not open browser automatically", conciseError(openErr))
					cp.Line("  Open this URL manually: %s", ui.Hyperlink(tokenURL, tokenURL, ui.IsTTY(rt.out)))
				}
			}
		}
	}
	for {
		token, err := rt.prompter.Input(
			"Cloudflare API Token",
			"Pre-filled with 3 minimal permissions scoped to your Account & Zone. Create token and paste below (hidden, never saved to disk). Keep the token tab open or run `export CLOUDFLARE_API_TOKEN=\"...\"` in this terminal until setup completes so re-running `osdi setup` during deployment does not require re-pasting it; revoke the token only after Step 3 verification succeeds.",
			"Paste disposable token (hidden)",
			"",
			true,
			func(v string) error {
				if strings.TrimSpace(v) == "" {
					return fmt.Errorf("cloudflare API token is required")
				}
				return nil
			},
		)
		if err != nil {
			return "", err
		}
		token = strings.TrimSpace(token)
		if token != "" {
			return token, nil
		}
		if rt.nonInteractive {
			return "", fmt.Errorf("cloudflare API token is required: pass --cloudflare-api-token or export CLOUDFLARE_API_TOKEN")
		}
		cp.Fail("Cloudflare API Token", "empty token — try again")
	}
}

func (rt *cloudflareRuntime) collectCloudflareAPIToken(accountID, zoneID string) (string, error) {
	cp := rt.cp
	if rt.apiToken != "" {
		cp.Pass("CLOUDFLARE_API_TOKEN", "provided via --cloudflare-api-token")
		return rt.apiToken, nil
	}
	if envToken := strings.TrimSpace(rt.getenv("CLOUDFLARE_API_TOKEN")); envToken != "" {
		cp.Pass("CLOUDFLARE_API_TOKEN", "provided via environment")
		return envToken, nil
	}
	if rt.nonInteractive {
		cp.Fail("CLOUDFLARE_API_TOKEN", "not set — pass --cloudflare-api-token or export CLOUDFLARE_API_TOKEN")
		return "", fmt.Errorf("CLOUDFLARE_API_TOKEN is required: pass --cloudflare-api-token or export CLOUDFLARE_API_TOKEN")
	}
	cp.Pending("CLOUDFLARE_API_TOKEN", "not set — enter a disposable 3-permission token")
	return rt.promptCloudflareToken(accountID, zoneID)
}

// S2 · Cloudflare tfvars + live token validation.
func (rt *cloudflareRuntime) checkCloudflareCredentials(ctx context.Context, tc toolchain) (zoneID, accountID, token string, err error) {
	cp := rt.cp
	rt.section("S2 · Cloudflare IDs & live token validation")
	tfvarsPath := filepath.Join(rt.dir, "infra", "terraform.tfvars")
	state := readTfvarsState(tfvarsPath)
	printTfvarsChecks(cp, state)

	validIDs := validateCloudflareID(state.ZoneID) == "" && validateCloudflareID(state.AccountID) == ""
	if !validIDs {
		if rt.nonInteractive {
			cp.Fail("Cloudflare IDs", "fix infra/terraform.tfvars and re-run `osdi setup`")
			return "", "", "", fmt.Errorf("infra/terraform.tfvars has missing or invalid zone_id/cloudflare_account_id")
		}
		state, err = rt.editTfvars(ctx, state)
		if err != nil {
			return "", "", "", err
		}
	} else if !rt.nonInteractive {
		choice, selErr := rt.prompter.Select(
			"Cloudflare zone_id and cloudflare_account_id",
			fmt.Sprintf("zone_id = %s\ncloudflare_account_id = %s", state.ZoneID, state.AccountID),
			[]ui.SelectOption{
				{Label: "Keep current", Value: "keep", Description: "Use the values in infra/terraform.tfvars"},
				{Label: "Edit", Value: "edit", Description: "Enter new Zone ID and Account ID"},
			},
			"keep",
		)
		if selErr != nil {
			return "", "", "", selErr
		}
		if choice == "edit" {
			state, err = rt.editTfvars(ctx, state)
			if err != nil {
				return "", "", "", err
			}
		}
	}

	token, err = rt.collectCloudflareAPIToken(state.AccountID, state.ZoneID)
	if err != nil {
		return "", "", "", err
	}

	for {
		if err := ctx.Err(); err != nil {
			return "", "", "", err
		}
		results := CheckCloudflareToken(ctx, rt.cloudflareAPIBase, state.AccountID, state.ZoneID, token, rt.http)
		allOK := true
		for _, result := range results {
			if result.OK {
				cp.Pass(result.Label, result.Reason)
			} else {
				allOK = false
				cp.Fail(result.Label, result.Reason)
			}
		}
		if allOK {
			cp.Pass("Cloudflare API token valid", "all 3 permissions verified live")
			return state.ZoneID, state.AccountID, token, nil
		}
		if rt.nonInteractive {
			cp.Fail("Cloudflare credential verification", "fix the failing checks above and re-run `osdi setup`")
			return "", "", "", fmt.Errorf("cloudflare credential verification failed")
		}
		cp.Warn("Cloudflare credential verification", "fix the failing item above, then choose how to continue")
		action, selErr := rt.prompter.Select(
			"Cloudflare verification failed",
			"Re-enter the API token, edit infra/terraform.tfvars, or cancel.",
			[]ui.SelectOption{
				{Label: "Re-enter Cloudflare API Token", Value: "token"},
				{Label: "Edit zone_id and cloudflare_account_id", Value: "edit"},
				{Label: "Cancel setup", Value: "cancel"},
			},
			"token",
		)
		if selErr != nil {
			return "", "", "", selErr
		}
		switch action {
		case "token":
			token, err = rt.promptCloudflareToken(state.AccountID, state.ZoneID)
			if err != nil {
				return "", "", "", err
			}
		case "edit":
			state, err = rt.editTfvars(ctx, state)
			if err != nil {
				return "", "", "", err
			}
		case "cancel":
			return "", "", "", fmt.Errorf("setup cancelled")
		default:
			return "", "", "", fmt.Errorf("unknown verification action %q", action)
		}
	}
}

func (rt *cloudflareRuntime) readTerraformOutputs(ctx context.Context, tc toolchain) (map[string]string, error) {
	out, err := rt.execTool(ctx, tc, "terraform", []string{"-chdir=infra", "output", "-json"}, nil, false)
	if err != nil {
		return nil, err
	}
	var raw map[string]struct {
		Value json.RawMessage `json:"value"`
	}
	if err := json.Unmarshal(out, &raw); err != nil {
		return nil, fmt.Errorf("decode `terraform output -json`: %w", err)
	}
	result := make(map[string]string, len(raw))
	for key, entry := range raw {
		var s string
		if err := json.Unmarshal(entry.Value, &s); err == nil {
			result[key] = strings.TrimSpace(s)
			continue
		}
		result[key] = strings.TrimSpace(string(entry.Value))
	}
	return result, nil
}

var domainAssignRe = regexp.MustCompile(`(?m)^\s*domain\s*=\s*"([^"]+)"`)

func (rt *cloudflareRuntime) resolvePublicURL(outputs map[string]string, tc toolchain) string {
	if outputs != nil {
		if value := strings.TrimRight(strings.TrimSpace(outputs["public_url"]), "/"); value != "" {
			return value
		}
	}
	if value := strings.TrimRight(strings.TrimSpace(rt.endpoint), "/"); value != "" {
		return value
	}
	mainTF := filepath.Join(rt.dir, "infra", "main.tf")
	if data, err := os.ReadFile(mainTF); err == nil {
		if m := domainAssignRe.FindStringSubmatch(string(data)); len(m) == 2 {
			return "https://" + strings.ToLower(strings.TrimSpace(m[1]))
		}
	}
	return ""
}

// S3 · Terraform provision.
func (rt *cloudflareRuntime) provisionTerraform(ctx context.Context, tc toolchain, cfToken string) (map[string]string, string, error) {
	cp := rt.cp
	rt.section("S3 · Terraform provision")
	outputs, outErr := rt.readTerraformOutputs(ctx, tc)
	publicURL := rt.resolvePublicURL(outputs, tc)
	if outErr != nil {
		outputs = nil
		cp.Pending("Terraform outputs", "not available yet (infra not applied)")
	} else {
		cp.Pass("Terraform outputs", publicURL)
	}

	live := false
	if publicURL != "" {
		health, healthErr := ops.FetchHealth(ctx, publicURL, rt.http)
		switch {
		case healthErr == nil && health != nil:
			live = true
			if health.OK {
				cp.Pass("Instance live", publicURL)
			} else {
				cp.Warn("Instance health", "reachable but ok=false")
			}
		case isDatabaseNotMigratedError(healthErr):
			live = true
			cp.Warn("Instance live", "worker reachable, D1 schema not migrated (503)")
		case ops.StatusCode(healthErr) > 0:
			cp.Pending("Instance live", fmt.Sprintf("not reachable yet (HTTP %d)", ops.StatusCode(healthErr)))
		default:
			cp.Pending("Instance live", "not reachable yet: "+conciseError(healthErr))
		}
	} else {
		cp.Pending("Instance live", "public_url unknown until terraform apply")
	}

	command := "mise exec -- terraform -chdir=infra init -upgrade && terraform -chdir=infra apply"
	applyDefault := !live
	if rt.reconfigure {
		applyDefault = true
	}
	shouldApply := applyDefault
	if !rt.nonInteractive {
		cp.Line("Command: %s", command)
		ok, err := rt.prompter.Confirm(
			"Run Terraform apply now?",
			"This provisions D1, the Worker, the custom domain and the cron trigger. Command:\n  "+command,
			applyDefault,
		)
		if err != nil {
			return nil, publicURL, err
		}
		shouldApply = ok
	}
	if !shouldApply {
		cp.Pass("Terraform apply", "skipped (already live)")
		return outputs, publicURL, nil
	}

	cp.Line("Running: %s", command)
	env := []string{"CLOUDFLARE_API_TOKEN=" + cfToken}
	if _, err := rt.execTool(ctx, tc, "terraform", []string{"-chdir=infra", "init", "-upgrade"}, env, true); err != nil {
		cp.Fail("Terraform init", conciseError(err))
		return nil, publicURL, err
	}
	cp.Pass("Terraform init", "complete")
	if _, err := rt.execTool(ctx, tc, "terraform", []string{"-chdir=infra", "apply"}, env, true); err != nil {
		cp.Fail("Terraform apply", conciseError(err))
		return nil, publicURL, err
	}
	cp.Pass("Terraform apply", "complete")

	outputs, err := rt.readTerraformOutputs(ctx, tc)
	if err != nil {
		cp.Fail("Terraform outputs", conciseError(err))
		return nil, publicURL, err
	}
	publicURL = rt.resolvePublicURL(outputs, tc)
	cp.Pass("Terraform outputs", publicURL)
	return outputs, publicURL, nil
}

func isDatabaseNotMigratedError(err error) bool {
	if err == nil {
		return false
	}
	var se *ops.HTTPStatusError
	if !errors.As(err, &se) {
		return false
	}
	return se.Status == http.StatusServiceUnavailable &&
		strings.Contains(strings.ToLower(se.Body), "database_not_migrated")
}

func isWorkerReachedError(err error) bool {
	return err == nil || isDatabaseNotMigratedError(err)
}

// isEdgePropagationError reports whether err is a transient Cloudflare Edge
// propagation state seen while a newly-created Worker script + custom domain
// route propagate to all PoPs: HTTP 500 with Cloudflare Error 1104 /
// worker_script_not_found, HTTP 502/504, or HTTP 520-530.
func isEdgePropagationError(err error) bool {
	if err == nil {
		return false
	}
	var se *ops.HTTPStatusError
	if !errors.As(err, &se) {
		return false
	}
	switch se.Status {
	case http.StatusInternalServerError:
		body := strings.ToLower(se.Body)
		return strings.Contains(body, "1104") || strings.Contains(body, "worker_script_not_found")
	case http.StatusBadGateway, http.StatusGatewayTimeout:
		return true
	default:
		return se.Status >= 520 && se.Status <= 530
	}
}

func (rt *cloudflareRuntime) waitForHealth(ctx context.Context, baseURL string, maxWait time.Duration) (*ops.HealthStatus, error) {
	host := baseURL
	if parsed, err := url.Parse(baseURL); err == nil && parsed.Hostname() != "" {
		host = parsed.Hostname()
	}
	var lastHealth *ops.HealthStatus
	var lastErr error
	timedOut := false
	deadline := time.Now().Add(maxWait)
	title := fmt.Sprintf("Waiting for Cloudflare Edge route & TLS propagation on %s...", host)
	_ = rt.prompter.Spinner(ctx, title, func(spinCtx context.Context) error {
		backoff := rt.pollInterval
		for {
			health, err := ops.FetchHealth(spinCtx, baseURL, rt.http)
			if err == nil {
				lastHealth = health
				lastErr = nil
				return nil
			}
			if isWorkerReachedError(err) {
				lastHealth = nil
				lastErr = err
				return nil
			}
			if ops.StatusCode(err) > 0 && !isEdgePropagationError(err) {
				lastHealth = nil
				lastErr = err
				return nil
			}
			lastErr = err
			if time.Now().After(deadline) {
				timedOut = true
				return nil
			}
			remaining := time.Until(deadline)
			delay := backoff
			if delay <= 0 {
				delay = 250 * time.Millisecond
			}
			if remaining > 0 && delay > remaining {
				delay = remaining
			}
			if delay <= 0 {
				timedOut = true
				return nil
			}
			if err := rt.sleepFn(spinCtx, delay); err != nil {
				return err
			}
			backoff *= 2
			if backoff > 5*time.Second {
				backoff = 5 * time.Second
			}
		}
	})
	if timedOut && lastErr != nil {
		return nil, fmt.Errorf("timed out after %s waiting for %s: %w", maxWait, baseURL, lastErr)
	}
	return lastHealth, lastErr
}

func requireOutputs(cp *ui.CheckPrinter, outputs map[string]string, keys ...string) error {
	missing := make([]string, 0)
	for _, key := range keys {
		if strings.TrimSpace(outputs[key]) == "" {
			missing = append(missing, key)
		}
	}
	if len(missing) > 0 {
		cp.Fail("Terraform outputs", "missing required output(s): "+strings.Join(missing, ", "))
		return fmt.Errorf("terraform outputs missing required keys: %s", strings.Join(missing, ", "))
	}
	return nil
}

// S4 · D1 migrations.
func (rt *cloudflareRuntime) runD1Migrations(ctx context.Context, tc toolchain, cfToken string, outputs map[string]string, publicURL string) error {
	cp := rt.cp
	rt.section("S4 · D1 migrations")
	if publicURL == "" {
		cp.Fail("Terraform outputs", "public_url is empty")
		return fmt.Errorf("terraform output public_url is required for D1 migrations")
	}
	if outputs == nil {
		var err error
		outputs, err = rt.readTerraformOutputs(ctx, tc)
		if err != nil {
			cp.Fail("Terraform outputs", conciseError(err))
			return err
		}
	}
	if err := requireOutputs(cp, outputs, "cloudflare_account_id", "worker_name", "public_url", "d1_database_id", "migrations_dir"); err != nil {
		return err
	}
	accountID := outputs["cloudflare_account_id"]
	workerName := outputs["worker_name"]
	d1ID := outputs["d1_database_id"]
	migrationsDir := outputs["migrations_dir"]
	cp.Pass("Terraform outputs", fmt.Sprintf("worker=%s public_url=%s", workerName, outputs["public_url"]))

	health, healthErr := rt.waitForHealth(ctx, publicURL, rt.healthWaitMax)
	migrated := false
	switch {
	case healthErr == nil && health != nil:
		if health.OK && (health.D1 == "" || health.D1 == "ok") {
			migrated = true
			cp.Pass("D1 schema migrated", "health 200")
		} else {
			cp.Warn("D1 schema migrated", "status: "+health.D1)
		}
	case isDatabaseNotMigratedError(healthErr):
		cp.Warn("D1 schema not migrated (503)", "database_not_migrated")
	default:
		cp.Fail("Worker reachable", conciseError(healthErr))
		return healthErr
	}

	shouldMigrate := !migrated
	command := fmt.Sprintf("CLOUDFLARE_ACCOUNT_ID=%s %s", accountID, displayToolCommand("cf", "d1", "migrations", "apply", d1ID, "--dir", migrationsDir))
	if !rt.nonInteractive {
		cp.Line("Command: %s", command)
		title := "Apply D1 migrations now?"
		description := "Runs `cf d1 migrations apply` against the remote D1 database. Command:\n  " + command
		if migrated {
			description = "D1 schema already reports migrated; run incremental migrations anyway? Command:\n  " + command
		}
		ok, err := rt.prompter.Confirm(title, description, shouldMigrate)
		if err != nil {
			return err
		}
		shouldMigrate = ok
	}
	if !shouldMigrate {
		cp.Pending("D1 migrations", "skipped")
		return nil
	}
	cp.Line("Running: %s", command)
	env := []string{
		"CLOUDFLARE_ACCOUNT_ID=" + accountID,
		"CLOUDFLARE_API_TOKEN=" + cfToken,
	}
	if _, err := rt.execTool(ctx, tc, "cf", []string{"d1", "migrations", "apply", d1ID, "--dir", migrationsDir}, env, true); err != nil {
		cp.Fail("D1 migrations", conciseError(err))
		return err
	}
	cp.Pass("D1 migrations applied", d1ID)
	if verified, err := ops.FetchHealth(ctx, publicURL, rt.http); err == nil && verified.OK {
		cp.Pass("D1 schema migrated", "health 200")
	} else if err != nil {
		cp.Warn("D1 migration verification", conciseError(err))
	}
	return nil
}

type credentialOutcome struct {
	adminToken        string
	githubSlug        string
	discordSet        bool
	rotatedSigningKey bool
}

type manualGitHubCreds struct {
	appID         string
	pem           string
	webhookSecret string
}

func (rt *cloudflareRuntime) readManualGitHub() (manualGitHubCreds, bool, error) {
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

func (rt *runtime) runManifest(ctx context.Context, publicURL, siteName string) (*ops.GitHubAppCredentials, error) {
	webhookURL := ""
	if publicURL != "" {
		webhookURL = publicURL + "/webhooks/github"
	}
	manifestOpts := ops.GitHubAppManifestOptions{
		SiteName:      siteName,
		PublicURL:     publicURL,
		WebhookURL:    webhookURL,
		Org:           rt.org,
		GitHubAPIBase: rt.githubAPIBase,
		HTTP:          rt.http,
		Out:           rt.cp.Out(),
		Err:           rt.errOut,
		NoBrowser:     rt.noBrowser,
		OpenBrowser:   rt.openBrowser,
		Wait: func(waitCtx context.Context, _ string, wait func(context.Context) (string, error)) (string, error) {
			var code string
			var waitErr error
			spinErr := rt.prompter.Spinner(waitCtx, "Waiting for GitHub App Manifest callback...", func(spinCtx context.Context) error {
				code, waitErr = wait(spinCtx)
				return waitErr
			})
			if waitErr != nil {
				return "", waitErr
			}
			return code, spinErr
		},
	}
	return rt.manifestFlow(ctx, manifestOpts)
}

func siteNameFor(rt *runtime, health *ops.HealthStatus) string {
	if health != nil && strings.TrimSpace(health.SiteName) != "" {
		return strings.TrimSpace(health.SiteName)
	}
	if strings.TrimSpace(rt.defaults.DisplayName) != "" {
		return strings.TrimSpace(rt.defaults.DisplayName)
	}
	if strings.TrimSpace(rt.defaults.GitHubOrg) != "" {
		return strings.TrimSpace(rt.defaults.GitHubOrg) + " OSDI"
	}
	if strings.TrimSpace(rt.org) != "" {
		return strings.TrimSpace(rt.org) + " OSDI"
	}
	return "OSDI"
}

func (rt *cloudflareRuntime) probeInstanceReadiness(ctx context.Context, publicURL string) (*ops.HealthStatus, bool, error) {
	cp := rt.cp
	health, err := ops.FetchHealth(ctx, publicURL, rt.http)
	if err != nil {
		if isDatabaseNotMigratedError(err) {
			cp.Fail("D1 migrated", "database_not_migrated (503)")
		} else if ops.StatusCode(err) > 0 {
			cp.Fail("Worker reachable", fmt.Sprintf("HTTP %d", ops.StatusCode(err)))
		} else {
			cp.Fail("Worker reachable", conciseError(err))
		}
	} else {
		cp.Pass("Worker reachable", publicURL)
		if health.OK && (health.D1 == "" || health.D1 == "ok") {
			cp.Pass("D1 migrated", "ok")
		} else {
			cp.Fail("D1 migrated", health.D1)
		}
		inst := health.Instance
		if inst.GitHubAppConfigured {
			cp.Pass("GitHub App configured", "")
		} else {
			cp.Pending("GitHub App configured", "not configured yet")
		}
		if inst.GitHubAppValid {
			detail := ""
			if strings.TrimSpace(inst.GitHubAppSlug) != "" {
				detail = "slug=" + strings.TrimSpace(inst.GitHubAppSlug)
			}
			cp.Pass("GitHub App valid", detail)
		} else if inst.GitHubAppConfigured {
			cp.Fail("GitHub App valid", "configured credentials are invalid or cannot sign an App JWT")
		} else {
			cp.Pending("GitHub App valid", "not configured yet")
		}
		if inst.SigningKeyConfigured {
			cp.Pass("Ed25519 signing key configured", "")
		} else {
			cp.Pending("Ed25519 signing key configured", "not configured yet")
		}
		if inst.DiscordBotConfigured {
			cp.Pass("Discord bot configured", "")
		} else {
			cp.Pending("Discord bot configured", "not configured")
		}
	}
	pubkeyValid := false
	jwk, jwkErr := ops.FetchPublicJWK(ctx, publicURL, rt.http)
	if jwkErr != nil {
		if ops.StatusCode(jwkErr) == 503 {
			cp.Pending("Public JWK (/.well-known/osdi-pubkey.json)", "not configured yet (503)")
		} else {
			cp.Fail("Public JWK (/.well-known/osdi-pubkey.json)", conciseError(jwkErr))
		}
	} else if !jwk.Valid() {
		cp.Fail("Public JWK", fmt.Sprintf("unexpected JWK kty=%q crv=%q", jwk.Kty, jwk.Crv))
	} else {
		pubkeyValid = true
		cp.Pass("Public JWK valid", "OKP/Ed25519")
	}
	return health, pubkeyValid, err
}

func (rt *cloudflareRuntime) collectDiscordToken(ctx context.Context, flagToken string, existing bool, required bool) (token, username string, set bool, err error) {
	cp := rt.cp
	token = strings.TrimSpace(flagToken)
	if token != "" {
		username, err = ops.ValidateDiscordBotToken(ctx, token, rt.discordAPIBase, rt.http)
		if err != nil {
			cp.Fail("Discord Bot token rejected", conciseError(err))
			if rt.nonInteractive {
				return "", "", false, err
			}
			existing = true
		} else {
			cp.Pass("Discord Bot verified (@"+username+")", "")
			return token, username, true, nil
		}
	}
	if rt.nonInteractive {
		if required {
			return "", "", false, fmt.Errorf("discord bot token is required for the selected action")
		}
		return "", "", false, nil
	}
	description := "Optional. Enable the MESSAGE_CONTENT Privileged Intent in the Discord Developer Portal. Press Enter to skip."
	if existing {
		description = "A Discord bot is already configured. Paste a replacement token, or press Enter to keep the current bot."
	}
	for {
		if err := ctx.Err(); err != nil {
			return "", "", false, err
		}
		value, inputErr := rt.prompter.Input("Discord Bot Token", description, "Paste token (hidden)", "", true, nil)
		if inputErr != nil {
			return "", "", false, inputErr
		}
		value = strings.TrimSpace(value)
		if value == "" {
			if required {
				cp.Warn("Discord Bot Token", "no token entered — skipping change")
			}
			return "", "", false, nil
		}
		username, err = ops.ValidateDiscordBotToken(ctx, value, rt.discordAPIBase, rt.http)
		if err != nil {
			cp.Fail("Discord Bot token rejected", conciseError(err))
			if rt.nonInteractive {
				return "", "", false, err
			}
			description = fmt.Sprintf("Token rejected (%s). Paste a valid bot token, or press Enter to skip.", conciseError(err))
			continue
		}
		cp.Pass("Discord Bot verified (@"+username+")", "")
		return value, username, true, nil
	}
}

func maintenanceOptions() []ui.SelectOption {
	return []ui.SelectOption{
		{Label: "Configure / replace Discord Bot Token", Value: "discord_set"},
		{Label: "Remove Discord Bot Token", Value: "discord_remove", Description: "sends null in secrets-bulk"},
		{Label: "Generate temporary OSDI_ADMIN_TOKEN (for osdi backfill)", Value: "admin_generate"},
		{Label: "Remove OSDI_ADMIN_TOKEN", Value: "admin_remove", Description: "sends null in secrets-bulk"},
		{Label: "Rotate Ed25519 signing key", Value: "rotate_signing_key"},
		{Label: "Re-register GitHub App", Value: "reregister_github"},
	}
}

func validateMaintenance(selected []string) error {
	has := map[string]bool{}
	for _, item := range selected {
		has[item] = true
	}
	if has["discord_set"] && has["discord_remove"] {
		return fmt.Errorf("cannot configure and remove the Discord Bot Token at the same time")
	}
	if has["admin_generate"] && has["admin_remove"] {
		return fmt.Errorf("cannot generate and remove OSDI_ADMIN_TOKEN at the same time")
	}
	return nil
}

func (rt *cloudflareRuntime) applySecretPatch(ctx context.Context, accountID, workerName, cfToken string, patch SecretPatch) error {
	cp := rt.cp
	if len(patch) == 0 {
		cp.Pass("Worker Secrets", "no changes required")
		return nil
	}
	cp.Line("Pushing %d Worker secret change(s) atomically to %s ...", len(patch), workerName)
	err := PushCloudflareSecrets(ctx, patch, SecretsBulkOptions{
		APIBase:    rt.cloudflareAPIBase,
		AccountID:  accountID,
		WorkerName: workerName,
		Token:      cfToken,
		HTTP:       rt.http,
		RetryDelay: rt.retryDelay,
		OnRetry: func(attempt, maxAttempts int, retryErr error) {
			cp.Warn(fmt.Sprintf("Worker secrets-bulk attempt %d/%d failed", attempt, maxAttempts), conciseError(retryErr)+" — retrying")
		},
	})
	if err == nil {
		cp.Pass("Worker Secrets pushed atomically", fmt.Sprintf("%d change(s) via single secrets-bulk PATCH", len(patch)))
		return nil
	}
	cp.Fail("Worker Secrets push", conciseError(err))
	if !rt.nonInteractive {
		backup, confirmErr := rt.prompter.Confirm(
			"Write an emergency credentials backup?",
			fmt.Sprintf("The atomic push failed. Save the new credentials to %s with 0600 permissions so nothing is lost?", rt.backupPath),
			true,
		)
		if confirmErr != nil {
			return confirmErr
		}
		if backup {
			if writeErr := WriteEmergencySecretsBackup(rt.backupPath, accountID, workerName, patch); writeErr != nil {
				cp.Fail("Emergency credentials backup", conciseError(writeErr))
			} else {
				cp.Warn("Emergency credentials backup written", rt.backupPath+" (0600) — delete after configuring your server")
			}
		}
	}
	return err
}

// S5 · Serial credential collection + single atomic secrets-bulk PATCH.
func (rt *cloudflareRuntime) configureCredentials(ctx context.Context, tc toolchain, cfToken, accountID, publicURL string) (credentialOutcome, error) {
	cp := rt.cp
	rt.section("S5 · Credentials")
	outcome := credentialOutcome{}

	var outputs map[string]string
	if strings.TrimSpace(publicURL) != "" {
		outputs, _ = rt.readTerraformOutputs(ctx, tc)
	}
	workerName := "osdi"
	if outputs != nil && strings.TrimSpace(outputs["worker_name"]) != "" {
		workerName = outputs["worker_name"]
	}
	if outputs != nil && strings.TrimSpace(outputs["cloudflare_account_id"]) != "" {
		accountID = outputs["cloudflare_account_id"]
	}

	manual, manualProvided, err := rt.readManualGitHub()
	if err != nil {
		cp.Fail("GitHub App credentials", conciseError(err))
		return outcome, err
	}
	if strings.TrimSpace(publicURL) == "" {
		outcome, err = rt.configureWithoutHealth(ctx, accountID, workerName, cfToken, manual, manualProvided)
		return outcome, err
	}
	health, pubkeyValid, healthErr := rt.probeInstanceReadiness(ctx, publicURL)
	if healthErr != nil {
		return outcome, fmt.Errorf("instance is not ready for credential configuration: %w", healthErr)
	}
	if health == nil {
		return outcome, fmt.Errorf("instance health response was empty")
	}
	outcome.githubSlug = strings.TrimSpace(health.Instance.GitHubAppSlug)

	day1 := !health.Instance.GitHubAppValid || !health.Instance.SigningKeyConfigured || !pubkeyValid || rt.reconfigure || manualProvided
	if day1 {
		return rt.configureDayOne(ctx, health, pubkeyValid, accountID, workerName, cfToken, publicURL, manual, manualProvided, outcome)
	}
	return rt.configureMaintenance(ctx, health, accountID, workerName, cfToken, publicURL, manual, manualProvided, outcome)
}

func (rt *cloudflareRuntime) configureWithoutHealth(ctx context.Context, accountID, workerName, cfToken string, manual manualGitHubCreds, manualProvided bool) (credentialOutcome, error) {
	cp := rt.cp
	outcome := credentialOutcome{}
	patch := SecretPatch{}
	cp.Pending("Live health probe", "public_url not configured in osdi.yaml — proceeding with flag-driven credentials")
	if rt.skipGitHub {
		cp.Pending("GitHub App", "skipped via --skip-github")
	} else if manualProvided {
		patch.Set("GITHUB_APP_ID", manual.appID)
		patch.Set("GITHUB_APP_PRIVATE_KEY", manual.pem)
		patch.Set("GITHUB_WEBHOOK_SECRET", manual.webhookSecret)
		cp.Pass("GitHub App credentials", "using manual flags")
	} else {
		creds, err := rt.runManifest(ctx, "", siteNameFor(rt.runtime, nil))
		if err != nil {
			cp.Fail("GitHub App Manifest", conciseError(err))
			return outcome, err
		}
		patch.Set("GITHUB_APP_ID", creds.ID)
		patch.Set("GITHUB_APP_PRIVATE_KEY", creds.PEM)
		patch.Set("GITHUB_WEBHOOK_SECRET", creds.WebhookSecret)
		if creds.Slug != "" {
			patch.Set("GITHUB_APP_SLUG", creds.Slug)
			outcome.githubSlug = creds.Slug
		}
		cp.Pass("GitHub App registered", fmt.Sprintf("app_id=%s slug=%s", creds.ID, creds.Slug))
	}
	priv, _, err := ops.GenerateEd25519JWK()
	if err != nil {
		return outcome, err
	}
	patch.Set("ED25519_PRIVATE_KEY", priv)
	cp.Pass("Generated Ed25519 signing key", "OKP/Ed25519 (private JWK)")
	discordToken, _, set, err := rt.collectDiscordToken(ctx, rt.discordToken, false, false)
	if err != nil {
		return outcome, err
	}
	if set {
		patch.Set("DISCORD_BOT_TOKEN", discordToken)
		outcome.discordSet = true
	}
	if rt.withAdminToken {
		adminToken, genErr := ops.GenerateAdminToken()
		if genErr != nil {
			return outcome, genErr
		}
		patch.Set("OSDI_ADMIN_TOKEN", adminToken)
		outcome.adminToken = adminToken
		cp.Pass("Generated temporary OSDI_ADMIN_TOKEN", "will be shown once at the end")
	}
	if err := rt.applySecretPatch(ctx, accountID, workerName, cfToken, patch); err != nil {
		return outcome, err
	}
	return outcome, nil
}

func (rt *cloudflareRuntime) configureDayOne(ctx context.Context, health *ops.HealthStatus, pubkeyValid bool, accountID, workerName, cfToken, publicURL string, manual manualGitHubCreds, manualProvided bool, outcome credentialOutcome) (credentialOutcome, error) {
	cp := rt.cp
	patch := SecretPatch{}
	inst := health.Instance
	needGitHub := !inst.GitHubAppValid

	if rt.skipGitHub {
		cp.Pending("GitHub App", "skipped via --skip-github")
	} else if manualProvided {
		patch.Set("GITHUB_APP_ID", manual.appID)
		patch.Set("GITHUB_APP_PRIVATE_KEY", manual.pem)
		patch.Set("GITHUB_WEBHOOK_SECRET", manual.webhookSecret)
		cp.Pass("GitHub App credentials", "using manual flags")
	} else if needGitHub || rt.reconfigure {
		creds, err := rt.runManifest(ctx, publicURL, siteNameFor(rt.runtime, health))
		if err != nil {
			cp.Fail("GitHub App Manifest", conciseError(err))
			return outcome, err
		}
		patch.Set("GITHUB_APP_ID", creds.ID)
		patch.Set("GITHUB_APP_PRIVATE_KEY", creds.PEM)
		patch.Set("GITHUB_WEBHOOK_SECRET", creds.WebhookSecret)
		if creds.Slug != "" {
			patch.Set("GITHUB_APP_SLUG", creds.Slug)
			outcome.githubSlug = creds.Slug
		}
		cp.Pass("GitHub App registered", fmt.Sprintf("app_id=%s slug=%s", creds.ID, creds.Slug))
	} else {
		cp.Pass("GitHub App", "already valid — keeping existing credentials")
	}

	needSigning := !inst.SigningKeyConfigured || !pubkeyValid || rt.rotateSigningKey
	if needSigning {
		privateJWK, _, err := ops.GenerateEd25519JWK()
		if err != nil {
			return outcome, err
		}
		patch.Set("ED25519_PRIVATE_KEY", privateJWK)
		cp.Pass("Generated Ed25519 signing key", "OKP/Ed25519 (private JWK)")
		outcome.rotatedSigningKey = inst.SigningKeyConfigured
	} else {
		cp.Pass("Ed25519 signing key", "already configured — keeping existing key")
	}

	discordToken, _, set, err := rt.collectDiscordToken(ctx, rt.discordToken, inst.DiscordBotConfigured, false)
	if err != nil {
		return outcome, err
	}
	if set {
		patch.Set("DISCORD_BOT_TOKEN", discordToken)
		outcome.discordSet = true
	} else {
		cp.Pending("Discord Bot", "skipped (optional)")
	}

	if rt.withAdminToken {
		adminToken, genErr := ops.GenerateAdminToken()
		if genErr != nil {
			return outcome, genErr
		}
		patch.Set("OSDI_ADMIN_TOKEN", adminToken)
		outcome.adminToken = adminToken
		cp.Pass("Generated temporary OSDI_ADMIN_TOKEN", "will be shown once at the end")
	}
	if err := rt.applySecretPatch(ctx, accountID, workerName, cfToken, patch); err != nil {
		return outcome, err
	}
	return outcome, nil
}

func (rt *cloudflareRuntime) configureMaintenance(ctx context.Context, health *ops.HealthStatus, accountID, workerName, cfToken, publicURL string, manual manualGitHubCreds, manualProvided bool, outcome credentialOutcome) (credentialOutcome, error) {
	cp := rt.cp
	patch := SecretPatch{}

	defaults := make([]string, 0)
	if rt.discordToken != "" {
		defaults = append(defaults, "discord_set")
	}
	if rt.withAdminToken {
		defaults = append(defaults, "admin_generate")
	}
	if rt.rotateSigningKey {
		defaults = append(defaults, "rotate_signing_key")
	}
	selected := append([]string(nil), defaults...)
	if !rt.nonInteractive {
		values, err := rt.prompter.MultiSelect(
			"Maintenance actions",
			"Your instance is healthy. Select any credential changes to apply atomically (leave all unchecked to exit).",
			maintenanceOptions(),
			defaults,
			validateMaintenance,
		)
		if err != nil {
			return outcome, err
		}
		selected = values
	}
	if err := validateMaintenance(selected); err != nil {
		return outcome, err
	}
	has := map[string]bool{}
	for _, item := range selected {
		has[item] = true
	}

	if has["discord_set"] {
		discordToken, _, set, err := rt.collectDiscordToken(ctx, rt.discordToken, health.Instance.DiscordBotConfigured, true)
		if err != nil {
			return outcome, err
		}
		if set {
			patch.Set("DISCORD_BOT_TOKEN", discordToken)
			outcome.discordSet = true
		}
	}
	if has["discord_remove"] {
		patch.Delete("DISCORD_BOT_TOKEN")
		cp.Pass("Discord Bot Token", "scheduled for removal (null in secrets-bulk)")
	}
	if has["admin_generate"] {
		adminToken, err := ops.GenerateAdminToken()
		if err != nil {
			return outcome, err
		}
		patch.Set("OSDI_ADMIN_TOKEN", adminToken)
		outcome.adminToken = adminToken
		cp.Pass("Generated temporary OSDI_ADMIN_TOKEN", "will be shown once at the end")
	}
	if has["admin_remove"] {
		patch.Delete("OSDI_ADMIN_TOKEN")
		cp.Pass("OSDI_ADMIN_TOKEN", "scheduled for removal (null in secrets-bulk)")
	}
	if has["rotate_signing_key"] {
		confirmed := true
		if !rt.nonInteractive {
			ok, err := rt.prompter.Confirm(
				"Rotate the Ed25519 signing key?",
				"WARNING: rotating the signing key immediately invalidates verification of existing contributor proofs until clients refetch /.well-known/osdi-pubkey.json.",
				false,
			)
			if err != nil {
				return outcome, err
			}
			confirmed = ok
		}
		if confirmed {
			privateJWK, _, err := ops.GenerateEd25519JWK()
			if err != nil {
				return outcome, err
			}
			patch.Set("ED25519_PRIVATE_KEY", privateJWK)
			outcome.rotatedSigningKey = true
			cp.Pass("Rotated Ed25519 signing key", "fresh OKP/Ed25519 keypair")
		} else {
			cp.Pending("Ed25519 signing key rotation", "declined")
		}
	}
	if has["reregister_github"] {
		if rt.skipGitHub {
			cp.Pending("Re-register GitHub App", "skipped via --skip-github")
		} else if manualProvided {
			patch.Set("GITHUB_APP_ID", manual.appID)
			patch.Set("GITHUB_APP_PRIVATE_KEY", manual.pem)
			patch.Set("GITHUB_WEBHOOK_SECRET", manual.webhookSecret)
			cp.Pass("GitHub App credentials", "using manual flags")
		} else {
			creds, err := rt.runManifest(ctx, publicURL, siteNameFor(rt.runtime, health))
			if err != nil {
				cp.Fail("GitHub App Manifest", conciseError(err))
				return outcome, err
			}
			patch.Set("GITHUB_APP_ID", creds.ID)
			patch.Set("GITHUB_APP_PRIVATE_KEY", creds.PEM)
			patch.Set("GITHUB_WEBHOOK_SECRET", creds.WebhookSecret)
			if creds.Slug != "" {
				patch.Set("GITHUB_APP_SLUG", creds.Slug)
				outcome.githubSlug = creds.Slug
			}
			cp.Pass("GitHub App re-registered", fmt.Sprintf("app_id=%s slug=%s", creds.ID, creds.Slug))
		}
	}
	if err := rt.applySecretPatch(ctx, accountID, workerName, cfToken, patch); err != nil {
		return outcome, err
	}
	return outcome, nil
}

func healthReady(h *ops.HealthStatus, skipGitHub bool) bool {
	if h == nil || !h.OK || (h.D1 != "" && h.D1 != "ok") {
		return false
	}
	if !h.Instance.SigningKeyConfigured {
		return false
	}
	if !skipGitHub && !h.Instance.GitHubAppValid {
		return false
	}
	return true
}

func (rt *cloudflareRuntime) verifyLive(ctx context.Context, publicURL string, outcome credentialOutcome) error {
	cp := rt.cp
	rt.section("S6 · App & Verify")
	var lastHealth *ops.HealthStatus
	var lastJWK *ops.PublicJWK
	var lastErr error
	deadline := time.Now().Add(rt.verifyWaitMax)
	host := publicURL
	if parsed, err := url.Parse(publicURL); err == nil && parsed.Hostname() != "" {
		host = parsed.Hostname()
	}
	_ = rt.prompter.Spinner(ctx, "Verifying live instance on "+host+"...", func(spinCtx context.Context) error {
		for {
			health, healthErr := ops.FetchHealth(spinCtx, publicURL, rt.http)
			if healthErr == nil {
				lastHealth = health
				lastErr = nil
			} else {
				lastErr = healthErr
			}
			jwk, jwkErr := ops.FetchPublicJWK(spinCtx, publicURL, rt.http)
			if jwkErr == nil {
				lastJWK = jwk
			} else if lastErr == nil {
				lastErr = jwkErr
			}
			if healthReady(health, rt.skipGitHub) && jwk.Valid() {
				return nil
			}
			if time.Now().After(deadline) {
				return nil
			}
			if err := rt.sleepFn(spinCtx, rt.pollInterval); err != nil {
				return err
			}
		}
	})

	allGreen := true
	if lastHealth != nil {
		cp.Pass("Worker reachable", publicURL)
		if lastHealth.OK && (lastHealth.D1 == "" || lastHealth.D1 == "ok") {
			cp.Pass("D1 migrated", "ok")
		} else {
			cp.Fail("D1 migrated", lastHealth.D1)
			allGreen = false
		}
		if lastHealth.Instance.GitHubAppValid {
			detail := ""
			if strings.TrimSpace(lastHealth.Instance.GitHubAppSlug) != "" {
				detail = "slug=" + strings.TrimSpace(lastHealth.Instance.GitHubAppSlug)
			}
			cp.Pass("GitHub App valid", detail)
		} else if rt.skipGitHub {
			cp.Pending("GitHub App valid", "skipped via --skip-github")
		} else {
			cp.Fail("GitHub App valid", "not valid after secrets push")
			allGreen = false
		}
		if lastHealth.Instance.SigningKeyConfigured {
			cp.Pass("Ed25519 signing key active", "")
		} else {
			cp.Fail("Ed25519 signing key active", "not configured after secrets push")
			allGreen = false
		}
		if lastHealth.Instance.DiscordBotConfigured {
			cp.Pass("Discord bot configured", "")
		} else {
			cp.Pending("Discord bot configured", "optional — not configured")
		}
	} else {
		cp.Fail("Worker reachable", conciseError(lastErr))
		allGreen = false
	}
	if lastJWK != nil && lastJWK.Valid() {
		cp.Pass("Public JWK active", "OKP/Ed25519")
	} else {
		cp.Fail("Public JWK active", "missing or invalid")
		allGreen = false
	}

	if strings.TrimSpace(rt.org) != "" {
		isPublic, err := ops.CheckDotOsdiPublic(ctx, rt.org, rt.githubAPIBase, rt.http)
		switch {
		case err != nil:
			cp.Warn(rt.org+"/.osdi visibility", "could not verify: "+conciseError(err))
		case isPublic:
			cp.Pass(rt.org+"/.osdi is public", "")
		default:
			cp.Warn(rt.org+"/.osdi is private or not pushed yet", "make it Public on GitHub so push webhooks sync automatically")
		}
	} else {
		cp.Pending("Organization .osdi visibility", "org unknown")
	}

	slug := outcome.githubSlug
	if lastHealth != nil && strings.TrimSpace(lastHealth.Instance.GitHubAppSlug) != "" {
		slug = strings.TrimSpace(lastHealth.Instance.GitHubAppSlug)
	}
	installed, synced := false, false
	if !rt.skipGitHub && strings.TrimSpace(rt.org) != "" && slug != "" {
		latest, appInstalled, appSynced := rt.verifyGitHubAppInstallation(ctx, publicURL, rt.org, slug, lastHealth)
		if latest != nil {
			lastHealth = latest
		}
		installed, synced = appInstalled, appSynced
	}
	fields := []ui.CardField{
		{Label: "Live URL", Value: publicURL},
	}
	if slug != "" {
		if installed && synced {
			fields = append(fields, ui.CardField{Label: "GitHub App", Value: fmt.Sprintf("installed & synced (%s)", slug)})
		} else {
			fields = append(fields, ui.CardField{Label: "Install GitHub App", Value: "https://github.com/apps/" + slug + "/installations/new"})
		}
	} else {
		fields = append(fields, ui.CardField{Label: "Install GitHub App", Value: "register with `osdi setup`"})
	}
	if rt.org != "" {
		fields = append(fields, ui.CardField{Label: "Organization", Value: rt.org})
	}
	footer := []string{
		"Revoke the temporary Cloudflare API Token now: https://dash.cloudflare.com/profile/api-tokens",
	}
	if outcome.adminToken != "" {
		footer = append(footer, "OSDI_ADMIN_TOKEN (shown once, for osdi backfill): "+outcome.adminToken)
	}
	_, _ = fmt.Fprintln(rt.out)
	_, _ = fmt.Fprintln(rt.out, ui.RenderSummaryCard("OSDI is live", fields, footer))
	if !allGreen {
		return fmt.Errorf("live verification did not report all green")
	}
	return nil
}
