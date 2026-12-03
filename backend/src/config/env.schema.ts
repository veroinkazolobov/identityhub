import { z } from 'zod';
import { DEFAULT_DATABASE_URL, resolveDatabaseUrl } from './paths';

/** A lifetime in whole minutes, hours or days, e.g. "30m", "2h", "1d". */
const duration = z
  .string()
  .regex(/^[1-9]\d*[mhd]$/, 'must be like "30m", "2h" or "1d"')
  .transform((value) => value as `${number}${'m' | 'h' | 'd'}`);

/** An optional value where an empty string (`KEY=` in .env) means unset. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (value === '' ? undefined : value),
    schema.optional(),
  );

/** An http(s) origin, e.g. http://localhost:4200: no path, query or credentials. */
const origin = z
  .url({ protocol: /^https?$/, abort: true })
  .refine(
    (value) => value.replace(/\/$/, '') === new URL(value).origin,
    'must be an origin like http://localhost:4200 (no path, query, fragment or credentials)',
  )
  .transform((value) => new URL(value).origin);

/** 32 random bytes in standard base64, as printed by `openssl rand -base64 32`. */
const encryptionKey = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9+/]{43}=$/,
    'must be 32 random bytes in base64 (generate with: openssl rand -base64 32)',
  );

/** Jira OAuth is configured with all three of these, or with none of them. */
export const JIRA_OAUTH_VARIABLES = [
  'JIRA_CLIENT_ID',
  'JIRA_CLIENT_SECRET',
  'JIRA_TOKEN_ENCRYPTION_KEY',
] as const;

/**
 * Environment variables, validated once at startup by ConfigModule.
 * The app refuses to boot if any value is invalid.
 * Messages never include the rejected value (it may be a secret).
 */
export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    // Public origin of the app. Must match the Atlassian OAuth callback host,
    // so it is fixed to http://localhost:3000 for local runs.
    APP_URL: z.url().default('http://localhost:3000'),
    // SQLite only. Relative paths are resolved against the backend folder,
    // so the value always points at the same file regardless of the cwd.
    DATABASE_URL: z
      .string()
      .startsWith('file:', 'must be a SQLite file: URL')
      .default(DEFAULT_DATABASE_URL)
      .transform(resolveDatabaseUrl),
    // Browser sessions: never valid past the absolute lifetime, and ended
    // after this much inactivity.
    SESSION_ABSOLUTE_TTL: duration.default('12h'),
    SESSION_IDLE_TTL: duration.default('2h'),
    // Where the browser is sent after the Jira OAuth callback. Unset means
    // APP_URL's origin (the built UI); .env.development sets the dev server.
    FRONTEND_URL: optional(origin),
    // Atlassian OAuth 2.0 (3LO) app credentials and the key that encrypts the
    // stored Jira tokens. All three or none: without them Jira is "not configured".
    JIRA_CLIENT_ID: optional(z.string().trim().min(1)),
    JIRA_CLIENT_SECRET: optional(z.string().trim().min(1)),
    JIRA_TOKEN_ENCRYPTION_KEY: optional(encryptionKey),
  })
  .superRefine((env, ctx) => {
    const missing = JIRA_OAUTH_VARIABLES.filter(
      (key) => env[key] === undefined,
    );
    if (missing.length > 0 && missing.length < JIRA_OAUTH_VARIABLES.length) {
      for (const key of missing) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `is required when any of ${JIRA_OAUTH_VARIABLES.join(', ')} is set (set all three, or none to run without Jira)`,
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;
