import type { Env } from '../config/env.schema';

/**
 * Path of the OAuth callback route. The full URL must equal the callback
 * registered in the Atlassian developer console.
 */
export const JIRA_CALLBACK_PATH = '/api/jira/oauth/callback';

/** Scopes requested at consent and required in the granted scope. */
export const JIRA_SCOPES = [
  'read:jira-work',
  'write:jira-work',
  'read:jira-user',
  'offline_access',
] as const;

/** Server-side Jira OAuth settings. Never sent to the browser. */
export interface JiraOAuthConfig {
  clientId: string;
  clientSecret: string;
  /** 32-byte AES-256-GCM key for the stored tokens. */
  encryptionKey: Buffer;
  /** APP_URL's origin + JIRA_CALLBACK_PATH. */
  callbackUrl: string;
}

/**
 * The Jira OAuth settings, or null when Jira is not configured. The env schema
 * already guarantees that the three variables are all set or all unset.
 */
export function jiraOAuthConfig(
  env: Pick<
    Env,
    | 'APP_URL'
    | 'JIRA_CLIENT_ID'
    | 'JIRA_CLIENT_SECRET'
    | 'JIRA_TOKEN_ENCRYPTION_KEY'
  >,
): JiraOAuthConfig | null {
  const {
    JIRA_CLIENT_ID: clientId,
    JIRA_CLIENT_SECRET: clientSecret,
    JIRA_TOKEN_ENCRYPTION_KEY: key,
  } = env;
  if (!clientId || !clientSecret || !key) {
    return null;
  }
  return {
    clientId,
    clientSecret,
    encryptionKey: Buffer.from(key, 'base64'),
    callbackUrl: `${new URL(env.APP_URL).origin}${JIRA_CALLBACK_PATH}`,
  };
}
