# `<org>/.osdi` Reference Repository (acme-core)

This directory is a complete example of the federated GitOps repository that each GitHub Organization maintains at `<org>/.osdi` (for example `acme-core/.osdi`). It also serves as the Organization Discussions host repository when configured in GitHub Org settings.

Configuration is written in YAML and validated by the OSDI Go CLI. Merging YAML changes to `main` automatically syncs them to the OSDI platform through the installed GitHub App webhook (with a periodic ETag fallback in Cron)—no push workflow or extra secrets are needed. All live changes to GitHub organizations, teams, repositories, and labels remain human-in-the-loop via local `osdi apply`.

## Layout

```text
<org>/.osdi/
├── osdi.yaml                    # Org metadata, OSDI endpoint, repo_defaults, safety switches
├── sources.yaml                 # Read-only external ingestion sources (Discord now, Slack later)
├── members.yaml                 # Org members with cross-platform identities maps
├── groups.yaml                  # Committees, SIGs, WGs, and optional GitHub Team mappings
├── labels.yaml                  # Reusable label sets
├── repos/
│   └── core.yaml                # Repository declarations inheriting organization.repo_defaults
└── .github/workflows/
    ├── osdi-plan.yml            # PR: fork-safe validate + trusted same-repo plan/comment
    └── osdi-drift-check.yml     # Optional weekly drift check (exit code 2 = drift)
```

## File Guide

- **`osdi.yaml`** — Declares `organization` metadata (`github_org: acme-core`) and the nested `repo_defaults` defaults (`label_sets`, feature flags, merge policy). `manage_org_members` and `prune_unmanaged_labels` stay `false` for conservative progressive adoption; flip them on only after the organization is ready for removals/pruning.
- **`sources.yaml`** — Declares read-only external sources using the platform-neutral `space_id` + `channel_id` schema. The Discord forum is linked to `sig-dx` for attribution; the commented Slack block shows the isomorphic extension path.
- **`members.yaml`** — Declares `alice`, `bob`, and `carol` with GitHub logins, org roles, and an extensible `identities` map (Discord IDs shown; add Slack or other platforms later with zero schema break).
- **`groups.yaml`** — Declares `engineering`, `sig-runtime`, `sig-dx`, and `steering-committee`. `engineering` and `sig-runtime` include `github_team` mappings (with `sig-runtime` nested under `engineering`); `sig-dx` and `steering-committee` intentionally omit `github_team`, remaining metadata-only groups.
- **`labels.yaml`** — Declares reusable `standard` label set (inherited by repos through `repo_defaults`) and `sig` label set for SIG triage labels.
- **`repos/core.yaml`** — Declares `engine` and `cli`, both automatically inheriting `organization.repo_defaults` and declaring only their differences, owners, and team permissions. `engine` extends the defaults with the `sig` label set.

## JSON Schema and IDE Integration

Every YAML file begins with a schema directive for the authoritative JSON Schema (Draft 2020-12) at `spec/osdi-config.schema.json`, published at `https://osdi.xaclabs.dev/schemas/osdi-config.schema.json`:

```yaml
# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
```

Editors using the YAML Language Server (VS Code with the Red Hat YAML extension, Neovim with `yamlls`, and similar) use this directive to provide autocomplete, hover documentation, and inline validation for all top-level keys (`organization`, `sources`, `members`, `groups`, `label_sets`, `repos`). Any YAML file may declare any subset of these keys; the CLI merges all `.yaml` and `.yml` files in the repository. Unknown keys are rejected so typos are caught in the editor before CI runs `osdi validate`.

## GitHub Actions Workflows

The workflows call the reusable composite actions from `osdi-dev/osdi/actions/*` (replace with your OSDI repository/tag if you mirror or fork it):

- **`osdi-plan.yml`** runs on `pull_request` affecting `*.yaml` / `*.yml` files:
  - The `validate` job runs only for fork PRs (`github.event.pull_request.head.repo.full_name != github.repository`) and runs `osdi validate` with **no secrets**, making it safe for fork PRs.
  - The `plan` job is limited to same-repository PRs (`github.event.pull_request.head.repo.full_name == github.repository`). It runs `osdi validate` once and then `osdi plan --format md --detailed-exitcode` plus a sticky PR comment.
  - Pass `plan_token: ${{ secrets.OSDI_PLAN_TOKEN }}` (a read-only GitHub organization token) and `comment_token: ${{ github.token }}` (for pull-request comments). Do not fall back to `github.token` for `plan_token`: it lacks org team access and fails with 403.
  - Never replace this with `pull_request_target` + checkout of fork code; that would expose tokens to untrusted PRs. Optionally require a protected Environment with reviewers for the `plan` job.
- **Automatic sync on merge**: no push workflow is needed. When YAML changes are merged to `main` in `<org>/.osdi`, the installed GitHub App delivers a `push` webhook to the OSDI platform. The platform pulls the repository tarball once, merges and validates the YAML, and updates that org's namespace. A periodic ETag-based Cron fallback catches any missed webhook; invalid YAML is rejected and the last valid config is kept. No repository secrets are required outside `OSDI_PLAN_TOKEN`/`OSDI_DRIFT_TOKEN` for read-only plan checks.
- **`osdi-drift-check.yml`** optionally runs weekly (and on demand) with `osdi plan --detailed-exitcode`: `0` means no drift, `1` is an error, and `2` means drift (the job fails when `fail_on_drift` is true). Drift is never fixed in the cloud; maintainers run local `osdi apply`.

Configure the repository secret `OSDI_PLAN_TOKEN` with read-only GitHub organization access. For the drift workflow, configure `OSDI_DRIFT_TOKEN` (it falls back to `OSDI_PLAN_TOKEN`). The plan workflows intentionally do not fall back to `github.token`, which fails with 403 when reading org teams. Before the first tagged CLI release exists, set `version: source` or `go_install_fallback: "true"` on the action so it can install the CLI with `go install`.

## Local Commands

Run these from the root of `<org>/.osdi`:

```bash
# Validate syntax, cross-file references, and schema (no credentials needed)
osdi validate

# Human-readable diff against live GitHub state (0 = clean, 1 = error, 2 = drift)
osdi plan --format md --detailed-exitcode

# Apply changes locally as a maintainer (uses `gh auth token` with admin:org/repo scopes)
osdi apply

# Backfill historical activity into an existing platform (optional)
osdi backfill --org acme-core --since 2025-01-01 --endpoint https://osdi.acme.dev
```
