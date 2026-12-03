import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  JiraApiClient,
  JiraApiError,
  type JiraIssueType,
  type JiraProject,
} from './jira-api.client';
import { JiraConnectionRepository } from './jira-connection.repository';
import { JiraConnectionService } from './jira-connection.service';
import {
  jiraBadGateway,
  jiraConnectionChanged,
  jiraForbidden,
  jiraProjectNotCreatable,
  jiraProjectNotFound,
  jiraSiteUnavailable,
  jiraUnavailable,
} from './jira.errors';
import { JiraTokenService } from './jira-token.service';

/**
 * A project key as typed or picked: trimmed and upper-cased. Only basic
 * checks (length, letters, digits, `_`); Jira decides whether it exists.
 */
export const projectKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N}_]+$/u, 'must contain only letters, digits and _')
  .transform((key) => key.toUpperCase());

/** The search text for the project picker. */
export const projectQuerySchema = z.string().trim().max(100).default('');

/** Prefer "Task"; else the first type that isn't a sub-task. */
export function pickIssueType(types: JiraIssueType[]): JiraIssueType | null {
  const standard = types.filter((t) => !t.subtask);
  return (
    standard.find((t) => t.name.toLowerCase() === 'task') ?? standard[0] ?? null
  );
}

/**
 * The organization's Jira projects: search them and choose the one new
 * issues go to. Site and token always come from the organization's stored
 * connection; the client only sends a search text or a project key.
 */
@Injectable()
export class JiraProjectsService {
  private readonly logger = new Logger(JiraProjectsService.name);

  constructor(
    private readonly connection: JiraConnectionService,
    private readonly connections: JiraConnectionRepository,
    private readonly tokens: JiraTokenService,
    private readonly jira: JiraApiClient,
  ) {}

  async search(
    organizationId: string,
    query: string,
  ): Promise<{ projects: JiraProject[]; hasMore: boolean }> {
    const cloudId = await this.siteOf(organizationId);
    return this.call(
      organizationId,
      (token) => this.jira.searchProjects(token, cloudId, query),
      { notFound: jiraSiteUnavailable },
    );
  }

  /**
   * Validates the key against the connected site (the project exists, is
   * visible, and accepts issues from the connected account), then stores it
   * with the issue type to use.
   */
  async select(organizationId: string, projectKey: string): Promise<void> {
    const cloudId = await this.siteOf(organizationId);
    const { project, issueType } = await this.call(
      organizationId,
      async (token) => {
        const found = await this.jira.getProject(token, cloudId, projectKey);
        const types = await this.jira.creatableIssueTypes(
          token,
          cloudId,
          found.id,
        );
        return { project: found, issueType: pickIssueType(types) };
      },
      { notFound: jiraProjectNotFound },
    );
    if (!issueType) {
      throw jiraProjectNotCreatable();
    }
    const saved = await this.connections.selectProject(
      organizationId,
      cloudId,
      project,
      issueType.id,
    );
    if (!saved) {
      // The site changed, or the connection was removed, while validating.
      throw jiraConnectionChanged();
    }
    this.logger.log(
      `Jira project ${project.key} selected for organization ${organizationId}`,
    );
  }

  /** The site to call: from the stored connection, which must be usable. */
  private async siteOf(organizationId: string): Promise<string> {
    return (await this.connection.requireUsable(organizationId)).cloudId;
  }

  /** Reads from Jira (one retry after a 401) and maps Jira's errors. */
  private async call<T>(
    organizationId: string,
    read: (accessToken: string) => Promise<T>,
    map: { notFound: () => Error },
  ): Promise<T> {
    try {
      return await this.tokens.withAccessToken(organizationId, read, {
        retryOnUnauthorized: true,
      });
    } catch (error) {
      if (!(error instanceof JiraApiError)) {
        throw error;
      }
      this.logger.warn(
        `Jira request for organization ${organizationId} failed: ${error.message}`,
      );
      switch (error.kind) {
        case 'forbidden':
          throw jiraForbidden();
        case 'not_found':
          throw map.notFound();
        case 'rate_limited':
        case 'unknown_outcome':
          throw jiraUnavailable();
        default:
          throw jiraBadGateway();
      }
    }
  }
}
