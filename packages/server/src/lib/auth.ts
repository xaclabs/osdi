import type { OSDIConfig, OSDIEnv } from '../config';
import { timingSafeEqualStrings } from './crypto';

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

export type InternalAuth = { kind: 'admin' };

/** Internal write endpoints authenticate solely with the admin Bearer token. */
export async function authenticateInternal(
  request: Request,
  env: OSDIEnv,
  _config?: OSDIConfig,
  _fetchImpl?: typeof fetch,
): Promise<InternalAuth | null> {
  const authorizationHeader = request.headers.get('authorization');
  if (await verifyAdminToken(authorizationHeader, env.OSDI_ADMIN_TOKEN)) {
    return { kind: 'admin' };
  }
  return null;
}
