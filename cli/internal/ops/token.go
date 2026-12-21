// Package ops implements operational CLI flows: admin token resolution,
// project scaffolding, GitHub App setup and the AI Agent guide.
package ops

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
)

// AdminTokenOptions configures ResolveAdminToken.
type AdminTokenOptions struct {
	FlagToken      string
	Endpoint       string
	Getenv         func(string) string
	HTTP           *http.Client
	PreferEnvToken bool
}

// ResolveAdminToken resolves an admin token with precedence:
// --token flag, then OSDI_ADMIN_TOKEN.
func ResolveAdminToken(_ context.Context, opts AdminTokenOptions) (token string, source string, err error) {
	if t := strings.TrimSpace(opts.FlagToken); t != "" {
		return t, "flag", nil
	}
	getenv := opts.Getenv
	if getenv == nil {
		getenv = os.Getenv
	}
	if envToken := strings.TrimSpace(getenv("OSDI_ADMIN_TOKEN")); envToken != "" {
		return envToken, "env:OSDI_ADMIN_TOKEN", nil
	}
	return "", "", fmt.Errorf("no admin token available: pass --token or set OSDI_ADMIN_TOKEN")
}
