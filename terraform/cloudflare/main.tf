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

  # Generated secret material is only created and read when the caller did not
  # supply an explicit override. The sensitive outputs expose effective values.
  master_key  = var.master_key != null ? var.master_key : random_bytes.master_key[0].base64
  admin_token = var.admin_token != null ? var.admin_token : random_password.admin_token[0].result

  # Worker bindings are attached directly to the prebuilt script by Terraform.
  # All entries share the same object shape so Terraform can unify the list
  # type; the provider omits null optional attributes during upload.
  worker_bindings = concat(
    [
      { name = "DB", type = "d1", id = cloudflare_d1_database.osdi.id, text = null },
      { name = "OSDI_CONFIG", type = "plain_text", id = null, text = local.osdi_config_json },
      { name = "OSDI_MASTER_KEY", type = "secret_text", id = null, text = local.master_key },
      { name = "OSDI_ADMIN_TOKEN", type = "secret_text", id = null, text = local.admin_token },
    ],
    # Optional pure-Terraform secret overrides. They take precedence over values
    # stored in D1 system_kv by the local `osdi setup` wizard.
    var.github_app_id != null ? [
      { name = "GITHUB_APP_ID", type = "secret_text", id = null, text = var.github_app_id },
    ] : [],
    var.github_app_private_key != null ? [
      { name = "GITHUB_APP_PRIVATE_KEY", type = "secret_text", id = null, text = var.github_app_private_key },
    ] : [],
    var.github_webhook_secret != null ? [
      { name = "GITHUB_WEBHOOK_SECRET", type = "secret_text", id = null, text = var.github_webhook_secret },
    ] : [],
    var.discord_bot_token != null ? [
      { name = "DISCORD_BOT_TOKEN", type = "secret_text", id = null, text = var.discord_bot_token },
    ] : [],
  )
}

resource "random_bytes" "master_key" {
  count  = var.master_key == null ? 1 : 0
  length = 32
}

resource "random_password" "admin_token" {
  count       = var.admin_token == null ? 1 : 0
  length      = 64
  special     = false
  upper       = true
  lower       = true
  numeric     = true
  min_upper   = 12
  min_lower   = 12
  min_numeric = 12
}

resource "cloudflare_d1_database" "osdi" {
  account_id = var.cloudflare_account_id
  name       = var.d1_database_name
}

# Single Terraform apply uploads the prebuilt Worker script + static assets,
# attaches OSDI_CONFIG and all secret bindings, and creates the custom domain
# and cron trigger. Static assets are served by Cloudflare automatically from
# assets.directory; no explicit ASSETS binding is required by the Worker.
resource "cloudflare_workers_script" "osdi" {
  account_id         = var.cloudflare_account_id
  script_name        = var.worker_name
  main_module        = "worker.js"
  content_file       = "${local.bundle_dir}/worker.js"
  content_sha256     = filesha256("${local.bundle_dir}/worker.js")
  compatibility_date = var.compatibility_date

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
        "/docs",
      ]
    }
  }

  bindings = local.worker_bindings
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
