import { Logger } from '@nestjs/common';
import { ConflictException, HttpException } from '@nestjs/common';
import type { JiraConnectionService } from '../jira/jira-connection.service';
import type { JiraIssuesService } from '../jira/jira-issues.service';
import type { FindingsRepository } from './findings.repository';
import { FindingsService } from './findings.service';

const ACTOR = { userId: 'user-1', organizationId: 'org-1' };
const ISSUE = {
  id: '20001',
  key: 'SEC-1',
  url: 'https://acme.atlassian.net/browse/SEC-1',
  cloudId: 'cloud-a',
  project: { id: '10000', key: 'SEC', name: 'Security' },
};

describe('FindingsService', () => {
  const jiraIssues = { create: jest.fn() };
  const repository = { create: jest.fn(), findRecent: jest.fn() };
  const connection = { selectedProject: jest.fn() };
  const service = new FindingsService(
    jiraIssues as unknown as JiraIssuesService,
    connection as unknown as JiraConnectionService,
    repository as unknown as FindingsRepository,
  );
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    jiraIssues.create.mockReset();
    repository.create.mockReset();
    repository.findRecent.mockReset();
    connection.selectedProject.mockReset();
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it("creates the issue in the actor's organization, then stores the finding", async () => {
    const order: string[] = [];
    jiraIssues.create.mockImplementation(() => {
      order.push('jira');
      return Promise.resolve(ISSUE);
    });
    repository.create.mockImplementation(() => {
      order.push('db');
      return Promise.resolve({ createdAt: new Date('2026-12-03T10:00:00Z') });
    });

    const view = await service.create(ACTOR, {
      title: 'Stale key',
      description: 'Unused.',
      severity: 'high',
    });

    expect(order).toEqual(['jira', 'db']);
    expect(jiraIssues.create).toHaveBeenCalledTimes(1);
    expect(jiraIssues.create).toHaveBeenCalledWith(
      'org-1',
      expect.objectContaining({
        summary: 'Stale key',
        labels: ['identityhub', 'severity-high'],
      }),
    );
    const stored = repository.create.mock.calls[0][0];
    expect(stored).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      organizationId: 'org-1',
      createdByUserId: 'user-1',
      title: 'Stale key',
      description: 'Unused.',
      severity: 'HIGH',
      jiraCloudId: 'cloud-a',
      jiraIssueId: '20001',
      jiraIssueKey: 'SEC-1',
      jiraIssueUrl: 'https://acme.atlassian.net/browse/SEC-1',
      jiraProjectId: '10000',
      jiraProjectKey: 'SEC',
      jiraProjectName: 'Security',
    });
    expect(view).toEqual({
      id: stored.id,
      title: 'Stale key',
      severity: 'high',
      createdAt: '2026-12-03T10:00:00.000Z',
      jiraIssue: {
        key: 'SEC-1',
        url: 'https://acme.atlassian.net/browse/SEC-1',
        project: { key: 'SEC', name: 'Security' },
      },
    });
  });

  it('stores no severity as null', async () => {
    jiraIssues.create.mockResolvedValue(ISSUE);
    repository.create.mockResolvedValue({ createdAt: new Date() });
    const view = await service.create(ACTOR, { title: 't', description: 'd' });
    expect(repository.create.mock.calls[0][0].severity).toBeNull();
    expect(view.severity).toBeNull();
  });

  it('stores nothing when Jira fails, and passes the error on', async () => {
    const failure = new ConflictException('x', { errorCode: 'jira_forbidden' });
    jiraIssues.create.mockRejectedValue(failure);
    await expect(
      service.create(ACTOR, { title: 't', description: 'd' }),
    ).rejects.toBe(failure);
    expect(repository.create).not.toHaveBeenCalled();
    expect(jiraIssues.create).toHaveBeenCalledTimes(1);
  });

  it('issue created but not saved: finding_not_saved with the issue, logged, never re-created', async () => {
    jiraIssues.create.mockResolvedValue(ISSUE);
    const dbError = Object.assign(
      new Error('insert failed for title "Top secret title"'),
      { code: 'SQLITE_FULL' },
    );
    repository.create.mockRejectedValue(dbError);

    const error = await service
      .create(ACTOR, { title: 'Top secret title', description: 'd' })
      .then(
        () => null,
        (e: unknown) => e as HttpException,
      );

    expect(error).toBeInstanceOf(HttpException);
    expect(error!.getStatus()).toBe(500);
    expect(error!.getResponse()).toEqual({
      statusCode: 500,
      message:
        'The Jira issue was created, but IdentityHub could not save the finding',
      errorCode: 'finding_not_saved',
      jiraIssue: {
        key: 'SEC-1',
        url: 'https://acme.atlassian.net/browse/SEC-1',
      },
    });
    expect(jiraIssues.create).toHaveBeenCalledTimes(1);
    expect(repository.create).toHaveBeenCalledTimes(1);
    const logged = String(errorLog.mock.calls[0][0]);
    expect(logged).toContain('SEC-1');
    expect(logged).toContain('org-1');
    expect(logged).toContain('SQLITE_FULL');
    expect(logged).not.toContain('Top secret');
  });

  describe('listRecent', () => {
    it("lists the organization's findings in its selected project", async () => {
      connection.selectedProject.mockResolvedValue({
        cloudId: 'cloud-a',
        projectId: '10000',
      });
      repository.findRecent.mockResolvedValue([
        {
          id: 'f2',
          title: 'Newer',
          severity: 'CRITICAL',
          createdAt: new Date('2026-12-03T11:00:00Z'),
          jiraIssueKey: 'SEC-2',
          jiraIssueUrl: 'https://acme.atlassian.net/browse/SEC-2',
        },
        {
          id: 'f1',
          title: 'Older',
          severity: null,
          createdAt: new Date('2026-12-03T10:00:00Z'),
          jiraIssueKey: 'SEC-1',
          jiraIssueUrl: 'https://acme.atlassian.net/browse/SEC-1',
        },
      ]);
      await expect(service.listRecent(ACTOR)).resolves.toEqual([
        {
          id: 'f2',
          title: 'Newer',
          severity: 'critical',
          createdAt: '2026-12-03T11:00:00.000Z',
          jiraIssue: {
            key: 'SEC-2',
            url: 'https://acme.atlassian.net/browse/SEC-2',
          },
        },
        {
          id: 'f1',
          title: 'Older',
          severity: null,
          createdAt: '2026-12-03T10:00:00.000Z',
          jiraIssue: {
            key: 'SEC-1',
            url: 'https://acme.atlassian.net/browse/SEC-1',
          },
        },
      ]);
      expect(connection.selectedProject).toHaveBeenCalledWith('org-1');
      expect(repository.findRecent).toHaveBeenCalledWith(
        'org-1',
        'cloud-a',
        '10000',
      );
      expect(jiraIssues.create).not.toHaveBeenCalled();
    });

    it('maps every severity back', async () => {
      connection.selectedProject.mockResolvedValue({
        cloudId: 'c',
        projectId: 'p',
      });
      repository.findRecent.mockResolvedValue(
        ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((severity, i) => ({
          id: String(i),
          title: 't',
          severity,
          createdAt: new Date(0),
          jiraIssueKey: 'K-1',
          jiraIssueUrl: 'https://x/browse/K-1',
        })),
      );
      const list = await service.listRecent(ACTOR);
      expect(list.map((f) => f.severity)).toEqual([
        'low',
        'medium',
        'high',
        'critical',
      ]);
    });

    it('no selected project: an empty list, without querying findings', async () => {
      connection.selectedProject.mockResolvedValue(null);
      await expect(service.listRecent(ACTOR)).resolves.toEqual([]);
      expect(repository.findRecent).not.toHaveBeenCalled();
    });
  });
});
