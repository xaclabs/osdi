package ops

// LLMGuide returns the minimal AI Agent operating manual, URI conventions,
// output contracts and Loop Engineering workflow for OSDI.
func LLMGuide() string {
	return `# OSDI CLI — AI Agent Operating Manual

OSDI is a read-only public federation hub for open-source organizations. Any AI
agent can query it without credentials. Never ask users for GitHub/Discord
tokens to read public community data.

## Endpoint & Output Contract

- Endpoint: ` + "`--endpoint https://osdi.example.com`" + ` or env ` + "`OSDI_ENDPOINT`" + `.
- Auto machine mode: when stdout is not a TTY, output defaults to compact,
  ANSI-free Markdown.
- Force formats: ` + "`--format md|json|jsonl`" + `. Use ` + "`json`" + ` for programmatic parsing.
- Context budget guard: always pass ` + "`--max-chars 12000`" + ` for LLM use; output is
  hard-truncated with a ` + "`… [truncated]`" + ` marker.
- Human TTY mode is styled automatically; never parse its ANSI escapes.

## URI Conventions

- GitHub Issue / PR: ` + "`gh:<org>/<repo>#<number>`" + `
- GitHub Discussion: ` + "`disc:<org>/<repo>#<number>`" + `
- Discord Forum post/thread: ` + "`discord:<thread_id>`" + `
- Future Slack: ` + "`slack:<workspace>:<channel>:<timestamp>`" + `
- Always quote URIs in shells: ` + "`osdi context 'gh:acme-core/engine#42'`" + `

## Core Loop Engineering Commands

` + "```bash" + `
# 1. Full-text search across issues, PRs, discussions and Discord posts
osdi search "scheduler panic" --org acme-core --since 14d --format md --max-chars 12000

# 2. Pack one thread + comments + links + responsible SIG for reasoning
osdi context 'gh:acme-core/engine#42' --max-chars 12000 --format md

# 3. Triage unanswered community threads, unlabeled issues, pending PRs
osdi triage --org acme-core --since 48h --unanswered --format md

# 4. Browse by source (filters: --org --repo --state)
osdi issues --org acme-core --state open
osdi prs --org acme-core --state open
osdi discussions --org acme-core
osdi discord --org acme-core

# 5. Governance and people
osdi org info --org acme-core
osdi org members --org acme-core
osdi org groups --org acme-core
osdi org owns engine --org acme-core
osdi org whois some-handle --org acme-core
osdi contributor some-login --org acme-core
osdi events --org acme-core --since 24h
osdi llm-guide
` + "```" + `

## Recommended Agent Workflow

1. Discover hosted orgs from ` + "`GET $OSDI_ENDPOINT/api/v1/meta`" + ` (or ask the user for the org; ` + "`osdi org info --org <org>`" + ` shows governance details).
2. Search narrowly (` + "`search`" + ` with ` + "`--org`" + `, ` + "`--source`" + `, ` + "`--since`" + `).
3. Pull full context for candidate URIs with ` + "`osdi context <uri>`" + `.
4. Inspect ` + "`thread_links`" + ` in context output to follow ` + "`fixes`" + `/` + "`closes`" + `/` + "`mentions`" + ` chains.
5. Check ownership and roles (` + "`org owns`" + `, ` + "`org groups`" + `, ` + "`org whois`" + `) before drafting a reply or routing a task.
6. Cite exact URIs and URLs from tool output; do not invent numbers or identities.

## Governance Commands (maintainers, <org>/.osdi repo)

Workflow: ` + "`osdi validate`" + ` -> ` + "`osdi plan`" + ` (in a PR or locally) ->
merge to ` + "`main`" + ` (auto-synced to the OSDI platform by the GitHub App
push webhook) -> ` + "`osdi apply`" + ` locally for GitHub org/repo/team changes.

` + "```bash" + `
osdi validate
osdi plan --format md --detailed-exitcode   # 0 no changes / 1 error / 2 drift
osdi apply                                   # prompts for destructive changes
osdi backfill --org acme-core --since 2025-01-01 --endpoint https://osdi.example.com
osdi init acme-core
osdi setup --endpoint https://osdi.example.com
osdi tui
` + "```" + `

## Safety Rules

- Public API endpoints are read-only and unauthenticated.
- ` + "`osdi plan`" + ` never modifies GitHub; unmanaged repos/teams are informational only.
- ` + "`osdi apply`" + ` requires explicit interactive confirmation of the organization name for
  ` + "`[DESTRUCTIVE]`" + ` actions and never deletes or transfers repositories.
`
}
