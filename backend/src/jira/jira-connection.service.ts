import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { JiraConnectionStatus } from '../generated/prisma/client';
import type { JiraSite } from './atlassian-oauth.client';
import type { JiraProject } from './jira-api.client';
import {
  JiraConnectionRepository,
  sitesOf,
} from './jira-connection.repository';
import {
  jiraNotConfigured,
  jiraNotConnected,
  jiraReconnectRequired,
  jiraSiteRequired,
} from './jira.errors';
import { JIRA_OAUTH_CONFIG } from './jira.tokens';
import type { JiraOAuthConfig } from './jira-oauth.config';

/** What the browser sees of a connection: never tokens or the account id. */
export type JiraConnectionView =
  | { status: 'NOT_CONFIGURED' }
  | { status: 'NOT_CONNECTED' }
  | {
      status: 'ACTIVE' | 'SITE_REQUIRED' | 'NEEDS_RECONNECT';
      site: JiraSite | null;
      sites: JiraSite[];
      /** The organization's project for new issues, on `site`. */
      project: JiraProject | null;
      connectedBy: { displayName: string };
      connectedAt: string;
    };

/** The organization's connection as shown in settings. Always org-scoped. */
@Injectable()
export class JiraConnectionService {
  constructor(
    @Inject(JIRA_OAUTH_CONFIG) private readonly config: JiraOAuthConfig | null,
    private readonly connections: JiraConnectionRepository,
  ) {}

  async view(organizationId: string): Promise<JiraConnectionView> {
    if (!this.config) {
      return { status: 'NOT_CONFIGURED' };
    }
    const row = await this.connections.findByOrganization(organizationId);
    if (!row) {
      return { status: 'NOT_CONNECTED' };
    }
    const site =
      row.cloudId && row.siteName && row.siteUrl
        ? { cloudId: row.cloudId, name: row.siteName, url: row.siteUrl }
        : null;
    return {
      status:
        row.status === JiraConnectionStatus.NEEDS_RECONNECT
          ? 'NEEDS_RECONNECT'
          : site
            ? 'ACTIVE'
            : 'SITE_REQUIRED',
      site,
      sites: sitesOf(row),
      project:
        site && row.projectId && row.projectKey && row.projectName !== null
          ? { id: row.projectId, key: row.projectKey, name: row.projectName }
          : null,
      connectedBy: { displayName: row.connectedBy.displayName },
      connectedAt: row.connectedAt.toISOString(),
    };
  }

  /**
   * The organization's connection, if Jira can be called with it: configured,
   * connected, not waiting for a reconnect, and with a site chosen.
   */
  async requireUsable(organizationId: string) {
    if (!this.config) {
      throw jiraNotConfigured();
    }
    const row = await this.connections.findByOrganization(organizationId);
    if (!row) {
      throw jiraNotConnected();
    }
    if (row.status === JiraConnectionStatus.NEEDS_RECONNECT) {
      throw jiraReconnectRequired();
    }
    if (!row.cloudId || !row.siteUrl) {
      throw jiraSiteRequired();
    }
    return { ...row, cloudId: row.cloudId, siteUrl: row.siteUrl };
  }

  /**
   * The organization's currently selected project, from its stored
   * connection; null without one. Local only: no Jira call, any status.
   */
  async selectedProject(organizationId: string): Promise<{
    cloudId: string;
    projectId: string;
    siteUrl: string | null;
  } | null> {
    const row = await this.connections.findByOrganization(organizationId);
    return row?.cloudId && row.projectId
      ? { cloudId: row.cloudId, projectId: row.projectId, siteUrl: row.siteUrl }
      : null;
  }

  /** Only a site of the organization's own grant can be chosen. */
  async selectSite(
    organizationId: string,
    cloudId: string,
  ): Promise<JiraConnectionView> {
    if (!this.config) {
      throw jiraNotConfigured();
    }
    const row = await this.connections.findByOrganization(organizationId);
    if (!row) {
      throw new NotFoundException('Jira is not connected', {
        errorCode: 'jira_not_connected',
      });
    }
    if (row.status === JiraConnectionStatus.NEEDS_RECONNECT) {
      throw jiraReconnectRequired();
    }
    const site = sitesOf(row).find((s) => s.cloudId === cloudId);
    if (!site) {
      throw new BadRequestException(
        'This Jira site is not available to the connection',
        { errorCode: 'unknown_jira_site' },
      );
    }
    await this.connections.selectSite(organizationId, site);
    return this.view(organizationId);
  }

  /** Forgets the tokens. The grant itself stays until removed at Atlassian. */
  disconnect(organizationId: string): Promise<void> {
    return this.connections.delete(organizationId);
  }
}
