import {
  AtlassianError,
  type AtlassianTokens,
  type JiraSite,
} from '../../src/jira/atlassian-oauth.client';
import {
  type CreatedJiraIssue,
  JiraApiError,
  type JiraCreateField,
  type JiraIssueType,
  type JiraProject,
  type NewJiraIssue,
} from '../../src/jira/jira-api.client';

export const ALL_SCOPES = [
  'offline_access',
  'read:jira-user',
  'read:jira-work',
  'write:jira-work',
];

export const SITE_A: JiraSite = {
  cloudId: 'cloud-a',
  name: 'acme',
  url: 'https://acme.atlassian.net',
};
export const SITE_B: JiraSite = {
  cloudId: 'cloud-b',
  name: 'acme-eu',
  url: 'https://acme-eu.atlassian.net',
};

/** What the next refresh does. A function lets a test hold it open. */
export type RefreshBehaviour =
  | 'ok'
  | 'timeout'
  | 'server-error'
  | 'invalid_grant'
  | 'no-refresh-token'
  /** Any specific failure, e.g. a 401 invalid_client. */
  | AtlassianError
  | (() => Promise<AtlassianTokens>);

/**
 * Stands in for AtlassianOAuthClient in e2e tests: same methods, no network.
 * Tokens are numbered so tests can tell which one was used.
 */
export class FakeAtlassian {
  accountIdValue = 'atlassian-account-1';
  sites: JiraSite[] = [SITE_A];
  scopes = ALL_SCOPES;
  exchangeFails = false;
  readonly refreshQueue: RefreshBehaviour[] = [];
  readonly calls = {
    exchange: [] as string[],
    refresh: [] as string[],
    sites: 0,
    accountId: 0,
  };
  private counter = 0;

  reset() {
    this.accountIdValue = 'atlassian-account-1';
    this.sites = [SITE_A];
    this.scopes = ALL_SCOPES;
    this.exchangeFails = false;
    this.refreshQueue.length = 0;
    this.calls.exchange.length = 0;
    this.calls.refresh.length = 0;
    this.calls.sites = 0;
    this.calls.accountId = 0;
  }

  /** A fresh, unique token pair as Atlassian would issue it. */
  issue(): AtlassianTokens {
    this.counter += 1;
    return {
      accessToken: `fake-access-token-${this.counter}`,
      refreshToken: `fake-refresh-token-${this.counter}`,
      expiresIn: 3600,
      scopes: this.scopes,
    };
  }

  authorizeUrl(state: string): string {
    const url = new URL('https://auth.atlassian.com/authorize');
    url.searchParams.set('state', state);
    return url.toString();
  }

  exchangeCode(code: string): Promise<AtlassianTokens> {
    this.calls.exchange.push(code);
    return this.exchangeFails
      ? Promise.reject(new AtlassianError('unknown_outcome', 503))
      : Promise.resolve(this.issue());
  }

  refresh(refreshToken: string): Promise<AtlassianTokens> {
    this.calls.refresh.push(refreshToken);
    const next = this.refreshQueue.shift() ?? 'ok';
    switch (next) {
      case 'ok':
        return Promise.resolve(this.issue());
      case 'timeout':
        return Promise.reject(new AtlassianError('unknown_outcome'));
      case 'server-error':
        return Promise.reject(new AtlassianError('unknown_outcome', 502));
      case 'invalid_grant':
        return Promise.reject(
          new AtlassianError('invalid_grant', 403, 'invalid_grant'),
        );
      case 'no-refresh-token':
        return Promise.reject(new AtlassianError('invalid_response'));
      default:
        return next instanceof AtlassianError ? Promise.reject(next) : next();
    }
  }

  jiraSites(): Promise<JiraSite[]> {
    this.calls.sites += 1;
    return Promise.resolve(this.sites);
  }

  accountId(): Promise<string> {
    this.calls.accountId += 1;
    return Promise.resolve(this.accountIdValue);
  }
}

/** A clock tests move by hand. */
export class FakeClock {
  private time = new Date('2026-12-03T09:00:00.000Z').getTime();
  now(): Date {
    return new Date(this.time);
  }
  advance(ms: number): void {
    this.time += ms;
  }
}

export const MINUTE = 60_000;

/**
 * Stands in for JiraApiClient in e2e tests. Records the token and site of
 * every call; `failNext` makes the next calls fail with the given errors.
 */
export class FakeJiraApi {
  projects: JiraProject[] = [];
  /** Issue types per project id; missing means [Task]. */
  issueTypes = new Map<string, JiraIssueType[]>();
  readonly failNext: JiraApiError[] = [];
  readonly calls: { method: string; token: string; cloudId: string }[] = [];
  /** Create-screen fields per issue type id; missing means the usual ones. */
  createFields = new Map<string, JiraCreateField[]>();
  /** Failures (or any error) for createIssue only, in order. */
  readonly failCreate: unknown[] = [];
  /** Replaces Jira's answer to createIssue, e.g. a malformed 2xx. */
  createAnswer: (() => Promise<CreatedJiraIssue>) | null = null;
  /** Every createIssue request, as sent. */
  readonly created: { token: string; cloudId: string; issue: NewJiraIssue }[] =
    [];
  private issueCounter = 0;
  /** Lets a test act between the project lookup and the issue types. */
  beforeIssueTypes: (() => Promise<void>) | null = null;

  reset() {
    this.projects = [];
    this.issueTypes.clear();
    this.failNext.length = 0;
    this.calls.length = 0;
    this.beforeIssueTypes = null;
    this.createFields.clear();
    this.failCreate.length = 0;
    this.createAnswer = null;
    this.created.length = 0;
    this.issueCounter = 0;
  }

  private record(method: string, token: string, cloudId: string) {
    this.calls.push({ method, token, cloudId });
    const failure = this.failNext.shift();
    if (failure) throw failure;
  }

  searchProjects(token: string, cloudId: string, query: string) {
    this.record('searchProjects', token, cloudId);
    const q = query.toLowerCase();
    return Promise.resolve({
      projects: this.projects.filter(
        (p) =>
          !q ||
          p.key.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q),
      ),
      hasMore: false,
    });
  }

  getProject(token: string, cloudId: string, key: string) {
    this.record('getProject', token, cloudId);
    const found = this.projects.find((p) => p.key === key);
    return found
      ? Promise.resolve(found)
      : Promise.reject(new JiraApiError('not_found', 404));
  }

  async creatableIssueTypes(token: string, cloudId: string, projectId: string) {
    await this.beforeIssueTypes?.();
    this.record('creatableIssueTypes', token, cloudId);
    return (
      this.issueTypes.get(projectId) ?? [
        { id: 'type-task', name: 'Task', subtask: false },
      ]
    );
  }

  /** 404 for an issue type the project doesn't (or no longer) offer. */
  issueTypeFields(
    token: string,
    cloudId: string,
    projectId: string,
    issueTypeId: string,
  ) {
    this.record('issueTypeFields', token, cloudId);
    const types = this.issueTypes.get(projectId) ?? [
      { id: 'type-task', name: 'Task', subtask: false },
    ];
    if (!types.some((t) => t.id === issueTypeId)) {
      return Promise.reject(new JiraApiError('not_found', 404));
    }
    return Promise.resolve(
      this.createFields.get(issueTypeId) ?? [
        field('project', 'Project', true),
        field('issuetype', 'Issue Type', true),
        field('summary', 'Summary', true),
        field('reporter', 'Reporter', true),
        field('description', 'Description', false),
        field('labels', 'Labels', false, false, [
          'add',
          'set',
          'remove',
          'edit',
        ]),
        field('priority', 'Priority', true, true),
      ],
    );
  }

  createIssue(token: string, cloudId: string, issue: NewJiraIssue) {
    this.calls.push({ method: 'createIssue', token, cloudId });
    this.created.push({ token, cloudId, issue: structuredClone(issue) });
    const failure = this.failCreate.shift();
    if (failure) return Promise.reject(failure as Error);
    if (this.createAnswer) return this.createAnswer();
    this.issueCounter += 1;
    const key = this.projects.find((p) => p.id === issue.projectId)?.key ?? 'X';
    return Promise.resolve({
      id: String(20000 + this.issueCounter),
      key: `${key}-${this.issueCounter}`,
    });
  }
}

/** A create-screen field; settable ("set") unless `operations` says otherwise. */
export const field = (
  fieldId: string,
  name: string,
  required: boolean,
  hasDefaultValue = false,
  operations: string[] = ['set'],
): JiraCreateField => ({
  fieldId,
  name,
  required,
  hasDefaultValue,
  operations,
});

/** The fields IdentityHub sets, as a plain create screen offers them. */
export const SETTABLE_FIELDS = [
  field('summary', 'Summary', true),
  field('description', 'Description', false),
  field('labels', 'Labels', false, false, ['add', 'set', 'remove']),
];
