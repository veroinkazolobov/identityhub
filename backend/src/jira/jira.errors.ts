import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  ServiceUnavailableException,
} from '@nestjs/common';

// HTTP errors for Jira-backed requests. Messages are fixed text: never a
// token, an Atlassian response body or a URL.

export const jiraNotConfigured = () =>
  new ServiceUnavailableException('Jira is not configured on this server', {
    errorCode: 'jira_not_configured',
  });

export const jiraNotConnected = () =>
  new ConflictException('Jira is not connected for this organization', {
    errorCode: 'jira_not_connected',
  });

export const jiraReconnectRequired = () =>
  new ConflictException('The Jira connection must be reconnected', {
    errorCode: 'jira_reconnect_required',
  });

export const jiraUnavailable = () =>
  new ServiceUnavailableException(
    'Jira is temporarily unavailable, try again shortly',
    { errorCode: 'jira_unavailable' },
  );

export const jiraSiteRequired = () =>
  new ConflictException('Choose a Jira site first', {
    errorCode: 'jira_site_required',
  });

export const jiraSiteUnavailable = () =>
  new ConflictException('The Jira site is not reachable with this connection', {
    errorCode: 'jira_site_unavailable',
  });

export const jiraForbidden = () =>
  new ForbiddenException(
    'The connected Atlassian account lacks the Jira permission for this action',
    { errorCode: 'jira_forbidden' },
  );

export const jiraProjectNotFound = () =>
  new BadRequestException(
    'No such Jira project, or it is not visible to the connected account',
    { errorCode: 'jira_project_not_found' },
  );

export const jiraProjectNotCreatable = () =>
  new BadRequestException(
    'The connected account cannot create issues in this Jira project',
    { errorCode: 'jira_project_not_creatable' },
  );

export const jiraConnectionChanged = () =>
  new ConflictException(
    'The Jira connection changed meanwhile, please try again',
    { errorCode: 'jira_connection_changed' },
  );

export const jiraBadGateway = () =>
  new BadGatewayException('Jira returned an unexpected response', {
    errorCode: 'jira_request_failed',
  });

// Creating issues. Every error below means no issue was created, except
// jiraIssueOutcomeUnknown (maybe created) and findingNotSaved (created).

export const jiraProjectRequired = () =>
  new ConflictException('Choose a Jira project first', {
    errorCode: 'jira_project_required',
  });

export const jiraIssueTypeUnavailable = () =>
  new ConflictException(
    'The Jira project or its issue type is no longer available; choose the project again',
    { errorCode: 'jira_issue_type_unavailable' },
  );

/** `fields`: the names of Jira's required fields (Jira configuration). */
export const jiraProjectRequiresFields = (fields: string[]) =>
  new ConflictException({
    statusCode: 409,
    message: 'The Jira project requires fields IdentityHub does not fill',
    errorCode: 'jira_project_requires_fields',
    fields,
  });

/** The create screen lacks fields IdentityHub sets on every issue. */
export const jiraProjectFieldsUnavailable = (fields: string[]) =>
  new ConflictException({
    statusCode: 409,
    message:
      "The Jira project's create screen is missing fields IdentityHub sets",
    errorCode: 'jira_project_fields_unavailable',
    fields,
  });

export const jiraIssueRejected = () =>
  new BadGatewayException('Jira refused to create the issue', {
    errorCode: 'jira_issue_rejected',
  });

/** Jira may or may not have created the issue: check before trying again. */
export const jiraIssueOutcomeUnknown = (checkUrl: string | null) =>
  new BadGatewayException({
    statusCode: 502,
    message: 'Jira did not confirm whether the issue was created',
    errorCode: 'jira_issue_outcome_unknown',
    ...(checkUrl ? { checkUrl } : {}),
  });

/** The Jira issue exists, but the finding could not be stored. */
export const findingNotSaved = (jiraIssue: { key: string; url: string }) =>
  new InternalServerErrorException({
    statusCode: 500,
    message:
      'The Jira issue was created, but IdentityHub could not save the finding',
    errorCode: 'finding_not_saved',
    jiraIssue,
  });
