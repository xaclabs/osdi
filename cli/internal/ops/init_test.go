package ops

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	osdiconfig "github.com/xaclabs/osdi/cli/internal/config"
)

func TestDefaultOSDIVersionV023(t *testing.T) {
	if got := DefaultOSDIVersion(); got != "v0.3.1" {
		t.Fatalf("DefaultOSDIVersion() = %q, want v0.3.1", got)
	}
}

func TestScaffoldWithOptionsCloudflareBackends(t *testing.T) {
	for _, backend := range []string{"s3", "hcp", "local"} {
		t.Run(backend, func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "demo-org", ".osdi")
			created, err := ScaffoldWithOptions(InitOptions{
				Dir:              dir,
				Org:              "demo-org",
				DisplayName:      "Demo Org",
				Website:          "https://demo.example.dev",
				Deploy:           "cloudflare",
				Domain:           "open.demo.dev",
				Backend:          backend,
				OSDIVersion:      "v0.2.0",
				DiscordGuildID:   "123456789012345678",
				DiscordChannelID: "234567890123456789",
				Force:            false,
			})
			if err != nil {
				t.Fatalf("ScaffoldWithOptions: %v", err)
			}
			if len(created) != 12 {
				t.Fatalf("created %d files: %v", len(created), created)
			}
			for _, rel := range []string{
				".gitignore", "mise.toml", "osdi.yaml", "sources.yaml", "members.yaml", "groups.yaml",
				"labels.yaml", "repos/core.yaml", ".github/workflows/osdi-plan.yml",
				"infra/versions.tf", "infra/main.tf",
				"infra/terraform.tfvars.example",
			} {
				data, err := os.ReadFile(filepath.Join(dir, rel))
				if err != nil {
					t.Fatalf("missing %s: %v", rel, err)
				}
				if strings.TrimSpace(string(data)) == "" {
					t.Fatalf("empty %s", rel)
				}
			}
			osdiYAML, _ := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
			if !strings.Contains(string(osdiYAML), "# yaml-language-server: $schema=") ||
				!strings.Contains(string(osdiYAML), "osdi_endpoint: https://open.demo.dev") ||
				!strings.Contains(string(osdiYAML), "display_name: Demo Org") ||
				!strings.Contains(string(osdiYAML), "website: https://demo.example.dev") {
				t.Fatalf("osdi.yaml content unexpected:\n%s", osdiYAML)
			}
			sourcesYAML, _ := os.ReadFile(filepath.Join(dir, "sources.yaml"))
			if !strings.Contains(string(sourcesYAML), "provider: discord") ||
				!strings.Contains(string(sourcesYAML), `space_id: "123456789012345678"`) ||
				!strings.Contains(string(sourcesYAML), `channel_id: "234567890123456789"`) {
				t.Fatalf("sources.yaml missing uncommented discord entry:\n%s", sourcesYAML)
			}
			mise, _ := os.ReadFile(filepath.Join(dir, "mise.toml"))
			miseText := string(mise)
			for _, want := range []string{
				`[tools."http:osdi"]`,
				"terraform = \"1.17.3\"",
				`node = "24"`,
				`"npm:cf" = "latest"`,
				"[tasks.validate]",
				"[tasks.plan]",
				"[tasks.apply]",
				"[tasks.migrate]",
				"[tasks.setup]",
				"osdi setup",
				"terraform -chdir=infra init -upgrade && terraform -chdir=infra apply",
				"CLOUDFLARE_ACCOUNT_ID",
				`cf d1 migrations apply "$(terraform -chdir=infra output -raw d1_database_id)" --dir "$(terraform -chdir=infra output -raw migrations_dir)"`,
			} {
				if !strings.Contains(miseText, want) {
					t.Fatalf("mise.toml missing %q:\n%s", want, miseText)
				}
			}
			if _, err := os.Stat(filepath.Join(dir, ".github/workflows/osdi-push.yml")); !os.IsNotExist(err) {
				t.Fatalf("osdi-push workflow should not be scaffolded, stat err=%v", err)
			}
			versions, _ := os.ReadFile(filepath.Join(dir, "infra/versions.tf"))
			versionsText := string(versions)
			if !strings.Contains(versionsText, `required_version = ">= 1.5.0"`) ||
				!strings.Contains(versionsText, `source  = "cloudflare/cloudflare"`) ||
				!strings.Contains(versionsText, `version = "~> 5.0"`) ||
				!strings.Contains(versionsText, `provider "cloudflare" {}`) {
				t.Fatalf("versions.tf unexpected:\n%s", versionsText)
			}
			if strings.Contains(versionsText, "hashicorp/random") || strings.Contains(versionsText, "random") {
				t.Fatalf("versions.tf must not depend on hashicorp/random:\n%s", versionsText)
			}
			switch backend {
			case "s3":
				if !strings.Contains(versionsText, `backend "s3" {}`) || !strings.Contains(versionsText, "-backend-config=backend.hcl") {
					t.Fatalf("versions.tf s3 backend unexpected:\n%s", versionsText)
				}
			case "hcp":
				if !strings.Contains(versionsText, "cloud {") || strings.Contains(versionsText, "\n  backend \"") {
					t.Fatalf("versions.tf hcp backend unexpected:\n%s", versionsText)
				}
			case "local":
				if strings.Contains(versionsText, "backend \"") || strings.Contains(versionsText, "cloud {") {
					t.Fatalf("versions.tf local backend should be clean (no backend/cloud block):\n%s", versionsText)
				}
			}
			mainTF, _ := os.ReadFile(filepath.Join(dir, "infra/main.tf"))
			mainText := string(mainTF)
			for _, want := range []string{
				`variable "zone_id"`,
				`variable "cloudflare_account_id"`,
				`source = "https://github.com/xaclabs/osdi/releases/download/v0.2.0/osdi-cloudflare-v0.2.0.zip"`,
				`zone_id               = var.zone_id`,
				`cloudflare_account_id = var.cloudflare_account_id`,
				`domain                = "open.demo.dev"`,
				`site_name             = "Demo Org"`,
				`orgs                  = ["demo-org"]`,
				`output "cloudflare_account_id"`,
				`output "worker_name"`,
				`output "public_url"`,
				`output "d1_database_id"`,
				`output "migrations_dir"`,
			} {
				if !strings.Contains(mainText, want) {
					t.Fatalf("main.tf missing %q:\n%s", want, mainText)
				}
			}
			if strings.Contains(mainText, `output "admin_token"`) || strings.Contains(mainText, "admin_token") {
				t.Fatalf("main.tf must not expose an admin_token secret output:\n%s", mainText)
			}
			zoneVarIdx := strings.Index(mainText, `variable "zone_id"`)
			acctVarIdx := strings.Index(mainText, `variable "cloudflare_account_id"`)
			if zoneVarIdx < 0 || acctVarIdx < 0 || zoneVarIdx > acctVarIdx {
				t.Fatalf("main.tf must declare zone_id before cloudflare_account_id:\n%s", mainText)
			}
			tfvars, _ := os.ReadFile(filepath.Join(dir, "infra/terraform.tfvars.example"))
			if !strings.Contains(string(tfvars), "cloudflare_account_id") || !strings.Contains(string(tfvars), "zone_id") ||
				!strings.Contains(string(tfvars), "Cloudflare Dashboard") {
				t.Fatalf("tfvars example unexpected:\n%s", tfvars)
			}
			zoneIDIdx := strings.Index(string(tfvars), "zone_id")
			accountIDIdx := strings.Index(string(tfvars), "cloudflare_account_id")
			if zoneIDIdx < 0 || accountIDIdx < 0 || zoneIDIdx > accountIDIdx {
				t.Fatalf("tfvars example should list zone_id before cloudflare_account_id:\n%s", tfvars)
			}
			gitignore, _ := os.ReadFile(filepath.Join(dir, ".gitignore"))
			for _, want := range []string{"*.tfstate*", "*.tfvars", "!*.tfvars.example", "backend.hcl", ".terraform/", ".mise.local.toml"} {
				if !strings.Contains(string(gitignore), want) {
					t.Fatalf(".gitignore missing %q:\n%s", want, gitignore)
				}
			}
			if strings.Contains(string(gitignore), "manifest.ir.json") {
				t.Fatalf(".gitignore should not mention manifest.ir.json:\n%s", gitignore)
			}
			if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CommitSHA: "abc"}); err != nil {
				t.Fatalf("scaffold YAML does not compile: %v", err)
			}
		})
	}
}

func TestScaffoldWithOptionsDefaultsLocalBackendAndContribDomain(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "demo-org", ".osdi")
	if _, err := ScaffoldWithOptions(InitOptions{
		Dir:    dir,
		Org:    "demo-org",
		Deploy: "cloudflare",
	}); err != nil {
		t.Fatalf("ScaffoldWithOptions: %v", err)
	}
	osdiYAML, _ := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if !strings.Contains(string(osdiYAML), "osdi_endpoint: https://contrib.demo-org.dev") {
		t.Fatalf("default domain should be contrib.<org>.dev:\n%s", osdiYAML)
	}
	versions, _ := os.ReadFile(filepath.Join(dir, "infra/versions.tf"))
	versionsText := string(versions)
	if strings.Contains(versionsText, `backend "s3"`) || strings.Contains(versionsText, "cloud {") || strings.Contains(versionsText, "hashicorp/random") {
		t.Fatalf("default local backend versions.tf should be clean:\n%s", versionsText)
	}
	mainTF, _ := os.ReadFile(filepath.Join(dir, "infra/main.tf"))
	if !strings.Contains(string(mainTF), `domain                = "contrib.demo-org.dev"`) {
		t.Fatalf("main.tf domain unexpected:\n%s", mainTF)
	}
	mise, _ := os.ReadFile(filepath.Join(dir, "mise.toml"))
	if !strings.Contains(string(mise), "Local Terraform state") && !strings.Contains(string(mise), "local") {
		t.Fatalf("mise.toml should document local state default:\n%s", mise)
	}
}

func TestScaffoldWithOptionsNoDeploy(t *testing.T) {
	dir := filepath.Join(t.TempDir(), ".osdi")
	created, err := ScaffoldWithOptions(InitOptions{
		Dir:      dir,
		Org:      "demo-org",
		Deploy:   "none",
		Endpoint: "https://custom.example.dev",
	})
	if err != nil {
		t.Fatalf("ScaffoldWithOptions: %v", err)
	}
	if len(created) != 9 {
		t.Fatalf("expected 9 files without cloudflare infra, got %d: %v", len(created), created)
	}
	if _, err := os.Stat(filepath.Join(dir, "infra")); !os.IsNotExist(err) {
		t.Fatalf("infra dir should not exist for deploy=none: %v", err)
	}
	mise, _ := os.ReadFile(filepath.Join(dir, "mise.toml"))
	miseText := string(mise)
	for _, want := range []string{`[tools."http:osdi"]`, "[tasks.validate]", "[tasks.plan]", "[tasks.apply]"} {
		if !strings.Contains(miseText, want) {
			t.Fatalf("mise.toml missing %q:\n%s", want, miseText)
		}
	}
	if strings.Contains(miseText, "terraform") || strings.Contains(miseText, "npm:cf") || strings.Contains(miseText, "wrangler") {
		t.Fatalf("deploy=none mise.toml should not couple to terraform/cf:\n%s", miseText)
	}
	osdiYAML, _ := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if !strings.Contains(string(osdiYAML), "osdi_endpoint: https://custom.example.dev") {
		t.Fatalf("endpoint not written:\n%s", osdiYAML)
	}
	sources, _ := os.ReadFile(filepath.Join(dir, "sources.yaml"))
	if strings.Contains(string(sources), "\nsources:\n") {
		t.Fatalf("sources should stay commented without guild/channel IDs:\n%s", sources)
	}
	if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CommitSHA: "abc"}); err != nil {
		t.Fatalf("scaffold YAML does not compile: %v", err)
	}
}

func TestScaffoldWithOptionsDefaultsToOSDICloud(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "demo-org", ".osdi")
	created, err := ScaffoldWithOptions(InitOptions{
		Dir: dir,
		Org: "demo-org",
	})
	if err != nil {
		t.Fatalf("ScaffoldWithOptions: %v", err)
	}
	if len(created) != 9 {
		t.Fatalf("expected 9 YAML-only files, got %d: %v", len(created), created)
	}
	if _, err := os.Stat(filepath.Join(dir, "infra")); !os.IsNotExist(err) {
		t.Fatalf("infra dir should not exist by default: %v", err)
	}
	osdiYAML, err := os.ReadFile(filepath.Join(dir, "osdi.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(osdiYAML), "osdi_endpoint: https://demo-org.osdi.cloud") {
		t.Fatalf("default endpoint should be OSDI Cloud:\n%s", osdiYAML)
	}
	mise, err := os.ReadFile(filepath.Join(dir, "mise.toml"))
	if err != nil {
		t.Fatal(err)
	}
	miseText := string(mise)
	if strings.Contains(miseText, "terraform") || strings.Contains(miseText, "npm:cf") {
		t.Fatalf("default mise.toml should not couple to terraform/cf:\n%s", miseText)
	}
	planYML, err := os.ReadFile(filepath.Join(dir, ".github/workflows/osdi-plan.yml"))
	if err != nil {
		t.Fatal(err)
	}
	planText := string(planYML)
	if !strings.Contains(planText, `run_plan: "true"`) {
		t.Fatalf("default workflow should enable run_plan by default:\n%s", planText)
	}
	if !strings.Contains(planText, `plan_mode: "config-diff"`) {
		t.Fatalf("default workflow should plan in zero-secret config-diff mode:\n%s", planText)
	}
	if !strings.Contains(planText, "version: latest") {
		t.Fatalf("default workflow should use version latest:\n%s", planText)
	}
	if !strings.Contains(planText, "pull-requests: write") {
		t.Fatalf("default workflow should allow pull-requests write for sticky comments:\n%s", planText)
	}
	if !strings.Contains(planText, `#         plan_mode: "live"`) || !strings.Contains(planText, `#         plan_token: ${{ secrets.OSDI_PLAN_TOKEN }}`) {
		t.Fatalf("optional live plan job should be documented in comments:\n%s", planText)
	}
	for _, line := range strings.Split(planText, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "#") {
			continue
		}
		if strings.Contains(trimmed, "secrets.") {
			t.Fatalf("default workflow must be zero-secret, found: %q", line)
		}
		if strings.Contains(trimmed, "head.repo.full_name") {
			t.Fatalf("default plan job must run on all PRs without a head-repo filter: %q", line)
		}
		if trimmed == "live-plan:" {
			t.Fatalf("optional live plan job must be commented out by default:\n%s", planText)
		}
	}
	if _, err := osdiconfig.CompileDir(dir, osdiconfig.CompileOptions{CommitSHA: "abc"}); err != nil {
		t.Fatalf("scaffold YAML does not compile: %v", err)
	}
}

func TestScaffoldWithOptionsValidation(t *testing.T) {
	if _, err := ScaffoldWithOptions(InitOptions{Org: "bad org!"}); err == nil {
		t.Fatal("expected invalid org error")
	}
	if _, err := ScaffoldWithOptions(InitOptions{Org: "acme", Deploy: "heroku"}); err == nil || !strings.Contains(err.Error(), "deploy") {
		t.Fatalf("expected invalid deploy error, got %v", err)
	}
	if _, err := ScaffoldWithOptions(InitOptions{Org: "acme", Deploy: "cloudflare", Backend: "gcs"}); err == nil || !strings.Contains(err.Error(), "backend") {
		t.Fatalf("expected invalid backend error, got %v", err)
	}
	dir := filepath.Join(t.TempDir(), ".osdi")
	if _, err := ScaffoldWithOptions(InitOptions{Org: "acme", Dir: dir, Deploy: "none"}); err != nil {
		t.Fatal(err)
	}
	if _, err := ScaffoldWithOptions(InitOptions{Org: "acme", Dir: dir, Deploy: "none"}); err == nil || !strings.Contains(err.Error(), "refusing to overwrite") {
		t.Fatalf("expected overwrite refusal, got %v", err)
	}
	if _, err := ScaffoldWithOptions(InitOptions{Org: "acme", Dir: dir, Deploy: "none", Force: true}); err != nil {
		t.Fatalf("force overwrite: %v", err)
	}
}
