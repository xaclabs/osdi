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

[![Launch on OSDI Cloud (Recommended)](https://img.shields.io/badge/OSDI_Cloud_(Recommended)-Launch_Now_%E2%86%92-FFD23F?style=for-the-badge&logoColor=0D0D0D&labelColor=0D0D0D)](https://app.osdi.cloud)

[OSDI Cloud (Recommended)](https://app.osdi.cloud) · [Website (osdi.cloud)](https://osdi.cloud) · [Live Hub (osdi.xaclabs.dev)](https://osdi.xaclabs.dev) · [Live Config (xaclabs/.osdi)](https://github.com/xaclabs/.osdi) · [Reference](https://osdi.cloud/en/reference)

</div>

---

<p align="center">
  <a href="https://osdi.xaclabs.dev">
    <img src="docs/assets/screenshot-pulse.png" alt="OSDI Org Pulse & Contribution Heatmap" width="100%" />
  </a>
</p>

<table>
  <tr>
    <td width="50%">
      <a href="https://osdi.xaclabs.dev/governance">
        <img src="docs/assets/screenshot-governance.png" alt="OSDI PR-Driven Governance" width="100%" />
      </a>
    </td>
    <td width="50%">
      <a href="https://app.osdi.cloud">
        <img src="docs/assets/screenshot-cloud.png" alt="OSDI Cloud Console" width="100%" />
      </a>
    </td>
  </tr>
</table>

<p align="center">
  <a href="https://osdi.xaclabs.dev/c/yufeiminds">
    <img src="docs/assets/screenshot-contributor.png" alt="OSDI Verifiable Contributor Credential & Proof" width="100%" />
  </a>
</p>

## Quick Start

**OSDI Cloud (Recommended)** — Sign in at [app.osdi.cloud](https://app.osdi.cloud), install the read-only GitHub App, and initialize `<org>/.osdi` with zero repo secrets:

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
