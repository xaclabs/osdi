output "cloudflare_account_id" {
  description = "Cloudflare account ID that owns the OSDI Worker and D1 database."
  value       = var.cloudflare_account_id
}

output "worker_name" {
  description = "Cloudflare Worker script name for the OSDI instance."
  value       = var.worker_name
}

output "domain" {
  description = "Normalized bare custom hostname for the OSDI instance."
  value       = local.normalized_domain
}

output "d1_database_name" {
  description = "Logical name of the Cloudflare D1 database used by OSDI."
  value       = var.d1_database_name
}

output "d1_database_id" {
  description = "Cloudflare D1 database ID used by the OSDI Worker D1 binding and Wrangler migration commands."
  value       = cloudflare_d1_database.osdi.id
}

output "public_url" {
  description = "Public HTTPS origin of this OSDI instance."
  value       = local.public_url
}

output "osdi_config_json" {
  description = "Single JSON payload for the OSDI_CONFIG Worker plain-text binding (site_name, public_url, deduplicated lowercased orgs, events)."
  value       = local.osdi_config_json
}

output "admin_token" {
  description = "Admin Bearer token for local osdi setup, osdi backfill, and internal admin endpoints, either supplied via var.admin_token or auto-generated."
  value       = local.admin_token
  sensitive   = true
}

output "master_key" {
  description = "Base64-encoded 32-byte AES-256-GCM master key for OSDI_MASTER_KEY, either supplied via var.master_key or auto-generated."
  value       = local.master_key
  sensitive   = true
}

output "migrations_dir" {
  description = "Absolute path to the bundled D1 migrations directory inside bundle_dir."
  value       = abspath("${local.bundle_dir}/migrations")
}

output "d1_wrangler_config" {
  description = "Non-secret Wrangler TOML snippet for running `wrangler d1 migrations apply <db> --remote -c .d1.wrangler.toml`."
  value       = <<-EOT
    name = ${jsonencode(var.worker_name)}
    compatibility_date = ${jsonencode(var.compatibility_date)}

    [[d1_databases]]
    binding = "DB"
    database_name = ${jsonencode(var.d1_database_name)}
    database_id = ${jsonencode(cloudflare_d1_database.osdi.id)}
    migrations_dir = ${jsonencode(abspath("${local.bundle_dir}/migrations"))}
  EOT
}
