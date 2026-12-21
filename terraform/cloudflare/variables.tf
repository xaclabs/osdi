variable "cloudflare_account_id" {
  description = "Cloudflare account ID that owns the OSDI Worker, D1 database, and custom domain."
  type        = string

  validation {
    condition     = length(trimspace(var.cloudflare_account_id)) > 0
    error_message = "cloudflare_account_id must be a non-empty Cloudflare account ID."
  }
}

variable "zone_id" {
  description = "Cloudflare Zone ID for the DNS zone that contains domain."
  type        = string

  validation {
    condition     = length(trimspace(var.zone_id)) > 0
    error_message = "zone_id must be a non-empty Cloudflare Zone ID."
  }
}

variable "domain" {
  description = "Custom hostname for the OSDI deployment, without scheme, path, or whitespace (for example osdi.acme.dev). Normalized to lowercase before use."
  type        = string

  validation {
    condition = (
      length(trimspace(var.domain)) > 0 &&
      !can(regex("\\s", var.domain)) &&
      can(regex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$", trimspace(var.domain)))
    )
    error_message = "domain must be a bare hostname such as osdi.acme.dev (no scheme, path, whitespace, or invalid characters)."
  }
}

variable "site_name" {
  description = "Human-readable site name shown in the OSDI web UI and API metadata."
  type        = string

  validation {
    condition     = length(trimspace(var.site_name)) > 0
    error_message = "site_name must be a non-empty string."
  }
}

variable "orgs" {
  description = "Non-empty list of GitHub organization logins allowed to federate into this OSDI instance. Values are trimmed, lowercased, and deduplicated before serialization."
  type        = list(string)

  validation {
    condition = (
      length(var.orgs) > 0 &&
      alltrue([
        for org in var.orgs :
        length(trimspace(org)) > 0 &&
        length(trimspace(org)) <= 39 &&
        can(regex("^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$", trimspace(org)))
      ])
    )
    error_message = "orgs must be a non-empty list of valid GitHub organization logins (1-39 letters, digits, or single hyphens; no leading, trailing, or consecutive hyphens)."
  }
}

variable "worker_name" {
  description = "Cloudflare Worker script name."
  type        = string
  default     = "osdi"

  validation {
    condition     = can(regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", var.worker_name))
    error_message = "worker_name must be a lowercase Worker script name (letters, digits, and hyphens)."
  }
}

variable "d1_database_name" {
  description = "Logical name for the Cloudflare D1 database used by OSDI."
  type        = string
  default     = "osdi"

  validation {
    condition     = length(trimspace(var.d1_database_name)) > 0
    error_message = "d1_database_name must be a non-empty string."
  }
}

variable "cron_schedule" {
  description = "Single Cloudflare Cron Trigger expression that drives the OSDI budgeted sync scheduler."
  type        = string
  default     = "*/3 * * * *"

  validation {
    condition     = length(regexall("\\S+", trimspace(var.cron_schedule))) == 5
    error_message = "cron_schedule must be a valid 5-field cron expression such as \"*/3 * * * *\"."
  }
}

variable "events" {
  description = "Optional event audit sink settings. mode must be one of off, governance, or all; retention_days controls audit retention."
  type = object({
    mode           = optional(string, "governance")
    retention_days = optional(number, 90)
  })
  default = {
    mode           = "governance"
    retention_days = 90
  }
  nullable = false

  validation {
    condition = (
      contains(["off", "governance", "all"], var.events.mode) &&
      floor(var.events.retention_days) == var.events.retention_days &&
      var.events.retention_days >= 1 &&
      var.events.retention_days <= 3650
    )
    error_message = "events.mode must be one of off, governance, or all, and events.retention_days must be an integer between 1 and 3650."
  }
}

variable "bundle_dir" {
  description = "Directory containing the prebuilt OSDI Worker bundle: worker.js, assets/, and migrations/. When null, defaults to the module's local dist/ directory, the exact layout inside the osdi-cloudflare-vX.Y.Z.zip GitHub Release asset."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition     = var.bundle_dir == null ? true : length(trimspace(var.bundle_dir)) > 0
    error_message = "bundle_dir must be null or a non-empty directory path."
  }
}

variable "compatibility_date" {
  description = "Workers runtime compatibility date (YYYY-MM-DD) for the OSDI Worker script."
  type        = string
  default     = "2025-09-27"

  validation {
    condition     = can(regex("^\\d{4}-\\d{2}-\\d{2}$", var.compatibility_date))
    error_message = "compatibility_date must be a YYYY-MM-DD date."
  }
}

variable "master_key" {
  description = "Optional base64-encoded 32-byte AES-256-GCM master key override bound as OSDI_MASTER_KEY. When null, Terraform generates one with random_bytes."
  type        = string
  default     = null
  sensitive   = true
  nullable    = true

  validation {
    condition     = var.master_key == null ? true : try(length(base64decode(var.master_key)) == 32, false)
    error_message = "master_key must be null or a base64-encoded 32-byte key."
  }
}

variable "admin_token" {
  description = "Optional Bearer token override bound as OSDI_ADMIN_TOKEN for local osdi setup, osdi backfill, and internal admin endpoints. When null, Terraform generates one with random_password."
  type        = string
  default     = null
  sensitive   = true
  nullable    = true

  validation {
    condition     = var.admin_token == null ? true : length(trimspace(var.admin_token)) > 0
    error_message = "admin_token must be null or a non-empty string."
  }
}

variable "github_app_id" {
  description = "Optional pure-Terraform override for the Public GitHub App ID bound as GITHUB_APP_ID. Leave null when configuring the GitHub App via the local `osdi setup` wizard."
  type        = string
  default     = null
  sensitive   = true
  nullable    = true

  validation {
    condition     = var.github_app_id == null ? true : length(trimspace(var.github_app_id)) > 0
    error_message = "github_app_id must be null or a non-empty string."
  }
}

variable "github_app_private_key" {
  description = "Optional pure-Terraform override for the GitHub App PEM private key bound as GITHUB_APP_PRIVATE_KEY. Leave null when configuring the GitHub App via the local `osdi setup` wizard."
  type        = string
  default     = null
  sensitive   = true
  nullable    = true

  validation {
    condition     = var.github_app_private_key == null ? true : length(trimspace(var.github_app_private_key)) > 0
    error_message = "github_app_private_key must be null or a non-empty PEM string."
  }
}

variable "github_webhook_secret" {
  description = "Optional pure-Terraform override for the GitHub webhook HMAC secret bound as GITHUB_WEBHOOK_SECRET. Leave null when configuring the GitHub App via the local `osdi setup` wizard."
  type        = string
  default     = null
  sensitive   = true
  nullable    = true

  validation {
    condition     = var.github_webhook_secret == null ? true : length(trimspace(var.github_webhook_secret)) > 0
    error_message = "github_webhook_secret must be null or a non-empty string."
  }
}

variable "discord_bot_token" {
  description = "Optional pure-Terraform override for the read-only Discord Bot token bound as DISCORD_BOT_TOKEN. Leave null when configuring the Discord Bot Token via the local `osdi setup` wizard."
  type        = string
  default     = null
  sensitive   = true
  nullable    = true

  validation {
    condition     = var.discord_bot_token == null ? true : length(trimspace(var.discord_bot_token)) > 0
    error_message = "discord_bot_token must be null or a non-empty string."
  }
}
