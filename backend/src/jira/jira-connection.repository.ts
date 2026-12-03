import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import {
  type JiraConnection,
  JiraConnectionStatus,
  Prisma,
} from '../generated/prisma/client';
import type { JiraSite } from './atlassian-oauth.client';
import type { JiraProject } from './jira-api.client';

const sitesSchema = z.array(
  z.object({ cloudId: z.string(), name: z.string(), url: z.string() }),
);

/** The stored sites of a connection (validated: the column is JSON). */
export const sitesOf = (connection: Pick<JiraConnection, 'sites'>) =>
  sitesSchema.parse(connection.sites);

/** Thrown when the Atlassian account is connected to another organization. */
export class AtlassianAccountInUseError extends Error {
  constructor() {
    super('Atlassian account is connected to another organization');
    this.name = 'AtlassianAccountInUseError';
  }
}

export interface NewConnection {
  organizationId: string;
  connectedByUserId: string;
  atlassianAccountId: string;
  tokensEnc: string;
  accessTokenExpiresAt: Date;
  scopes: string[];
  sites: JiraSite[];
  connectedAt: Date;
}

/** The row as last read: the refresh writes below only apply to it unchanged. */
type Snapshot = Pick<
  JiraConnection,
  'id' | 'organizationId' | 'tokensEnc' | 'refreshAttempts'
>;

/**
 * All access to JiraConnection. Every query is scoped by organizationId, so
 * one organization can never read or change another's connection.
 */
@Injectable()
export class JiraConnectionRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByOrganization(organizationId: string) {
    return this.prisma.jiraConnection.findUnique({
      where: { organizationId },
      include: { connectedBy: { select: { displayName: true } } },
    });
  }

  /**
   * Creates or replaces the organization's connection after a successful
   * consent. Keeps the chosen site when the new grant still has it; picks the
   * only site when there is one. Any pending refresh state is reset.
   */
  async saveConnected(data: NewConnection): Promise<JiraConnection> {
    const existing = await this.prisma.jiraConnection.findUnique({
      where: { organizationId: data.organizationId },
      select: { cloudId: true },
    });
    const site =
      data.sites.length === 1
        ? data.sites[0]
        : (data.sites.find((s) => s.cloudId === existing?.cloudId) ?? null);
    const fields = {
      connectedByUserId: data.connectedByUserId,
      atlassianAccountId: data.atlassianAccountId,
      tokensEnc: data.tokensEnc,
      accessTokenExpiresAt: data.accessTokenExpiresAt,
      refreshStartedAt: null,
      refreshAttempts: 0,
      scopes: data.scopes.join(' '),
      sites: data.sites as unknown as Prisma.InputJsonValue,
      cloudId: site?.cloudId ?? null,
      siteName: site?.name ?? null,
      siteUrl: site?.url ?? null,
      status: JiraConnectionStatus.ACTIVE,
      connectedAt: data.connectedAt,
      // The chosen project belongs to a site: keep it only on the same site.
      ...(site?.cloudId === existing?.cloudId ? {} : NO_PROJECT),
    };
    try {
      return await this.prisma.jiraConnection.upsert({
        where: { organizationId: data.organizationId },
        create: { organizationId: data.organizationId, ...fields },
        update: fields,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        // Which unique key? Ask the database rather than the driver's error.
        const owner = await this.prisma.jiraConnection.findUnique({
          where: { atlassianAccountId: data.atlassianAccountId },
          select: { organizationId: true },
        });
        if (owner && owner.organizationId !== data.organizationId) {
          throw new AtlassianAccountInUseError();
        }
      }
      throw error;
    }
  }

  /**
   * Sets the site; a different site clears the chosen project. False if the
   * organization has no connection.
   */
  async selectSite(organizationId: string, site: JiraSite): Promise<boolean> {
    const { count } = await this.prisma.jiraConnection.updateMany({
      where: {
        organizationId,
        OR: [{ cloudId: null }, { cloudId: { not: site.cloudId } }],
      },
      data: {
        cloudId: site.cloudId,
        siteName: site.name,
        siteUrl: site.url,
        ...NO_PROJECT,
      },
    });
    if (count === 1) {
      return true;
    }
    // Same site already chosen: nothing to change.
    return (
      (await this.prisma.jiraConnection.count({
        where: { organizationId },
      })) === 1
    );
  }

  /**
   * Stores the project, only if the connection is still ACTIVE on the site it
   * was validated against. False otherwise (site changed, disconnected, ...).
   */
  async selectProject(
    organizationId: string,
    cloudId: string,
    project: JiraProject,
    issueTypeId: string,
  ): Promise<boolean> {
    const { count } = await this.prisma.jiraConnection.updateMany({
      where: { organizationId, cloudId, status: JiraConnectionStatus.ACTIVE },
      data: {
        projectId: project.id,
        projectKey: project.key,
        projectName: project.name,
        issueTypeId,
      },
    });
    return count === 1;
  }

  async delete(organizationId: string): Promise<void> {
    await this.prisma.jiraConnection.deleteMany({ where: { organizationId } });
  }

  /**
   * Records a refresh request before it is sent: keeps the first attempt's
   * time and counts the attempt. False if the row changed since it was read
   * (reconnected, disconnected, or another refresh claimed it).
   */
  async claimRefresh(
    row: Snapshot & Pick<JiraConnection, 'refreshStartedAt'>,
    now: Date,
  ): Promise<boolean> {
    const { count } = await this.prisma.jiraConnection.updateMany({
      where: {
        ...unchanged(row),
        refreshAttempts: row.refreshAttempts,
        status: JiraConnectionStatus.ACTIVE,
      },
      data: {
        refreshStartedAt: row.refreshStartedAt ?? now,
        refreshAttempts: row.refreshAttempts + 1,
      },
    });
    return count === 1;
  }

  /**
   * Takes back an attempt that Atlassian definitely refused (nothing was
   * rotated): restores the state from before claimRefresh, so it doesn't use
   * up the retry. Only if that attempt is still the latest one.
   */
  async releaseRefresh(
    row: Snapshot & Pick<JiraConnection, 'refreshStartedAt'>,
  ): Promise<void> {
    await this.prisma.jiraConnection.updateMany({
      where: { ...unchanged(row), refreshAttempts: row.refreshAttempts + 1 },
      data: {
        refreshStartedAt: row.refreshStartedAt,
        refreshAttempts: row.refreshAttempts,
      },
    });
  }

  /** Stores the refreshed tokens and clears the pending-refresh state. */
  async saveRefreshed(
    row: Snapshot,
    data: { tokensEnc: string; accessTokenExpiresAt: Date; scopes: string[] },
  ): Promise<boolean> {
    const { count } = await this.prisma.jiraConnection.updateMany({
      where: unchanged(row),
      data: {
        tokensEnc: data.tokensEnc,
        accessTokenExpiresAt: data.accessTokenExpiresAt,
        scopes: data.scopes.join(' '),
        refreshStartedAt: null,
        refreshAttempts: 0,
      },
    });
    return count === 1;
  }

  /**
   * Jira refused the access token before its expiry: treat it as expired so
   * the next use refreshes it. False if the tokens changed since `row` was read.
   */
  async expireAccessToken(row: Snapshot, now: Date): Promise<boolean> {
    const { count } = await this.prisma.jiraConnection.updateMany({
      where: unchanged(row),
      data: { accessTokenExpiresAt: now },
    });
    return count === 1;
  }

  /** The stored refresh token can no longer be used safely. */
  async markNeedsReconnect(row: Snapshot): Promise<void> {
    await this.prisma.jiraConnection.updateMany({
      where: unchanged(row),
      data: {
        status: JiraConnectionStatus.NEEDS_RECONNECT,
        refreshStartedAt: null,
        refreshAttempts: 0,
      },
    });
  }
}

const NO_PROJECT = {
  projectId: null,
  projectKey: null,
  projectName: null,
  issueTypeId: null,
};

/** Matches the row only if its tokens are still the ones that were read. */
const unchanged = (row: Snapshot) => ({
  id: row.id,
  organizationId: row.organizationId,
  tokensEnc: row.tokensEnc,
});
