package deploy

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/xaclabs/osdi/cli/internal/ops"
	"github.com/xaclabs/osdi/cli/internal/ui"
)

func (rt *runtime) openURL(targetURL string) error {
	open := rt.openBrowser
	if open == nil {
		if !ui.IsTTY(rt.out) {
			return errors.New("no browser opener configured")
		}
		open = defaultOpenBrowser
	}
	return open(targetURL)
}

func syncIncompleteDetail(org string, lastErr *string) string {
	if lastErr != nil && strings.TrimSpace(*lastErr) != "" {
		return strings.TrimSpace(*lastErr)
	}
	return "verify " + org + "/.osdi is public and pushed to main"
}

func printGitHubInstallIncomplete(cp *ui.CheckPrinter, org string, installed, synced bool, installURL string, lastErr *string) {
	if !installed {
		detail := "not installed yet"
		if installURL != "" {
			detail += " — install at " + installURL
		} else {
			detail += " — install the GitHub App from your server admin"
		}
		cp.Warn("GitHub App installed on "+org, detail)
	}
	if !synced {
		cp.Warn(org+"/.osdi config synced", syncIncompleteDetail(org, lastErr))
	}
}

func (rt *runtime) verifyGitHubAppInstallation(ctx context.Context, endpoint, org, slug string, initialHealth *ops.HealthStatus) (*ops.HealthStatus, bool, bool) {
	cp := rt.cp
	orgHealth, hasOrg := initialHealth.OrgHealth(org)
	installed := hasOrg && orgHealth.GitHubAppInstalled
	synced := hasOrg && orgHealth.ConfigSynced
	installLabel := "GitHub App installed on " + org
	syncLabel := org + "/.osdi config synced"

	if installed && synced {
		cp.Pass(installLabel, "")
		cp.Pass(syncLabel, "")
		return initialHealth, true, true
	}

	if installed {
		cp.Pass(installLabel, "")
	} else {
		cp.Pending(installLabel, "not installed yet")
	}
	if synced {
		cp.Pass(syncLabel, "")
	} else {
		cp.Pending(syncLabel, "waiting for initial sync")
	}

	installURL := ""
	if trimmedSlug := strings.TrimSpace(slug); trimmedSlug != "" {
		installURL = "https://github.com/apps/" + trimmedSlug + "/installations/new"
	}
	if !installed && installURL != "" {
		cp.Line("  Install the GitHub App for %s and choose All repositories:", org)
		cp.Line("  %s", installURL)
	}

	if rt.nonInteractive {
		return initialHealth, installed, synced
	}

	if !installed && installURL != "" && !rt.noBrowser {
		openBrowser, err := rt.prompter.Confirm(
			"Open GitHub App installation page in your browser?",
			"Select "+org+" and choose All repositories, then return here.",
			true,
		)
		if err != nil {
			cp.Warn("Open GitHub App installation page", "could not prompt: "+conciseError(err))
		} else if openBrowser {
			if err := rt.openURL(installURL); err != nil {
				cp.Warn("Could not open browser automatically", conciseError(err))
				cp.Line("  Open this URL manually: %s", installURL)
			}
		}
	}

	waitNow, err := rt.prompter.Confirm(
		"Wait and verify GitHub App installation & "+org+"/.osdi sync now?",
		"Polls "+endpoint+"/api/v1/health until both checks turn green (select No to finish manually later).",
		true,
	)
	if err != nil {
		cp.Warn("GitHub App installation verification", "could not prompt: "+conciseError(err))
		printGitHubInstallIncomplete(cp, org, installed, synced, installURL, orgHealth.LastError)
		return initialHealth, installed, synced
	}
	if !waitNow {
		printGitHubInstallIncomplete(cp, org, installed, synced, installURL, orgHealth.LastError)
		return initialHealth, installed, synced
	}

	latest := initialHealth
	maxWait := rt.installWaitMax
	if maxWait <= 0 {
		maxWait = 3 * time.Minute
	}
	deadline := time.Now().Add(maxWait)
	poll := rt.pollInterval
	if poll <= 0 {
		poll = time.Second
	}
	_ = rt.prompter.Spinner(ctx, "Waiting for GitHub App installation & "+org+"/.osdi sync...", func(spinCtx context.Context) error {
		for {
			health, fetchErr := ops.FetchHealth(spinCtx, endpoint, rt.http)
			if fetchErr == nil && health != nil {
				latest = health
				if current, ok := health.OrgHealth(org); ok && current.GitHubAppInstalled && current.ConfigSynced {
					return nil
				}
			}
			if time.Now().After(deadline) {
				return nil
			}
			if spinCtx.Err() != nil {
				return nil
			}
			if sleepErr := rt.sleepFn(spinCtx, poll); sleepErr != nil {
				return nil
			}
		}
	})

	orgHealth, hasOrg = latest.OrgHealth(org)
	installed = hasOrg && orgHealth.GitHubAppInstalled
	synced = hasOrg && orgHealth.ConfigSynced
	if installed {
		cp.Pass(installLabel, "")
	} else {
		detail := "not installed yet"
		if installURL != "" {
			detail += " — install at " + installURL
		}
		cp.Warn(installLabel, detail)
	}
	if synced {
		cp.Pass(syncLabel, "")
	} else {
		cp.Warn(syncLabel, syncIncompleteDetail(org, orgHealth.LastError))
	}
	return latest, installed, synced
}
