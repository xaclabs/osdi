import { z } from 'zod';

export const OrgConfigSourceSchema = z.object({
  provider: z
    .string()
    .min(1)
    .transform((value) => value.toLowerCase()),
  name: z.string(),
  space_id: z.string().min(1),
  channel_id: z.string().min(1),
  kind: z.string().min(1),
  group_key: z.string().default(''),
});

export const OrgConfigMemberSchema = z.object({
  key: z.string().min(1),
  name: z.string().default(''),
  github_login: z.string().min(1),
  identities: z.record(z.string(), z.string()).default({}),
  org_role: z.string().default('member'),
  bio: z.string().default(''),
});

export const OrgConfigGroupSchema = z.object({
  key: z.string().min(1),
  kind: z.string().default('team'),
  description: z.string().default(''),
  leads: z.array(z.string()).default([]),
  members: z.array(z.string()).default([]),
  github_team: z
    .object({
      slug: z.string().min(1),
      privacy: z.string().default('closed'),
      parent_team: z.string().default(''),
    })
    .optional(),
});

export const OrgConfigLabelSchema = z.object({
  name: z.string().min(1),
  color: z.string().min(1),
  description: z.string().default(''),
});

export const OrgConfigRepoSettingsSchema = z.object({
  has_issues: z.boolean(),
  has_discussions: z.boolean(),
  has_wiki: z.boolean(),
  has_projects: z.boolean(),
  allow_squash_merge: z.boolean(),
  allow_merge_commit: z.boolean(),
  allow_rebase_merge: z.boolean(),
  delete_branch_on_merge: z.boolean(),
});

export const OrgConfigRepoSchema = z.object({
  name: z.string().min(1),
  full_name: z.string().transform((value) => value.toLowerCase()),
  description: z.string().default(''),
  homepage: z.string().default(''),
  topics: z.array(z.string()).default([]),
  archived: z.boolean().default(false),
  owner_groups: z.array(z.string()).default([]),
  settings: OrgConfigRepoSettingsSchema,
  labels: z.array(OrgConfigLabelSchema).default([]),
  team_permissions: z.record(z.string(), z.string()).default({}),
});

export const OrgConfigSchema = z.object({
  schema_version: z.literal(1),
  github_org: z
    .string()
    .min(1)
    .transform((value) => value.toLowerCase()),
  commit_sha: z.string().min(1),
  compiled_at: z.number().int(),
  organization: z.object({
    display_name: z.string().default(''),
    description: z.string().default(''),
    website: z.string().default(''),
    discussion_repo: z.string().default(''),
    manage_org_members: z.boolean().default(false),
    prune_unmanaged_labels: z.boolean().default(false),
  }),
  sources: z.array(OrgConfigSourceSchema).default([]),
  members: z.array(OrgConfigMemberSchema).default([]),
  groups: z.array(OrgConfigGroupSchema).default([]),
  repos: z.array(OrgConfigRepoSchema).default([]),
});

export type OrgConfig = z.infer<typeof OrgConfigSchema>;
export type OrgConfigInput = z.input<typeof OrgConfigSchema>;

// Backwards-compatible aliases for callers that still refer to the manifest name.
export const ManifestSchema = OrgConfigSchema;
export type Manifest = OrgConfig;

// Legacy per-entity aliases.
export const ManifestSourceSchema = OrgConfigSourceSchema;
export const ManifestMemberSchema = OrgConfigMemberSchema;
export const ManifestGroupSchema = OrgConfigGroupSchema;
export const ManifestRepoSchema = OrgConfigRepoSchema;
