import { HttpException, Injectable, Logger } from '@nestjs/common';
import {
  type AdfDocument,
  JiraApiClient,
  JiraApiError,
  type JiraCreateField,
} from './jira-api.client';
import { JiraConnectionService } from './jira-connection.service';
import {
  jiraBadGateway,
  jiraForbidden,
  jiraIssueOutcomeUnknown,
  jiraIssueRejected,
  jiraIssueTypeUnavailable,
  jiraProjectFieldsUnavailable,
  jiraProjectRequired,
  jiraProjectRequiresFields,
  jiraUnavailable,
} from './jira.errors';
import { JiraTokenService } from './jira-token.service';

/** What IdentityHub puts into a new issue. Project and type are stored. */
export interface IssueContent {
  summary: string;
  description: AdfDocument;
  labels: string[];
}

/** An issue Jira confirmed, with where it lives. */
export interface CreatedIssue {
  id: string;
  key: string;
  /** Built from the stored site URL and the confirmed key. */
  url: string;
  cloudId: string;
  project: { id: string; key: string; name: string };
}

/**
 * Fields IdentityHub sets on every issue besides project and issue type.
 * Jira refuses a create request with a field that is not on the issue type's
 * create screen, so each must be listed there and settable.
 */
const SET_FIELDS = [
  { fieldId: 'summary', name: 'Summary' },
  { fieldId: 'description', name: 'Description' },
  { fieldId: 'labels', name: 'Labels' },
] as const;

/**
 * Fields IdentityHub sets, or Jira fills in by itself (the reporter is the
 * connected account). Any other required field without a default would make
 * Jira refuse the issue.
 */
const FILLED_FIELDS = new Set([
  'project',
  'issuetype',
  'summary',
  'description',
  'labels',
  'reporter',
]);

/**
 * Creates issues in the organization's chosen Jira project. Site, project,
 * issue type and token come from the stored connection only.
 *
 * Every error thrown means no issue was created, except
 * `jira_issue_outcome_unknown`: Jira may have created it. The create request
 * is sent once; the only repeat is after a 401, which Jira returns before
 * processing anything.
 */
@Injectable()
export class JiraIssuesService {
  private readonly logger = new Logger(JiraIssuesService.name);

  constructor(
    private readonly connection: JiraConnectionService,
    private readonly tokens: JiraTokenService,
    private readonly jira: JiraApiClient,
  ) {}

  async create(
    organizationId: string,
    content: IssueContent,
  ): Promise<CreatedIssue> {
    const row = await this.connection.requireUsable(organizationId);
    const { projectId, projectKey, projectName, issueTypeId } = row;
    if (!projectId || !projectKey || projectName === null || !issueTypeId) {
      throw jiraProjectRequired();
    }
    // Checked before anything is sent: a bad stored URL fails definitely.
    const site = siteOrigin(row.siteUrl);
    const project = { id: projectId, key: projectKey, name: projectName };

    // 1. The stored issue type must still accept new issues as we fill them.
    const fields = await this.read(organizationId, (token) =>
      this.jira.issueTypeFields(token, row.cloudId, projectId, issueTypeId),
    );
    const unavailable = unsettable(fields);
    if (unavailable.length > 0) {
      this.logger.warn(
        `Jira project ${projectKey} of organization ${organizationId} has no settable ${unavailable.map((f) => f.fieldId).join(', ')} on its create screen`,
      );
      throw jiraProjectFieldsUnavailable(unavailable.map((f) => f.name));
    }
    const missing = unfilledRequired(fields);
    if (missing.length > 0) {
      this.logger.warn(
        `Jira project ${projectKey} of organization ${organizationId} requires fields IdentityHub doesn't fill: ${missing.map((f) => f.fieldId).join(', ')}`,
      );
      throw jiraProjectRequiresFields(missing.map((f) => f.name));
    }

    // 2. Create it. Not repeated after anything but a 401.
    let created: { id: string; key: string };
    try {
      created = await this.tokens.withAccessToken(
        organizationId,
        (token) =>
          this.jira.createIssue(token, row.cloudId, {
            projectId,
            issueTypeId,
            ...content,
          }),
        { retryOnUnauthorized: true },
      );
    } catch (error) {
      throw this.creationError(error, organizationId, site, projectId);
    }
    return {
      id: created.id,
      key: created.key,
      url: new URL(`/browse/${encodeURIComponent(created.key)}`, site).href,
      cloudId: row.cloudId,
      project,
    };
  }

  /**
   * The Jira search link for the organization's selected project, as sent
   * with an unknown outcome; null without a usable site and project.
   */
  async checkUrlFor(organizationId: string): Promise<string | null> {
    const project = await this.connection.selectedProject(organizationId);
    if (!project?.siteUrl) return null;
    try {
      return checkUrl(siteOrigin(project.siteUrl), project.projectId);
    } catch {
      return null;
    }
  }

  /** A read before creating: one retry after a 401, errors are definite. */
  private async read<T>(
    organizationId: string,
    call: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.tokens.withAccessToken(organizationId, call, {
        retryOnUnauthorized: true,
      });
    } catch (error) {
      if (!(error instanceof JiraApiError)) {
        throw error;
      }
      this.logger.warn(
        `Jira issue type check for organization ${organizationId} failed: ${error.message}`,
      );
      switch (error.kind) {
        case 'forbidden':
          throw jiraForbidden();
        case 'not_found':
        case 'rejected':
          // Only stored ids were sent: they are no longer valid.
          throw jiraIssueTypeUnavailable();
        case 'rate_limited':
        case 'unknown_outcome':
          throw jiraUnavailable();
        default:
          throw jiraBadGateway();
      }
    }
  }

  /** Maps a failed create request; only `unknown_outcome` may hide an issue. */
  private creationError(
    error: unknown,
    organizationId: string,
    site: string,
    projectId: string,
  ): unknown {
    if (error instanceof HttpException) {
      // From the token handling: no create request was (re)sent.
      return error;
    }
    if (!(error instanceof JiraApiError)) {
      // A bug, not a Jira answer: the request may have been sent.
      this.logger.error(
        `Creating a Jira issue for organization ${organizationId} failed unexpectedly (${error instanceof Error ? error.name : typeof error}); outcome unknown`,
      );
      return jiraIssueOutcomeUnknown(checkUrl(site, projectId));
    }
    const definite = error.kind !== 'unknown_outcome';
    this.logger[definite ? 'warn' : 'error'](
      `Creating a Jira issue for organization ${organizationId} failed: ${error.message}${definite ? '' : '; the issue may exist, not retried'}`,
    );
    switch (error.kind) {
      case 'forbidden':
        return jiraForbidden();
      case 'not_found':
        return jiraIssueTypeUnavailable();
      case 'rejected':
        return error.fields.some((f) => f === 'issuetype' || f === 'project')
          ? jiraIssueTypeUnavailable()
          : jiraIssueRejected();
      case 'rate_limited':
        return jiraUnavailable();
      default:
        // unknown_outcome (408, 5xx, timeout, network, unusable 2xx).
        return jiraIssueOutcomeUnknown(checkUrl(site, projectId));
    }
  }
}

/**
 * The fields IdentityHub sets that the create screen doesn't offer: absent,
 * or listed without a "set" operation. A field listed without any
 * operations is taken as settable (Jira documents them, but the field's
 * presence is what decides whether it is on the screen).
 */
function unsettable(fields: JiraCreateField[]) {
  return SET_FIELDS.filter(({ fieldId }) => {
    const field = fields.find((f) => f.fieldId === fieldId);
    return !field || (field.operations && !field.operations.includes('set'));
  });
}

function unfilledRequired(fields: JiraCreateField[]): JiraCreateField[] {
  return fields.filter(
    (f) => f.required && !f.hasDefaultValue && !FILLED_FIELDS.has(f.fieldId),
  );
}

/** The stored site URL's origin; only https is used. */
function siteOrigin(siteUrl: string): string {
  let url: URL;
  try {
    url = new URL(siteUrl);
  } catch {
    throw jiraBadGateway();
  }
  if (url.protocol !== 'https:') {
    throw jiraBadGateway();
  }
  return url.origin;
}

/** Jira's issue search: the project's IdentityHub issues, newest first. */
export function checkUrl(site: string, projectId: string): string {
  // The id is quoted as a JQL string (Jira's escaping matches JSON's).
  const jql = `project = ${JSON.stringify(projectId)} AND labels = identityhub ORDER BY created DESC`;
  const url = new URL('/issues/', site);
  url.searchParams.set('jql', jql);
  return url.href;
}
