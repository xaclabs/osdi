import { createApp, getOpenAPIDocument } from './app';
import type { OSDIConfig, OSDIEnv } from './config';
import { runScheduled } from './cron/scheduler';
import { authenticateInternal, type InternalAuth, verifyAdminToken } from './lib/auth';
import {
  assertPublicDiscordChannel,
  DISCORD_API_BASE,
  DISCORD_CHANNEL_TYPE_GUILD_FORUM,
  DISCORD_CHANNEL_TYPE_PRIVATE_THREAD,
  DISCORD_OVERWRITE_MEMBER,
  DISCORD_OVERWRITE_ROLE,
  DISCORD_VIEW_CHANNEL,
  type DiscordChannelLike,
  type DiscordChannelMetaUpdate,
  type DiscordExistingThreadState,
  type DiscordPermissionOverwrite,
  type DiscordSkippedChannel,
  type DiscordSkippedChannelReason,
  DiscordSyncHttpError,
  type DiscordSyncSource,
  type FetchDiscordSyncBatchOptions,
  type FetchDiscordSyncBatchResult,
  fetchDiscordSyncBatch,
  isPublicDiscordChannel,
  isPublicForumChannel,
} from './lib/discord-sync';
import {
  chunkIngestBatch,
  type FetchGithubSyncBatchOptions,
  type FetchGithubSyncBatchResult,
  fetchGithubSyncBatch,
  GITHUB_GRAPHQL_URL,
  GithubSyncHttpError,
  type IngestBatchPayload,
  type IngestCommentPayload,
  type IngestPrDetailsPayload,
  type IngestThreadPayload,
  MAX_FTS_BODY_BYTES,
  truncateBodyText,
} from './lib/github-sync';
import { type VerifiedGithubOidc, verifyGithubActionsOidcToken } from './lib/oidc';
import {
  applyOrgConfig,
  syncLatestOrgConfigFromGithub,
  syncOrgConfigFromGithub,
} from './lib/org-sync';
import {
  type ContributorCardInput,
  type ContributorCardTheme,
  escapeXml,
  renderContributorCardSvg,
} from './lib/svg';
import { compileYamlConfig } from './lib/yaml-config';
import { MIGRATIONS, type MigrationEntry } from './migrations';
import {
  type ApplyIngestBatchOptions,
  type ApplyIngestBatchResult,
  applyIngestBatch,
  handleInternalIngestBatch,
} from './routes/internal';
import { handleGithubWebhook } from './routes/webhooks';

const app = createApp();

export default {
  async fetch(request: Request, env: OSDIEnv, ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request, env, ctx);
  },
  async scheduled(
    _controller: ScheduledController,
    env: OSDIEnv,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const summary = await runScheduled(env);
    console.log(
      JSON.stringify({
        msg: 'osdi.cron.completed',
        tasks_run: summary.tasksRun,
        budget_used: summary.budgetUsed,
        errors: summary.errors,
      }),
    );
  },
} satisfies ExportedHandler<OSDIEnv>;

export type {
  ApplyIngestBatchOptions,
  ApplyIngestBatchResult,
  ContributorCardInput,
  ContributorCardTheme,
  DiscordChannelLike,
  DiscordChannelMetaUpdate,
  DiscordExistingThreadState,
  DiscordPermissionOverwrite,
  DiscordSkippedChannel,
  DiscordSkippedChannelReason,
  DiscordSyncSource,
  FetchDiscordSyncBatchOptions,
  FetchDiscordSyncBatchResult,
  FetchGithubSyncBatchOptions,
  FetchGithubSyncBatchResult,
  IngestBatchPayload,
  IngestCommentPayload,
  IngestPrDetailsPayload,
  IngestThreadPayload,
  InternalAuth,
  MigrationEntry,
  OSDIConfig,
  OSDIEnv,
  VerifiedGithubOidc,
};
export {
  applyIngestBatch,
  applyOrgConfig,
  assertPublicDiscordChannel,
  authenticateInternal,
  chunkIngestBatch,
  compileYamlConfig,
  createApp,
  DISCORD_API_BASE,
  DISCORD_CHANNEL_TYPE_GUILD_FORUM,
  DISCORD_CHANNEL_TYPE_PRIVATE_THREAD,
  DISCORD_OVERWRITE_MEMBER,
  DISCORD_OVERWRITE_ROLE,
  DISCORD_VIEW_CHANNEL,
  DiscordSyncHttpError,
  escapeXml,
  fetchDiscordSyncBatch,
  fetchGithubSyncBatch,
  GITHUB_GRAPHQL_URL,
  GithubSyncHttpError,
  getOpenAPIDocument,
  handleGithubWebhook,
  handleInternalIngestBatch,
  isPublicDiscordChannel,
  isPublicForumChannel,
  MAX_FTS_BODY_BYTES,
  MIGRATIONS,
  renderContributorCardSvg,
  runScheduled,
  syncLatestOrgConfigFromGithub,
  syncOrgConfigFromGithub,
  truncateBodyText,
  verifyAdminToken,
  verifyGithubActionsOidcToken,
};
