import { envSchema } from '../config/env.schema';
import { JIRA_CALLBACK_PATH, jiraOAuthConfig } from './jira-oauth.config';

const KEY = Buffer.alloc(32, 7).toString('base64');

describe('jiraOAuthConfig', () => {
  it('is null when Jira is not configured', () => {
    expect(jiraOAuthConfig(envSchema.parse({}))).toBeNull();
  });

  it('derives the callback URL from APP_URL and decodes the key', () => {
    const config = jiraOAuthConfig(
      envSchema.parse({
        APP_URL: 'http://localhost:3000',
        JIRA_CLIENT_ID: 'client-id',
        JIRA_CLIENT_SECRET: 'client-secret',
        JIRA_TOKEN_ENCRYPTION_KEY: KEY,
      }),
    );
    expect(config).toEqual({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      encryptionKey: Buffer.alloc(32, 7),
      callbackUrl: 'http://localhost:3000/api/jira/oauth/callback',
    });
  });

  it('uses only the origin of APP_URL for the callback', () => {
    const config = jiraOAuthConfig(
      envSchema.parse({
        APP_URL: 'https://app.example.com/',
        JIRA_CLIENT_ID: 'client-id',
        JIRA_CLIENT_SECRET: 'client-secret',
        JIRA_TOKEN_ENCRYPTION_KEY: KEY,
      }),
    );
    expect(config?.callbackUrl).toBe(
      `https://app.example.com${JIRA_CALLBACK_PATH}`,
    );
  });
});
