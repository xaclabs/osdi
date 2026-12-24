import { createApp, getOpenAPIDocument } from './app';
import type { OSDIConfig, OSDIEnv } from './config';
import { runScheduled } from './cron/scheduler';
import { authenticateInternal, type InternalAuth, verifyAdminToken } from './lib/auth';
import { type VerifiedGithubOidc, verifyGithubActionsOidcToken } from './lib/oidc';
import {
  applyOrgConfig,
  syncLatestOrgConfigFromGithub,
  syncOrgConfigFromGithub,
} from './lib/org-sync';
import { compileYamlConfig } from './lib/yaml-config';
import { MIGRATIONS, type MigrationEntry } from './migrations';
import { handleInternalIngestBatch } from './routes/internal';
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

export type { InternalAuth, MigrationEntry, OSDIConfig, OSDIEnv, VerifiedGithubOidc };
export {
  applyOrgConfig,
  authenticateInternal,
  compileYamlConfig,
  createApp,
  getOpenAPIDocument,
  handleGithubWebhook,
  handleInternalIngestBatch,
  MIGRATIONS,
  runScheduled,
  syncLatestOrgConfigFromGithub,
  syncOrgConfigFromGithub,
  verifyAdminToken,
  verifyGithubActionsOidcToken,
};
