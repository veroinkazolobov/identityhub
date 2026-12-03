import { HttpErrorResponse } from '@angular/common/http';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import type { JiraConnection, JiraProject, JiraSite } from '../../core/jira/jira.models';
import { EXTERNAL_NAVIGATION, JiraService } from '../../core/jira/jira.service';
import { actionErrorMessage, JiraSettings, RESULT_NOTICES } from './jira-settings';

const SITE_A: JiraSite = { cloudId: 'cloud-a', name: 'acme', url: 'https://acme.atlassian.net' };
const SITE_B: JiraSite = {
  cloudId: 'cloud-b',
  name: 'acme-eu',
  url: 'https://acme-eu.atlassian.net',
};
const CONNECTED = {
  connectedBy: { displayName: 'Alice Anders' },
  connectedAt: '2026-12-03T09:00:00.000Z',
};
const ACTIVE: JiraConnection = {
  status: 'ACTIVE',
  site: SITE_A,
  sites: [SITE_A],
  project: null,
  ...CONNECTED,
};
const SEC: JiraProject = { id: '10000', key: 'SEC', name: 'Security' };
const OPS: JiraProject = { id: '10001', key: 'OPS', name: 'Operations' };

const httpError = (status: number, errorCode?: string) =>
  new HttpErrorResponse({ status, error: errorCode ? { errorCode } : null });

describe('JiraSettings', () => {
  const jira = {
    getConnection: vi.fn(),
    startConnect: vi.fn(),
    selectSite: vi.fn(),
    disconnect: vi.fn(),
    searchProjects: vi.fn(),
    selectProject: vi.fn(),
  };
  const navigateAway = vi.fn();
  let fixture: ComponentFixture<JiraSettings>;
  let navigate: ReturnType<typeof vi.spyOn>;

  async function setup(connection: JiraConnection | Error, result?: string) {
    for (const fn of [...Object.values(jira), navigateAway]) fn.mockReset();
    if (connection instanceof Error) jira.getConnection.mockRejectedValue(connection);
    else jira.getConnection.mockResolvedValue(connection);
    jira.searchProjects.mockResolvedValue({ projects: [SEC, OPS], hasMore: false });
    TestBed.configureTestingModule({
      imports: [JiraSettings],
      providers: [
        provideRouter([]),
        { provide: JiraService, useValue: jira },
        { provide: EXTERNAL_NAVIGATION, useValue: navigateAway },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParamMap: convertToParamMap(result ? { result } : {}) },
          },
        },
      ],
    });
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(JiraSettings);
    await settle();
  }

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
  };
  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!.replace(/\s+/g, ' ');
  const button = (label: string) =>
    [...el().querySelectorAll('button')].find((b) => b.textContent!.includes(label));
  const exactButton = (label: string) =>
    [...el().querySelectorAll('button')].filter((b) => b.textContent!.trim() === label);
  const submit = async (form: string) => {
    el().querySelector(`form:has(#${form})`)!.dispatchEvent(new Event('submit'));
    await settle();
  };
  const type = async (id: string, value: string) => {
    const input = el().querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await settle();
  };
  const click = async (label: string) => {
    button(label)!.click();
    await settle();
  };

  it('NOT_CONFIGURED: explains, offers no connect button', async () => {
    await setup({ status: 'NOT_CONFIGURED' });
    expect(text()).toContain('Jira is not configured on this server');
    expect(button('Connect')).toBeUndefined();
  });

  it('NOT_CONNECTED: connect leaves for the Atlassian URL', async () => {
    await setup({ status: 'NOT_CONNECTED' });
    expect(text()).toContain('One Atlassian account can be connected to one');
    jira.startConnect.mockResolvedValue('https://auth.atlassian.com/authorize?state=s');
    await click('Connect Jira');
    expect(navigateAway).toHaveBeenCalledWith('https://auth.atlassian.com/authorize?state=s');
    // Stays disabled while the browser leaves.
    expect(button('Connect Jira')!.disabled).toBe(true);
  });

  it('connect failure: shows a message, does not navigate, re-enables', async () => {
    await setup({ status: 'NOT_CONNECTED' });
    jira.startConnect.mockRejectedValue(new Error('Unexpected Jira authorization URL'));
    await click('Connect Jira');
    expect(navigateAway).not.toHaveBeenCalled();
    expect(el().querySelector('[role=alert]')!.textContent).toContain('Something went wrong');
    expect(button('Connect Jira')!.disabled).toBe(false);
  });

  it('ACTIVE: shows the site link, who connected, and disconnects', async () => {
    await setup(ACTIVE);
    const link = el().querySelector<HTMLAnchorElement>('a[target=_blank]')!;
    expect(link.href).toBe('https://acme.atlassian.net/');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.textContent).toBe('acme');
    expect(text()).toContain('Alice Anders');
    expect(text()).toContain('2026');

    jira.disconnect.mockResolvedValue(undefined);
    jira.getConnection.mockResolvedValue({ status: 'NOT_CONNECTED' });
    await click('Disconnect');
    expect(jira.disconnect).toHaveBeenCalled();
    expect(text()).toContain('Jira was disconnected.');
    expect(button('Connect Jira')).toBeDefined();
  });

  it('SITE_REQUIRED: lists the grant’s sites and saves the chosen one', async () => {
    await setup({
      status: 'SITE_REQUIRED',
      site: null,
      sites: [SITE_A, SITE_B],
      project: null,
      ...CONNECTED,
    });
    const radios = el().querySelectorAll<HTMLInputElement>('input[type=radio]');
    expect(radios).toHaveLength(2);
    radios[1].click();
    await settle();
    jira.selectSite.mockResolvedValue({ ...ACTIVE, site: SITE_B, sites: [SITE_A, SITE_B] });
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
    expect(jira.selectSite).toHaveBeenCalledWith('cloud-b');
    expect(text()).toContain('Jira site saved.');
    expect(el().querySelector('input[type=radio]')).toBeNull();
    // The new site's projects are listed for picking.
    expect(jira.searchProjects).toHaveBeenCalledWith('');
    expect(text()).toContain('Jira project');
    expect(text()).toContain('Security');
  });

  describe('Jira project', () => {
    it('ACTIVE without a project: says so and lists the projects to pick from', async () => {
      await setup(ACTIVE);
      expect(jira.searchProjects).toHaveBeenCalledWith('');
      expect(text()).toContain('No project chosen yet');
      expect(text()).toContain('Security SEC');
      expect(text()).toContain('Operations OPS');
      expect(exactButton('Select')).toHaveLength(2);
    });

    it('shows the chosen project and marks it in the list', async () => {
      await setup({ ...ACTIVE, project: SEC });
      expect(text()).toContain('New issues are created in Security (SEC)');
      expect(exactButton('Selected')).toHaveLength(1);
      expect(exactButton('Selected')[0].disabled).toBe(true);
      expect(exactButton('Select')).toHaveLength(1);
    });

    it('picks a project from the list', async () => {
      await setup(ACTIVE);
      jira.selectProject.mockResolvedValue({ ...ACTIVE, project: OPS });
      exactButton('Select')[1].click();
      await settle();
      expect(jira.selectProject).toHaveBeenCalledWith('OPS');
      expect(text()).toContain('Jira project saved: Operations (OPS).');
      expect(text()).toContain('New issues are created in Operations (OPS)');
    });

    it('searches with the typed text', async () => {
      await setup(ACTIVE);
      jira.searchProjects.mockResolvedValue({ projects: [SEC], hasMore: true });
      await type('project-query', 'sec');
      await submit('project-query');
      expect(jira.searchProjects).toHaveBeenLastCalledWith('sec');
      expect(text()).not.toContain('Operations');
      expect(text()).toContain('Only the first 50 matches are shown');
    });

    it('says when nothing matches', async () => {
      await setup(ACTIVE);
      jira.searchProjects.mockResolvedValue({ projects: [], hasMore: false });
      await submit('project-query');
      expect(text()).toContain('No projects found');
    });

    it('shows a search failure without leaving the page', async () => {
      await setup(ACTIVE);
      jira.searchProjects.mockRejectedValue(httpError(403, 'jira_forbidden'));
      await submit('project-query');
      expect(text()).toContain('does not have permission');
      expect(button('Disconnect')).toBeDefined();
    });

    it('uses a typed key; the server decides whether it exists', async () => {
      await setup(ACTIVE);
      expect(button('Use key')!.disabled).toBe(true);
      await type('project-key', ' sec ');
      jira.selectProject.mockResolvedValue({ ...ACTIVE, project: SEC });
      await submit('project-key');
      expect(jira.selectProject).toHaveBeenCalledWith('sec');
      expect(text()).toContain('Jira project saved: Security (SEC).');
      expect(el().querySelector<HTMLInputElement>('#project-key')!.value).toBe('');
    });

    it('an unknown typed key shows the server’s reason and keeps the input', async () => {
      await setup(ACTIVE);
      await type('project-key', 'NOPE');
      jira.selectProject.mockRejectedValue(httpError(400, 'jira_project_not_found'));
      await submit('project-key');
      expect(el().querySelector('[role=alert]')!.textContent).toContain('No such Jira project');
      expect(el().querySelector<HTMLInputElement>('#project-key')!.value).toBe('NOPE');
    });

    it.each<JiraConnection>([
      { ...ACTIVE, status: 'SITE_REQUIRED', site: null },
      { ...ACTIVE, status: 'NEEDS_RECONNECT', project: SEC },
      { status: 'NOT_CONNECTED' },
    ])('is not offered when the connection is $status', async (connection) => {
      await setup(connection);
      expect(el().querySelector('#project-heading')).toBeNull();
      expect(jira.searchProjects).not.toHaveBeenCalled();
    });
  });

  it('NEEDS_RECONNECT: warns and offers reconnect and disconnect', async () => {
    await setup({
      status: 'NEEDS_RECONNECT',
      site: SITE_A,
      sites: [SITE_A],
      project: SEC,
      ...CONNECTED,
    });
    expect(text()).toContain('Jira must be reconnected');
    jira.startConnect.mockResolvedValue('https://auth.atlassian.com/authorize?state=s');
    await click('Reconnect Jira');
    expect(navigateAway).toHaveBeenCalled();
    expect(button('Disconnect')).toBeDefined();
  });

  it('a failed load can be retried', async () => {
    await setup(new Error('network'));
    expect(text()).toContain('could not be loaded');
    jira.getConnection.mockResolvedValue(ACTIVE);
    await click('Try again');
    expect(text()).toContain('Alice Anders');
  });

  it.each(Object.entries(RESULT_NOTICES))(
    'shows the callback result "%s" once and clears it from the URL',
    async (result, notice) => {
      await setup({ status: 'NOT_CONNECTED' }, result);
      expect(text()).toContain(notice.text);
      expect(navigate).toHaveBeenCalledWith([], { queryParams: {}, replaceUrl: true });
    },
  );

  it('ignores an unknown result value', async () => {
    await setup({ status: 'NOT_CONNECTED' }, '<img src=x onerror=alert(1)>');
    expect(el().querySelector('.notice')).toBeNull();
    expect(el().querySelector('img')).toBeNull();
    expect(navigate).toHaveBeenCalled();
  });

  it.each([
    [httpError(503, 'jira_not_configured'), 'not configured'],
    [httpError(400, 'unknown_jira_site'), 'not available'],
    [httpError(409, 'jira_reconnect_required'), 'must be reconnected'],
    [httpError(409, 'jira_site_required'), 'Choose a Jira site'],
    [httpError(409, 'jira_site_unavailable'), 'not reachable'],
    [httpError(403, 'jira_forbidden'), 'does not have permission'],
    [httpError(400, 'jira_project_not_found'), 'No such Jira project'],
    [httpError(400, 'jira_project_not_creatable'), 'cannot create issues'],
    [httpError(409, 'jira_connection_changed'), 'changed meanwhile'],
    [httpError(503, 'jira_unavailable'), 'temporarily unavailable'],
    [httpError(502, 'jira_request_failed'), 'unexpected response'],
    [httpError(500), 'Something went wrong'],
    [new Error('x'), 'Something went wrong'],
  ])('maps action errors to fixed messages (%#)', (error, expected) => {
    expect(actionErrorMessage(error)).toContain(expected);
  });
});
