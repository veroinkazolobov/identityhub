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

  async function setup(
    connection: JiraConnection | Error,
    result?: string,
    projects: { projects: JiraProject[]; hasMore: boolean } = {
      projects: [SEC, OPS],
      hasMore: false,
    },
  ) {
    for (const fn of [...Object.values(jira), navigateAway]) fn.mockReset();
    if (connection instanceof Error) jira.getConnection.mockRejectedValue(connection);
    else jira.getConnection.mockResolvedValue(connection);
    jira.searchProjects.mockResolvedValue(projects);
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

  it('has a page header and no Back link', async () => {
    await setup({ status: 'NOT_CONFIGURED' });
    expect(el().querySelector('main.page > .page-header h1')?.textContent).toBe('Jira connection');
    expect(text()).not.toContain('Back');
  });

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
    expect(el().querySelector('section[aria-labelledby=connection-heading] h2')!.textContent).toBe(
      'Connection',
    );
    const connectedAt = el().querySelector('dd time')!;
    expect(connectedAt.getAttribute('datetime')).toBe(ACTIVE.connectedAt);
    expect(connectedAt.getAttribute('title')).toContain('2026');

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
    const many = (n: number): JiraProject[] =>
      Array.from({ length: n }, (_, i) => ({
        id: String(20000 + i),
        key: `P${String(i + 1).padStart(2, '0')}`,
        name: `Project ${String(i + 1).padStart(2, '0')}`,
      }));
    const items = () => [...el().querySelectorAll('ul.projects li')];
    const itemNames = () =>
      items().map((li) =>
        li.querySelector('.project-name')!.textContent!.trim().replace(/\s+/g, ' '),
      );
    const status = () => el().querySelector('#project-list-status')!.textContent!.trim();
    const useButton = (key: string) =>
      [...el().querySelectorAll<HTMLButtonElement>('ul.projects button')].find((b) =>
        b.getAttribute('aria-label')!.endsWith(`(${key})`),
      );
    const query = async (text: string) => {
      await type('project-query', text);
    };

    describe('with a project selected', () => {
      it('shows it, collapsed, without loading the project list', async () => {
        await setup({ ...ACTIVE, project: SEC });
        expect(el().querySelector('.current-project')!.textContent).toContain('Current project');
        expect(el().querySelector('.current-name')!.textContent!.trim()).toBe('Security SEC');
        expect(text()).toContain('New issues are created in Security (SEC)');
        expect(el().querySelector('#project-picker')).toBeNull();
        expect(jira.searchProjects).not.toHaveBeenCalled();
        const change = el().querySelector<HTMLButtonElement>('#change-project')!;
        expect(change.textContent!.trim()).toBe('Change project');
        expect(change.getAttribute('aria-expanded')).toBe('false');
        expect(change.getAttribute('aria-controls')).toBe('project-picker');
      });

      it('"Change project" opens the picker, loads once, focuses the search, marks the current one', async () => {
        await setup({ ...ACTIVE, project: SEC });
        await click('Change project');
        expect(el().querySelector('#project-picker')).not.toBeNull();
        expect(jira.searchProjects).toHaveBeenCalledTimes(1);
        expect(jira.searchProjects).toHaveBeenCalledWith('');
        expect(document.activeElement?.id).toBe('project-query');
        expect(el().querySelector('label[for=project-query]')!.textContent).toBe('Search projects');
        expect(status()).toBe('2 projects.');
        const current = items().find((li) => li.classList.contains('current'))!;
        expect(current.textContent).toContain('Security');
        expect(current.querySelector('.badge')!.textContent).toBe('Current');
        // Read as separate words, not "SECCurrent".
        expect(current.textContent!.replace(/\s+/g, ' ').trim()).toBe('Security SEC Current');
        expect(current.querySelector('button')).toBeNull();
        expect(useButton('OPS')!.textContent!.trim()).toBe('Use');
      });

      it('Escape closes it like Cancel', async () => {
        await setup({ ...ACTIVE, project: SEC });
        await click('Change project');
        el()
          .querySelector('#project-query')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settle();
        expect(el().querySelector('#project-picker')).toBeNull();
        expect(document.activeElement?.id).toBe('change-project');
      });

      it('Cancel closes it without saving, back to "Change project"; reopening needs no reload', async () => {
        await setup({ ...ACTIVE, project: SEC });
        await click('Change project');
        await query('ops');
        await click('Cancel');
        expect(el().querySelector('#project-picker')).toBeNull();
        expect(jira.selectProject).not.toHaveBeenCalled();
        expect(text()).toContain('New issues are created in Security (SEC)');
        expect(document.activeElement?.id).toBe('change-project');
        await click('Change project');
        expect(jira.searchProjects).toHaveBeenCalledTimes(1);
        expect(el().querySelector<HTMLInputElement>('#project-query')!.value).toBe('');
        expect(items()).toHaveLength(2);
      });
    });

    describe('without a project', () => {
      it('explains why one is needed and shows the picker at once, without Cancel', async () => {
        await setup(ACTIVE);
        expect(text()).toContain('No project chosen yet.');
        expect(text()).toContain(
          'IdentityHub creates a Jira issue in this project for every finding',
        );
        expect(el().querySelector('#project-picker')).not.toBeNull();
        expect(el().querySelector('#change-project')).toBeNull();
        expect(button('Cancel')).toBeUndefined();
        expect(jira.searchProjects).toHaveBeenCalledWith('');
        expect(itemNames()).toEqual(['Security SEC', 'Operations OPS']);
      });
    });

    describe('listing and filtering', () => {
      it('shows 10, then 10 more per "Show more", up to all (50) listed', async () => {
        await setup({ ...ACTIVE, project: SEC }, undefined, { projects: many(50), hasMore: true });
        await click('Change project');
        expect(items()).toHaveLength(10);
        expect(status()).toBe('50 projects (the first 50).');
        for (const expected of [20, 30, 40, 50]) {
          await click('Show more');
          expect(items()).toHaveLength(expected);
        }
        expect(button('Show more')).toBeUndefined();
        expect(text()).toContain(
          'Only the first 50 projects are listed. Type a name or key to search all of them.',
        );
      });

      it('typing filters by name or key, here, without requests; the count is announced', async () => {
        await setup(ACTIVE, undefined, { projects: [...many(12), SEC, OPS], hasMore: false });
        expect(el().querySelector('#project-list-status')!.getAttribute('role')).toBe('status');
        await query('sec');
        expect(itemNames()).toEqual(['Security SEC']);
        expect(status()).toBe('1 of 14 projects match "sec".');
        await query('P1');
        expect(itemNames()).toEqual(['Project 10 P10', 'Project 11 P11', 'Project 12 P12']);
        await query('project 0');
        expect(items()).toHaveLength(9);
        expect(jira.searchProjects).toHaveBeenCalledTimes(1);
      });

      it('"Show more" moves focus to the first newly shown project', async () => {
        await setup(ACTIVE, undefined, { projects: many(25), hasMore: false });
        await click('Show more');
        await settle();
        expect(document.activeElement).toBe(items()[10].querySelector('.project-name'));
        expect(document.activeElement!.textContent).toContain('Project 11');
      });

      it('the 50-limit hint says what to do next', async () => {
        await setup(ACTIVE, undefined, { projects: many(50), hasMore: true });
        await query('project 01');
        expect(el().querySelector('.limit')!.textContent).toBe(
          'These are matches among the first 50 projects. Search all of Jira to look through the rest.',
        );
        jira.searchProjects.mockResolvedValue({ projects: many(50), hasMore: true });
        await submit('project-query');
        expect(el().querySelector('.limit')).toBeNull(); // 40 more to show first
        for (let i = 0; i < 4; i++) await click('Show more');
        expect(el().querySelector('.limit')!.textContent).toContain(
          'Only the first 50 matches are shown.',
        );
      });

      it('no 50-limit hint when all projects are listed', async () => {
        await setup(ACTIVE, undefined, { projects: many(12), hasMore: false });
        await click('Show more');
        expect(el().querySelector('.limit')).toBeNull();
      });

      it('a new filter starts again at 10', async () => {
        await setup(ACTIVE, undefined, { projects: many(30), hasMore: false });
        await click('Show more');
        expect(items()).toHaveLength(20);
        await query('project');
        expect(items()).toHaveLength(10);
      });

      it('no match: says so, in the list and to screen readers', async () => {
        await setup(ACTIVE);
        await query('zzz');
        expect(items()).toHaveLength(0);
        expect(status()).toBe('No projects match "zzz".');
        expect(text()).toContain('Check the spelling, or search by the project key.');
      });

      it('no projects at all', async () => {
        await setup(ACTIVE, undefined, { projects: [], hasMore: false });
        expect(text()).toContain(
          'No projects found that the connected account can create issues in.',
        );
      });

      it('all projects listed: no Jira search is offered, Enter sends nothing', async () => {
        await setup(ACTIVE);
        await query('sec');
        expect(button('Search all of Jira')).toBeUndefined();
        await submit('project-query');
        expect(jira.searchProjects).toHaveBeenCalledTimes(1);
      });

      it('more than 50: Enter searches Jira once; clearing returns to the first list without a request', async () => {
        await setup(ACTIVE, undefined, { projects: many(50), hasMore: true });
        await query('vault');
        expect(items()).toHaveLength(0);
        expect(button('Search all of Jira')).toBeDefined();
        expect(text()).toContain('Only the first 50 projects were checked. Search all of Jira');
        jira.searchProjects.mockResolvedValue({
          projects: [{ id: '9', key: 'VLT', name: 'Vault' }],
          hasMore: false,
        });
        await submit('project-query');
        expect(jira.searchProjects).toHaveBeenLastCalledWith('vault');
        expect(itemNames()).toEqual(['Vault VLT']);
        expect(status()).toBe('1 project in Jira matches "vault".');
        expect(button('Search all of Jira')).toBeUndefined();
        await query('');
        expect(items()).toHaveLength(10);
        expect(jira.searchProjects).toHaveBeenCalledTimes(2);
      });

      it('a Jira search answer is listed as Jira sent it', async () => {
        await setup(ACTIVE, undefined, { projects: many(50), hasMore: true });
        await query('vault');
        jira.searchProjects.mockResolvedValue({
          projects: [
            { id: '9', key: 'VLT', name: 'Vault' },
            { id: '8', key: 'KMS', name: 'Key management' },
          ],
          hasMore: false,
        });
        await submit('project-query');
        expect(itemNames()).toEqual(['Vault VLT', 'Key management KMS']);
        expect(status()).toBe('2 projects in Jira match "vault".');
      });

      it('while loading: skeleton and "Loading projects…"', async () => {
        await setup({ ...ACTIVE, project: SEC });
        let finish!: (v: { projects: JiraProject[]; hasMore: boolean }) => void;
        jira.searchProjects.mockReturnValue(new Promise((r) => (finish = r)));
        button('Change project')!.click();
        fixture.detectChanges();
        expect(status()).toBe('Loading projects…');
        expect(el().querySelector('#project-picker .skeleton')).not.toBeNull();
        finish({ projects: [SEC, OPS], hasMore: false });
        await settle();
        expect(itemNames()).toEqual(['Security SEC', 'Operations OPS']);
        expect(el().querySelector('#project-picker .skeleton')).toBeNull();
      });

      it('a failed load: the reason and Try again', async () => {
        await setup({ ...ACTIVE, project: SEC });
        jira.searchProjects.mockRejectedValue(httpError(403, 'jira_forbidden'));
        await click('Change project');
        expect(el().querySelector('#project-picker [role=alert]')!.textContent).toContain(
          'The projects could not be loaded: The connected Atlassian account does not have permission',
        );
        expect(button('Disconnect')).toBeDefined();
        jira.searchProjects.mockResolvedValue({ projects: [SEC], hasMore: false });
        await click('Try again');
        expect(itemNames()).toEqual(['Security SEC']);
        expect(el().querySelector('#project-picker [role=alert]')).toBeNull();
      });
    });

    describe('saving', () => {
      it('saves with the existing endpoint; shows Saving…, blocks other picks; then collapses on the new project', async () => {
        await setup({ ...ACTIVE, project: SEC });
        await click('Change project');
        let finish!: (c: JiraConnection) => void;
        jira.selectProject.mockReturnValue(new Promise((r) => (finish = r)));
        useButton('OPS')!.click();
        await settle();
        expect(jira.selectProject).toHaveBeenCalledWith('OPS');
        expect(useButton('OPS')!.textContent!.trim()).toBe('Saving…');
        expect(useButton('OPS')!.disabled).toBe(true);
        expect(status()).toBe('Saving OPS…');
        // Not replaced before the server answers.
        expect(text()).toContain('New issues are created in Security (SEC)');
        useButton('OPS')!.click();
        expect(jira.selectProject).toHaveBeenCalledTimes(1);
        finish({ ...ACTIVE, project: OPS });
        await settle();
        expect(el().querySelector('#project-picker')).toBeNull();
        expect(text()).toContain('New issues are created in Operations (OPS)');
        expect(text()).toContain('Jira project saved: Operations (OPS).');
        expect(document.activeElement?.id).toBe('change-project');
      });

      it('a failed save keeps the picker open with the reason; the current project stays', async () => {
        await setup({ ...ACTIVE, project: SEC });
        await click('Change project');
        jira.selectProject.mockRejectedValue(httpError(400, 'jira_project_not_creatable'));
        jira.getConnection.mockResolvedValue({ ...ACTIVE, project: SEC });
        useButton('OPS')!.click();
        await settle();
        const error = el().querySelector('#project-save-error')!;
        expect(error.getAttribute('role')).toBe('alert');
        expect(error.textContent).toContain('cannot create issues in that Jira project');
        expect(error.textContent).toContain('The current project was not changed.');
        expect(document.activeElement).toBe(error);
        expect(el().querySelector('#project-picker')).not.toBeNull();
        expect(text()).toContain('New issues are created in Security (SEC)');
        expect(useButton('OPS')!.disabled).toBe(false);
        jira.selectProject.mockResolvedValue({ ...ACTIVE, project: OPS });
        useButton('OPS')!.click();
        await settle();
        expect(text()).toContain('New issues are created in Operations (OPS)');
      });

      it('a failed save that needs a reconnect: the reason moves to the page', async () => {
        await setup({ ...ACTIVE, project: SEC });
        await click('Change project');
        jira.selectProject.mockRejectedValue(httpError(409, 'jira_reconnect_required'));
        jira.getConnection.mockResolvedValue({
          ...ACTIVE,
          status: 'NEEDS_RECONNECT',
          project: SEC,
        });
        useButton('OPS')!.click();
        await settle();
        expect(el().querySelector('#project-picker')).toBeNull();
        expect(el().querySelector('.notice.error')!.textContent).toContain('must be reconnected');
      });

      it('uses a typed key; the server decides whether it exists', async () => {
        await setup(ACTIVE);
        expect(el().querySelector('details.manual-key summary')!.textContent).toContain(
          "Can't find it? Enter a project key",
        );
        expect(button('Use key')!.disabled).toBe(true);
        await type('project-key', ' sec ');
        jira.selectProject.mockResolvedValue({ ...ACTIVE, project: SEC });
        await submit('project-key');
        expect(jira.selectProject).toHaveBeenCalledWith('sec');
        expect(text()).toContain('Jira project saved: Security (SEC).');
        expect(el().querySelector('#project-picker')).toBeNull();
      });

      it('an unknown typed key shows the server’s reason and keeps the input', async () => {
        await setup(ACTIVE);
        await type('project-key', 'NOPE');
        jira.selectProject.mockRejectedValue(httpError(400, 'jira_project_not_found'));
        jira.getConnection.mockResolvedValue(ACTIVE);
        await submit('project-key');
        expect(el().querySelector('#project-save-error')!.textContent).toContain(
          'No such Jira project',
        );
        expect(el().querySelector<HTMLInputElement>('#project-key')!.value).toBe('NOPE');
      });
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

  it('while the connection loads: the shared skeleton', async () => {
    await setup(new Error('network'));
    jira.getConnection.mockReturnValue(new Promise(() => undefined));
    await click('Try again');
    expect(el().querySelector('.notice.error')).toBeNull();
    const skeleton = el().querySelector('.skeleton[aria-busy=true]')!;
    expect(skeleton.getAttribute('aria-label')).toBe('Loading the Jira connection');
  });

  it('a failed load can be retried', async () => {
    await setup(new Error('network'));
    const error = el().querySelector('.notice.error[role=alert]')!;
    expect(error.textContent).toContain('The Jira connection could not be loaded.');
    expect(error.querySelector('button.link')!.textContent!.trim()).toBe('Try again');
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
