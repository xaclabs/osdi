# Contributing to OSDI

Thanks for helping improve OSDI. Please keep changes focused, tested, and easy to review.

## Prerequisites

Install [mise](https://mise.jdx.dev/) and bootstrap the exact toolchain and workspace dependencies:

```bash
mise install && mise run install && mise run doctor
```

## Common Tasks

| Command | Purpose |
| --- | --- |
| `mise run dev:demo` | Start the local demo API server with seeded data |
| `mise run dev:web` | Start the Vite web UI dev server |
| `mise run dev:docs` | Start the Astro + Fumadocs docs site |
| `mise run fmt` | Format the repository |
| `mise run lint` | Run linters |
| `mise run check` | Run the full verification suite |
| `mise run build` | Build the web UI, docs site, and `osdi` CLI |
| `mise run codegen` | Export OpenAPI and regenerate Go client types |
| `mise run docs:gen` | Regenerate CLI reference docs |

## Repository Layout

- `packages/shared` — shared TypeScript primitives and JSON canonicalization
- `packages/server` — Cloudflare Worker API, D1 schema, and tests
- `packages/web` — React + Vite management UI
- `packages/docs` — Astro + Fumadocs website and documentation
- `cli/` — Go `osdi` CLI and internal `dx` developer tooling
- `terraform/cloudflare/` — reusable Cloudflare Terraform deployment module
- `actions/` — reusable GitHub Actions
- `examples/dot-osdi/` — example `<org>/.osdi` GitOps configuration

## Pull Request Expectations

- Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages and PR titles.
- Ensure `mise run check` passes locally before opening a PR.
- Include tests for bug fixes and new behavior, and update docs or schema files when interfaces change.
- Never commit secrets, tokens, `.dev.vars`, Terraform state, `.tfvars`, or generated local artifacts.
- Report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md).
