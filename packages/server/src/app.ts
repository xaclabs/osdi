import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { SigningKeyNotConfiguredError } from './lib/secrets';
import { validationErrorBody } from './lib/util';
import { handleInternalIngestBatch } from './routes/internal';
import { registerPublicRoutes } from './routes/public';
import { handleGithubWebhook } from './routes/webhooks';
import type { AppEnv } from './types';

export const OPENAPI_INFO = {
  title: 'OSDI API',
  version: '1.0.0',
  description:
    'Open-Source Developer Infrastructure — public read-only API, contributor proofs, and ingestion endpoints.',
} as const;

const openApiConfig = () => ({
  openapi: '3.1.0' as const,
  info: OPENAPI_INFO,
  servers: [{ url: '/' }],
});

function errorMessageChain(err: unknown): string[] {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current === 'string') {
      messages.push(current);
      break;
    }
    if (current instanceof Error) {
      messages.push(current.message);
      current = current.cause;
      continue;
    }
    if (typeof current === 'object') {
      const record = current as { message?: unknown; cause?: unknown };
      if (typeof record.message === 'string') messages.push(record.message);
      current = record.cause;
      continue;
    }
    break;
  }
  return messages;
}

export function createApp() {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(validationErrorBody(result.error.issues), 400);
      }
      return undefined;
    },
  });

  app.onError((err, c) => {
    console.error('[osdi] request error:', err);
    if (err instanceof SigningKeyNotConfiguredError) {
      return c.json(
        {
          ok: false,
          error: 'signing_key_not_configured',
          message:
            'Ed25519 signing key is not configured. Run `osdi setup` to configure Worker Secrets.',
        },
        503,
      );
    }
    if (errorMessageChain(err).some((message) => /no such table/i.test(message))) {
      return c.json(
        {
          ok: false,
          error: 'database_not_migrated',
          message:
            'D1 schema is not initialized. Run: mise run migrate (or cf d1 migrations apply <database_id> --dir <migrations_dir>)',
        },
        503,
      );
    }
    return c.json({ ok: false, error: 'internal_error' }, 500);
  });

  // Public read-only CORS for browser clients (Try-It panel, third-party verifiers).
  // Deliberately NOT applied to /api/internal/* or /webhooks/*.
  const publicReadCors = cors({
    origin: '*',
    allowMethods: ['GET', 'HEAD', 'OPTIONS'],
    allowHeaders: ['Accept', 'Content-Type', 'If-None-Match'],
    maxAge: 86400,
  });
  app.use('/api/v1/*', publicReadCors);
  app.use('/c/*', publicReadCors);
  app.use('/.well-known/*', publicReadCors);
  app.use('/openapi.json', publicReadCors);

  registerPublicRoutes(app);

  // Ingestion and internal write APIs
  app.post('/webhooks/github', handleGithubWebhook);
  app.post('/api/internal/ingest/batch', handleInternalIngestBatch);

  // OpenAPI 3.1 contract
  app.get('/openapi.json', (c) => c.json(app.getOpenAPI31Document(openApiConfig())));

  return app;
}

export function getOpenAPIDocument(app: ReturnType<typeof createApp>) {
  return app.getOpenAPI31Document(openApiConfig());
}
