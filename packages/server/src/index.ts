import { createApp } from './app';
import type { OSDIEnv } from './config';
import { runScheduled } from './cron/scheduler';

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

export { createApp };
