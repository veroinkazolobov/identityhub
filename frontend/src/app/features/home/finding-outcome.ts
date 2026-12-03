import { HttpErrorResponse } from '@angular/common/http';

/** What a failed submission means for the user. */
export type FailedSubmission =
  /** Definitely nothing created in Jira: the input can be sent again. */
  | { kind: 'failed'; text: string; settingsLink: boolean }
  /** Jira may have created the issue: check before sending again. */
  | { kind: 'unknown'; checkUrl: string | null }
  /** The issue exists in Jira, but the finding was not stored. */
  | { kind: 'not-saved'; jiraIssue: { key: string; url: string | null } };

/** Only https links are shown; anything else is dropped. */
export function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Classifies a failed POST /api/findings. Only the server's own error codes
 * count as definite; anything that may come from a lost or proxied response
 * (no response, a 5xx without our code) is treated as an unknown outcome.
 */
export function classifyFailure(error: unknown): FailedSubmission {
  if (!(error instanceof HttpErrorResponse)) {
    return { kind: 'unknown', checkUrl: null };
  }
  const body = (typeof error.error === 'object' && error.error) || {};
  const { errorCode, checkUrl, jiraIssue, fields } = body as {
    errorCode?: unknown;
    checkUrl?: unknown;
    jiraIssue?: { key?: unknown; url?: unknown };
    fields?: unknown;
  };
  if (errorCode === 'finding_not_saved' && typeof jiraIssue?.key === 'string') {
    return { kind: 'not-saved', jiraIssue: { key: jiraIssue.key, url: httpsUrl(jiraIssue.url) } };
  }
  if (errorCode === 'jira_issue_outcome_unknown') {
    return { kind: 'unknown', checkUrl: httpsUrl(checkUrl) };
  }
  const failed = (text: string, settingsLink = false): FailedSubmission => ({
    kind: 'failed',
    text,
    settingsLink,
  });
  switch (errorCode) {
    case 'jira_not_configured':
      return failed('Jira is not configured on this server.');
    case 'jira_not_connected':
    case 'jira_site_required':
    case 'jira_project_required':
      return failed('Connect Jira and choose a project first.', true);
    case 'jira_reconnect_required':
      return failed('The Jira connection must be reconnected.', true);
    case 'jira_issue_type_unavailable':
      return failed(
        'The Jira project or its issue type is no longer available. Choose the project again.',
        true,
      );
    case 'jira_project_fields_unavailable': {
      const names = fieldNames(fields);
      return failed(
        `The Jira project's create screen is missing fields IdentityHub sets${names ? `: ${names}` : ''}. Add them to the issue type's create screen in Jira, or choose another project.`,
        true,
      );
    }
    case 'jira_project_requires_fields': {
      const names = fieldNames(fields);
      return failed(
        `The Jira project requires fields IdentityHub doesn't fill${names ? `: ${names}` : ''}. Choose another project, or make these fields optional in Jira.`,
        true,
      );
    }
    case 'jira_forbidden':
      return failed('The connected Atlassian account may not create issues in this Jira project.');
    case 'jira_issue_rejected':
      return failed('Jira refused to create the issue.', true);
    case 'jira_unavailable':
      return failed('Jira is temporarily unavailable. Please try again shortly.');
    case 'jira_request_failed':
      return failed('Jira returned an unexpected response. Please try again.');
  }
  if (error.status === 400) {
    return failed('Check the title and description.');
  }
  if (error.status >= 400 && error.status < 500) {
    return failed('The finding could not be created.');
  }
  // No response (status 0), or a 5xx without our error code: the request
  // may have reached Jira.
  return { kind: 'unknown', checkUrl: null };
}

/** The field names of an error body, as plain text. */
function fieldNames(fields: unknown): string {
  return Array.isArray(fields)
    ? fields.filter((f): f is string => typeof f === 'string').join(', ')
    : '';
}
