locals {
  normalized_domain = lower(trimspace(var.domain))
  normalized_orgs   = distinct([for org in var.orgs : lower(trimspace(org))])
  public_url        = "https://${local.normalized_domain}"

  # Self-contained release bundle layout: worker.js + assets/ + migrations/.
  # When unset, use the module-local dist/ directory (the layout produced by
  # extracting osdi-cloudflare-vX.Y.Z.zip from a GitHub Release).
  bundle_dir = var.bundle_dir != null ? var.bundle_dir : "${path.module}/dist"

  # Single non-secret runtime configuration payload. The Worker parses this
  # JSON once with Zod at startup instead of reading scattered env vars.
  osdi_config = {
    site_name  = var.site_name
    public_url = local.public_url
    orgs       = local.normalized_orgs
    events = {
      mode           = var.events.mode
      retention_days = var.events.retention_days
    }
  }
  osdi_config_json = jsonencode(local.osdi_config)
}

resource "cloudflare_d1_database" "osdi" {
  account_id = var.cloudflare_account_id
  name       = var.d1_database_name
}

# Single Terraform apply uploads the prebuilt Worker script + static assets,
# attaches the non-secret DB and OSDI_CONFIG bindings, and creates the custom
# domain and cron trigger. Static assets are served by Cloudflare automatically
# from assets.directory; no explicit ASSETS binding is required by the Worker.
#
# This module is 100% zero-secret: Terraform never generates, reads, or stores
# secrets in state. Every secret (GitHub App credentials, webhook secret,
# Ed25519 signing key, optional Discord bot token) is pushed directly to
# Cloudflare Worker Secrets by `osdi setup`. keep_bindings preserves those
# external secret_text bindings across every `terraform apply`.
resource "cloudflare_workers_script" "osdi" {
  account_id         = var.cloudflare_account_id
  script_name        = var.worker_name
  main_module        = "worker.js"
  content_file       = "${local.bundle_dir}/worker.js"
  content_sha256     = filesha256("${local.bundle_dir}/worker.js")
  compatibility_date = var.compatibility_date

  keep_bindings = ["secret_text"]

  observability = {
    enabled = true
  }

  assets = {
    directory = "${local.bundle_dir}/assets"
    config = {
      not_found_handling = "single-page-application"
      run_worker_first = [
        "/api/*",
        "/webhooks/*",
        "/c/*/proof.json",
        "/c/*/card.svg",
        "/.well-known/*",
        "/openapi.json",
      ]
    }
  }

  bindings = [
    { name = "DB", type = "d1", id = cloudflare_d1_database.osdi.id, text = null },
    { name = "OSDI_CONFIG", type = "plain_text", id = null, text = local.osdi_config_json },
  ]
}

resource "cloudflare_workers_custom_domain" "osdi" {
  account_id       = var.cloudflare_account_id
  zone_id          = var.zone_id
  hostname         = local.normalized_domain
  service          = var.worker_name
  enabled          = true
  previews_enabled = false

  depends_on = [cloudflare_workers_script.osdi]
}

resource "cloudflare_workers_cron_trigger" "osdi" {
  account_id  = var.cloudflare_account_id
  script_name = cloudflare_workers_script.osdi.script_name
  schedules = [
    {
      cron = var.cron_schedule
    },
  ]

  depends_on = [cloudflare_workers_script.osdi]
}
