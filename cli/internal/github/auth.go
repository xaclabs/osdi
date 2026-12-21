// Package github implements the OSDI GitHub authentication resolver and
// read/write REST client used by plan, apply and backfill.
package github

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// Auth describes a resolved GitHub token and where it came from.
type Auth struct {
	Token  string
	Source string
}

// ScopeError reports missing OAuth token scopes with an actionable refresh hint.
type ScopeError struct {
	Missing []string
	Hint    string
}

func (e *ScopeError) Error() string {
	return fmt.Sprintf("GitHub token is missing required scopes: %s; run: %s", strings.Join(e.Missing, ", "), e.Hint)
}

// ResolveAuthToken prefers a local `gh auth token`, then GITHUB_TOKEN.
// An explicit flag token takes precedence over both.
func ResolveAuthToken(flagToken string) (Auth, error) {
	return ResolveAuthTokenWith(flagToken, os.Getenv, ghAuthToken)
}

// ResolveAuthTokenWith is the injectable form of ResolveAuthToken (for tests).
func ResolveAuthTokenWith(flagToken string, getenv func(string) string, ghToken func() (string, error)) (Auth, error) {
	if t := strings.TrimSpace(flagToken); t != "" {
		return Auth{Token: t, Source: "flag"}, nil
	}
	if t := strings.TrimSpace(getenv("GH_TOKEN")); t != "" {
		return Auth{Token: t, Source: "env:GH_TOKEN"}, nil
	}
	if t := strings.TrimSpace(getenv("GITHUB_TOKEN")); t != "" {
		return Auth{Token: t, Source: "env:GITHUB_TOKEN"}, nil
	}
	if ghToken != nil {
		if t, err := ghToken(); err == nil && strings.TrimSpace(t) != "" {
			return Auth{Token: strings.TrimSpace(t), Source: "gh"}, nil
		}
	}
	return Auth{}, fmt.Errorf("no GitHub token available: pass --token, set GH_TOKEN/GITHUB_TOKEN, or run `gh auth login`")
}

func ghAuthToken() (string, error) {
	out, err := exec.Command("gh", "auth", "token").Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// ParseScopes parses an X-OAuth-Scopes header value.
func ParseScopes(header string) map[string]bool {
	out := map[string]bool{}
	for _, part := range strings.Split(header, ",") {
		scope := strings.TrimSpace(part)
		if scope != "" {
			out[scope] = true
		}
	}
	return out
}

// RequiredScopes are needed for local plan/apply governance.
var RequiredScopes = []string{"admin:org", "repo"}

// CheckScopesList returns missing required scopes and a refresh hint.
func CheckScopesList(scopes map[string]bool) (missing []string, hint string) {
	for _, required := range RequiredScopes {
		if !scopes[required] {
			missing = append(missing, required)
		}
	}
	if len(missing) == 0 {
		return nil, ""
	}
	return missing, "gh auth refresh -s " + strings.Join(missing, " -s ")
}
