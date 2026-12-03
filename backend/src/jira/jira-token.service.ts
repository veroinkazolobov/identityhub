import { Inject, Injectable, Logger } from '@nestjs/common';
import { Clock } from '../common/clock';
import { JiraConnectionStatus } from '../generated/prisma/client';
import { AtlassianError, AtlassianOAuthClient } from './atlassian-oauth.client';
import { JiraApiError } from './jira-api.client';
import { JiraConnectionRepository } from './jira-connection.repository';
import {
  jiraNotConfigured,
  jiraNotConnected,
  jiraReconnectRequired,
  jiraUnavailable,
} from './jira.errors';
import { JIRA_OAUTH_CONFIG } from './jira.tokens';
import type { JiraOAuthConfig } from './jira-oauth.config';
import { JiraTokenCodec, type StoredJiraTokens } from './jira-token.codec';

/** Refresh when the access token expires within this time. */
export const REFRESH_BEFORE_EXPIRY_MS = 60_000;
/** While a refresh is pending, keep using the access token until this close to expiry. */
export const PENDING_USE_UNTIL_MS = 10_000;
/** The one retry is not sent sooner than this after the first attempt. */
export const REFRESH_RETRY_MIN_DELAY_MS = 30_000;
/**
 * Atlassian accepts a refresh token again for 10 minutes after rotating it.
 * Retries of a refresh with an unknown outcome stay within half of that.
 */
export const REFRESH_RETRY_WINDOW_MS = 5 * 60_000;
/** The first refresh request and at most one retry. */
export const MAX_REFRESH_ATTEMPTS = 2;

type Connection = NonNullable<
  Awaited<ReturnType<JiraConnectionRepository['findByOrganization']>>
>;

/**
 * Hands out a valid Jira access token for an organization, refreshing it when
 * needed. Atlassian rotates refresh tokens and treats reuse outside its
 * 10-minute leeway as a breach, so a refresh token is never sent again
 * unless that is known to be safe:
 *
 * - Before a refresh request, `refreshStartedAt` (first attempt) and
 *   `refreshAttempts` are saved; both are cleared only together with the new
 *   tokens. The state is in the database: it survives restarts and crashes.
 * - Unknown outcome (timeout, network error, 408, 5xx): 503, no automatic
 *   retry. One later request may send the same refresh token again, no
 *   sooner than 30 s and no later than 5 minutes after the first attempt.
 *   A second unknown outcome, or a request after the 5 minutes, sets
 *   NEEDS_RECONNECT without calling Atlassian.
 * - Definite rejection (invalid_client, invalid_request, unauthorized_client,
 *   unsupported_grant_type, invalid_scope, 429): nothing was rotated. The
 *   attempt is taken back, the connection stays ACTIVE, 503.
 * - invalid_grant, or a 2xx without a usable refresh token: NEEDS_RECONNECT.
 * - While a refresh is pending, the stored access token is still used if it
 *   is valid for more than 10 s (it never touches the refresh token).
 * - One refresh at a time per organization in this process; across processes
 *   the conditional claim lets only one request send it.
 */
@Injectable()
export class JiraTokenService {
  private readonly logger = new Logger(JiraTokenService.name);
  private readonly inFlight = new Map<string, Promise<string>>();

  constructor(
    @Inject(JIRA_OAUTH_CONFIG) private readonly config: JiraOAuthConfig | null,
    private readonly connections: JiraConnectionRepository,
    private readonly codec: JiraTokenCodec,
    private readonly atlassian: AtlassianOAuthClient,
    private readonly clock: Clock,
  ) {}

  async getAccessToken(organizationId: string): Promise<string> {
    if (!this.config) {
      throw jiraNotConfigured();
    }
    const connection = await this.load(organizationId);
    if (!this.needsRefresh(connection)) {
      return (await this.decode(connection)).accessToken;
    }
    let pending = this.inFlight.get(organizationId);
    if (!pending) {
      pending = this.refresh(organizationId).finally(() =>
        this.inFlight.delete(organizationId),
      );
      this.inFlight.set(organizationId, pending);
    }
    return pending;
  }

  /**
   * Calls Jira with the organization's access token. A 401 means Jira didn't
   * accept the token (revoked, or invalid before its expiry): the token is
   * marked expired, so the next use refreshes it deliberately.
   * - `retryOnUnauthorized`: one retry in this request with a freshly
   *   refreshed token. If that is refused too, access was revoked:
   *   NEEDS_RECONNECT. Safe for creating issues too: Jira refuses a 401
   *   before processing anything.
   * - Otherwise no retry: 503, try again.
   * Any other error (a timeout, a 5xx, ...) is passed on unchanged and is
   * never retried here.
   */
  async withAccessToken<T>(
    organizationId: string,
    call: (accessToken: string) => Promise<T>,
    options: { retryOnUnauthorized: boolean },
  ): Promise<T> {
    const accessToken = await this.getAccessToken(organizationId);
    try {
      return await call(accessToken);
    } catch (error) {
      if (!isUnauthorized(error)) {
        throw error;
      }
      await this.markAccessTokenRejected(organizationId, accessToken);
      this.logger.warn(
        `Jira refused the access token of organization ${organizationId} (HTTP 401); ${options.retryOnUnauthorized ? 'refreshing it and retrying once' : 'it will be refreshed on the next request'}`,
      );
      if (!options.retryOnUnauthorized) {
        throw jiraUnavailable();
      }
    }
    const fresh = await this.getAccessToken(organizationId);
    try {
      return await call(fresh);
    } catch (error) {
      if (isUnauthorized(error)) {
        await this.markRevoked(organizationId, fresh);
        throw jiraReconnectRequired();
      }
      throw error;
    }
  }

  /**
   * Makes the next getAccessToken() refresh, even before the expiry time.
   * Only if the stored access token is still `accessToken`: a newer token
   * stored by another request meanwhile is never touched.
   */
  async markAccessTokenRejected(
    organizationId: string,
    accessToken: string,
  ): Promise<boolean> {
    const connection = await this.storedWith(organizationId, accessToken);
    return connection
      ? this.connections.expireAccessToken(connection, this.clock.now())
      : false;
  }

  /** A freshly refreshed token was refused too: the grant was revoked. */
  private async markRevoked(
    organizationId: string,
    accessToken: string,
  ): Promise<void> {
    const connection = await this.storedWith(organizationId, accessToken);
    if (connection) {
      await this.connections.markNeedsReconnect(connection);
      this.logger.warn(
        `Jira connection of organization ${organizationId} needs reconnecting: a refreshed access token was refused (HTTP 401)`,
      );
    }
  }

  /** The active connection, only if its stored access token is this one. */
  private async storedWith(organizationId: string, accessToken: string) {
    const connection =
      await this.connections.findByOrganization(organizationId);
    if (
      !connection ||
      connection.status === JiraConnectionStatus.NEEDS_RECONNECT
    ) {
      return null;
    }
    try {
      const stored = this.codec.decode(organizationId, connection.tokensEnc);
      return stored.accessToken === accessToken ? connection : null;
    } catch {
      return null;
    }
  }

  private async refresh(organizationId: string): Promise<string> {
    // Read again: another request may have refreshed in the meantime.
    const connection = await this.load(organizationId);
    if (!this.needsRefresh(connection)) {
      return (await this.decode(connection)).accessToken;
    }
    const now = this.clock.now();
    const { refreshStartedAt, refreshAttempts } = connection;
    if (refreshStartedAt) {
      const elapsed = now.getTime() - refreshStartedAt.getTime();
      if (
        elapsed >= REFRESH_RETRY_WINDOW_MS ||
        refreshAttempts >= MAX_REFRESH_ATTEMPTS
      ) {
        // The stored refresh token may have been rotated by a request whose
        // answer was lost; sending it now could revoke the whole grant.
        return this.reconnect(connection, 'refresh outcome unknown');
      }
      if (elapsed < REFRESH_RETRY_MIN_DELAY_MS) {
        // Too soon for the one retry: give a short outage time to pass.
        throw jiraUnavailable();
      }
    }
    const { refreshToken } = await this.decode(connection);
    if (!(await this.connections.claimRefresh(connection, now))) {
      // Reconnected, disconnected or claimed by another process meanwhile.
      throw jiraUnavailable();
    }
    const attempt = refreshAttempts + 1;

    let tokens: Awaited<ReturnType<AtlassianOAuthClient['refresh']>>;
    try {
      tokens = await this.atlassian.refresh(refreshToken);
    } catch (error) {
      const kind =
        error instanceof AtlassianError ? error.kind : 'unknown_outcome';
      if (kind === 'invalid_grant' || kind === 'invalid_response') {
        return this.reconnect(connection, `refresh ${kind}`);
      }
      if (kind === 'rejected') {
        // Refused before processing: the stored refresh token is unchanged.
        await this.connections.releaseRefresh(connection);
        this.logRejection(organizationId, error as AtlassianError);
        throw jiraUnavailable();
      }
      if (attempt >= MAX_REFRESH_ATTEMPTS) {
        return this.reconnect(connection, `refresh retry ${describe(error)}`);
      }
      this.logger.warn(
        `Jira token refresh for organization ${organizationId} has an unknown outcome (${describe(error)}); one retry allowed between ${REFRESH_RETRY_MIN_DELAY_MS / 1000} s and ${REFRESH_RETRY_WINDOW_MS / 60_000} minutes after the first attempt`,
      );
      throw jiraUnavailable();
    }

    const saved = await this.connections.saveRefreshed(connection, {
      tokensEnc: this.codec.encode(organizationId, tokens),
      accessTokenExpiresAt: new Date(
        this.clock.now().getTime() + tokens.expiresIn * 1000,
      ),
      scopes: tokens.scopes,
    });
    if (!saved) {
      // Reconnected or disconnected while refreshing: keep what is stored.
      throw jiraUnavailable();
    }
    return tokens.accessToken;
  }

  private logRejection(organizationId: string, error: AtlassianError): void {
    const message = `Atlassian refused the token refresh for organization ${organizationId} (${describe(error)}); the connection and its tokens are kept`;
    if (error.status === 429 && !error.code) {
      this.logger.warn(`${message}: rate limited`);
    } else {
      this.logger.error(
        `${message}: check JIRA_CLIENT_ID, JIRA_CLIENT_SECRET and the app's settings in the Atlassian developer console`,
      );
    }
  }

  private async load(organizationId: string): Promise<Connection> {
    const connection =
      await this.connections.findByOrganization(organizationId);
    if (!connection) {
      throw jiraNotConnected();
    }
    if (connection.status === JiraConnectionStatus.NEEDS_RECONNECT) {
      throw jiraReconnectRequired();
    }
    return connection;
  }

  /**
   * Normally refresh within 60 s of expiry. While a refresh is pending, the
   * stored access token is still used until 10 s before it expires.
   */
  private needsRefresh(connection: Connection): boolean {
    const remaining =
      connection.accessTokenExpiresAt.getTime() - this.clock.now().getTime();
    return connection.refreshStartedAt
      ? remaining <= PENDING_USE_UNTIL_MS
      : remaining <= REFRESH_BEFORE_EXPIRY_MS;
  }

  private async decode(connection: Connection): Promise<StoredJiraTokens> {
    try {
      return this.codec.decode(connection.organizationId, connection.tokensEnc);
    } catch {
      // E.g. JIRA_TOKEN_ENCRYPTION_KEY was changed: the tokens are lost.
      return this.reconnect(connection, 'stored tokens unreadable');
    }
  }

  private async reconnect(
    connection: Connection,
    reason: string,
  ): Promise<never> {
    await this.connections.markNeedsReconnect(connection);
    this.logger.warn(
      `Jira connection of organization ${connection.organizationId} needs reconnecting: ${reason}`,
    );
    throw jiraReconnectRequired();
  }
}

const isUnauthorized = (error: unknown) =>
  error instanceof JiraApiError && error.kind === 'unauthorized';

/** Kind and status only: an AtlassianError's message never holds secrets. */
const describe = (error: unknown) =>
  error instanceof AtlassianError
    ? `${error.kind}${error.status ? ` HTTP ${error.status}` : ''}${error.code ? ` ${error.code}` : ''}`
    : 'unexpected error';
