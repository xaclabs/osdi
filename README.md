<div align="center">

<a href="https://osdi.cloud">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-light.svg" />
    <img alt="OSDI — Open-Source Developer Infrastructure" src="docs/assets/hero-light.svg" width="100%" />
  </picture>
</a>

<br />
<br />

# OSDI — Open-Source Developer Infrastructure

[![CI](https://img.shields.io/github/actions/workflow/status/xaclabs/osdi/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/xaclabs/osdi/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/xaclabs/osdi?style=flat-square&color=8B5CF6)](https://github.com/xaclabs/osdi/releases)
[![License](https://img.shields.io/badge/license-MIT-22C55E?style=flat-square)](LICENSE)
[![Go](https://img.shields.io/badge/Go-1.27-00ADD8?style=flat-square&logo=go&logoColor=white)](https://go.dev)

Manage teams and repos in pull requests, unify GitHub and Discord into one public hub, and feed clean context to AI agents.

[![OSDI Cloud (Recommended)](https://img.shields.io/badge/OSDI_Cloud_(Recommended)-Launch_Now_%E2%86%92-FFD23F?style=for-the-badge&logoColor=0D0D0D&labelColor=0D0D0D)](https://app.osdi.cloud)

[OSDI Cloud (Recommended)](https://app.osdi.cloud) · [Website (osdi.cloud)](https://osdi.cloud) · [Live Hub (osdi.xaclabs.dev)](https://osdi.xaclabs.dev) · [Live Config (xaclabs/.osdi)](https://github.com/xaclabs/.osdi) · [Reference](https://osdi.cloud/en/reference)

</div>

---

## Unified Community Hub

One public, searchable hub across GitHub PRs, Issues, Discussions, and Discord — built for both humans and AI coding agents.

<p align="center">
  <a href="https://osdi.xaclabs.dev">
    <img src="docs/assets/screenshot-pulse.png" alt="OSDI Org Pulse and Contribution Heatmap" width="100%" />
  </a>
</p>

## PR-Driven Org Governance

Declare maintainers, teams, repositories, and labels in `<org>/.osdi` YAML. Review every change in pull requests and sync live on push.

<p align="center">
  <a href="https://osdi.xaclabs.dev/governance">
    <img src="docs/assets/screenshot-governance.png" alt="OSDI PR-Driven Organization Governance" width="100%" />
  </a>
</p>

## Verifiable Contributor Proofs

Live contributor dossiers, animated SVG README cards, and browser-verifiable Ed25519 credentials backed by public contribution records.

<p align="center">
  <a href="https://osdi.xaclabs.dev/c/yufeiminds">
    <img src="docs/assets/screenshot-contributor.png" alt="OSDI Verifiable Contributor Credential and Proof" width="100%" />
  </a>
</p>

## Quick Start

**OSDI Cloud (Recommended)** — Zero repo secrets, managed hosting, and free custom domains:

1. Sign in at **[app.osdi.cloud](https://app.osdi.cloud)** and install the read-only GitHub App on your organization.
2. *(Optional)* Initialize `<org>/.osdi` for PR-driven governance:

```bash
osdi init
```

**Self-hosted** — Run your own instance on Cloudflare:

```bash
osdi init --deploy cloudflare && osdi setup
```

## Links

- [OSDI Cloud (Recommended)](https://app.osdi.cloud) — managed multi-tenant workspaces & custom domains
- [Website & Docs](https://osdi.cloud) — guides, deploy walkthrough, and OpenAPI / CLI reference
- [Live Hub (osdi.xaclabs.dev)](https://osdi.xaclabs.dev) — XaC Labs running live on OSDI Cloud
- [Architecture](docs/architecture.md) — system design, data flow, and trust model
- [Contributing](CONTRIBUTING.md) — local workflow, PR expectations, and conventions
- [Security Policy](SECURITY.md) — responsible disclosure and least-privilege model
- [License (MIT)](LICENSE) — © xaclabs
