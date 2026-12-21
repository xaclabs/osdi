# Security Policy

## Supported Versions

Security updates are applied to the `main` branch and the latest `v0.x` release.

## Reporting a Vulnerability

Do **not** open a public issue for security problems. Report them privately using
[GitHub Security Advisories](https://github.com/xaclabs/osdi/security/advisories/new).
Please include reproduction steps, impact, and any relevant logs with secrets redacted.

## Security Boundaries

- OSDI cloud services hold only a read-only Public GitHub App identity and never write to GitHub on your behalf.
- Private repositories are ignored and filtered out by design; they are not collected, indexed, or exposed.
- All mutating GitHub operations run locally through `osdi apply` with human-in-the-loop TTY confirmation.
- `osdi setup` runs a local loopback flow on `127.0.0.1` to bootstrap GitHub App and Discord credentials.
- No Cloudflare secrets or production credentials live in this public repository or its GitHub Actions.
