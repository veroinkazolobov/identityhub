import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { AuthSession } from '../core/auth/auth.models';
import { UnsavedKey } from '../core/api-keys/unsaved-key';
import { AuthService } from '../core/auth/auth.service';
import { AppShell } from './app-shell';

@Component({ template: '<main>page</main>' })
class Page {}

const SESSION: AuthSession = {
  user: { id: 'u1', email: 'alice@acme.test', displayName: 'Alice Anders' },
  organization: { id: 'o1', name: 'Acme Corp', slug: 'acme' },
};

describe('AppShell', () => {
  const auth = { session: signal<AuthSession | null>(SESSION), logout: vi.fn() };
  let harness: RouterTestingHarness;

  async function open(url: string) {
    auth.logout.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'login', component: Page },
          {
            path: '',
            component: AppShell,
            children: [
              { path: '', pathMatch: 'full', component: Page },
              { path: 'settings/jira', component: Page },
              { path: 'settings/api-keys', component: Page },
            ],
          },
        ]),
        { provide: AuthService, useValue: auth },
      ],
    });
    harness = await RouterTestingHarness.create(url);
  }

  const el = () => harness.routeNativeElement as HTMLElement;
  const link = (nav: string, text: string) =>
    [...el().querySelectorAll<HTMLAnchorElement>(`nav[aria-label="${nav}"] a`)].find(
      (a) => a.textContent?.trim() === text,
    )!;
  const logoutButton = () =>
    [...el().querySelectorAll('button')].find((b) => b.textContent?.includes('Log out'))!;

  it('shows the signed-in user and organization, and the page below the header', async () => {
    await open('/');
    expect(el().querySelector('header')?.textContent).toContain('Alice Anders');
    expect(el().querySelector('header')?.textContent).toContain('Acme Corp');
    expect(el().querySelector('.who')?.textContent).toContain('Signed in as');
    expect(el().querySelector('main')?.textContent).toContain('page');
  });

  it('Findings goes home; Settings opens the Jira settings', async () => {
    await open('/');
    expect(link('Main', 'Findings').getAttribute('href')).toBe('/');
    expect(link('Main', 'Settings').getAttribute('href')).toBe('/settings/jira');
  });

  it('on Findings: Findings is the current page, no settings navigation', async () => {
    await open('/');
    expect(link('Main', 'Findings').getAttribute('aria-current')).toBe('page');
    expect(link('Main', 'Settings').getAttribute('aria-current')).toBeNull();
    expect(el().querySelector('nav[aria-label="Settings"]')).toBeNull();
  });

  it('on API keys: Settings is the current section, API keys the current page', async () => {
    await open('/settings/api-keys');
    expect(link('Main', 'Findings').getAttribute('aria-current')).toBeNull();
    expect(link('Main', 'Settings').getAttribute('aria-current')).toBe('true');
    expect(link('Settings', 'API keys').getAttribute('aria-current')).toBe('page');
    expect(link('Settings', 'API keys').getAttribute('href')).toBe('/settings/api-keys');
    expect(link('Settings', 'Jira').getAttribute('aria-current')).toBeNull();
  });

  it('follows navigation between pages', async () => {
    await open('/settings/jira');
    expect(link('Main', 'Settings').getAttribute('aria-current')).toBe('page');
    expect(link('Settings', 'Jira').getAttribute('aria-current')).toBe('page');
    await harness.navigateByUrl('/');
    expect(link('Main', 'Findings').getAttribute('aria-current')).toBe('page');
    expect(el().querySelector('nav[aria-label="Settings"]')).toBeNull();
  });

  it('Log out ends the session and goes to the login page', async () => {
    await open('/');
    let finish!: () => void;
    auth.logout.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    logoutButton().click();
    harness.detectChanges();
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(logoutButton().disabled).toBe(true);
    finish();
    await harness.fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith('/login');
  });

  it('with an unsaved API key: asks first; staying keeps the session', async () => {
    await open('/');
    TestBed.inject(UnsavedKey).hold('CI scanner');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    logoutButton().click();
    await harness.fixture.whenStable();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(auth.logout).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    auth.logout.mockResolvedValue(undefined);
    logoutButton().click();
    await harness.fixture.whenStable();
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/login');
    expect(TestBed.inject(UnsavedKey).pending()).toBe(false);
    confirm.mockRestore();
  });

  it('goes to the login page even if the logout request fails', async () => {
    await open('/');
    auth.logout.mockRejectedValue(new Error('offline'));
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl');
    logoutButton().click();
    await harness.fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith('/login');
  });
});
