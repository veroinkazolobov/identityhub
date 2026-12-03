import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { JIRA_OAUTH_CONFIG } from './jira.tokens';
import { JIRA_SCOPES, type JiraOAuthConfig } from './jira-oauth.config';

/** Fixed Atlassian endpoints: never taken from configuration or the client. */
export const ATLASSIAN_AUTH_BASE = 'https://auth.atlassian.com';
export const ATLASSIAN_API_BASE = 'https://api.atlassian.com';
const TIMEOUT_MS = 10_000;

/**
 * Why a call failed. Carries no response body, token or URL. Classified by
 * the OAuth `error` code when Atlassian sends one, else by the HTTP status:
 * - `invalid_grant`: the refresh token or code is unusable.
 * - `rejected`: refused without being processed: an explicit OAuth client or
 *   request error (invalid_client, invalid_request, unauthorized_client,
 *   unsupported_grant_type, invalid_scope) or 429 from the rate limiter.
 *   No token was issued, so nothing was rotated.
 * - `unknown_outcome`: timeout, network error, 408, 5xx, or any other error
 *   response: the request may have been processed (a token rotated).
 * - `invalid_response`: a 2xx whose body is not what Atlassian documents
 *   (e.g. no refresh_token): the request was processed.
 */
export type AtlassianErrorKind =
  'invalid_grant' | 'rejected' | 'unknown_outcome' | 'invalid_response';

/** RFC 6749 §5.2 token errors that mean "refused, nothing issued". */
const DEFINITE_OAUTH_ERRORS = new Set([
  'invalid_client',
  'invalid_request',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
]);

export class AtlassianError extends Error {
  constructor(
    readonly kind: AtlassianErrorKind,
    readonly status?: number,
    /** Atlassian's `error` field, only if it is a short identifier. */
    readonly code?: string,
  ) {
    super(
      `Atlassian request failed: ${kind}${status ? ` (HTTP ${status})` : ''}${code ? ` ${code}` : ''}`,
    );
    this.name = 'AtlassianError';
  }
}

export interface AtlassianTokens {
  accessToken: string;
  refreshToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  scopes: string[];
}

export interface JiraSite {
  cloudId: string;
  name: string;
  url: string;
}

const tokenResponse = z.object({
  access_token: z.string().min(1),
  // Required: Atlassian always rotates (verified with the real app). A
  // response without one means the old token may be gone; never keep it.
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  scope: z.string(),
});

const resourcesResponse = z.array(
  z.object({
    id: z.string().min(1),
    name: z.string(),
    url: z.url({ protocol: /^https$/ }),
    scopes: z.array(z.string()),
  }),
);

// Jira's /myself also returns email, name, groups, locale: only the id is kept.
const myselfResponse = z.object({ accountId: z.string().min(1).max(128) });

const errorCodeOf = (body: unknown): string | undefined => {
  const code = (body as { error?: unknown } | null)?.error;
  return typeof code === 'string' && /^[a-z_]{1,64}$/.test(code)
    ? code
    : undefined;
};

/**
 * Atlassian OAuth 2.0 (3LO) and the two API calls the connection needs.
 * Only constructed calls to fixed hosts; every response is validated.
 */
@Injectable()
export class AtlassianOAuthClient {
  constructor(
    @Inject(JIRA_OAUTH_CONFIG) private readonly config: JiraOAuthConfig | null,
  ) {}

  private get settings(): JiraOAuthConfig {
    if (!this.config) {
      throw new Error('Jira OAuth is not configured');
    }
    return this.config;
  }

  authorizeUrl(state: string): string {
    const url = new URL('/authorize', ATLASSIAN_AUTH_BASE);
    url.search = new URLSearchParams({
      audience: 'api.atlassian.com',
      client_id: this.settings.clientId,
      scope: JIRA_SCOPES.join(' '),
      redirect_uri: this.settings.callbackUrl,
      state,
      response_type: 'code',
      prompt: 'consent',
    }).toString();
    return url.toString();
  }

  exchangeCode(code: string): Promise<AtlassianTokens> {
    return this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.settings.callbackUrl,
    });
  }

  refresh(refreshToken: string): Promise<AtlassianTokens> {
    return this.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
  }

  /** The grant's Jira sites (Confluence-only resources are left out). */
  async jiraSites(accessToken: string): Promise<JiraSite[]> {
    const body = await this.call(
      `${ATLASSIAN_API_BASE}/oauth/token/accessible-resources`,
      { accessToken },
    );
    const parsed = resourcesResponse.safeParse(body);
    if (!parsed.success) {
      throw new AtlassianError('invalid_response');
    }
    return parsed.data
      .filter(
        (r) =>
          r.scopes.includes('read:jira-work') &&
          r.scopes.includes('write:jira-work'),
      )
      .map((r) => ({
        cloudId: r.id,
        name: r.name,
        url: new URL(r.url).origin,
      }));
  }

  /** The Atlassian account id of the user who granted access. */
  async accountId(accessToken: string, cloudId: string): Promise<string> {
    const body = await this.call(
      `${ATLASSIAN_API_BASE}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/myself`,
      { accessToken },
    );
    const parsed = myselfResponse.safeParse(body);
    if (!parsed.success) {
      throw new AtlassianError('invalid_response');
    }
    return parsed.data.accountId;
  }

  private async token(params: Record<string, string>) {
    const body = await this.call(`${ATLASSIAN_AUTH_BASE}/oauth/token`, {
      json: {
        ...params,
        client_id: this.settings.clientId,
        client_secret: this.settings.clientSecret,
      },
    });
    const parsed = tokenResponse.safeParse(body);
    if (!parsed.success) {
      throw new AtlassianError('invalid_response');
    }
    return {
      accessToken: parsed.data.access_token,
      refreshToken: parsed.data.refresh_token,
      expiresIn: parsed.data.expires_in,
      scopes: parsed.data.scope.split(/\s+/).filter(Boolean),
    };
  }

  private async call(
    url: string,
    options: { accessToken?: string; json?: unknown },
  ): Promise<unknown> {
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(url, {
        method: options.json ? 'POST' : 'GET',
        headers: {
          Accept: 'application/json',
          ...(options.json ? { 'Content-Type': 'application/json' } : {}),
          ...(options.accessToken
            ? { Authorization: `Bearer ${options.accessToken}` }
            : {}),
        },
        body: options.json ? JSON.stringify(options.json) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await response.text();
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
    } catch {
      // Timeout, DNS, connection reset, redirect: the outcome is unknown.
      throw new AtlassianError('unknown_outcome');
    }
    if (response.ok) {
      return body;
    }
    const { status } = response;
    const code = errorCodeOf(body);
    // An explicit OAuth error code decides first; the status only without one.
    if (code === 'invalid_grant') {
      throw new AtlassianError('invalid_grant', status, code);
    }
    if (code && DEFINITE_OAUTH_ERRORS.has(code)) {
      throw new AtlassianError('rejected', status, code);
    }
    if (status === 429) {
      // Atlassian's rate limiter refuses before processing.
      throw new AtlassianError('rejected', status, code);
    }
    // 408, 5xx, other codes (server_error, temporarily_unavailable, ...) and
    // bare 4xx (e.g. an HTML page from an intermediary): can't tell.
    throw new AtlassianError('unknown_outcome', status, code);
  }
}
