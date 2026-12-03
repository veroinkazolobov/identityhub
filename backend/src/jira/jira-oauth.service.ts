import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user';
import { Clock } from '../common/clock';
import { PrismaService } from '../database/prisma.service';
import { Prisma } from '../generated/prisma/client';
import {
  AtlassianError,
  AtlassianOAuthClient,
  type AtlassianTokens,
  type JiraSite,
} from './atlassian-oauth.client';
import {
  AtlassianAccountInUseError,
  JiraConnectionRepository,
} from './jira-connection.repository';
import { jiraNotConfigured } from './jira.errors';
import { JIRA_OAUTH_CONFIG } from './jira.tokens';
import { JIRA_SCOPES, type JiraOAuthConfig } from './jira-oauth.config';
import { JiraTokenCodec } from './jira-token.codec';

/** How long the user has to finish consent at Atlassian. */
export const OAUTH_ATTEMPT_TTL_MS = 10 * 60_000;

/** The fixed outcomes the callback reports to the frontend (`?result=`). */
export type JiraOAuthResult =
  | 'connected'
  | 'choose-site'
  | 'denied'
  | 'expired'
  | 'session-expired'
  | 'account-in-use'
  | 'no-site'
  | 'missing-scope'
  | 'error';

/** The signed-in browser the callback arrived in. */
export interface CallbackSession {
  user: AuthUser;
  sessionId: string;
}

// Repeated parameters (arrays) or oversized values are rejected outright.
const callbackQuery = z.object({
  state: z.string().min(1).max(512).optional(),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().max(256).optional(),
});

/** A log-safe description: never a message that could quote a value. */
export const errorSummary = (error: unknown): string => {
  if (error instanceof AtlassianError) {
    return error.message;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return `database error ${error.code}`;
  }
  return error instanceof Error ? error.name : 'unknown error';
};

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('base64url');

/** Step failed: the callback ends with this result. */
class Stop extends Error {
  constructor(readonly result: JiraOAuthResult) {
    super(result);
  }
}

/**
 * "Connect Jira": creates an attempt bound to the user, organization and
 * browser session, and on the callback turns Atlassian's code into a stored,
 * encrypted connection. Atlassian is never called inside a transaction.
 */
@Injectable()
export class JiraOAuthService {
  private readonly logger = new Logger(JiraOAuthService.name);

  constructor(
    @Inject(JIRA_OAUTH_CONFIG) private readonly config: JiraOAuthConfig | null,
    private readonly prisma: PrismaService,
    private readonly atlassian: AtlassianOAuthClient,
    private readonly connections: JiraConnectionRepository,
    private readonly codec: JiraTokenCodec,
    private readonly clock: Clock,
  ) {}

  /** The Atlassian consent URL. One pending attempt per session. */
  async start(user: AuthUser, sessionId: string): Promise<string> {
    if (!this.config) {
      throw jiraNotConfigured();
    }
    const now = this.clock.now();
    await this.prisma.jiraOAuthAttempt.deleteMany({
      where: { OR: [{ sessionId }, { expiresAt: { lte: now } }] },
    });
    const state = randomBytes(32).toString('base64url');
    await this.prisma.jiraOAuthAttempt.create({
      data: {
        stateHash: sha256(state),
        organizationId: user.organizationId,
        userId: user.id,
        sessionId,
        expiresAt: new Date(now.getTime() + OAUTH_ATTEMPT_TTL_MS),
      },
    });
    return this.atlassian.authorizeUrl(state);
  }

  /** Never throws: every failure is one of the fixed results. */
  async callback(
    query: unknown,
    session: CallbackSession | null,
  ): Promise<JiraOAuthResult> {
    try {
      const result = await this.complete(query, session);
      if (session) {
        this.logger.log(
          `Jira OAuth callback for organization ${session.user.organizationId}: ${result}`,
        );
      }
      return result;
    } catch (error) {
      if (error instanceof Stop) {
        this.logger.warn(
          `Jira OAuth callback${session ? ` for organization ${session.user.organizationId}` : ''}: ${error.result}`,
        );
        return error.result;
      }
      // Type and code only: messages of database errors can quote the query.
      this.logger.error(`Jira OAuth callback failed: ${errorSummary(error)}`);
      return 'error';
    }
  }

  private async complete(
    query: unknown,
    session: CallbackSession | null,
  ): Promise<JiraOAuthResult> {
    if (!this.config) {
      throw new Stop('error');
    }
    // Mandatory: the callback must arrive in the signed-in browser session
    // that started the attempt. Without one nothing is exchanged.
    if (!session) {
      throw new Stop('session-expired');
    }
    const params = callbackQuery.safeParse(query);
    if (!params.success || !params.data.state) {
      throw new Stop('error');
    }
    // Single use, in one statement: only an unexpired attempt of this very
    // session, user and organization is consumed. Replays, other browsers,
    // other users and a new login after logout all find nothing.
    const { count } = await this.prisma.jiraOAuthAttempt.deleteMany({
      where: {
        stateHash: sha256(params.data.state),
        sessionId: session.sessionId,
        userId: session.user.id,
        organizationId: session.user.organizationId,
        expiresAt: { gt: this.clock.now() },
      },
    });
    if (count !== 1) {
      throw new Stop('expired');
    }
    if (params.data.error) {
      throw new Stop(
        params.data.error === 'access_denied' ? 'denied' : 'error',
      );
    }
    if (!params.data.code) {
      throw new Stop('error');
    }

    const tokens = await this.atlassian.exchangeCode(params.data.code);
    const missing = JIRA_SCOPES.filter((s) => !tokens.scopes.includes(s));
    if (missing.length > 0) {
      throw new Stop('missing-scope');
    }
    const sites = await this.atlassian.jiraSites(tokens.accessToken);
    if (sites.length === 0) {
      throw new Stop('no-site');
    }
    const accountId = await this.atlassian.accountId(
      tokens.accessToken,
      sites[0].cloudId,
    );
    const connection = await this.save(session, tokens, sites, accountId);
    return connection.cloudId ? 'connected' : 'choose-site';
  }

  private async save(
    session: CallbackSession,
    tokens: AtlassianTokens,
    sites: JiraSite[],
    atlassianAccountId: string,
  ) {
    const { organizationId } = session.user;
    const now = this.clock.now();
    try {
      return await this.connections.saveConnected({
        organizationId,
        connectedByUserId: session.user.id,
        atlassianAccountId,
        tokensEnc: this.codec.encode(organizationId, tokens),
        accessTokenExpiresAt: new Date(now.getTime() + tokens.expiresIn * 1000),
        scopes: tokens.scopes,
        sites,
        connectedAt: now,
      });
    } catch (error) {
      if (error instanceof AtlassianAccountInUseError) {
        throw new Stop('account-in-use');
      }
      throw error;
    }
  }
}
