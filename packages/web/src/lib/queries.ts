export const queryKeys = {
  meta: ['meta'] as const,
  org: (org: string) => ['org', org] as const,
  pulse: (org: string | null) => ['pulse', org ?? 'all'] as const,
  triage: (org: string | null) => ['triage', org ?? 'all'] as const,
  events: (org: string | null) => ['events', org ?? 'all'] as const,
  threads: (filters: Record<string, unknown>) => ['threads', filters] as const,
  context: (uri: string) => ['context', uri] as const,
  contributors: (filters: Record<string, unknown>) => ['contributors', filters] as const,
  contributor: (login: string, org: string | null) => ['contributor', login, org ?? 'all'] as const,
  proofVerification: (login: string) => ['proof-verification', login] as const,
  health: ['health'] as const,
};
