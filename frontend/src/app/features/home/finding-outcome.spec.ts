import { HttpErrorResponse } from '@angular/common/http';
import { classifyFailure, httpsUrl } from './finding-outcome';

const httpError = (status: number, error: unknown = null) =>
  new HttpErrorResponse({ status, error });

describe('classifyFailure', () => {
  it('our unknown-outcome code, with its https link', () => {
    expect(
      classifyFailure(
        httpError(502, {
          errorCode: 'jira_issue_outcome_unknown',
          checkUrl: 'https://acme.atlassian.net/issues/?jql=x',
        }),
      ),
    ).toEqual({ kind: 'unknown', checkUrl: 'https://acme.atlassian.net/issues/?jql=x' });
  });

  it.each([
    ['no response (status 0)', httpError(0)],
    ['a proxy 502 without our code', httpError(502, '<html>Bad Gateway</html>')],
    ['a 504 gateway timeout', httpError(504)],
    ['a 500 without our code', httpError(500, { message: 'x' })],
    ['a non-HTTP error', new Error('x')],
  ])('%s is an unknown outcome', (_l, error) => {
    expect(classifyFailure(error)).toEqual({ kind: 'unknown', checkUrl: null });
  });

  it.each(['javascript:alert(1)', 'http://acme.atlassian.net/x', 'not a url', 42])(
    'drops the unsafe link %j',
    (checkUrl) => {
      expect(
        classifyFailure(httpError(502, { errorCode: 'jira_issue_outcome_unknown', checkUrl })),
      ).toEqual({ kind: 'unknown', checkUrl: null });
    },
  );

  it('issue created but not saved: the key, and the link only if https', () => {
    expect(
      classifyFailure(
        httpError(500, {
          errorCode: 'finding_not_saved',
          jiraIssue: { key: 'SEC-42', url: 'https://acme.atlassian.net/browse/SEC-42' },
        }),
      ),
    ).toEqual({
      kind: 'not-saved',
      jiraIssue: { key: 'SEC-42', url: 'https://acme.atlassian.net/browse/SEC-42' },
    });
    expect(
      classifyFailure(
        httpError(500, {
          errorCode: 'finding_not_saved',
          jiraIssue: { key: 'SEC-42', url: 'javascript:alert(1)' },
        }),
      ),
    ).toEqual({ kind: 'not-saved', jiraIssue: { key: 'SEC-42', url: null } });
  });

  it.each([
    [400, undefined, 'Check the title and description', false],
    [503, 'jira_not_configured', 'not configured', false],
    [409, 'jira_not_connected', 'choose a project first', true],
    [409, 'jira_site_required', 'choose a project first', true],
    [409, 'jira_project_required', 'choose a project first', true],
    [409, 'jira_reconnect_required', 'must be reconnected', true],
    [409, 'jira_issue_type_unavailable', 'Choose the project again', true],
    [403, 'jira_forbidden', 'may not create issues', false],
    [502, 'jira_issue_rejected', 'Jira refused', true],
    [503, 'jira_unavailable', 'temporarily unavailable', false],
    [502, 'jira_request_failed', 'unexpected response', false],
    [404, undefined, 'could not be created', false],
  ])('%i %s: definite failure', (status, errorCode, text, settingsLink) => {
    const result = classifyFailure(httpError(status, errorCode ? { errorCode } : null));
    expect(result).toMatchObject({ kind: 'failed', settingsLink });
    expect(result.kind === 'failed' && result.text).toContain(text);
  });

  it('names the required fields as text', () => {
    const result = classifyFailure(
      httpError(409, {
        errorCode: 'jira_project_requires_fields',
        fields: ['Team', '<b>Components</b>', 7],
      }),
    );
    expect(result.kind === 'failed' && result.text).toContain('Team, <b>Components</b>.');
  });

  it('names the create-screen fields Jira is missing, with a settings link', () => {
    const result = classifyFailure(
      httpError(409, {
        errorCode: 'jira_project_fields_unavailable',
        fields: ['Description', 'Labels', null],
      }),
    );
    expect(result).toMatchObject({ kind: 'failed', settingsLink: true });
    expect(result.kind === 'failed' && result.text).toContain(
      'create screen is missing fields IdentityHub sets: Description, Labels. Add them',
    );
  });

  it('still explains missing create-screen fields without their names', () => {
    const result = classifyFailure(
      httpError(409, { errorCode: 'jira_project_fields_unavailable' }),
    );
    expect(result.kind === 'failed' && result.text).toContain(
      'create screen is missing fields IdentityHub sets. Add them',
    );
  });
});

describe('httpsUrl', () => {
  it('accepts https only', () => {
    expect(httpsUrl('https://a.atlassian.net/browse/X-1')).toBe(
      'https://a.atlassian.net/browse/X-1',
    );
    expect(httpsUrl('data:text/html,x')).toBeNull();
    expect(httpsUrl(undefined)).toBeNull();
  });
});
