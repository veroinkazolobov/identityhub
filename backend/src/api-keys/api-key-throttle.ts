import type { ThrottlerOptions } from '@nestjs/throttler';
import { API_KEY_PREFIX } from './api-key.auth';

const KEY_ID = new RegExp(`^${API_KEY_PREFIX}_([0-9a-f]{16})_`);

/**
 * The key id of an (already authenticated) API request. The Authorization
 * header is split as the authentication library reads it: surrounding and
 * repeated whitespace ignored, the "Bearer" scheme in any case, exactly one
 * token. Every form the library accepts is then counted under the same key.
 */
export function apiKeyTracker(req: Record<string, any>): string {
  const header = (req.headers as Record<string, unknown> | undefined)
    ?.authorization;
  const [scheme, token, ...rest] =
    typeof header === 'string' ? header.trim().split(/\s+/) : [];
  const match =
    scheme?.toLowerCase() === 'bearer' && token && rest.length === 0
      ? KEY_ID.exec(token)
      : null;
  return match ? `key:${match[1]}` : `ip:${String(req.ip)}`;
}

/**
 * External API limit: 30 requests per minute per API key. Applied only on
 * @ApiKeyOnly() routes (login skips it), after authentication, so invalid
 * keys aren't counted. In memory, like the login limits.
 */
export const API_KEY_THROTTLER: ThrottlerOptions = {
  // Named "default" so a 429 carries the standard Retry-After header (other
  // names add a suffix, e.g. Retry-After-api-key).
  name: 'default',
  ttl: 60_000,
  limit: 30,
  getTracker: apiKeyTracker,
};
