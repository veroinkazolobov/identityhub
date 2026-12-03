import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import type { Finding, RecentFinding } from '../../core/findings/findings.models';
import { FindingsService } from '../../core/findings/findings.service';
import type { JiraConnection } from '../../core/jira/jira.models';
import { JiraService } from '../../core/jira/jira.service';
import { Home } from './home';

const SITE = { cloudId: 'c', name: 'acme', url: 'https://acme.atlassian.net' };
const READY: JiraConnection = {
  status: 'ACTIVE',
  site: SITE,
  sites: [SITE],
  project: { id: '10000', key: 'SEC', name: 'Security' },
  connectedBy: { displayName: 'Alice' },
  connectedAt: '2026-12-03T09:00:00.000Z',
};
const FINDING: Finding = {
  id: 'f1',
  title: 'Stale key',
  severity: 'high',
  createdAt: '2026-12-03T10:00:00.000Z',
  jiraIssue: {
    key: 'SEC-1',
    url: 'https://acme.atlassian.net/browse/SEC-1',
    project: { key: 'SEC', name: 'Security' },
  },
};
const httpError = (status: number, error: unknown = null) =>
  new HttpErrorResponse({ status, error });

const row = (n: number, severity: RecentFinding['severity'] = 'high'): RecentFinding => ({
  id: `f${n}`,
  title: `Finding ${n}`,
  severity,
  createdAt: `2026-12-03T1${n}:00:00.000Z`,
  jiraIssue: { key: `SEC-${n}`, url: `https://acme.atlassian.net/browse/SEC-${n}` },
});

describe('Home: report a finding', () => {
  const jira = { getConnection: vi.fn() };
  const findings = { create: vi.fn(), recent: vi.fn() };
  let fixture: ComponentFixture<Home>;

  async function setup(
    connection: JiraConnection | Error = READY,
    recent: RecentFinding[] | Error = [],
  ) {
    jira.getConnection.mockReset();
    findings.create.mockReset();
    findings.recent.mockReset();
    if (recent instanceof Error) findings.recent.mockRejectedValue(recent);
    else findings.recent.mockResolvedValue(recent);
    if (connection instanceof Error) jira.getConnection.mockRejectedValue(connection);
    else jira.getConnection.mockResolvedValue(connection);
    TestBed.configureTestingModule({
      imports: [Home],
      providers: [
        provideRouter([]),
        { provide: JiraService, useValue: jira },
        { provide: FindingsService, useValue: findings },
        {
          provide: AuthService,
          useValue: { session: signal(null), logout: vi.fn() },
        },
      ],
    });
    fixture = TestBed.createComponent(Home);
    await settle();
  }

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!.replace(/\s+/g, ' ');
  const input = <T extends HTMLElement>(id: string) => el().querySelector<T>(`#${id}`)!;
  const submitButton = () => el().querySelector<HTMLButtonElement>('form button[type=submit]')!;
  async function fill(title: string, description: string, severity = '') {
    for (const [id, value] of [
      ['finding-title', title],
      ['finding-description', description],
    ]) {
      const field = input<HTMLInputElement>(id);
      field.value = value;
      field.dispatchEvent(new Event('input'));
    }
    const select = input<HTMLSelectElement>('finding-severity');
    select.value = severity;
    select.dispatchEvent(new Event('change'));
    await settle();
  }
  const submit = async () => {
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
  };
  const values = () => [
    input<HTMLInputElement>('finding-title').value,
    input<HTMLTextAreaElement>('finding-description').value,
    input<HTMLSelectElement>('finding-severity').value,
  ];

  it('shows where issues go; submit needs title and description', async () => {
    await setup();
    expect(text()).toContain('A Jira issue is created in Security (SEC) on acme');
    expect(submitButton().disabled).toBe(true);
    await fill('Stale key', '  ');
    expect(submitButton().disabled).toBe(true);
    await fill('Stale key', 'Unused.');
    expect(submitButton().disabled).toBe(false);
    expect(input<HTMLInputElement>('finding-title').maxLength).toBe(255);
    expect(input<HTMLTextAreaElement>('finding-description').maxLength).toBe(10000);
  });

  it('success: sends the input, links the issue, clears the form', async () => {
    await setup();
    findings.create.mockResolvedValue(FINDING);
    await fill('Stale key', 'Unused.', 'high');
    await submit();
    expect(findings.create).toHaveBeenCalledWith({
      title: 'Stale key',
      description: 'Unused.',
      severity: 'high',
    });
    expect(text()).toContain('Jira issue SEC-1 created in Security.');
    // The list is reloaded after a successful create.
    expect(findings.recent).toHaveBeenCalledTimes(2);
    const link = el().querySelector<HTMLAnchorElement>('.notice a')!;
    expect(link.href).toBe('https://acme.atlassian.net/browse/SEC-1');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(values()).toEqual(['', '', '']);
  });

  it('without a severity: none is sent', async () => {
    await setup();
    findings.create.mockResolvedValue({ ...FINDING, severity: null });
    await fill('t', 'd');
    await submit();
    expect(findings.create).toHaveBeenCalledWith({ title: 't', description: 'd' });
  });

  it('a definite failure keeps the input and allows another try', async () => {
    await setup();
    findings.create.mockRejectedValue(httpError(403, { errorCode: 'jira_forbidden' }));
    await fill('Stale key', 'Unused.', 'low');
    await submit();
    expect(el().querySelector('[role=alert]')!.textContent).toContain(
      'may not create issues in this Jira project. No Jira issue was created.',
    );
    expect(values()).toEqual(['Stale key', 'Unused.', 'low']);
    expect(submitButton().disabled).toBe(false);
  });

  it('a project problem links to the settings', async () => {
    await setup();
    findings.create.mockRejectedValue(httpError(409, { errorCode: 'jira_issue_type_unavailable' }));
    await fill('t', 'd');
    await submit();
    expect(el().querySelector('[role=alert] a[href="/settings/jira"]')).not.toBeNull();
  });

  it('an unknown outcome: warns, links to Jira, keeps the input, and requires confirmation', async () => {
    await setup();
    findings.create.mockRejectedValue(
      httpError(502, {
        errorCode: 'jira_issue_outcome_unknown',
        checkUrl: 'https://acme.atlassian.net/issues/?jql=check',
      }),
    );
    await fill('Stale key', 'Unused.');
    await submit();
    expect(text()).toContain('Jira did not confirm whether the issue was created');
    expect(el().querySelector<HTMLAnchorElement>('.notice.warning a')!.href).toBe(
      'https://acme.atlassian.net/issues/?jql=check',
    );
    expect(values()).toEqual(['Stale key', 'Unused.', '']);
    expect(submitButton().disabled).toBe(true);

    // Submitting without the confirmation does nothing.
    await submit();
    expect(findings.create).toHaveBeenCalledTimes(1);

    const box = el().querySelector<HTMLInputElement>('input[type=checkbox]')!;
    box.click();
    await settle();
    expect(submitButton().disabled).toBe(false);
    findings.create.mockResolvedValue(FINDING);
    await submit();
    expect(findings.create).toHaveBeenCalledTimes(2);
    expect(text()).toContain('Jira issue SEC-1 created');
    expect(el().querySelector('input[type=checkbox]')).toBeNull();
  });

  it('a second unknown outcome needs a fresh confirmation', async () => {
    await setup();
    findings.create.mockRejectedValue(httpError(0));
    await fill('t', 'd');
    await submit();
    el().querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await settle();
    await submit();
    expect(findings.create).toHaveBeenCalledTimes(2);
    expect(el().querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(false);
    expect(submitButton().disabled).toBe(true);
  });

  it('no response at all: unknown, with a link built from the stored project', async () => {
    await setup();
    findings.create.mockRejectedValue(httpError(0));
    await fill('t', 'd');
    await submit();
    const href = el().querySelector<HTMLAnchorElement>('.notice.warning a')!.href;
    const url = new URL(href);
    expect(url.origin).toBe('https://acme.atlassian.net');
    expect(url.searchParams.get('jql')).toBe(
      'project = "10000" AND labels = identityhub ORDER BY created DESC',
    );
  });

  it('issue created but not saved: shows the issue, says not to resubmit, clears the form', async () => {
    await setup();
    findings.create.mockRejectedValue(
      httpError(500, {
        errorCode: 'finding_not_saved',
        jiraIssue: { key: 'SEC-42', url: 'https://acme.atlassian.net/browse/SEC-42' },
      }),
    );
    await fill('t', 'd', 'critical');
    await submit();
    expect(text()).toContain('SEC-42 was created, but IdentityHub could not save the finding');
    expect(text()).toContain("Don't submit it again");
    expect(el().querySelector<HTMLAnchorElement>('[role=alert] a')!.href).toBe(
      'https://acme.atlassian.net/browse/SEC-42',
    );
    expect(values()).toEqual(['', '', '']);
    expect(el().querySelector('input[type=checkbox]')).toBeNull();
  });

  it('disables submit while sending (no double submit)', async () => {
    await setup();
    let resolve!: (f: Finding) => void;
    findings.create.mockReturnValue(new Promise<Finding>((r) => (resolve = r)));
    await fill('t', 'd');
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    expect(submitButton().disabled).toBe(true);
    expect(submitButton().textContent).toContain('Creating Jira issue');
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    expect(findings.create).toHaveBeenCalledTimes(1);
    resolve(FINDING);
    await settle();
  });

  it.each<JiraConnection>([
    { status: 'NOT_CONNECTED' },
    { ...READY, project: null },
    { ...READY, status: 'NEEDS_RECONNECT' },
  ])('not ready ($status): points to the settings, no submit', async (connection) => {
    await setup(connection);
    expect(text()).toContain('choose a project in Jira connection settings');
    await fill('t', 'd');
    expect(submitButton().disabled).toBe(true);
  });

  it('if the connection cannot be loaded, the server decides', async () => {
    await setup(new Error('network'));
    await fill('t', 'd');
    expect(submitButton().disabled).toBe(false);
  });

  describe('recent tickets', () => {
    const recentSection = () =>
      el().querySelector('section[aria-labelledby=recent-heading]') as HTMLElement;
    const recentText = () => recentSection().textContent!.replace(/\s+/g, ' ');
    const rows = () => [...recentSection().querySelectorAll('tbody tr')];

    it('shows skeleton rows while loading, not a spinner', async () => {
      jira.getConnection.mockResolvedValue(READY);
      findings.recent.mockReset();
      findings.recent.mockReturnValue(new Promise(() => {}));
      TestBed.configureTestingModule({
        imports: [Home],
        providers: [
          provideRouter([]),
          { provide: JiraService, useValue: jira },
          { provide: FindingsService, useValue: findings },
          { provide: AuthService, useValue: { session: signal(null), logout: vi.fn() } },
        ],
      });
      fixture = TestBed.createComponent(Home);
      fixture.detectChanges();
      expect(recentSection().querySelectorAll('.skeleton-row')).toHaveLength(3);
      expect(recentSection().querySelector('[aria-busy=true]')).not.toBeNull();
      expect(rows()).toHaveLength(0);
    });

    it('lists title, severity and creation time; titles open Jira in a new tab', async () => {
      await setup(READY, [row(2, 'critical'), row(1, null)]);
      expect(rows()).toHaveLength(2);
      const [first, second] = rows();
      expect(first.textContent).toContain('Critical');
      expect(first.querySelector('.severity-critical')).not.toBeNull();
      expect(second.textContent).toContain('—');
      const link = first.querySelector<HTMLAnchorElement>('a')!;
      expect(link.textContent).toBe('Finding 2');
      expect(link.href).toBe('https://acme.atlassian.net/browse/SEC-2');
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
      expect(first.textContent).toContain('SEC-2');
      const time = first.querySelector('time')!;
      expect(time.getAttribute('datetime')).toBe('2026-12-03T12:00:00.000Z');
      expect(time.textContent).toContain('2026');
    });

    it('a non-https link is shown as plain text', async () => {
      await setup(READY, [{ ...row(1), jiraIssue: { key: 'SEC-1', url: 'javascript:alert(1)' } }]);
      expect(rows()[0].querySelector('a')).toBeNull();
      expect(rows()[0].textContent).toContain('Finding 1');
    });

    it('empty with a project: points at the form', async () => {
      await setup(READY, []);
      expect(recentText()).toContain('No tickets yet. Report a finding above');
    });

    it('empty without a project: links to the Jira settings', async () => {
      await setup({ ...READY, project: null }, []);
      expect(recentText()).toContain('No Jira project selected');
      expect(recentSection().querySelector('a[href="/settings/jira"]')).not.toBeNull();
    });

    it('a failed first load: error with a retry', async () => {
      await setup(READY, new Error('network'));
      expect(recentSection().querySelector('[role=alert]')!.textContent).toContain(
        'could not be loaded',
      );
      findings.recent.mockResolvedValue([row(1)]);
      [...recentSection().querySelectorAll('button')]
        .find((b) => b.textContent!.includes('Try again'))!
        .click();
      await settle();
      expect(rows()).toHaveLength(1);
      expect(recentSection().querySelector('[role=alert]')).toBeNull();
    });

    it('a failed refresh keeps the last list, marked stale', async () => {
      await setup(READY, [row(1)]);
      findings.recent.mockRejectedValue(new Error('network'));
      [...recentSection().querySelectorAll('button')]
        .find((b) => b.textContent!.includes('Refresh'))!
        .click();
      await settle();
      expect(rows()).toHaveLength(1);
      expect(recentSection().querySelector('table.stale')).not.toBeNull();
      expect(recentText()).toContain('could not be refreshed');
    });

    it('Refresh loads the current list', async () => {
      await setup(READY, [row(1)]);
      findings.recent.mockResolvedValue([row(2), row(1)]);
      [...recentSection().querySelectorAll('button')]
        .find((b) => b.textContent!.includes('Refresh'))!
        .click();
      await settle();
      expect(rows().map((r) => r.querySelector('a')!.textContent)).toEqual([
        'Finding 2',
        'Finding 1',
      ]);
    });

    it('not reloaded after a failed create', async () => {
      await setup(READY, []);
      findings.create.mockRejectedValue(httpError(403, { errorCode: 'jira_forbidden' }));
      await fill('t', 'd');
      await submit();
      expect(findings.recent).toHaveBeenCalledTimes(1);
    });
  });
});
