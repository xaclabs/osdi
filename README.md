# OSDI — Open-Source Developer Infrastructure

[![CI](https://img.shields.io/github/actions/workflow/status/xaclabs/osdi/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/xaclabs/osdi/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xaclabs/osdi?style=flat-square&color=8B5CF6)](https://github.com/xaclabs/osdi/releases)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.27-00ADD8?style=flat-square&logo=go&logoColor=white)](https://go.dev)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Free%20Tier-FF702D?style=flat-square&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)

Git-governed org config, unified community search, and verifiable contributor credentials.

[Website (osdi.xaclabs.dev)](https://osdi.xaclabs.dev) · [Live Platform (contrib.xaclabs.dev)](https://contrib.xaclabs.dev) · [Live Config (xaclabs/.osdi)](https://github.com/xaclabs/.osdi) · [API & CLI Reference](https://osdi.xaclabs.dev/en/reference)

## Pillars

| | |
| --- | --- |
| **PR-driven governance** | Declare teams, repos, labels, and roles in `<org>/.osdi` YAML. Review diffs in PRs; apply locally with human confirmation via `osdi apply`. |
| **Unified hub for humans & AI** | Indexes public GitHub Issues, PRs, Discussions, and Discord forums; auto-syncs `.osdi` on push; exposes a fast read-only CLI (`osdi search`, `context`, `triage`, `llm-guide`) for AI coding agents. |
| **Verifiable contributor credentials** | Live contribution profiles, animated Neo-Brutalist SVG README cards (`light`/`dark`), and browser-verifiable Ed25519 proofs. |

## Quick Start

Self-host on the Cloudflare free tier with two commands — zero R2 bucket, zero credit card, and zero secrets in Terraform state or D1:

```bash
# 1. Interactive form: generates public repo files (YAML, mise.toml,
#    workflows, optional infra/ with default local state)
osdi init
# 2. Guided wizard: toolchain + Cloudflare values + Terraform apply +
#    D1 migrations + read-only GitHub App + Ed25519 key + optional Discord,
#    pushing all secrets atomically to Cloudflare Worker Secrets
osdi setup
```

`osdi setup` lets you choose Self-hosted, OSDI Cloud, or Custom, installs the pinned toolchain via `mise`, collects `zone_id`, `cloudflare_account_id`, and a disposable 3-permission Cloudflare API Token, runs `terraform apply`, applies D1 migrations with `cf`, registers the read-only GitHub App, generates the Ed25519 keypair, optionally connects a Discord bot, and pushes all secrets atomically to Cloudflare Worker Secrets — every check is printed as it runs. Default local Terraform state works out of the box; teams can migrate to HCP Terraform or R2/S3 anytime later. Prefer running the provisioning steps yourself? Use the escape hatches `mise run apply` and `mise run migrate`.

Full walkthrough and multi-org federation: [osdi.xaclabs.dev/en/deploy](https://osdi.xaclabs.dev/en/deploy).

## CLI Snapshot

```bash
osdi apply                          # plan and apply org governance locally
osdi search "timeout" --format md   # unified community search
osdi context 'gh:acme/core#42'      # thread context for AI agents
osdi triage --format md             # prioritized triage queue
osdi llm-guide                      # guidance for coding agents
```

## Repository Structure

| Path | Purpose |
| --- | --- |
| `packages/server` | Cloudflare Worker API, OpenAPI 3.1 contract, D1 + FTS5 search |
| `packages/web` | OSDI Platform UI — org overview, governance, explore, contributor proofs |
| `packages/docs` | Website and documentation (Astro + Fumadocs) |
| `packages/shared` | Shared JSON normalization and Ed25519 verification primitives |
| `cli/` | Go CLI — `osdi` governance, search, context, triage, and setup |
| `terraform/cloudflare/` | Reusable Cloudflare deployment module |
| `actions/` | Reusable GitHub Actions (PR governance plan) |
| `examples/dot-osdi/` | Reference `<org>/.osdi` YAML and JSON Schema example |

## Local Development

```bash
mise install && mise run install
mise run dev:demo   # local API + seeded demo data (:8787)
mise run dev:web    # OSDI Platform UI (:5173)
mise run dev:docs   # Website & Reference (:4321)
```

Running checks: `mise run fmt`, `mise run lint`, `mise run check`.

Before opening a PR, run `mise run check` and keep commits focused. See [CONTRIBUTING.md](CONTRIBUTING.md) for conventions and review expectations.

## Links & License

- [Architecture](docs/architecture.md) — system design, data flow, and trust model
- [Contributing](CONTRIBUTING.md) — local workflow, PR expectations, and conventions
- [Security Policy](SECURITY.md) — responsible disclosure and least-privilege model
- [License (MIT)](LICENSE)

© xaclabs. Released under the MIT License.
