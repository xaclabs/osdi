import { useState } from 'react';
import { getContent, type Lang } from '../i18n/content';

interface Props {
  lang: Lang;
}

const FILES: Record<string, string> = {
  'osdi.yaml': `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
# OSDI organization configuration.

organization:
  github_org: acme-core
  display_name: Acme Core
  description: Core runtime and infrastructure
  website: https://acme.dev
  osdi_endpoint: https://osdi.acme.dev
  discussion_repo: .osdi

  # Progressive adoption safety switches.
  manage_org_members: false      # never remove/demote until enabled
  prune_unmanaged_labels: false  # keep existing repo labels untouched

  repo_defaults:
    label_sets:
      - standard
    has_issues: true
    has_discussions: false
    has_wiki: false
    allow_squash_merge: true
    allow_merge_commit: false
    delete_branch_on_merge: true`,
  'members.yaml': `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
# GitHub is the primary governance identity; other platforms bind via identities.

members:
  alice:
    name: Alice Chen
    github: alice-gh
    org_role: owner          # owner | member | emeritus
    bio: Runtime lead
    identities:
      discord: "987654321098765432"
      # slack: "U01234567"   # future platforms, zero schema changes

  bob:
    name: Bob Martinez
    github: bob-gh
    org_role: member
    bio: Scheduler maintainer
    identities:
      discord: "876543210987654321"

  carol:
    name: Carol Singh
    github: carol-gh
    org_role: member
    bio: Runtime engineer
    identities:
      discord: "765432109876543210"`,
  'groups.yaml': `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
# Organizational groups and optional GitHub Team mappings.

groups:
  engineering:
    kind: team               # committee | sig | wg | team
    description: Engineering leadership
    leads: [alice]
    members: [bob, carol]
    github_team:
      slug: engineering
      privacy: closed        # closed | secret

  sig-runtime:
    kind: sig
    description: Core runtime and scheduler
    leads: [alice]
    members: [bob, carol]
    # Declaring github_team puts this group under GitHub Team plan/apply.
    github_team:
      slug: sig-runtime
      privacy: closed
      parent_team: engineering

  sig-dx:
    kind: sig
    description: Developer experience and community support
    leads: [carol]
    members: [bob]
    # No github_team: metadata-only group for ownership and attribution.

  steering-committee:
    kind: committee
    description: Cross-project technical steering
    leads: [alice]
    members: [bob, carol]`,
  'labels.yaml': `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
# Reusable label sets referenced by repo_defaults or individual repositories.

label_sets:
  standard:
    bug:
      color: "d73a4a"
      description: Something isn't working
    enhancement:
      color: "a2eeef"
      description: New feature or request
    good-first-issue:
      color: "7057ff"
      description: Good for newcomers

  sig:
    sig/runtime:
      color: "1d76db"
      description: Core runtime and scheduler
    sig/dx:
      color: "0e8a16"
      description: Developer experience and community support
    sig/security:
      color: "b60205"
      description: Security and disclosure`,
  'sources.yaml': `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
# Read-only external sources. Uniform space_id + channel_id across platforms.

sources:
  - provider: discord
    name: help-and-feedback
    space_id: "123456789012345678"   # Discord Guild ID
    channel_id: "234567890123456789" # Forum / channel ID
    kind: forum                      # forum | channel
    group: sig-dx                    # logical group for attribution

# Future Slack source (same shape, no breaking changes):
# - provider: slack
#   name: dev-support
#   space_id: "T01234567"
#   channel_id: "C09876543"
#   kind: channel
#   group: sig-runtime`,
  'repos/core.yaml': `# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json
# Repositories inherit organization.repo_defaults and declare only differences.

repos:
  engine:
    description: Core execution engine
    homepage: https://acme.dev/engine
    topics: [go, runtime]
    archived: false
    owners: [sig-runtime]
    label_sets:          # extend the standard default labels
      - standard
      - sig
    team_permissions:
      sig-runtime: maintain  # pull | triage | push | maintain | admin

  cli:
    description: OSDI command-line interface
    homepage: https://acme.dev/cli
    topics: [go, cli]
    archived: false
    owners: [sig-dx]
    team_permissions:
      engineering: push`,
};

export default function YamlExplorer({ lang }: Props) {
  const t = getContent(lang).governance;
  const files = t.yamlFiles;
  const [active, setActive] = useState(files[0].name);
  const [copied, setCopied] = useState(false);
  const snippet = FILES[active] ?? '';
  const lines = snippet.split('\n');
  const numberedLines = lines.map((line, index) => ({
    line,
    lineNumber: index + 1,
    key: `${active}-${index}-${line}`,
  }));

  async function copyFile() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <div className="neo-card overflow-hidden" style={{ boxShadow: '6px 6px 0 var(--shadow)' }}>
      <div
        className="flex flex-wrap items-stretch border-b-2 border-line bg-surface"
        role="tablist"
        aria-label={t.yamlExplorer.filesLabel}
      >
        {files.map((file) => {
          const isActive = file.name === active;
          return (
            <button
              key={file.name}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => {
                setActive(file.name);
                setCopied(false);
              }}
              className={`border-line px-3 py-2.5 text-left transition-colors ${
                isActive
                  ? 'bg-ink text-paper'
                  : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
              }`}
            >
              <span className="block font-mono text-[0.74rem] font-bold">{file.name}</span>
              <span
                className={`mt-0.5 block text-[0.65rem] ${
                  isActive ? 'text-paper/70' : 'text-ink-muted'
                }`}
              >
                {file.short}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-4 py-2.5">
        <p className="max-w-2xl text-xs leading-relaxed text-ink">
          {t.yamlExplorer.fileNotes[active] ?? ''}
        </p>
        <button type="button" onClick={copyFile} className="neo-btn neo-btn-sm bg-surface">
          {copied ? `✓ ${t.yamlExplorer.copied}` : t.yamlExplorer.copy}
        </button>
      </div>

      <div
        className="overflow-x-auto px-4 py-4 font-mono text-[0.74rem] leading-[1.65]"
        style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
      >
        <pre className="min-w-max">
          {numberedLines.map(({ line, lineNumber, key }) => {
            const isComment = line.trimStart().startsWith('#');
            return (
              <div key={key} className="flex">
                <span className="w-9 shrink-0 select-none pr-3 text-right text-[#9ca3af]">
                  {lineNumber}
                </span>
                <span className={isComment ? 'text-[#9ca3af]' : 'text-[#f3f4f6]'}>
                  {line || ' '}
                </span>
              </div>
            );
          })}
        </pre>
      </div>
    </div>
  );
}
