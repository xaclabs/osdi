export type Lang = 'en' | 'zh';

export const LANGS: Lang[] = ['en', 'zh'];

export function isLang(value: string | undefined | null): value is Lang {
  return value === 'en' || value === 'zh';
}

export interface NavCopy {
  governance: string;
  insights: string;
  deploy: string;
  reference: string;
  brand: string;
  github: string;
  themeToggle: string;
  switchLanguage: string;
  skipToContent: string;
}

export interface FooterCopy {
  blurb: string;
  hub: string;
  repo: string;
  brand: string;
  schema: string;
  labs: string;
  copyright: string;
  built: string;
}

export interface HomeOutcome {
  title: string;
  body: string;
  accent: 'violet' | 'coral' | 'lilac' | 'green';
  icon: 'git' | 'search' | 'badge';
}

export interface TrustItem {
  title: string;
  body: string;
}

export interface DogfoodCard {
  badge: string;
  title: string;
  body: string;
  href: string;
  cta: string;
}

export interface TerminalTabCopy {
  id: 'plan' | 'search' | 'contributor';
  label: string;
  caption: string;
  command: string;
  output: string;
}

export interface HomeCopy {
  metaTitle: string;
  metaDescription: string;
  kicker: string;
  title: string;
  titleAccent: string;
  subtitle: string;
  heroChips: string[];
  primaryCta: string;
  secondaryCta: string;
  terminal: {
    title: string;
    caption: string;
    tabsLabel: string;
    copy: string;
    copied: string;
    tabs: TerminalTabCopy[];
    footnote: string;
  };
  outcomesKicker: string;
  outcomesTitle: string;
  outcomes: HomeOutcome[];
  trustKicker: string;
  trustTitle: string;
  trust: TrustItem[];
  dogfoodKicker: string;
  dogfoodTitle: string;
  dogfoodBody: string;
  dogfoodCards: DogfoodCard[];
  dogfoodPrimary: string;
  dogfoodSecondary: string;
}

export interface StageCopy {
  step: string;
  title: string;
  body: string;
  badge: string;
}

export interface SwitchCopy {
  key: string;
  value: string;
  title: string;
  body: string;
}

export interface GovernanceCopy {
  metaTitle: string;
  metaDescription: string;
  kicker: string;
  title: string;
  subtitle: string;
  workflowKicker: string;
  workflowTitle: string;
  stages: StageCopy[];
  yamlKicker: string;
  yamlTitle: string;
  yamlBody: string;
  yamlSchemaNote: string;
  yamlSchemaLine: string;
  yamlSchemaLink: string;
  yamlExplorer: {
    filesLabel: string;
    fileNotes: Record<string, string>;
    copy: string;
    copied: string;
    schemaBadge: string;
  };
  yamlFiles: { name: string; short: string }[];
  federationKicker: string;
  federationTitle: string;
  federationBody: string;
  federationHubBadge: string;
  federationHub: string;
  federationHubDesc: string;
  federationHubTags: string[];
  federationRepoBadge: string;
  federationOrgs: { name: string; repo: string; meta: string }[];
  federationPoints: string[];
  adoptionKicker: string;
  adoptionTitle: string;
  adoptionBody: string;
  switches: SwitchCopy[];
  adoptionFootnote: string;
}

export interface AiTabCopy {
  id: 'search' | 'context' | 'triage' | 'llm-guide';
  label: string;
  caption: string;
  command: string;
  humanOutput: string;
  aiOutput: string;
  aiFormat: string;
  note: string;
}

export interface InsightsCopy {
  metaTitle: string;
  metaDescription: string;
  kicker: string;
  title: string;
  subtitle: string;
  partATag: string;
  partATitle: string;
  partABody: string;
  pulseTitle: string;
  pulseBody: string;
  pulseStats: { label: string; value: string }[];
  directoryTitle: string;
  directoryBody: string;
  directoryHeaders: { group: string; lead: string; scope: string; channel: string };
  directoryRows: { group: string; lead: string; scope: string; channel: string }[];
  threadsTitle: string;
  threadsBody: string;
  threadsParts: { discord: string; issue: string; pr: string };
  threadsNote: string;
  contributorTitle: string;
  contributorBody: string;
  contributorCard: {
    login: string;
    org: string;
    prs: string;
    reviews: string;
    answers: string;
    role: string;
  };
  contributorSnippet: string;
  contributorCopy: string;
  contributorCopied: string;
  contributorNote: string;
  partBTag: string;
  partBTitle: string;
  partBBody: string;
  aiDemo: {
    humanLabel: string;
    aiLabel: string;
    copy: string;
    copied: string;
    budgetLabel: string;
    tabs: AiTabCopy[];
    footnote: string;
  };
}

export interface DeployStepCopy {
  step: string;
  title: string;
  body: string;
  commandLabel: string;
  command: string;
  extraLabel?: string;
  extra?: string;
  note?: string;
  noteLink?: { label: string; href: string };
}

export interface DeployCopy {
  metaTitle: string;
  metaDescription: string;
  kicker: string;
  title: string;
  subtitle: string;
  prereqTitle: string;
  prereqs: string[];
  guide: {
    install: {
      label: string;
      title: string;
      miseTab: string;
      miseCode: string;
      binaryTab: string;
      binaryBody: string;
      binaryLinkLabel: string;
      binaryLink: string;
    };
    scenarioLabel: string;
    scenarioSelf: string;
    scenarioSelfHint: string;
    scenarioJoin: string;
    scenarioJoinHint: string;
    stepOf: string;
    copy: string;
    copied: string;
    expandDetails: string;
    steps: DeployStepCopy[];
    setupTable: {
      title: string;
      columns: { input: string; where: string; notes: string };
      rows: {
        input: string;
        where?: string;
        whereLink?: { label: string; href: string };
        notes: string;
      }[];
    };
    pipeline: {
      title: string;
      stages: string[];
    };
    joinAdminTitle: string;
    joinAdminStep: DeployStepCopy;
    joinOrgTitle: string;
    joinSteps: DeployStepCopy[];
    day2Title: string;
    day2: { title: string; body: string; code?: string }[];
    footnote: string;
  };
}

export interface BrandCopy {
  metaTitle: string;
  metaDescription: string;
  kicker: string;
  title: string;
  subtitle: string;
  tokensKicker: string;
  tokensTitle: string;
  tokensBody: string;
  tokens: { token: string; cssVar: string; light: string; dark: string; usage: string }[];
  markKicker: string;
  markTitle: string;
  markBody: string;
  markNote: string;
  typeKicker: string;
  typeTitle: string;
  typeBody: string;
  typeSpecimens: { name: string; sample: string; note: string }[];
  primitivesKicker: string;
  primitivesTitle: string;
  primitivesBody: string;
  btnPrimary: string;
  btnViolet: string;
  btnCoral: string;
  btnGreen: string;
  buttonsLabel: string;
  chipInputLabel: string;
  cardCodeLabel: string;
  sampleInputLabel: string;
  wordmarkLabel: string;
  cardSpecimenTitle: string;
  cardSpecimenBody: string;
  chipSample: string;
  inputPlaceholder: string;
  codeSample: string;
  rulesKicker: string;
  rulesTitle: string;
  rules: string[];
  footerNote: string;
}

export interface ReferenceLandingCopy {
  kicker: string;
  title: string;
  titleAccent: string;
  subtitle: string;
  endpointsChip: string;
  commandsChip: string;
  apiCard: {
    badge: string;
    title: string;
    body: string;
    endpointCount: string;
    playground: string;
    baseHint: string;
    sample: string;
    cta: string;
  };
  cliCard: {
    badge: string;
    title: string;
    body: string;
    commandCount: string;
    playground: string;
    builderHint: string;
    sample: string;
    cta: string;
  };
  schemaStrip: {
    label: string;
    title: string;
    body: string;
    cta: string;
  };
  quickLabel: string;
  quickApiLabel: string;
  quickCliLabel: string;
}

export interface ApiPlaygroundCopy {
  title: string;
  subtitle: string;
  baseLabel: string;
  presetOpen: string;
  presetLocal: string;
  customLabel: string;
  baseFromQuery: string;
  pathParamsLabel: string;
  queryParamsLabel: string;
  noParams: string;
  required: string;
  optional: string;
  examplesLabel: string;
  tabCurl: string;
  tabFetch: string;
  tabCli: string;
  copy: string;
  copied: string;
  requestUrl: string;
  send: string;
  sending: string;
  response: string;
  empty: string;
  error: string;
  preview: string;
  raw: string;
  note: string;
  typeLabel: string;
  defaultLabel: string;
}

export interface CliPlaygroundCopy {
  title: string;
  subtitle: string;
  argsLabel: string;
  flagsLabel: string;
  noArgs: string;
  noFlags: string;
  formatLabel: string;
  maxCharsLabel: string;
  maxCharsPlaceholder: string;
  baseLabel: string;
  presetOpen: string;
  presetLocal: string;
  presetCustom: string;
  presetDemo: string;
  customBasePlaceholder: string;
  demoHint: string;
  baseFromQuery: string;
  commandPreview: string;
  run: string;
  running: string;
  simulate: string;
  sampleOutput: string;
  liveOutput: string;
  simulatedOutput: string;
  terminal: string;
  empty: string;
  copyCommand: string;
  copyOutput: string;
  copied: string;
  budgetLabel: string;
  budgetOff: string;
  chars: string;
  budgetOver: string;
  offlineHint: string;
  errorHint: string;
  mappingLabel: string;
  unmapped: string;
  safety: {
    readOnly: string;
    localWrite: string;
    humanConfirmed: string;
  };
  inherited: string;
  defaultLabel: string;
  requiredLabel: string;
  optionalLabel: string;
  sandboxNote: string;
  liveNote: string;
}

export interface ReferenceCopy {
  metaIndexTitle: string;
  metaIndexDescription: string;
  sidebarTitle: string;
  sidebarOverview: string;
  tocTitle: string;
  schemaLink: string;
  englishNotice: string;
  missingCliTitle: string;
  missingCliBody: string;
  notFoundTitle: string;
  notFoundBody: string;
  apiTab: string;
  cliTab: string;
  backToReference: string;
  apiOverview: string;
  cliOverview: string;
  landing: ReferenceLandingCopy;
  apiPlayground: ApiPlaygroundCopy;
  cliPlayground: CliPlaygroundCopy;
}

export interface SiteContent {
  nav: NavCopy;
  footer: FooterCopy;
  home: HomeCopy;
  governance: GovernanceCopy;
  insights: InsightsCopy;
  deploy: DeployCopy;
  brand: BrandCopy;
  reference: ReferenceCopy;
}

const en: SiteContent = {
  nav: {
    governance: 'Governance',
    insights: 'Insights & AI',
    deploy: 'Deploy',
    reference: 'Reference',
    brand: 'Brand',
    github: 'GitHub',
    themeToggle: 'Toggle dark mode',
    switchLanguage: 'Switch language',
    skipToContent: 'Skip to content',
  },
  footer: {
    blurb:
      'Git-governed org config, unified community search, and verifiable contributor profiles.',
    hub: 'Live Platform · contrib.xaclabs.dev',
    repo: 'xaclabs/.osdi on GitHub',
    brand: 'Brand',
    schema: 'Config JSON Schema',
    labs: 'XaC Labs',
    copyright: 'OSDI — Open-Source Developer Infrastructure.',
    built: 'MIT licensed · Built by XaC Labs',
  },
  home: {
    metaTitle: 'OSDI — Open-Source Developer Infrastructure',
    metaDescription:
      'Manage your GitHub org in pull requests, unify GitHub and Discord into one searchable hub, and give contributors verifiable profiles.',
    kicker: 'Open-Source Developer Infrastructure',
    title: 'Run your open-source org',
    titleAccent: 'like a product.',
    subtitle:
      'Manage teams and repos in pull requests, unify GitHub and Discord into one public hub, and feed clean context to AI agents.',
    heroChips: ['Self-hosted & free', 'Read-only cloud', 'Open source (MIT)'],
    primaryCta: 'Deploy Your Org',
    secondaryCta: 'Live Demo',
    terminal: {
      title: 'osdi',
      caption: 'Preview real CLI output.',
      tabsLabel: 'CLI preview tabs',
      copy: 'copy',
      copied: 'copied',
      tabs: [
        {
          id: 'plan',
          label: 'osdi plan',
          caption: 'Preview org changes before applying locally',
          command: 'osdi plan',
          output: `+ team   sig-runtime  create (parent: engineering)
~ team   engineering  add carol as maintainer
~ repo   engine       grant sig-runtime: maintain
+ label  sig/runtime  create on engine, cli
- member legacy-bot   protected (not removed)

Plan: 2 create, 2 update, 1 protected. Run \`osdi apply\`.`,
        },
        {
          id: 'search',
          label: 'osdi search',
          caption: 'Search GitHub and Discord in one command',
          command: 'osdi search "scheduler timeout" --since 14d',
          output: `3 results across GitHub & Discord (0.08s)

1. [issue · open]  engine#42  Scheduler timeout under burst load
   linked → Discord #help, PR #58
2. [discord · solved]  #help  Timeout with 200+ queued jobs?
3. [pr · review]  engine#58  fix: bound scheduler retry window`,
        },
        {
          id: 'contributor',
          label: 'osdi contributor',
          caption: 'Summarize real community contributions',
          command: 'osdi contributor alice-gh',
          output: `alice-gh · Alice Chen  (owner · lead of sig-runtime)
47 merged PRs · 63 reviews · 31 helpful answers

Recent PRs:
  #58  fix: bound scheduler retry window
  #51  feat: expose queue depth in pulse

Profile: https://contrib.xaclabs.dev/c/alice-gh`,
        },
      ],
      footnote: 'Works in your terminal and in AI agents via --format md or jsonl.',
    },
    outcomesKicker: 'What you get',
    outcomesTitle: 'Less admin work. Clearer community signal.',
    outcomes: [
      {
        title: 'Org governance in Git',
        body: 'Define teams, repos, labels, and roles in readable YAML. Review changes in pull requests, then apply locally with one confirmation.',
        accent: 'violet',
        icon: 'git',
      },
      {
        title: 'One search for humans & AI',
        body: 'GitHub Issues, PRs, Discussions, and Discord forums in one place—browsable on the web and queryable by AI coding agents.',
        accent: 'coral',
        icon: 'search',
      },
      {
        title: 'Verifiable contributor profiles',
        body: 'Turn merged PRs, reviews, and community answers into a live profile page and an embeddable README badge anyone can verify.',
        accent: 'green',
        icon: 'badge',
      },
    ],
    trustKicker: 'Built for peace of mind',
    trustTitle: 'Free to run. Safe by default.',
    trust: [
      {
        title: 'Free on your own Cloudflare',
        body: 'Runs inside the Cloudflare free tier—no hosting fees and no vendor lock-in.',
      },
      {
        title: 'Public & read-only cloud',
        body: 'Only indexes public community activity. Private repos are ignored automatically.',
      },
      {
        title: 'Humans approve every write',
        body: 'The cloud never modifies GitHub. Only a maintainer running osdi apply locally can.',
      },
    ],
    dogfoodKicker: 'Running in production',
    dogfoodTitle: 'Explore a live instance first.',
    dogfoodBody:
      'XaC Labs runs OSDI on itself. Browse our public platform or inspect the repository that configures it.',
    dogfoodCards: [
      {
        badge: 'Live platform',
        title: 'contrib.xaclabs.dev',
        body: 'Live pulse, unified search, and verifiable contributor profiles.',
        href: 'https://contrib.xaclabs.dev',
        cta: 'Open platform',
      },
      {
        badge: 'Config repo',
        title: 'xaclabs/.osdi',
        body: 'The live YAML config and workflows powering our org.',
        href: 'https://github.com/xaclabs/.osdi',
        cta: 'View on GitHub',
      },
    ],
    dogfoodPrimary: 'Deploy Your Org',
    dogfoodSecondary: 'Technical Reference',
  },
  governance: {
    metaTitle: 'Governance · OSDI',
    metaDescription:
      'Manage GitHub teams, repos, labels, and roles in YAML pull requests with automatic plan diffs and human-confirmed local apply.',
    kicker: 'GitOps for communities',
    title: 'Governance in pull requests.',
    subtitle:
      'Describe your org in plain YAML, review diffs in PRs, and apply changes locally with explicit confirmation.',
    workflowKicker: 'How it works',
    workflowTitle: 'Four steps from PR to GitHub.',
    stages: [
      {
        step: '01',
        title: 'Edit YAML in a PR',
        body: 'Update members, groups, labels, or repos as code—no clicking through settings pages.',
        badge: 'git diff',
      },
      {
        step: '02',
        title: 'Review the plan',
        body: 'GitHub Actions posts an exact summary of additions, updates, and protected items.',
        badge: 'osdi plan',
      },
      {
        step: '03',
        title: 'Merge to auto-sync',
        body: 'Merging to main updates your public platform automatically—no push workflow or secrets needed.',
        badge: 'auto sync',
      },
      {
        step: '04',
        title: 'Confirm & apply locally',
        body: 'Run osdi apply on your machine to preview once more and apply changes to GitHub.',
        badge: 'osdi apply',
      },
    ],
    yamlKicker: 'Readable config',
    yamlTitle: 'Modular YAML you can read in minutes.',
    yamlBody:
      'One focused file per concern, backed by JSON Schema autocomplete so typos are caught in your editor.',
    yamlSchemaNote: 'Add one header line for instant editor autocomplete and validation:',
    yamlSchemaLine:
      '# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json',
    yamlSchemaLink: 'Download JSON Schema',
    yamlExplorer: {
      filesLabel: 'Governance YAML files',
      fileNotes: {
        'osdi.yaml': 'Org info, shared repo defaults, and safety toggles.',
        'members.yaml': 'Members, org roles, and optional Discord identities.',
        'groups.yaml': 'Committees, SIGs, and optional GitHub Team mappings.',
        'labels.yaml': 'Reusable label sets shared across repositories.',
        'sources.yaml': 'Read-only community channels such as Discord forums.',
        'repos/core.yaml': 'Per-repo overrides that inherit org defaults.',
      },
      copy: 'Copy',
      copied: 'Copied!',
      schemaBadge: 'Strict schema validation',
    },
    yamlFiles: [
      { name: 'osdi.yaml', short: 'Org & defaults' },
      { name: 'members.yaml', short: 'People & roles' },
      { name: 'groups.yaml', short: 'Teams & SIGs' },
      { name: 'labels.yaml', short: 'Label sets' },
      { name: 'sources.yaml', short: 'Community sources' },
      { name: 'repos/core.yaml', short: 'Repositories' },
    ],
    federationKicker: 'Multi-org federation',
    federationTitle: 'One platform, many autonomous orgs.',
    federationBody:
      'Host multiple GitHub orgs on a single deployment. Each org keeps its own .osdi repo and release pace.',
    federationHubBadge: '1 shared platform',
    federationHub: 'OSDI Platform',
    federationHubDesc: 'Unified search · pulse · contributor profiles',
    federationHubTags: ['Shared search', 'Unified profiles', 'Zero extra infra'],
    federationRepoBadge: 'independent repo',
    federationOrgs: [
      { name: 'Org A', repo: 'org-a/.osdi', meta: 'own maintainers' },
      { name: 'Org B', repo: 'org-b/.osdi', meta: 'own cadence' },
      { name: 'Org C', repo: 'org-c/.osdi', meta: 'own labels' },
    ],
    federationPoints: [
      'Each org owns only its own config repo',
      'Contributors get one unified profile across orgs',
      'Joining an existing platform needs zero new infrastructure',
    ],
    adoptionKicker: 'Safe adoption',
    adoptionTitle: 'Adopt gradually. Delete nothing by accident.',
    adoptionBody: 'Destructive actions stay off by default until your config matches reality.',
    switches: [
      {
        key: 'manage_org_members',
        value: 'false',
        title: 'Never remove existing members by accident',
        body: 'Existing org members stay untouched while you build out your roster.',
      },
      {
        key: 'prune_unmanaged_labels',
        value: 'false',
        title: 'Keep existing repository labels',
        body: 'Extra labels already on GitHub are preserved until you explicitly enable cleanup.',
      },
    ],
    adoptionFootnote: 'Start safely with teams and labels—zero destructive changes required.',
  },
  insights: {
    metaTitle: 'Insights & AI · OSDI',
    metaDescription:
      'Community pulse, governance directory, linked discussions, verifiable contributor profiles, and an AI-ready CLI.',
    kicker: 'Insights & AI',
    title: 'Make community work visible and searchable.',
    subtitle:
      'One public platform for maintainers and newcomers, plus a fast CLI for AI coding agents.',
    partATag: 'For maintainers & community',
    partATitle: 'A public hub people actually use.',
    partABody:
      'Activity pulse, org structure, cross-platform discussions, and contributor profiles—always up to date.',
    pulseTitle: 'Org Pulse',
    pulseBody:
      'Track merged PRs, active discussions, releases, and response times—spot unanswered threads early.',
    pulseStats: [
      { label: 'Merged PRs', value: '128' },
      { label: 'Active threads', value: '46' },
      { label: 'Median first reply', value: '3.2h' },
    ],
    directoryTitle: 'Governance Directory',
    directoryBody:
      'See who leads each SIG, which repos they own, and where to reach them—on one page.',
    directoryHeaders: { group: 'Group', lead: 'Lead', scope: 'Owns', channel: 'Channel' },
    directoryRows: [
      { group: 'sig-runtime', lead: 'alice', scope: 'engine, scheduler', channel: '#runtime' },
      { group: 'sig-dx', lead: 'carol', scope: 'cli, docs', channel: '#help' },
      { group: 'steering', lead: 'alice', scope: 'cross-project', channel: 'Discussions' },
    ],
    threadsTitle: 'Linked Discussions',
    threadsBody:
      'Connect a Discord question, the GitHub issue it became, and the PR that solved it.',
    threadsParts: { discord: 'Discord #help', issue: 'GitHub Issue #42', pr: 'PR #58' },
    threadsNote: 'Links between Discord, issues, and PRs are connected automatically.',
    contributorTitle: 'Contributor Profiles & README Cards',
    contributorBody:
      'Every contributor gets a live page with PRs, reviews, answers, and official roles—plus a live SVG badge.',
    contributorCard: {
      login: 'alice-gh',
      org: 'acme-core · owner',
      prs: '47 merged PRs',
      reviews: '63 reviews',
      answers: '31 helpful answers',
      role: 'lead · sig-runtime',
    },
    contributorSnippet: '![OSDI Contributor Card](https://contrib.xaclabs.dev/c/<login>/card.svg)',
    contributorCopy: 'Copy',
    contributorCopied: 'Copied!',
    contributorNote:
      'Every profile includes a signed proof that anyone can verify directly in the browser.',
    partBTag: 'For AI coding agents',
    partBTitle: 'Built for AI agent workflows.',
    partBBody:
      'Give coding agents clean Markdown or JSONL context with strict --max-chars budgets—using the exact same read-only CLI.',
    aiDemo: {
      humanLabel: 'Terminal',
      aiLabel: 'AI format',
      copy: 'Copy',
      copied: 'Copied!',
      budgetLabel: 'Size',
      tabs: [
        {
          id: 'search',
          label: 'osdi search',
          caption: 'Search across GitHub & Discord',
          command: 'osdi search "scheduler timeout" --since 14d --format md',
          humanOutput: `3 results (0.08s)

#42     Scheduler timeout under burst load  [issue · open]
        linked: Discord #help, PR #58
#58     fix: bound scheduler retry window   [PR · review]
#887766 Timeout with 200+ queued jobs?      [Discord · solved]`,
          aiOutput: `## gh:acme-core/engine#42
Scheduler timeout under burst load | open | sig/runtime
links=[discord:1098/2201/887766, gh:acme-core/engine#58]

## gh:acme-core/engine#58
fix: bound scheduler retry window | review | fixes=#42`,
          aiFormat: '--format md --max-chars 1200',
          note: 'Trims cleanly to fit your token budget while keeping result counts.',
        },
        {
          id: 'context',
          label: 'osdi context',
          caption: 'Bundle a thread, comments & owner',
          command: "osdi context 'gh:acme-core/engine#42' --format md --max-chars 4000",
          humanOutput: `Issue #42 · open · owner: sig/runtime (alice)
Linked: Discord #help, PR #58

[op]     Under burst load the scheduler retries every job
         immediately and exhausts the worker pool.
[bob-gh] Reproduced with 200 queued jobs.
[alice]  PR #58 adds a bounded retry window.`,
          aiOutput: `# thread gh:acme-core/engine#42
state: open | owner: sig/runtime (alice)
links: [discord:1098/2201/887766, gh:acme-core/engine#58]

[op] Under burst load the scheduler retries immediately...
[bob-gh] Reproduced with 200 queued jobs.
[alice] PR #58 adds a bounded retry window.`,
          aiFormat: '--format md --max-chars 4000',
          note: 'Pulls the post, key replies, linked threads, and owning SIG in one call.',
        },
        {
          id: 'triage',
          label: 'osdi triage',
          caption: 'Find what needs attention',
          command: 'osdi triage --since 48h --format jsonl',
          humanOutput: `Needs attention (last 48h)
  ! #91   Install fails on ARM64         unanswered 14h
  ! #88   How do I map Slack users?      unanswered 26h
  ~ #90   Pulse missing a day            no labels
  ~ PR#58 fix: bound retry window        awaiting review`,
          aiOutput: `{"bucket":"unanswered","count":2,"items":["gh:acme-core/engine#91","gh:acme-core/engine#88"]}
{"bucket":"unlabeled","count":1,"items":["gh:acme-core/engine#90"]}
{"bucket":"pending_review","count":1,"items":["gh:acme-core/engine#58"]}`,
          aiFormat: '--format jsonl --max-chars 2500',
          note: 'One JSON line per queue so agents can scan and act systematically.',
        },
        {
          id: 'llm-guide',
          label: 'osdi llm-guide',
          caption: 'Teach an agent in one prompt',
          command: 'osdi llm-guide',
          humanOutput: `OSDI Agent Guide
1. Run \`osdi triage\` to find open work.
2. Run \`osdi context <uri> --max-chars N\` to read a thread.
3. Run \`osdi search "<query>"\` for related discussions.
4. Cloud is read-only; governance changes require a PR.`,
          aiOutput: `# OSDI agent guide
- discover: osdi triage --since 48h --format jsonl
- read:     osdi context <uri> --format md --max-chars 8000
- search:   osdi search "<q>" --format md
- safety:   read-only; writes go through PR + local osdi apply`,
          aiFormat: 'Skill-ready Markdown',
          note: 'Paste into AGENTS.md or a skill file so agents know every command.',
        },
      ],
      footnote: 'Every query command is read-only. Agents explore; humans approve changes.',
    },
  },
  deploy: {
    metaTitle: 'Deploy · OSDI',
    metaDescription:
      'Deploy your open-source hub on your own Cloudflare account in 5 minutes—an interactive CLI guides you through every step with clear live checks.',
    kicker: 'Deploy',
    title: 'Launch your open-source hub in 5 minutes.',
    subtitle:
      'Deploy free on your own Cloudflare account—an interactive CLI guides you through every step with clear live checks.',
    prereqTitle: 'What you need',
    prereqs: [
      'A GitHub organization you administer',
      'A free Cloudflare account & domain (no credit card)',
      'Optional: a Discord community server',
    ],
    guide: {
      install: {
        label: 'Step 0',
        title: 'Install the osdi CLI',
        miseTab: 'mise (Recommended)',
        miseCode: 'mise use -g github:xaclabs/osdi@latest\nosdi --version',
        binaryTab: 'Prebuilt Binary (GitHub Releases)',
        binaryBody:
          'Download a single static binary for macOS, Linux, or Windows—zero runtime dependencies.',
        binaryLinkLabel: 'Download latest release ↗',
        binaryLink: 'https://github.com/xaclabs/osdi/releases/latest',
      },
      scenarioLabel: 'Choose your path',
      scenarioSelf: 'Self-hosted on Cloudflare',
      scenarioSelfHint: 'Run your own OSDI instance on your Cloudflare account and domain.',
      scenarioJoin: 'Join existing server',
      scenarioJoinHint: 'Connect your org to an existing platform—no infrastructure to manage.',
      stepOf: 'Step {current} / {total}',
      copy: 'Copy',
      copied: 'Copied!',
      expandDetails: 'Details & config snippet',
      steps: [
        {
          step: '1',
          title: 'Create & push your public <org>/.osdi repo',
          body: 'Run osdi init, choose Self-hosted, enter your org name and custom domain (e.g. contrib.acme.dev), then push to a public <org>/.osdi repository on GitHub.',
          commandLabel: 'Terminal',
          command: `osdi init
cd .osdi && git init && git add . && git commit -m "chore: init .osdi"
# Push to your public GitHub repository: https://github.com/<org>/.osdi
git push -u origin main`,
          extraLabel: 'Generated directory layout',
          extra: `.osdi/
├── osdi.yaml · members.yaml · groups.yaml
├── labels.yaml · sources.yaml · repos/core.yaml
├── mise.toml
├── .github/workflows/osdi-plan.yml
└── infra/                # Cloudflare + Terraform templates`,
          note: 'Only public configuration and deployment templates are committed—zero secrets.',
        },
        {
          step: '2',
          title: 'Run osdi setup (Interactive Guided Deployment)',
          body: 'Run osdi setup and choose Self-hosted · Cloudflare. The wizard installs pinned tools, verifies every prerequisite visibly, provisions Cloudflare, runs database migrations, registers the GitHub App, and walks you through installing it on <org> (All repositories), then polls /api/v1/health live until both github_app_installed and config_synced turn green.',
          commandLabel: 'Terminal',
          command: 'mise trust && mise install\nosdi setup',
        },
        {
          step: '3',
          title: 'Open your live hub & revoke temporary token',
          body: 'osdi setup already verified GitHub App installation & sync in S6. Open your new domain to see your live hub, optionally re-check health with the command below, and delete the temporary Cloudflare API Token.',
          commandLabel: 'Verify',
          command: 'curl -sS https://contrib.acme.dev/api/v1/health',
          note: 'Once verified, every push to your public <org>/.osdi syncs automatically.',
        },
      ],
      setupTable: {
        title: 'What the wizard asks & where to get it',
        columns: { input: 'Input', where: 'Where to find it', notes: 'Notes' },
        rows: [
          {
            input: 'Zone ID',
            whereLink: { label: 'Cloudflare Dashboard', href: 'https://dash.cloudflare.com/' },
            where: '→ your domain → right sidebar API card (1st item)',
            notes: '32-char ID',
          },
          {
            input: 'Account ID',
            where: 'Same right sidebar API card (2nd item, right below Zone ID)',
            notes: 'Saved locally in gitignored infra/terraform.tfvars',
          },
          {
            input: 'Cloudflare API Token',
            where: 'Wizard opens a pre-filled Cloudflare URL scoped to your exact Account & Zone',
            notes:
              '3 minimal permissions (D1: Edit, Workers Scripts: Edit, Workers Routes: Edit). Kept in memory only—keep the token tab open or export CLOUDFLARE_API_TOKEN="..." in your current shell during deployment so retries do not require re-pasting, and revoke it in the Cloudflare Dashboard once Step 3 verification succeeds',
          },
          {
            input: 'GitHub App',
            where: 'Automatic—wizard opens GitHub in your browser',
            notes:
              'Just click Create GitHub App; credentials upload directly to Cloudflare Worker Secrets',
          },
          {
            input: 'GitHub App Installation',
            where: 'Wizard opens https://github.com/apps/<slug>/installations/new in your browser',
            notes:
              'Select your organization and All repositories; S6 automatically polls /api/v1/health until github_app_installed and config_synced turn green',
          },
          {
            input: 'Discord Bot Token (optional)',
            whereLink: {
              label: 'Discord Developer Portal',
              href: 'https://discord.com/developers/applications',
            },
            where: '→ Application → Bot → enable Message Content Intent → Copy Token',
            notes: 'Press Enter to skip if not connecting Discord yet',
          },
        ],
      },
      pipeline: {
        title: 'What osdi setup runs',
        stages: [
          'S1 Toolchain',
          'S2 Verify IDs & Token',
          'S3 Terraform',
          'S4 DB Migrate',
          'S5 GitHub App & Secrets',
          'S6 Install App & Live Verify',
        ],
      },
      joinAdminTitle: 'Platform admin · 1 step',
      joinAdminStep: {
        step: '1',
        title: 'Allow the new organization on the host',
        body: 'Add the new org to orgs = [...] in the host infra/main.tf and run mise run apply.',
        commandLabel: 'Terminal',
        command: '# Add the new org to orgs = [...] in infra/main.tf\nmise run apply',
      },
      joinOrgTitle: 'New organization maintainer · 2 steps',
      joinSteps: [
        {
          step: '2',
          title: 'Create & push your public <org>/.osdi repo',
          body: 'Run osdi init and choose Join existing server—YAML only, no infra/ folder—then push to your public <org>/.osdi repository.',
          commandLabel: 'Terminal',
          command: `osdi init
cd .osdi && git init && git add . && git commit -m "chore: init .osdi"
git push -u origin main`,
          extraLabel: 'Generated directory layout',
          extra: `.osdi/
├── osdi.yaml · members.yaml · groups.yaml
├── labels.yaml · sources.yaml · repos/core.yaml
├── mise.toml
└── .github/workflows/osdi-plan.yml`,
          note: 'Only public configuration is committed—YAML only, no infra/ folder.',
        },
        {
          step: '3',
          title: 'Connect to the existing server',
          body: "Run osdi setup and choose Custom (Connect to existing server). It checks allowlist membership, opens the host's GitHub App installation URL, and polls /api/v1/health live until github_app_installed and config_synced are verified.",
          commandLabel: 'Terminal',
          command: 'mise trust && mise install\nosdi setup',
          note: 'No Cloudflare credentials needed—the host platform already manages infrastructure.',
        },
      ],
      day2Title: 'Day-2 operations',
      day2: [
        {
          title: 'Upgrade to a new release',
          body: 'Bump the pinned version in infra/main.tf, then apply and run migrations.',
          code: `# Bump the version in infra/main.tf, then:
mise run apply && mise run migrate`,
        },
        {
          title: 'Add/remove Discord or rotate keys',
          body: 'Re-run osdi setup. When your deployment is already healthy, it opens a maintenance menu where you can add or remove Discord Bot, rotate the Ed25519 key, or re-register the GitHub App.',
          code: 'osdi setup',
        },
        {
          title: 'Import historical activity (optional)',
          body: 'Use the osdi setup maintenance menu to generate a temporary OSDI_ADMIN_TOKEN, run backfill, then remove the temporary token via the same menu.',
          code: `osdi setup  # maintenance menu → generate temporary OSDI_ADMIN_TOKEN
export OSDI_ADMIN_TOKEN=<token>
osdi backfill --org acme-core --since 2025-01-01 --endpoint https://contrib.acme.dev
osdi setup  # maintenance menu → remove temporary token`,
        },
        {
          title: 'Team remote state (optional)',
          body: 'Local Terraform state has zero secrets and works out of the box. Teams can migrate anytime to HCP Terraform (free) or S3/R2.',
          code: 'terraform -chdir=infra init -migrate-state',
        },
      ],
      footnote: 'Need every flag or endpoint? See the Reference docs.',
    },
  },
  brand: {
    metaTitle: 'Brand · OSDI',
    metaDescription:
      'OSDI visual identity: color palette, geometric mark, typography, and component guidelines.',
    kicker: 'Brand guidelines',
    title: 'OSDI visual system',
    subtitle: 'High-contrast paper surfaces, crisp 2px borders, flat accent blocks, and zero blur.',
    tokensKicker: 'Color palette',
    tokensTitle: 'One palette, light and dark.',
    tokensBody: 'Light by default with an inverted high-contrast dark mode.',
    tokens: [
      { token: 'bg', cssVar: '--bg', light: '#FFFFFF', dark: '#0D0D0D', usage: 'Page background' },
      {
        token: 'surface',
        cssVar: '--surface',
        light: '#FFFFFF',
        dark: '#161616',
        usage: 'Cards and panels',
      },
      {
        token: 'surface-muted',
        cssVar: '--surface-muted',
        light: '#F6F5F1',
        dark: '#1F1F1F',
        usage: 'Quiet fills',
      },
      {
        token: 'ink',
        cssVar: '--ink',
        light: '#000000',
        dark: '#FAFAFA',
        usage: 'Primary text and borders',
      },
      {
        token: 'ink-muted',
        cssVar: '--ink-muted',
        light: '#4B505B',
        dark: '#A1A7B3',
        usage: 'Secondary copy',
      },
      {
        token: 'border',
        cssVar: '--border',
        light: '#000000',
        dark: '#FAFAFA',
        usage: '2px borders',
      },
      {
        token: 'shadow',
        cssVar: '--shadow',
        light: '#000000',
        dark: '#8B5CF6',
        usage: 'Hard offset shadow',
      },
      {
        token: 'violet',
        cssVar: '--violet',
        light: '#8B5CF6',
        dark: '#A78BFA',
        usage: 'Primary accent',
      },
      {
        token: 'coral',
        cssVar: '--coral',
        light: '#FF702D',
        dark: '#FF702D',
        usage: 'Secondary accent',
      },
      {
        token: 'lilac',
        cssVar: '--lilac',
        light: '#B6B0D0',
        dark: '#B6B0D0',
        usage: 'Soft highlight',
      },
      {
        token: 'green',
        cssVar: '--green',
        light: '#22C55E',
        dark: '#4ADE80',
        usage: 'Success / live status',
      },
    ],
    markKicker: 'Logo mark',
    markTitle: 'Geometric OSDI mark',
    markBody:
      'A 2×2 grid of violet, coral, green, and ink inside a crisp border. Minimum size 24px with 2px clear space.',
    markNote: 'Pair with uppercase OSDI in Instrument Sans 700.',
    typeKicker: 'Typography',
    typeTitle: 'Three fonts, clear roles.',
    typeBody:
      'Instrument Sans for UI and headings, Noto Sans SC for Chinese, JetBrains Mono for commands and data.',
    typeSpecimens: [
      {
        name: 'Instrument Sans',
        sample: 'Run your open-source org like a product.',
        note: 'Headings & UI · 400 / 600 / 700',
      },
      {
        name: 'Noto Sans SC',
        sample: '开源组织的治理与协作中枢。',
        note: 'Chinese UI · 400 / 600 / 700',
      },
      {
        name: 'JetBrains Mono',
        sample: 'osdi plan --format md',
        note: 'Commands & labels · 400 / 600 / 700',
      },
    ],
    primitivesKicker: 'Components',
    primitivesTitle: 'Buttons press. Cards sit crisp.',
    primitivesBody:
      'Interactive elements press into their hard shadow on click; surfaces stay flat and readable.',
    btnPrimary: 'Deploy Your Org',
    btnViolet: 'Violet action',
    btnCoral: 'Coral action',
    btnGreen: 'Signal action',
    buttonsLabel: 'Buttons',
    chipInputLabel: 'Chips & input',
    cardCodeLabel: 'Card & code',
    sampleInputLabel: 'Sample input',
    wordmarkLabel: 'wordmark',
    cardSpecimenTitle: '2px border · 4px radius · hard shadow',
    cardSpecimenBody: 'No drop-shadow blur, gradients, or neon glow.',
    chipSample: 'osdi plan · read-only',
    inputPlaceholder: 'osdi search "scheduler timeout"',
    codeSample: `organization:
  github_org: acme-core
  manage_org_members: false`,
    rulesKicker: 'Design rules',
    rulesTitle: 'Five rules to keep it consistent.',
    rules: [
      'Light by default; dark is a clean high-contrast inversion.',
      '2px solid borders with 4px corners across structural elements.',
      'Hard 3px / 4px offset shadows—never blurred.',
      'Flat solid accent blocks—no gradients or glow.',
      'Monospace is reserved for commands, tags, and metadata.',
    ],
    footerNote: 'OSDI brand assets are open source under the MIT license.',
  },
  reference: {
    metaIndexTitle: 'Reference · OSDI',
    metaIndexDescription:
      'OSDI technical reference: interactive OpenAPI 3.1 playground and CLI command documentation.',
    sidebarTitle: 'Reference',
    sidebarOverview: 'Overview',
    tocTitle: 'On this page',
    schemaLink: 'Download osdi-config.schema.json',
    englishNotice: 'API and CLI specifications are maintained in English.',
    missingCliTitle: 'CLI Reference',
    missingCliBody: 'CLI reference pages are generated from the CLI source.',
    notFoundTitle: 'Reference page not found',
    notFoundBody: 'That reference page does not exist.',
    apiTab: 'OpenAPI',
    cliTab: 'CLI',
    backToReference: 'Reference',
    apiOverview: 'API overview',
    cliOverview: 'CLI overview',
    landing: {
      kicker: 'Technical reference',
      title: 'Two focused references.',
      titleAccent: 'One interactive hub.',
      subtitle:
        'OpenAPI endpoints and osdi CLI commands, each separated into its own reference with a live playground.',
      endpointsChip: '{count} endpoints',
      commandsChip: '{count} commands',
      apiCard: {
        badge: 'OpenAPI 3.1',
        title: 'OpenAPI Reference',
        body: 'Every public read-only endpoint, typed parameters, response shapes, and a live request playground.',
        endpointCount: '{count} endpoints',
        playground: 'Interactive API playground',
        baseHint: 'Works with any OSDI instance',
        sample: 'GET /api/v1/threads?org=acme-core&limit=10',
        cta: 'Browse API reference',
      },
      cliCard: {
        badge: 'osdi CLI',
        title: 'CLI Reference',
        body: 'Every command and flag, grouped by workflow, with an interactive command builder and sandbox output.',
        commandCount: '{count} commands',
        playground: 'Interactive CLI playground',
        builderHint: 'Command builder & runner',
        sample: 'osdi search "scheduler timeout" --org acme-core --format md',
        cta: 'Browse CLI reference',
      },
      schemaStrip: {
        label: 'Config schema',
        title: 'osdi-config.schema.json',
        body: 'Editor autocomplete and strict validation for every .osdi YAML file.',
        cta: 'Download JSON Schema',
      },
      quickLabel: 'Quick jump',
      quickApiLabel: 'Top endpoints',
      quickCliLabel: 'Top commands',
    },
    apiPlayground: {
      title: 'API Playground',
      subtitle: 'Build a live read-only GET request from the OpenAPI spec.',
      baseLabel: 'Base URL',
      presetOpen: 'contrib.xaclabs.dev',
      presetLocal: 'localhost:8787',
      customLabel: 'Custom',
      baseFromQuery: 'Base URL loaded from ?base=',
      pathParamsLabel: 'Path parameters',
      queryParamsLabel: 'Query parameters',
      noParams: 'This endpoint takes no parameters.',
      required: 'required',
      optional: 'optional',
      examplesLabel: 'Code examples',
      tabCurl: 'cURL',
      tabFetch: 'fetch (JS/TS)',
      tabCli: 'osdi CLI',
      copy: 'Copy',
      copied: 'Copied!',
      requestUrl: 'Request URL',
      send: 'Send request',
      sending: 'Sending…',
      response: 'Response',
      empty: 'Send a request to inspect the live response.',
      error: 'Request failed. Check that the target server is reachable and allows CORS.',
      preview: 'Preview',
      raw: 'Source',
      note: 'Public GET endpoints need no token. The response stays in your browser.',
      typeLabel: 'Type',
      defaultLabel: 'Default',
    },
    cliPlayground: {
      title: 'CLI Playground',
      subtitle: 'Configure flags and run the command against a live endpoint or local sandbox.',
      argsLabel: 'Positional arguments',
      flagsLabel: 'Flags',
      noArgs: 'This command takes no positional arguments.',
      noFlags: 'This command has no command-specific flags.',
      formatLabel: 'Output format',
      maxCharsLabel: 'Character budget',
      maxCharsPlaceholder: '0 = off',
      baseLabel: 'Target',
      presetOpen: 'contrib.xaclabs.dev',
      presetLocal: 'localhost:8787',
      presetCustom: 'Custom',
      presetDemo: 'Demo fixture',
      customBasePlaceholder: 'https://open.acme.dev',
      demoHint: 'Offline demo uses the bundled fixture output.',
      baseFromQuery: 'Base URL loaded from ?base=',
      commandPreview: 'Command preview',
      run: 'Run live request',
      running: 'Running…',
      simulate: 'Simulate',
      sampleOutput: 'Sample output',
      liveOutput: 'Live response',
      simulatedOutput: 'Simulated output',
      terminal: 'Terminal',
      empty: 'Run the command to inspect its output.',
      copyCommand: 'Copy command',
      copyOutput: 'Copy output',
      copied: 'Copied!',
      budgetLabel: 'Char budget',
      budgetOff: 'No limit',
      chars: '{used} / {max} chars',
      budgetOver: 'Truncated to fit --max-chars',
      offlineHint:
        'Target offline — switched to the demo fixture. Start a local server or choose Demo fixture.',
      errorHint: 'Check the endpoint URL or switch to Demo fixture to preview offline.',
      mappingLabel: 'GET mapping',
      unmapped: 'Sandbox command (no API mapping)',
      safety: {
        readOnly: 'Read-only',
        localWrite: 'Local write',
        humanConfirmed: 'Human-confirmed write',
      },
      inherited: 'inherited',
      defaultLabel: 'default',
      requiredLabel: 'required',
      optionalLabel: 'optional',
      sandboxNote: 'Sandbox mode never touches GitHub or the network.',
      liveNote: 'Sends a real GET request from your browser to the selected base URL.',
    },
  },
};

const zh: SiteContent = {
  nav: {
    governance: '组织治理',
    insights: '社区洞察与 AI',
    deploy: '部署上线',
    reference: '技术参考',
    brand: '品牌规范',
    github: 'GitHub',
    themeToggle: '切换深色模式',
    switchLanguage: '切换语言',
    skipToContent: '跳到正文',
  },
  footer: {
    blurb: '用 Git 管理开源组织配置，聚合公开社区门户，沉淀可核验的贡献者档案。',
    hub: 'OSDI 平台 · contrib.xaclabs.dev',
    repo: 'xaclabs/.osdi 配置仓库',
    brand: '品牌规范',
    schema: '配置 JSON Schema',
    labs: 'XaC Labs',
    copyright: 'OSDI — 开源开发者基础设施。',
    built: 'MIT 开源协议 · XaC Labs 出品',
  },
  home: {
    metaTitle: 'OSDI — 开源开发者基础设施',
    metaDescription:
      '用 PR 管理 GitHub 组织权限与仓库，聚合 GitHub 与 Discord 形成公开门户，随时供社区与 AI 检索。',
    kicker: '开源开发者基础设施',
    title: '开源组织的',
    titleAccent: '治理与协作中枢。',
    subtitle:
      '用 PR 管理组织权限与仓库，聚合 GitHub 与 Discord 形成公开门户，随时供社区与 AI 检索。',
    heroChips: ['免费自托管', '云端只读', 'MIT 开源'],
    primaryCta: '三步部署',
    secondaryCta: '线上演示',
    terminal: {
      title: 'osdi',
      caption: '真实 CLI 效果预览。',
      tabsLabel: 'CLI 预览标签',
      copy: '复制',
      copied: '已复制',
      tabs: [
        {
          id: 'plan',
          label: 'osdi plan',
          caption: '本地执行前预览将要发生的组织变更',
          command: 'osdi plan',
          output: `+ team   sig-runtime  create (parent: engineering)
~ team   engineering  add carol as maintainer
~ repo   engine       grant sig-runtime: maintain
+ label  sig/runtime  create on engine, cli
- member legacy-bot   protected (not removed)

Plan: 2 create, 2 update, 1 protected. Run \`osdi apply\`.`,
        },
        {
          id: 'search',
          label: 'osdi search',
          caption: '一条命令同时搜索 GitHub 与 Discord',
          command: 'osdi search "scheduler timeout" --since 14d',
          output: `3 results across GitHub & Discord (0.08s)

1. [issue · open]  engine#42  Scheduler timeout under burst load
   linked → Discord #help, PR #58
2. [discord · solved]  #help  Timeout with 200+ queued jobs?
3. [pr · review]  engine#58  fix: bound scheduler retry window`,
        },
        {
          id: 'contributor',
          label: 'osdi contributor',
          caption: '查看贡献者的真实社区记录',
          command: 'osdi contributor alice-gh',
          output: `alice-gh · Alice Chen  (owner · lead of sig-runtime)
47 merged PRs · 63 reviews · 31 helpful answers

Recent PRs:
  #58  fix: bound scheduler retry window
  #51  feat: expose queue depth in pulse

Profile: https://contrib.xaclabs.dev/c/alice-gh`,
        },
      ],
      footnote: '既可在终端给人阅读，也可加 --format md / jsonl 直接喂给 AI Agent。',
    },
    outcomesKicker: '上线即得',
    outcomesTitle: '少做重复管理，多看见社区信号。',
    outcomes: [
      {
        title: '用 PR 管理组织',
        body: '团队、仓库、标签与角色全部写进清晰 YAML。每次变更都走 PR 评审，再由维护者在本地确认执行。',
        accent: 'violet',
        icon: 'git',
      },
      {
        title: '跨平台检索，人机共用',
        body: '一次搜遍 GitHub Issue、PR、讨论区与 Discord 帖子；同一份上下文，AI 编程工具也能直接按需读取。',
        accent: 'coral',
        icon: 'search',
      },
      {
        title: '可核验的贡献者主页',
        body: '自动汇总 PR、评审与社区答疑，生成实时个人主页与可嵌入 README 的卡片，任何人都可核验真伪。',
        accent: 'green',
        icon: 'badge',
      },
    ],
    trustKicker: '安全与成本',
    trustTitle: '免费运行，默认安全。',
    trust: [
      {
        title: '免费跑在自己的 Cloudflare',
        body: '完全落在 Cloudflare 免费额度内，没有月费，也没有平台锁定。',
      },
      {
        title: '云端只读，忽略私有仓库',
        body: '只采集公开社区活动，私有仓库默认跳过。',
      },
      {
        title: '每次写入都经人工确认',
        body: '云端从不改写 GitHub，所有权限与仓库变更均由维护者在本地确认执行。',
      },
    ],
    dogfoodKicker: '真实运行中',
    dogfoodTitle: '先逛线上实例，再决定部署。',
    dogfoodBody: 'XaC Labs 自身就用 OSDI 运作。你可以直接打开线上平台，或查看驱动它的配置仓库。',
    dogfoodCards: [
      {
        badge: '线上站点',
        title: 'contrib.xaclabs.dev',
        body: '实时活跃度、跨平台检索与可核验的贡献者主页。',
        href: 'https://contrib.xaclabs.dev',
        cta: '打开 OSDI 平台',
      },
      {
        badge: '配置仓库',
        title: 'xaclabs/.osdi',
        body: '驱动线上站点的真实 YAML 配置与工作流。',
        href: 'https://github.com/xaclabs/.osdi',
        cta: '在 GitHub 查看',
      },
    ],
    dogfoodPrimary: '三步部署',
    dogfoodSecondary: '技术参考',
  },
  governance: {
    metaTitle: '组织治理 · OSDI',
    metaDescription:
      '用 YAML 与 Pull Request 管理开源组织的团队、仓库、标签与成员角色，本地人工确认后安全生效。',
    kicker: '面向社区的 GitOps',
    title: '组织变更，全部走 PR。',
    subtitle: '用清晰的 YAML 声明组织架构，在 PR 中评审变更差异，最后由维护者在本地确认生效。',
    workflowKicker: '工作流',
    workflowTitle: '四步完成一次治理变更。',
    stages: [
      {
        step: '01',
        title: '在 PR 中修改 YAML',
        body: '像改代码一样调整成员、小组、标签和仓库，不再在设置页里翻找。',
        badge: 'git diff',
      },
      {
        step: '02',
        title: '自动预览变更差异',
        body: 'PR 自动贴出将要新增、修改或受保护的项目，评审一目了然。',
        badge: 'osdi plan',
      },
      {
        step: '03',
        title: '合并自动同步',
        body: '合并到 main 即自动同步到公开平台，无需配置推送工作流或密钥。',
        badge: '自动同步',
      },
      {
        step: '04',
        title: '本地确认并生效',
        body: '维护者在本地运行 osdi apply，再次确认差异后才会写入 GitHub。',
        badge: 'osdi apply',
      },
    ],
    yamlKicker: '极简配置',
    yamlTitle: '按模块拆分的 YAML，读懂整个组织。',
    yamlBody: '每个文件只管一件事，自带编辑器自动补全与严格校验，拼写错误立刻暴露。',
    yamlSchemaNote: '文件首行加上这句注释，主流编辑器即可获得自动补全与报错提示：',
    yamlSchemaLine:
      '# yaml-language-server: $schema=https://osdi.xaclabs.dev/schemas/osdi-config.schema.json',
    yamlSchemaLink: '下载 JSON Schema',
    yamlExplorer: {
      filesLabel: '治理 YAML 文件',
      fileNotes: {
        'osdi.yaml': '组织信息、仓库默认配置与安全保护开关。',
        'members.yaml': '成员名单、组织角色与可选的 Discord 账号关联。',
        'groups.yaml': '委员会、SIG 与工作组，可按需映射为 GitHub Team。',
        'labels.yaml': '跨仓库复用的标准标签集。',
        'sources.yaml': '要采集的公开社区频道（如 Discord 论坛）。',
        'repos/core.yaml': '单个仓库的差异化配置，自动继承组织默认值。',
      },
      copy: '复制',
      copied: '已复制！',
      schemaBadge: '严格 Schema 校验',
    },
    yamlFiles: [
      { name: 'osdi.yaml', short: '组织与默认项' },
      { name: 'members.yaml', short: '成员与角色' },
      { name: 'groups.yaml', short: '团队与 SIG' },
      { name: 'labels.yaml', short: '标签集' },
      { name: 'sources.yaml', short: '社区频道' },
      { name: 'repos/core.yaml', short: '仓库配置' },
    ],
    federationKicker: '多组织联邦',
    federationTitle: '一个平台，托管多个自治组织。',
    federationBody: '一套部署可服务多个 GitHub 组织。每个组织独立维护自己的 .osdi 仓库与协作节奏。',
    federationHubBadge: '一套共享平台',
    federationHub: 'OSDI 平台',
    federationHubDesc: '统一检索 · 社区脉搏 · 贡献者主页',
    federationHubTags: ['跨组织检索', '统一贡献主页', '零额外基础设施'],
    federationRepoBadge: '独立配置仓库',
    federationOrgs: [
      { name: '组织 A', repo: 'org-a/.osdi', meta: '独立维护者' },
      { name: '组织 B', repo: 'org-b/.osdi', meta: '独立节奏' },
      { name: '组织 C', repo: 'org-c/.osdi', meta: '独立标签' },
    ],
    federationPoints: [
      '每个组织只管理自己的配置仓库',
      '贡献者在多个组织下的记录自动汇聚',
      '接入已有平台无需任何额外部署',
    ],
    adoptionKicker: '渐进迁移',
    adoptionTitle: '按需启用，绝不误删现有数据。',
    adoptionBody: '所有破坏性操作默认关闭，等你核对无误再手动开启。',
    switches: [
      {
        key: 'manage_org_members',
        value: 'false',
        title: '默认不会移除任何现有成员',
        body: '导入名单期间，现有组织成员与权限完全不受影响。',
      },
      {
        key: 'prune_unmanaged_labels',
        value: 'false',
        title: '默认保留仓库里已有的标签',
        body: '未写入配置的旧标签不会被删除，确认无误后再按需清理。',
      },
    ],
    adoptionFootnote: '第一个 PR 可以只接管团队与标签，零风险起步。',
  },
  insights: {
    metaTitle: '社区洞察与 AI · OSDI',
    metaDescription:
      '实时社区脉搏、治理目录、跨平台讨论关联、可核验贡献者主页，以及面向 AI 编程工具的 CLI。',
    kicker: '社区洞察与 AI',
    title: '让社区工作被看见、被检索。',
    subtitle: '一个给维护者和新人用的公开平台，加上一套给 AI 编程工具用的轻量 CLI。',
    partATag: '面向维护者与社区',
    partATitle: '社区真正愿意打开的公开平台。',
    partABody: '活跃趋势、分工目录、跨平台讨论与贡献者主页，自动保持最新。',
    pulseTitle: '组织脉搏',
    pulseBody: '一眼看清近期合并 PR、活跃讨论、版本发布与响应速度，及时发现无人回复的问题。',
    pulseStats: [
      { label: '已合并 PR', value: '128' },
      { label: '活跃讨论', value: '46' },
      { label: '首次响应中位数', value: '3.2h' },
    ],
    directoryTitle: '治理目录',
    directoryBody: '谁负责哪个小组、管理哪些仓库、去哪联系他们，一页说清。',
    directoryHeaders: { group: '小组', lead: '负责人', scope: '负责仓库', channel: '联系渠道' },
    directoryRows: [
      { group: 'sig-runtime', lead: 'alice', scope: 'engine, scheduler', channel: '#runtime' },
      { group: 'sig-dx', lead: 'carol', scope: 'cli, docs', channel: '#help' },
      { group: 'steering', lead: 'alice', scope: '跨项目', channel: 'Discussions' },
    ],
    threadsTitle: '跨平台讨论关联',
    threadsBody: '把一条 Discord 提问、转成的 GitHub Issue 和最终修复 PR 自动串在一起。',
    threadsParts: { discord: 'Discord #help', issue: 'GitHub Issue #42', pr: 'PR #58' },
    threadsNote: '无需手工打标，跨平台引用关系自动识别关联。',
    contributorTitle: '贡献者主页与 README 卡片',
    contributorBody: '自动汇总 PR、评审、社区答疑与官方角色，一键嵌入 GitHub README。',
    contributorCard: {
      login: 'alice-gh',
      org: 'acme-core · owner',
      prs: '47 个已合并 PR',
      reviews: '63 次评审',
      answers: '31 条热心回答',
      role: 'sig-runtime 负责人',
    },
    contributorSnippet: '![OSDI Contributor Card](https://contrib.xaclabs.dev/c/<login>/card.svg)',
    contributorCopy: '复制',
    contributorCopied: '已复制！',
    contributorNote: '每份贡献主页都附带签名证明，任何人都可在浏览器内一键核验真伪。',
    partBTag: '面向 AI 编程工具',
    partBTitle: '直接融入 AI Agent 工作流。',
    partBBody:
      '同一套只读 CLI，支持按 --max-chars 精确控制输出长度，直接输出干净的 Markdown 或 JSONL。',
    aiDemo: {
      humanLabel: '终端视图',
      aiLabel: 'AI 格式',
      copy: '复制',
      copied: '已复制！',
      budgetLabel: '字符数',
      tabs: [
        {
          id: 'search',
          label: 'osdi search',
          caption: '跨 GitHub 与 Discord 搜索',
          command: 'osdi search "scheduler timeout" --since 14d --format md',
          humanOutput: `3 results (0.08s)

#42     Scheduler timeout under burst load  [issue · open]
        linked: Discord #help, PR #58
#58     fix: bound scheduler retry window   [PR · review]
#887766 Timeout with 200+ queued jobs?      [Discord · solved]`,
          aiOutput: `## gh:acme-core/engine#42
Scheduler timeout under burst load | open | sig/runtime
links=[discord:1098/2201/887766, gh:acme-core/engine#58]

## gh:acme-core/engine#58
fix: bound scheduler retry window | review | fixes=#42`,
          aiFormat: '--format md --max-chars 1200',
          note: '按预算自动裁剪输出，同时保留总命中数。',
        },
        {
          id: 'context',
          label: 'osdi context',
          caption: '一键打包主帖、评论与负责人',
          command: "osdi context 'gh:acme-core/engine#42' --format md --max-chars 4000",
          humanOutput: `Issue #42 · open · owner: sig/runtime (alice)
Linked: Discord #help, PR #58

[op]     Under burst load the scheduler retries every job
         immediately and exhausts the worker pool.
[bob-gh] Reproduced with 200 queued jobs.
[alice]  PR #58 adds a bounded retry window.`,
          aiOutput: `# thread gh:acme-core/engine#42
state: open | owner: sig/runtime (alice)
links: [discord:1098/2201/887766, gh:acme-core/engine#58]

[op] Under burst load the scheduler retries immediately...
[bob-gh] Reproduced with 200 queued jobs.
[alice] PR #58 adds a bounded retry window.`,
          aiFormat: '--format md --max-chars 4000',
          note: '一次调用拿到主帖、关键回复、关联讨论与负责小组。',
        },
        {
          id: 'triage',
          label: 'osdi triage',
          caption: '找出待处理的社区事项',
          command: 'osdi triage --since 48h --format jsonl',
          humanOutput: `Needs attention (last 48h)
  ! #91   Install fails on ARM64         unanswered 14h
  ! #88   How do I map Slack users?      unanswered 26h
  ~ #90   Pulse missing a day            no labels
  ~ PR#58 fix: bound retry window        awaiting review`,
          aiOutput: `{"bucket":"unanswered","count":2,"items":["gh:acme-core/engine#91","gh:acme-core/engine#88"]}
{"bucket":"unlabeled","count":1,"items":["gh:acme-core/engine#90"]}
{"bucket":"pending_review","count":1,"items":["gh:acme-core/engine#58"]}`,
          aiFormat: '--format jsonl --max-chars 2500',
          note: '每类待办一行 JSON，方便 Agent 逐项巡检。',
        },
        {
          id: 'llm-guide',
          label: 'osdi llm-guide',
          caption: '一句命令教会 Agent 使用',
          command: 'osdi llm-guide',
          humanOutput: `OSDI Agent Guide
1. Run \`osdi triage\` to find open work.
2. Run \`osdi context <uri> --max-chars N\` to read a thread.
3. Run \`osdi search "<query>"\` for related discussions.
4. Cloud is read-only; governance changes require a PR.`,
          aiOutput: `# OSDI agent guide
- discover: osdi triage --since 48h --format jsonl
- read:     osdi context <uri> --format md --max-chars 8000
- search:   osdi search "<q>" --format md
- safety:   read-only; writes go through PR + local osdi apply`,
          aiFormat: '可直接贴进 Skill 的 Markdown',
          note: '贴进 AGENTS.md 或 Skill 文件，即可让 Agent 掌握全部查询能力。',
        },
      ],
      footnote: '所有查询命令均为只读。Agent 负责检索与梳理，变更决策交给人。',
    },
  },
  deploy: {
    metaTitle: '部署上线 · OSDI',
    metaDescription:
      '5 分钟将你的开源组织平台部署到你自己的 Cloudflare 免费账号——交互式 CLI 全程引导，每一步都有清晰检查反馈。',
    kicker: '部署上线',
    title: '5 分钟，上线你的开源组织平台。',
    subtitle: '免费部署在你自己的 Cloudflare 账号上，交互式 CLI 全程引导并展示每一步检查结果。',
    prereqTitle: '准备工作',
    prereqs: [
      '拥有管理权限的 GitHub 组织',
      'Cloudflare 免费账号与域名（无需绑卡）',
      '可选：Discord 社区服务器',
    ],
    guide: {
      install: {
        label: '第 0 步',
        title: '安装 osdi CLI',
        miseTab: 'mise（推荐）',
        miseCode: 'mise use -g github:xaclabs/osdi@latest\nosdi --version',
        binaryTab: '预编译二进制（GitHub Releases）',
        binaryBody: '下载单个静态二进制文件，支持 macOS / Linux / Windows，无需任何运行时依赖。',
        binaryLinkLabel: '下载最新版本 ↗',
        binaryLink: 'https://github.com/xaclabs/osdi/releases/latest',
      },
      scenarioLabel: '选择部署方式',
      scenarioSelf: '自托管到 Cloudflare',
      scenarioSelfHint: '使用你自己的 Cloudflare 账号与域名运行 OSDI。',
      scenarioJoin: '接入已有服务器',
      scenarioJoinHint: '无需管理基础设施，把你的组织接入已有平台。',
      stepOf: '第 {current} / {total} 步',
      copy: '复制',
      copied: '已复制！',
      expandDetails: '展开配置与说明',
      steps: [
        {
          step: '1',
          title: '创建并推送公开的 <org>/.osdi 仓库',
          body: '运行 osdi init，选择自托管（Self-hosted），填写组织名与自定义域名（例如 contrib.acme.dev），然后推送到 GitHub 上的公开 <org>/.osdi 仓库。',
          commandLabel: '终端',
          command: `osdi init
cd .osdi && git init && git add . && git commit -m "chore: init .osdi"
# Push to your public GitHub repository: https://github.com/<org>/.osdi
git push -u origin main`,
          extraLabel: '生成的目录结构',
          extra: `.osdi/
├── osdi.yaml · members.yaml · groups.yaml
├── labels.yaml · sources.yaml · repos/core.yaml
├── mise.toml
├── .github/workflows/osdi-plan.yml
└── infra/                # Cloudflare + Terraform 模板`,
          note: '仓库中只包含公开配置与部署模板，不含任何密钥。',
        },
        {
          step: '2',
          title: '运行 osdi setup（交互式部署向导）',
          body: '运行 osdi setup 并选择 Self-hosted · Cloudflare。向导会安装固定版本的工具链、逐项验证前置条件、开通 Cloudflare 资源、执行数据库迁移、注册 GitHub App，并引导你在 <org> 上安装（选择 All repositories），随后实时轮询 /api/v1/health 直到 github_app_installed 与 config_synced 均变绿。',
          commandLabel: '终端',
          command: 'mise trust && mise install\nosdi setup',
        },
        {
          step: '3',
          title: '访问上线站点并撤销临时 Token',
          body: 'osdi setup 已在 S6 验证 GitHub App 安装与同步。访问你的新域名查看上线站点，可用下方命令再次确认健康状态，然后删除临时 Cloudflare API Token。',
          commandLabel: '验证',
          command: 'curl -sS https://contrib.acme.dev/api/v1/health',
          note: '验证通过后，每次推送到公开的 <org>/.osdi 都会自动同步。',
        },
      ],
      setupTable: {
        title: '向导会询问什么，以及去哪里获取',
        columns: { input: '向导输入项', where: '去哪里获取', notes: '说明' },
        rows: [
          {
            input: 'Zone ID',
            whereLink: { label: 'Cloudflare Dashboard', href: 'https://dash.cloudflare.com/' },
            where: '→ 你的域名 → 右侧边栏 API 卡片（第 1 项）',
            notes: '32 位字符 ID',
          },
          {
            input: 'Account ID',
            where: '同一个右侧边栏 API 卡片（第 2 项，紧挨 Zone ID 下方）',
            notes: '保存在本地、已被 git 忽略的 infra/terraform.tfvars 中',
          },
          {
            input: 'Cloudflare API Token',
            where: '向导会打开预填权限的 Cloudflare 链接，范围限定到你的账号与域名',
            notes:
              '仅需 3 项最小权限（D1: Edit、Workers Scripts: Edit、Workers Routes: Edit）。只保留在内存中——部署期间请保持 Token 标签页打开，或在当前终端执行 export CLOUDFLARE_API_TOKEN="..." 以便重试时无需重新粘贴；第 3 步验证成功后再到 Cloudflare Dashboard 撤销该 Token',
          },
          {
            input: 'GitHub App',
            where: '自动完成——向导会在浏览器中打开 GitHub',
            notes: '只需点击 Create GitHub App；凭据会直接上传到 Cloudflare Worker Secrets',
          },
          {
            input: 'GitHub App 安装',
            where: '向导会在浏览器中打开 https://github.com/apps/<slug>/installations/new',
            notes:
              '选择你的组织并勾选 All repositories；S6 会自动轮询 /api/v1/health 直到 github_app_installed 与 config_synced 均变绿',
          },
          {
            input: 'Discord Bot Token（可选）',
            whereLink: {
              label: 'Discord Developer Portal',
              href: 'https://discord.com/developers/applications',
            },
            where: '→ 创建应用 → Bot → 开启 Message Content Intent → 复制 Token',
            notes: '暂不接入 Discord 直接按回车跳过',
          },
        ],
      },
      pipeline: {
        title: 'osdi setup 会依次执行',
        stages: [
          'S1 工具链',
          'S2 校验 ID 与 Token',
          'S3 Terraform',
          'S4 数据库迁移',
          'S5 GitHub App 与密钥',
          'S6 安装 App 与上线验收',
        ],
      },
      joinAdminTitle: '平台管理员 · 1 步',
      joinAdminStep: {
        step: '1',
        title: '在宿主平台放行新组织',
        body: '把新组织加入宿主 infra/main.tf 的 orgs = [...]，然后运行 mise run apply。',
        commandLabel: '终端',
        command: '# 在 infra/main.tf 的 orgs = [...] 中加入新组织\nmise run apply',
      },
      joinOrgTitle: '新组织维护者 · 2 步',
      joinSteps: [
        {
          step: '2',
          title: '创建并推送公开的 <org>/.osdi 仓库',
          body: '运行 osdi init 并选择接入已有服务器（Join existing server）——只生成 YAML，不创建 infra/ 目录；然后推送到公开的 <org>/.osdi 仓库。',
          commandLabel: '终端',
          command: `osdi init
cd .osdi && git init && git add . && git commit -m "chore: init .osdi"
git push -u origin main`,
          extraLabel: '生成的目录结构',
          extra: `.osdi/
├── osdi.yaml · members.yaml · groups.yaml
├── labels.yaml · sources.yaml · repos/core.yaml
├── mise.toml
└── .github/workflows/osdi-plan.yml`,
          note: '仓库中只提交公开配置——只有 YAML，不包含 infra/ 目录。',
        },
        {
          step: '3',
          title: '连接到已有服务器',
          body: '运行 osdi setup 并选择 Custom (Connect to existing server)。它会检查白名单成员资格、打开宿主的 GitHub App 安装链接，并实时轮询 /api/v1/health 直到确认 github_app_installed 与 config_synced 均已完成。',
          commandLabel: '终端',
          command: 'mise trust && mise install\nosdi setup',
          note: '无需提供 Cloudflare 凭据——基础设施由宿主平台统一管理。',
        },
      ],
      day2Title: '日常运维',
      day2: [
        {
          title: '升级到新版本',
          body: '更新 infra/main.tf 中的固定版本号，然后重新应用并执行迁移。',
          code: `# 修改 infra/main.tf 中的版本号后：
mise run apply && mise run migrate`,
        },
        {
          title: '增删 Discord 或轮换密钥',
          body: '重新运行 osdi setup。当部署已处于健康状态时，它会打开维护菜单，可添加或移除 Discord Bot、轮换 Ed25519 密钥或重新注册 GitHub App。',
          code: 'osdi setup',
        },
        {
          title: '导入历史数据（可选）',
          body: '在 osdi setup 维护菜单中生成临时 OSDI_ADMIN_TOKEN，运行回填命令，然后通过同一菜单删除临时 Token。',
          code: `osdi setup  # 维护菜单 → 生成临时 OSDI_ADMIN_TOKEN
export OSDI_ADMIN_TOKEN=<token>
osdi backfill --org acme-core --since 2025-01-01 --endpoint https://contrib.acme.dev
osdi setup  # 维护菜单 → 删除临时 Token`,
        },
        {
          title: '团队远程状态（可选）',
          body: '本地 Terraform state 不含任何密钥，开箱即用。团队可随时迁移到 HCP Terraform（免费）或 S3/R2。',
          code: 'terraform -chdir=infra init -migrate-state',
        },
      ],
      footnote: '想查看全部命令参数或公开接口？请前往技术参考。',
    },
  },
  brand: {
    metaTitle: '品牌规范 · OSDI',
    metaDescription: 'OSDI 视觉系统：色彩、标志、字体与组件使用规范。',
    kicker: '品牌规范',
    title: 'OSDI 视觉系统',
    subtitle: '高对比白纸底面、利落 2px 边框、扁平强调色块，零模糊阴影。',
    tokensKicker: '色彩系统',
    tokensTitle: '一套色板，浅色与深色。',
    tokensBody: '默认浅色，支持高对比度深色反色模式。',
    tokens: [
      { token: 'bg', cssVar: '--bg', light: '#FFFFFF', dark: '#0D0D0D', usage: '页面背景' },
      {
        token: 'surface',
        cssVar: '--surface',
        light: '#FFFFFF',
        dark: '#161616',
        usage: '卡片与面板',
      },
      {
        token: 'surface-muted',
        cssVar: '--surface-muted',
        light: '#F6F5F1',
        dark: '#1F1F1F',
        usage: '辅助底色',
      },
      { token: 'ink', cssVar: '--ink', light: '#000000', dark: '#FAFAFA', usage: '正文与边框' },
      {
        token: 'ink-muted',
        cssVar: '--ink-muted',
        light: '#4B505B',
        dark: '#A1A7B3',
        usage: '次要文字',
      },
      {
        token: 'border',
        cssVar: '--border',
        light: '#000000',
        dark: '#FAFAFA',
        usage: '2px 实线边框',
      },
      {
        token: 'shadow',
        cssVar: '--shadow',
        light: '#000000',
        dark: '#8B5CF6',
        usage: '硬偏移投影',
      },
      { token: 'violet', cssVar: '--violet', light: '#8B5CF6', dark: '#A78BFA', usage: '主强调色' },
      { token: 'coral', cssVar: '--coral', light: '#FF702D', dark: '#FF702D', usage: '次强调色' },
      { token: 'lilac', cssVar: '--lilac', light: '#B6B0D0', dark: '#B6B0D0', usage: '柔和强调' },
      {
        token: 'green',
        cssVar: '--green',
        light: '#22C55E',
        dark: '#4ADE80',
        usage: '状态 / 成功',
      },
    ],
    markKicker: '标志',
    markTitle: '几何 OSDI 标志',
    markBody: '2×2 几何色块网格，配硬朗边框。最小尺寸 24px，四周保留至少 2px 留白。',
    markNote: '文字标使用大写 OSDI（Instrument Sans 700）。',
    typeKicker: '字体',
    typeTitle: '三款字体，分工清晰。',
    typeBody: '英文与界面用 Instrument Sans，中文用 Noto Sans SC，命令与数据用 JetBrains Mono。',
    typeSpecimens: [
      {
        name: 'Instrument Sans',
        sample: 'Run your open-source org like a product.',
        note: '标题与界面 · 400 / 600 / 700',
      },
      {
        name: 'Noto Sans SC',
        sample: '开源组织的治理与协作中枢。',
        note: '中文界面 · 400 / 600 / 700',
      },
      {
        name: 'JetBrains Mono',
        sample: 'osdi plan --format md',
        note: '命令与标签 · 400 / 600 / 700',
      },
    ],
    primitivesKicker: '基础组件',
    primitivesTitle: '按钮可按压，卡片保持利落。',
    primitivesBody: '交互按钮点击时压入硬投影，卡片与代码块保持统一边框与清晰层次。',
    btnPrimary: '三步部署',
    btnViolet: '紫罗兰按钮',
    btnCoral: '珊瑚橙按钮',
    btnGreen: '信号绿按钮',
    buttonsLabel: '按钮',
    chipInputLabel: '标签与输入框',
    cardCodeLabel: '卡片与代码',
    sampleInputLabel: '示例输入',
    wordmarkLabel: '文字标',
    cardSpecimenTitle: '2px 边框 · 4px 圆角 · 硬投影',
    cardSpecimenBody: '不使用模糊阴影、渐变或发光效果。',
    chipSample: 'osdi plan · 只读',
    inputPlaceholder: 'osdi search "scheduler timeout"',
    codeSample: `organization:
  github_org: acme-core
  manage_org_members: false`,
    rulesKicker: '设计准则',
    rulesTitle: '五条保持一致的规则。',
    rules: [
      '默认浅色，深色为高对比反色。',
      '结构元素统一 2px 边框与 4px 圆角。',
      '投影保持 3px / 4px 硬偏移，不模糊。',
      '强调色用纯色块，不用渐变与发光。',
      '等宽字体只用于命令、标签与数据。',
    ],
    footerNote: 'OSDI 品牌资产遵循 MIT 开源协议。',
  },
  reference: {
    metaIndexTitle: '技术参考 · OSDI',
    metaIndexDescription: 'OSDI 技术参考：可交互的 OpenAPI 3.1 调试台与 CLI 命令文档。',
    sidebarTitle: '技术参考',
    sidebarOverview: '概览',
    tocTitle: '本页目录',
    schemaLink: '下载 osdi-config.schema.json',
    englishNotice: 'API 与 CLI 规范以英文维护。',
    missingCliTitle: 'CLI 参考',
    missingCliBody: 'CLI 参考页面由 CLI 源码自动生成。',
    notFoundTitle: '找不到该页面',
    notFoundBody: '该技术参考页面不存在。',
    apiTab: 'OpenAPI',
    cliTab: 'CLI',
    backToReference: '技术参考',
    apiOverview: 'API 概览',
    cliOverview: 'CLI 概览',
    landing: {
      kicker: '技术参考',
      title: '两份独立参考，',
      titleAccent: '一个可交互中心。',
      subtitle: 'OpenAPI 接口与 osdi CLI 命令各自成册，并内置实时调试台。',
      endpointsChip: '{count} 个接口',
      commandsChip: '{count} 条命令',
      apiCard: {
        badge: 'OpenAPI 3.1',
        title: 'OpenAPI 接口参考',
        body: '所有公开只读接口、类型化参数、响应结构，以及可直接发送请求的调试台。',
        endpointCount: '{count} 个接口',
        playground: '可交互 API 调试台',
        baseHint: '支持切换任意 OSDI 实例',
        sample: 'GET /api/v1/threads?org=acme-core&limit=10',
        cta: '浏览 API 参考',
      },
      cliCard: {
        badge: 'osdi CLI',
        title: 'CLI 命令参考',
        body: '按工作流分组的所有命令与参数，提供交互式命令构建器与沙盒输出预览。',
        commandCount: '{count} 条命令',
        playground: '可交互 CLI 调试台',
        builderHint: '在线命令构建与运行',
        sample: 'osdi search "scheduler timeout" --org acme-core --format md',
        cta: '浏览 CLI 参考',
      },
      schemaStrip: {
        label: '配置 Schema',
        title: 'osdi-config.schema.json',
        body: '为所有 .osdi YAML 文件提供编辑器自动补全与严格校验。',
        cta: '下载 JSON Schema',
      },
      quickLabel: '快速跳转',
      quickApiLabel: '常用接口',
      quickCliLabel: '常用命令',
    },
    apiPlayground: {
      title: 'API 调试台',
      subtitle: '根据 OpenAPI 规范构建只读 GET 请求并直接发送。',
      baseLabel: 'Base URL',
      presetOpen: 'contrib.xaclabs.dev',
      presetLocal: 'localhost:8787',
      customLabel: '自定义',
      baseFromQuery: '已从 ?base= 读取 Base URL',
      pathParamsLabel: '路径参数',
      queryParamsLabel: '查询参数',
      noParams: '该接口没有参数。',
      required: '必填',
      optional: '可选',
      examplesLabel: '代码示例',
      tabCurl: 'cURL',
      tabFetch: 'fetch (JS/TS)',
      tabCli: 'osdi CLI',
      copy: '复制',
      copied: '已复制！',
      requestUrl: '请求地址',
      send: '发送请求',
      sending: '发送中…',
      response: '响应',
      empty: '发送请求后在此查看实时响应。',
      error: '请求失败，请检查目标服务是否可访问并允许跨域。',
      preview: '预览',
      raw: '源码',
      note: '公开 GET 接口无需 Token，响应仅在浏览器内展示。',
      typeLabel: '类型',
      defaultLabel: '默认值',
    },
    cliPlayground: {
      title: 'CLI 调试台',
      subtitle: '配置参数并针对线上接口或本地沙盒运行命令。',
      argsLabel: '位置参数',
      flagsLabel: '命令参数',
      noArgs: '该命令没有位置参数。',
      noFlags: '该命令没有专属参数。',
      formatLabel: '输出格式',
      maxCharsLabel: '字符预算',
      maxCharsPlaceholder: '0 表示不限制',
      baseLabel: '目标地址',
      presetOpen: 'contrib.xaclabs.dev',
      presetLocal: 'localhost:8787',
      presetCustom: '自定义',
      presetDemo: '示例数据',
      customBasePlaceholder: 'https://open.acme.dev',
      demoHint: '离线示例模式使用内置 fixture 输出。',
      baseFromQuery: '已从 ?base= 读取 Base URL',
      commandPreview: '命令预览',
      run: '发送实时请求',
      running: '请求中…',
      simulate: '模拟运行',
      sampleOutput: '示例输出',
      liveOutput: '实时响应',
      simulatedOutput: '模拟输出',
      terminal: '终端',
      empty: '运行命令后在此查看输出。',
      copyCommand: '复制命令',
      copyOutput: '复制输出',
      copied: '已复制！',
      budgetLabel: '字符预算',
      budgetOff: '不限制',
      chars: '{used} / {max} 字符',
      budgetOver: '已按 --max-chars 截断',
      offlineHint: '目标离线，已切换为示例数据。可启动本地服务或选择“示例数据”。',
      errorHint: '请检查接口地址，或切换到“示例数据”离线预览。',
      mappingLabel: 'GET 映射',
      unmapped: '沙盒命令（无 API 映射）',
      safety: {
        readOnly: '只读',
        localWrite: '本地写入',
        humanConfirmed: '人工确认写入',
      },
      inherited: '继承',
      defaultLabel: '默认',
      requiredLabel: '必填',
      optionalLabel: '可选',
      sandboxNote: '沙盒模式不会触碰 GitHub 或任何网络。',
      liveNote: '将从浏览器向所选 Base URL 发送真实 GET 请求。',
    },
  },
};

export const content: Record<Lang, SiteContent> = { en, zh };

export function getContent(lang: Lang): SiteContent {
  return content[lang];
}
