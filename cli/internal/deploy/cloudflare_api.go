package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/xaclabs/osdi/cli/internal/httpx"
	"github.com/xaclabs/osdi/cli/internal/ops"
)

// cloudflareTokenPermissionsQuery is the URL-encoded permissionGroupKeys JSON
// that pre-selects Account D1: Edit, Account Workers Scripts: Edit and
// Zone Workers Routes: Edit on the Cloudflare API token creation page.
const cloudflareTokenPermissionsQuery = "permissionGroupKeys=%5B%7B%22key%22%3A%22d1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_routes%22%2C%22type%22%3A%22edit%22%7D%5D"

// BuildCloudflareTokenTemplateURL builds the 1-click pre-filled Cloudflare
// dashboard link that creates a disposable token with exactly the three
// required permissions, scoped to the user's accountId and zoneId from
// infra/terraform.tfvars. Only an empty accountID/zoneID falls back to the
// dashboard's all-accounts ("*") / all-zones ("all") scope.
func BuildCloudflareTokenTemplateURL(accountID, zoneID string) string {
	account := strings.TrimSpace(accountID)
	if account == "" {
		account = "*"
	}
	zone := strings.TrimSpace(zoneID)
	if zone == "" {
		zone = "all"
	}
	return "https://dash.cloudflare.com/profile/api-tokens?" +
		cloudflareTokenPermissionsQuery +
		"&accountId=" + url.QueryEscape(account) +
		"&zoneId=" + url.QueryEscape(zone) +
		"&name=osdi-deploy-temp"
}

// DefaultCloudflareAPIBase is the Cloudflare v4 REST API base URL.
const DefaultCloudflareAPIBase = "https://api.cloudflare.com/client/v4"

// CloudflareCheckResult is one visibly printed result of the live
// 3-endpoint Cloudflare credential verification.
type CloudflareCheckResult struct {
	Name     string
	Label    string
	Endpoint string
	OK       bool
	Status   int
	Reason   string
}

type cfEnvelope struct {
	Success *bool `json:"success"`
	Errors  []struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"errors"`
}

func cfEnvelopeMessage(body []byte) string {
	var env cfEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return ""
	}
	parts := make([]string, 0, len(env.Errors))
	for _, e := range env.Errors {
		msg := strings.TrimSpace(e.Message)
		if msg == "" {
			continue
		}
		if e.Code != 0 {
			parts = append(parts, fmt.Sprintf("%s (code %d)", msg, e.Code))
		} else {
			parts = append(parts, msg)
		}
	}
	return strings.Join(parts, "; ")
}

func cfSuccessFalse(body []byte) (bool, string) {
	var env cfEnvelope
	if err := json.Unmarshal(body, &env); err != nil {
		return false, ""
	}
	if env.Success != nil && !*env.Success {
		return true, cfEnvelopeMessage(body)
	}
	return false, ""
}

// CheckCloudflareToken prints/returns the three live checks required by S2:
//  1. GET /client/v4/accounts/{account_id}/d1/database?per_page=1
//  2. GET /client/v4/accounts/{account_id}/workers/scripts
//  3. GET /client/v4/zones/{zone_id}/workers/routes
func CheckCloudflareToken(ctx context.Context, apiBase, accountID, zoneID, token string, hc *http.Client) []CloudflareCheckResult {
	base := strings.TrimRight(strings.TrimSpace(apiBase), "/")
	if base == "" {
		base = DefaultCloudflareAPIBase
	}
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	specs := []struct {
		name      string
		label     string
		path      string
		forbidden string
		notFound  string
	}{
		{
			name:      "d1",
			label:     "Account ID + D1 permission",
			path:      "/accounts/" + url.PathEscape(accountID) + "/d1/database?per_page=1",
			forbidden: "missing D1: Edit permission (403)",
			notFound:  "account_id not found or D1 unavailable (404)",
		},
		{
			name:      "workers_scripts",
			label:     "Workers Scripts permission",
			path:      "/accounts/" + url.PathEscape(accountID) + "/workers/scripts",
			forbidden: "missing Workers Scripts: Edit permission (403)",
			notFound:  "account_id not found (404)",
		},
		{
			name:      "workers_routes",
			label:     "Zone ID + Workers Routes permission",
			path:      "/zones/" + url.PathEscape(zoneID) + "/workers/routes",
			forbidden: "missing Workers Routes: Edit permission (403)",
			notFound:  "wrong zone_id (404)",
		},
	}

	results := make([]CloudflareCheckResult, 0, len(specs))
	for _, spec := range specs {
		targetURL := base + spec.path
		result := CloudflareCheckResult{
			Name:     spec.name,
			Label:    spec.label,
			Endpoint: targetURL,
		}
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
			result.Reason = fmt.Sprintf("network error: %v", err)
			results = append(results, result)
			continue
		}
		result.Status = resp.Status
		switch {
		case resp.Status >= 200 && resp.Status < 300:
			if failed, msg := cfSuccessFalse(resp.Body); failed {
				result.Reason = "Cloudflare API reported failure"
				if msg != "" {
					result.Reason += ": " + msg
				}
			} else {
				result.OK = true
				result.Reason = fmt.Sprintf("HTTP %d", resp.Status)
			}
		case resp.Status == http.StatusUnauthorized:
			result.Reason = "invalid or expired token (401)"
			if msg := cfEnvelopeMessage(resp.Body); msg != "" {
				result.Reason += ": " + msg
			}
		case resp.Status == http.StatusForbidden:
			result.Reason = spec.forbidden
			if msg := cfEnvelopeMessage(resp.Body); msg != "" {
				result.Reason += ": " + msg
			}
		case resp.Status == http.StatusNotFound:
			result.Reason = spec.notFound
		default:
			result.Reason = fmt.Sprintf("HTTP %d", resp.Status)
			if msg := cfEnvelopeMessage(resp.Body); msg != "" {
				result.Reason += ": " + msg
			}
		}
		results = append(results, result)
	}
	return results
}

// SecretPatch is an atomic set of Worker secret mutations. A nil value removes
// the secret (serialized as JSON null in secrets-bulk).
type SecretPatch map[string]*string

// Set schedules a secret to be set to value.
func (p SecretPatch) Set(name, value string) {
	v := value
	p[name] = &v
}

// Delete schedules a secret to be removed (JSON null).
func (p SecretPatch) Delete(name string) {
	p[name] = nil
}

type secretTextValue struct {
	Type string `json:"type"`
	Name string `json:"name"`
	Text string `json:"text"`
}

type secretsBulkRequest struct {
	Secrets map[string]any `json:"secrets"`
}

// BuildSecretsBulkPayload builds the exact Cloudflare secrets-bulk JSON body.
// Set entries become {"type":"secret_text","name":NAME,"text":VALUE}; delete
// entries become JSON null.
func BuildSecretsBulkPayload(patch SecretPatch) ([]byte, error) {
	secrets := make(map[string]any, len(patch))
	for name, value := range patch {
		if value == nil {
			secrets[name] = nil
			continue
		}
		secrets[name] = secretTextValue{
			Type: "secret_text",
			Name: name,
			Text: *value,
		}
	}
	return json.Marshal(secretsBulkRequest{Secrets: secrets})
}

// SecretsBulkOptions configures PushCloudflareSecrets.
type SecretsBulkOptions struct {
	APIBase    string
	AccountID  string
	WorkerName string
	Token      string
	HTTP       *http.Client
	RetryDelay time.Duration
	OnRetry    func(attempt, maxAttempts int, err error)
}

// PushCloudflareSecrets sends one single HTTPS PATCH to the Cloudflare
// secrets-bulk endpoint directly from Go memory, retrying up to 3 times on
// transient network/5xx errors.
func PushCloudflareSecrets(ctx context.Context, patch SecretPatch, opts SecretsBulkOptions) error {
	if len(patch) == 0 {
		return nil
	}
	base := strings.TrimRight(strings.TrimSpace(opts.APIBase), "/")
	if base == "" {
		base = DefaultCloudflareAPIBase
	}
	hc := opts.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 60 * time.Second}
	}
	retryDelay := opts.RetryDelay
	if retryDelay <= 0 {
		retryDelay = time.Second
	}
	payload, err := BuildSecretsBulkPayload(patch)
	if err != nil {
		return fmt.Errorf("encode secrets-bulk payload: %w", err)
	}
	targetURL := base + "/accounts/" + url.PathEscape(opts.AccountID) +
		"/workers/scripts/" + url.PathEscape(opts.WorkerName) + "/secrets-bulk"

	const maxAttempts = 3
	var lastErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		resp, err := httpx.Do(ctx, httpx.Request{
			Method: http.MethodPatch,
			URL:    targetURL,
			Body:   payload,
			Headers: map[string]string{
				"Authorization": "Bearer " + opts.Token,
				"Content-Type":  "application/json",
				"Accept":        "application/json",
				"User-Agent":    "osdi-cli",
			},
			Client: hc,
		})
		transient := false
		if err != nil {
			lastErr = fmt.Errorf("PATCH %s: %w", targetURL, err)
			transient = true
		} else if resp.Status >= 200 && resp.Status < 300 {
			if failed, msg := cfSuccessFalse(resp.Body); failed {
				if msg == "" {
					msg = "Cloudflare API reported failure"
				}
				return fmt.Errorf("cloudflare secrets-bulk failed: %s", msg)
			}
			return nil
		} else if resp.Status >= 500 || resp.Status == http.StatusTooManyRequests {
			lastErr = &ops.HTTPStatusError{
				Op:     "Cloudflare secrets-bulk",
				URL:    targetURL,
				Status: resp.Status,
				Body:   string(resp.Body),
			}
			transient = true
		} else {
			return &ops.HTTPStatusError{
				Op:     "Cloudflare secrets-bulk",
				URL:    targetURL,
				Status: resp.Status,
				Body:   string(resp.Body),
			}
		}
		if !transient {
			break
		}
		if attempt < maxAttempts {
			if opts.OnRetry != nil {
				opts.OnRetry(attempt, maxAttempts, lastErr)
			}
			if ctx != nil {
				timer := time.NewTimer(retryDelay)
				select {
				case <-ctx.Done():
					timer.Stop()
					return ctx.Err()
				case <-timer.C:
				}
			} else {
				time.Sleep(retryDelay)
			}
		}
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("cloudflare secrets-bulk failed after %d attempts", maxAttempts)
	}
	return fmt.Errorf("cloudflare secrets-bulk failed after %d attempts: %w", maxAttempts, lastErr)
}

// WriteEmergencySecretsBackup writes the pending secrets to path with 0600
// permissions so newly created GitHub App credentials are never lost when the
// atomic secrets-bulk PATCH fails.
func WriteEmergencySecretsBackup(path, accountID, workerName string, patch SecretPatch) error {
	secrets := make(map[string]any, len(patch))
	for name, value := range patch {
		if value == nil {
			continue
		}
		secrets[name] = secretTextValue{
			Type: "secret_text",
			Name: name,
			Text: *value,
		}
	}
	doc := struct {
		AccountID  string         `json:"account_id"`
		WorkerName string         `json:"worker_name"`
		Secrets    map[string]any `json:"secrets"`
	}{
		AccountID:  accountID,
		WorkerName: workerName,
		Secrets:    secrets,
	}
	data, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return fmt.Errorf("encode emergency credentials backup: %w", err)
	}
	data = append(data, '\n')
	return ops.WriteCredentialFile(path, data)
}
