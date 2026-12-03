import type { ThrottlerOptions } from '@nestjs/throttler';

/** Same normalization as the login schema; anything else counts as ''. */
export function normalizeLoginEmail(body: unknown): string {
  const email = (body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/** Key of the per-account limit: the account AND the client, never the account alone. */
export function emailIpTracker(req: Record<string, any>): string {
  return `${normalizeLoginEmail(req.body)}|${String(req.ip)}`;
}

/**
 * Login limits: 10 per minute per IP, and 5 per 15 minutes per email and IP,
 * so attempts from elsewhere never lock an account. Counters are in memory:
 * per process and reset on restart (single-server deployment). `req.ip` is
 * the direct peer, as Express's "trust proxy" is off.
 */
export const LOGIN_THROTTLERS: ThrottlerOptions[] = [
  { name: 'ip', ttl: 60_000, limit: 10 },
  {
    name: 'email-ip',
    ttl: 15 * 60_000,
    limit: 5,
    getTracker: emailIpTracker,
  },
];
