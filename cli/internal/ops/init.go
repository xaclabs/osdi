package ops

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const schemaDirective = "# yaml-language-server: $schema=https://osdi.cloud/schemas/osdi-config.schema.json"

var defaultOSDIVersion = "v0.3.1"

// DefaultOSDIVersion returns the default OSDI release tag pinned by `osdi init`.
func DefaultOSDIVersion() string {
	return defaultOSDIVersion
}

// SetDefaultOSDIVersion overrides the default release tag when the CLI binary is
// built with a release tag (e.g. via GoReleaser -X main.version=v0.2.1).
func SetDefaultOSDIVersion(v string) {
	v = strings.TrimSpace(v)
	if v == "" || v == "dev" || strings.Contains(v, " ") {
		return
	}
	if !strings.HasPrefix(v, "v") {
		if v[0] < '0' || v[0] > '9' {
			return
		}
		v = "v" + v
	}
	defaultOSDIVersion = v
}

// InitOptions controls the interactive/non-interactive project scaffold.
type InitOptions struct {
	Dir              string
	Org              string
	DisplayName      string
	Website          string
	Endpoint         string
	Deploy           string // "none" | "cloudflare"
	Domain           string
	Backend          string // "s3" | "hcp" | "local"
	OSDIVersion      string
	DiscordGuildID   string
	DiscordChannelID string
	Force            bool
}

// ValidOrgName reports whether org is a valid GitHub organization login.
func ValidOrgName(org string) bool { return validOrgName(org) }

func validOrgName(org string) bool {
	if len(org) < 1 || len(org) > 39 {
		return false
	}
	if org[0] == '-' || org[len(org)-1] == '-' {
		return false
	}
	prevHyphen := false
	for i := 0; i < len(org); i++ {
		c := org[i]
		switch {
		case (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'):
			prevHyphen = false
		case c == '-':
			if prevHyphen {
				return false
			}
			prevHyphen = true
		default:
			return false
		}
	}
	return true
}

// Scaffold writes a starter .osdi directory using the defaults: no deployment
// infrastructure, the OSDI Cloud endpoint, and no overwrite unless force is
// true. It is a thin wrapper around ScaffoldWithOptions.
func Scaffold(org, dir string, force bool) ([]string, error) {
	return ScaffoldWithOptions(InitOptions{
		Org:    org,
		Dir:    dir,
		Deploy: "none",
		Force:  force,
	})
}

// ScaffoldWithOptions writes the full <org>/.osdi project scaffold into
// opts.Dir, including YAML configurations with schema directives, the optional
// PR plan GitHub Actions workflow, .gitignore, mise.toml and (for Cloudflare
// deployments) an infra/ Terraform directory using the selected state backend.
func ScaffoldWithOptions(opts InitOptions) ([]string, error) {
	resolved, err := resolveInitOptions(opts)
	if err != nil {
		return nil, err
	}
	files, order := scaffoldFilesWithOptions(resolved)
	if !resolved.Force {
		for _, rel := range order {
			if _, err := os.Stat(filepath.Join(resolved.Dir, rel)); err == nil {
				return nil, fmt.Errorf("refusing to overwrite existing file %s (use --force to overwrite)", filepath.Join(resolved.Dir, rel))
			}
		}
	}
	created := make([]string, 0, len(order))
	for _, rel := range order {
		p := filepath.Join(resolved.Dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return created, err
		}
		if err := os.WriteFile(p, []byte(files[rel]), 0o644); err != nil {
			return created, err
		}
		created = append(created, p)
	}
	return created, nil
}

func resolveInitOptions(opts InitOptions) (InitOptions, error) {
	opts.Org = strings.ToLower(strings.TrimSpace(opts.Org))
	if opts.Org == "" || !validOrgName(opts.Org) {
		return opts, fmt.Errorf("invalid organization name %q", opts.Org)
	}
	opts.Dir = strings.TrimSpace(opts.Dir)
	if opts.Dir == "" {
		opts.Dir = "."
	}

	opts.Deploy = strings.ToLower(strings.TrimSpace(opts.Deploy))
	if opts.Deploy == "" {
		opts.Deploy = "none"
	}
	if opts.Deploy != "none" && opts.Deploy != "cloudflare" {
		return opts, fmt.Errorf("invalid deploy target %q (expected none or cloudflare)", opts.Deploy)
	}

	opts.Backend = strings.ToLower(strings.TrimSpace(opts.Backend))
	if opts.Backend == "" {
		if opts.Deploy == "cloudflare" {
			opts.Backend = "local"
		}
	} else if opts.Backend != "s3" && opts.Backend != "hcp" && opts.Backend != "local" {
		return opts, fmt.Errorf("invalid Terraform backend %q (expected s3, hcp, or local)", opts.Backend)
	}

	opts.DisplayName = strings.TrimSpace(opts.DisplayName)
	if opts.DisplayName == "" {
		opts.DisplayName = opts.Org
	}
	opts.Website = strings.TrimSpace(opts.Website)
	if opts.Website == "" {
		opts.Website = "https://github.com/" + opts.Org
	}

	opts.Domain = strings.ToLower(strings.TrimSpace(opts.Domain))
	if opts.Deploy == "cloudflare" && opts.Domain == "" {
		opts.Domain = "contrib." + opts.Org + ".dev"
	}

	opts.Endpoint = strings.TrimRight(strings.TrimSpace(opts.Endpoint), "/")
	if opts.Endpoint == "" {
		if opts.Deploy == "cloudflare" {
			opts.Endpoint = "https://" + opts.Domain
		} else {
			opts.Endpoint = "https://" + opts.Org + ".osdi.cloud"
		}
	}

	opts.OSDIVersion = strings.TrimSpace(opts.OSDIVersion)
	if opts.OSDIVersion == "" {
		opts.OSDIVersion = DefaultOSDIVersion()
	}
	opts.DiscordGuildID = strings.TrimSpace(opts.DiscordGuildID)
	opts.DiscordChannelID = strings.TrimSpace(opts.DiscordChannelID)
	return opts, nil
}

func scaffoldFilesWithOptions(opts InitOptions) (map[string]string, []string) {
	files := scaffoldYAMLFiles(opts)
	order := []string{
		".gitignore",
		"mise.toml",
		"osdi.yaml", "sources.yaml", "members.yaml", "groups.yaml", "labels.yaml",
		"repos/core.yaml",
		".github/workflows/osdi-plan.yml",
	}
	files[".gitignore"] = gitignoreTemplate()
	files["mise.toml"] = miseTemplate(opts)
	files[".github/workflows/osdi-plan.yml"] = planWorkflowTemplate(opts)
	if opts.Deploy == "cloudflare" {
		files["infra/versions.tf"] = versionsTFTemplate(opts.Backend)
		files["infra/main.tf"] = mainTFTemplate(opts)
		files["infra/terraform.tfvars.example"] = tfvarsExampleTemplate()
		order = append(order, "infra/versions.tf", "infra/main.tf", "infra/terraform.tfvars.example")
	}
	return files, order
}

func gitignoreTemplate() string {
	return `# Terraform local state and private variable files
*.tfstate*
*.tfvars
!*.tfvars.example
backend.hcl
.terraform/

# Local runtime / tooling artifacts
.mise.local.toml
`
}

func miseOsdiToolBlock(cliVer string) string {
	if cliVer == "" || cliVer == "latest" {
		return `"github:xaclabs/osdi" = "latest"`
	}
	tag := "v" + cliVer
	base := "https://github.com/xaclabs/osdi/releases/download/" + tag
	return fmt.Sprintf(`[tools."http:osdi"]
version = %q
[tools."http:osdi".platforms]
linux-x64   = { url = "%s/osdi_%s_linux_amd64.tar.gz" }
linux-arm64 = { url = "%s/osdi_%s_linux_arm64.tar.gz" }
macos-x64   = { url = "%s/osdi_%s_darwin_amd64.tar.gz" }
macos-arm64 = { url = "%s/osdi_%s_darwin_arm64.tar.gz" }
windows-x64 = { url = "%s/osdi_%s_windows_amd64.zip" }`, cliVer, base, cliVer, base, cliVer, base, cliVer, base, cliVer, base, cliVer)
}

func miseTemplate(opts InitOptions) string {
	cliVer := strings.TrimPrefix(strings.TrimSpace(opts.OSDIVersion), "v")
	if cliVer == "" {
		cliVer = strings.TrimPrefix(DefaultOSDIVersion(), "v")
	}
	osdiBlock := miseOsdiToolBlock(cliVer)
	if opts.Deploy == "cloudflare" {
		backendHint := "Local Terraform state is the default (never commit terraform.tfstate)."
		switch opts.Backend {
		case "s3":
			backendHint = "S3-compatible remote state (pass -backend-config=backend.hcl, see infra/versions.tf)."
		case "hcp":
			backendHint = "HCP Terraform remote state (uncomment the cloud block in infra/versions.tf)."
		case "local":
			backendHint = "Local Terraform state for development/testing only; never commit terraform.tfstate."
		}
		return fmt.Sprintf(`[tools]
terraform = "1.17.3"
node = "24"
"npm:cf" = "latest"

%s

[tasks.validate]
description = "Validate OSDI YAML configuration"
run = "osdi validate"

[tasks.plan]
description = "Plan Terraform infrastructure changes in infra/"
run = "terraform -chdir=infra plan"

[tasks.apply]
description = "Apply Terraform in infra/ (creates D1, deploys Worker + SPA, attaches domain and cron)"
run = "terraform -chdir=infra init -upgrade && terraform -chdir=infra apply"

[tasks.migrate]
description = "Apply D1 SQL migrations explicitly via Cloudflare CLI (cf)"
run = 'CLOUDFLARE_ACCOUNT_ID="$(terraform -chdir=infra output -raw cloudflare_account_id)" cf d1 migrations apply "$(terraform -chdir=infra output -raw d1_database_id)" --dir "$(terraform -chdir=infra output -raw migrations_dir)"'

[tasks.setup]
description = "Configure GitHub App, Ed25519 signing key, Discord bot and Cloudflare Worker Secrets"
run = "osdi setup"

# Backend note: %s
# Deployment is owned by official Terraform + Cloudflare CLI (cf), never by osdi/dx.
`, osdiBlock, backendHint)
	}
	return fmt.Sprintf(`%s

[tasks.validate]
description = "Validate OSDI YAML configuration"
run = "osdi validate"

[tasks.plan]
description = "Preview OSDI governance changes against GitHub"
run = "osdi plan"

[tasks.apply]
description = "Apply OSDI governance changes to GitHub"
run = "osdi apply"
`, osdiBlock)
}

func scaffoldYAMLFiles(opts InitOptions) map[string]string {
	org := opts.Org
	teamSlug := org + "-core"
	return map[string]string{
		"osdi.yaml": fmt.Sprintf(`%s
# OSDI organization configuration for %s
# Docs: https://github.com/xaclabs/osdi/blob/main/docs/architecture.md

organization:
  github_org: %s
  display_name: %s
  description: Open-source organization %s
  website: %s
  osdi_endpoint: %s
  discussion_repo: .osdi

  # Progressive adoption safety switches (conservative defaults).
  manage_org_members: false
  prune_unmanaged_labels: false

  repo_defaults:
    label_sets:
      - standard
    has_issues: true
    has_discussions: false
    has_wiki: false
    has_projects: false
    allow_squash_merge: true
    allow_merge_commit: false
    allow_rebase_merge: true
    delete_branch_on_merge: true
`, schemaDirective, org, yamlScalar(org), yamlScalar(opts.DisplayName), yamlScalar(org), yamlScalar(opts.Website), yamlScalar(opts.Endpoint)),

		"sources.yaml": sourcesYAMLTemplate(opts),

		"members.yaml": fmt.Sprintf(`%s
# Registered organization members.
# github_login, identities and org_role are normalized by the compiler.

members:
  maintainer:
    name: Your Name
    github: your-github-handle
    org_role: owner # owner | member | emeritus
    bio: Maintainer

    # Bind other community platforms through the extensible identities map:
    # identities:
    #   discord: "987654321098765432"
    #   slack: "U01234567"
`, schemaDirective),

		"groups.yaml": fmt.Sprintf(`%s
# Organization structure and optional GitHub Team mapping.

groups:
  core:
    kind: team # committee | sig | wg | team
    description: Core maintainers
    leads:
      - maintainer
    members: []
    github_team:
      slug: %s
      privacy: closed # closed | secret
`, schemaDirective, yamlScalar(teamSlug)),

		"labels.yaml": fmt.Sprintf(`%s
# Reusable label sets applied through repo_defaults.label_sets.

label_sets:
  standard:
    bug:
      color: "d73a4a"
      description: Something isn't working
    enhancement:
      color: "a2eeef"
      description: New feature or request
    good-first-issue:
      color: "7057ff"
      description: Good for newcomers
`, schemaDirective),

		"repos/core.yaml": fmt.Sprintf(`%s
# Repository declarations inherit organization.repo_defaults.

repos:
  core:
    description: Core repository for %s
    homepage: %s
    topics:
      - osdi
    archived: false
    owners:
      - core
    team_permissions:
      %s: maintain
`, schemaDirective, yamlScalar(org), yamlScalar("https://github.com/"+org), yamlScalar(teamSlug)),
	}
}

func sourcesYAMLTemplate(opts InitOptions) string {
	directive := schemaDirective + `
# External read-only collection sources (Discord / Slack).
`
	if opts.DiscordGuildID != "" && opts.DiscordChannelID != "" {
		return fmt.Sprintf(`%s
sources:
  - provider: discord
    name: community
    space_id: %s
    channel_id: %s
    kind: forum # forum | channel
    group: %s
`, directive, strconv.Quote(opts.DiscordGuildID), strconv.Quote(opts.DiscordChannelID), yamlScalar("core"))
	}
	return directive + `# Uncomment and replace IDs to enable ingestion:
#
# sources:
#   - provider: discord
#     name: help-and-feedback
#     space_id: "123456789012345678" # Discord Guild ID
#     channel_id: "234567890123456789"
#     kind: forum # forum | channel
#     group: core
`
}

func planWorkflowTemplate(_ InitOptions) string {
	return `name: OSDI Plan

on:
  pull_request:
    paths:
      - "**/*.yaml"
      - "**/*.yml"

permissions:
  contents: read
  pull-requests: write

jobs:
  plan:
    name: Validate and plan OSDI changes (all PRs, zero secrets)
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Validate, diff OSDI configuration and update sticky PR comment
        uses: xaclabs/osdi/actions/osdi-plan@v1
        with:
          version: latest
          run_plan: "true"
          plan_mode: "config-diff"
          post_comment: "true"
          # Zero-secret offline semantic diff against origin/<base branch>.
          # comment_token defaults to github.token for the sticky PR comment;
          # external fork PRs fall back to the step summary when comments are read-only.
          # Building from source instead? Set version: source and add:
          # - uses: actions/setup-go@v5
          #   with:
          #     go-version: "1.26"

  # Optional: post a live governance plan comment on trusted same-repo PRs.
  # This requires an organization read token stored as the repository secret
  # OSDI_PLAN_TOKEN. Never pass the repository-scoped github.token as
  # plan_token: the built-in token lacks org team scopes.
  # Freshly initialized repositories pass CI with zero GitHub Secrets.
  #
  # live-plan:
  #   name: Plan live GitHub diff (trusted same-repository PRs)
  #   if: ${{ github.event.pull_request.head.repo.full_name == github.repository }}
  #   runs-on: ubuntu-latest
  #   permissions:
  #     contents: read
  #     pull-requests: write
  #   steps:
  #     - uses: actions/checkout@v4
  #     - name: Plan OSDI changes and update sticky PR comment
  #       uses: xaclabs/osdi/actions/osdi-plan@v1
  #       with:
  #         version: latest
  #         run_plan: "true"
  #         plan_mode: "live"
  #         post_comment: "true"
  #         plan_token: ${{ secrets.OSDI_PLAN_TOKEN }}
  #         comment_token: ${{ github.token }}
`
}

func versionsTFTemplate(backend string) string {
	var backendBlock string
	switch backend {
	case "hcp":
		backendBlock = `

  # HCP Terraform remote state (uncomment, fill in, and run ` + "`terraform init`" + `):
  # cloud {
  #   organization = "your-org"
  #   workspaces {
  #     name = "osdi"
  #   }
  # }`
	case "s3":
		backendBlock = `

  # AWS S3 / MinIO S3-compatible remote state.
  # Pass bucket, key, region and endpoints via a gitignored backend.hcl:
  #   terraform -chdir=infra init -backend-config=backend.hcl
  backend "s3" {}`
	}
	return fmt.Sprintf(`terraform {
  required_version = ">= 1.5.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }%s
}

provider "cloudflare" {}
`, backendBlock)
}

func mainTFTemplate(opts InitOptions) string {
	version := opts.OSDIVersion
	return fmt.Sprintf(`variable "zone_id" {
  type = string
}

variable "cloudflare_account_id" {
  type = string
}

module "osdi" {
  source = "https://github.com/xaclabs/osdi/releases/download/%s/osdi-cloudflare-%s.zip"

  zone_id               = var.zone_id
  cloudflare_account_id = var.cloudflare_account_id
  domain                = %s
  site_name             = %s
  orgs                  = [%s]
}

output "cloudflare_account_id" {
  value = module.osdi.cloudflare_account_id
}

output "worker_name" {
  value = module.osdi.worker_name
}

output "public_url" {
  value = module.osdi.public_url
}

output "d1_database_id" {
  value = module.osdi.d1_database_id
}

output "migrations_dir" {
  value = module.osdi.migrations_dir
}
`, version, version, strconv.Quote(opts.Domain), strconv.Quote(opts.DisplayName), strconv.Quote(opts.Org))
}

func tfvarsExampleTemplate() string {
	return `# Copy to terraform.tfvars (gitignored) and replace with your Cloudflare values.
# Order matches the Cloudflare Dashboard domain Overview -> API panel.
zone_id               = "your-cloudflare-zone-id"
cloudflare_account_id = "your-cloudflare-account-id"
`
}

func yamlScalar(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return `""`
	}
	if strings.ContainsAny(s, "\n\r\t\"'#") ||
		strings.Contains(s, ": ") ||
		strings.HasPrefix(s, "- ") ||
		strings.HasPrefix(s, "? ") ||
		strings.HasPrefix(s, "[") ||
		strings.HasPrefix(s, "{") ||
		strings.HasPrefix(s, "&") ||
		strings.HasPrefix(s, "*") ||
		strings.HasPrefix(s, "!") ||
		strings.HasPrefix(s, "|") ||
		strings.HasPrefix(s, ">") ||
		strings.HasPrefix(s, "@") ||
		strings.HasPrefix(s, "`") ||
		strings.HasSuffix(s, ":") {
		return strconv.Quote(s)
	}
	return s
}
