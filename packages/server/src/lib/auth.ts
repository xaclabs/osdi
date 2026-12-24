import type { OSDIConfig, OSDIEnv } from '../config';
import { defaultFetch } from '../cron/budget';
import { timingSafeEqualStrings } from './crypto';
import { verifyGithubActionsOidcToken } from './oidc';

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status: 401 | 403 = 401,
  ) {
    super(message);
  }
}

export async function verifyAdminToken(
  authorizationHeader: string | null | undefined,
  adminToken: string | undefined,
): Promise<boolean> {
  if (!adminToken) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader ?? '');
  if (!match) return false;
  return timingSafeEqualStrings(match[1].trim(), adminToken);
}

export type InternalAuth =
  | { kind: 'admin' }
  | { kind: 'github_oidc'; org: string; repo: string; ref: string; sub: string }
  | { kind: 'cloud'; subject: string; allowedOrgs?: string[] };

/**
 * Internal write authentication:
 * 1. Cloud extension hook (`OSDI_AUTHENTICATE_INTERNAL`) when configured.
 * 2. Self-hosted admin Bearer token.
 * 3. GitHub Actions OIDC ID token for `<org>/.osdi` when orgs are configured.
 */
export async function authenticateInternal(
  request: Request,
  env: OSDIEnv,
  config?: OSDIConfig,
  fetchImpl?: typeof fetch,
): Promise<InternalAuth | null> {
  if (env.OSDI_AUTHENTICATE_INTERNAL && config) {
    return await env.OSDI_AUTHENTICATE_INTERNAL(request, config);
  }

  const authorizationHeader = request.headers.get('authorization');
  if (await verifyAdminToken(authorizationHeader, env.OSDI_ADMIN_TOKEN)) {
    return { kind: 'admin' };
  }

  if (config && config.orgs.length > 0) {
    const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader ?? '');
    const token = match ? match[1].trim() : '';
    if (token.split('.').length === 3) {
      const verified = await verifyGithubActionsOidcToken(token, {
        expectedAudience: config.public_url,
        allowedOrgs: config.orgs,
        fetchImpl: fetchImpl ?? env.OSDI_FETCH ?? defaultFetch,
      });
      if (verified) {
        return {
          kind: 'github_oidc',
          org: verified.org,
          repo: verified.repo,
          ref: verified.ref,
          sub: verified.sub,
        };
      }
    }
  }

  return null;
}
