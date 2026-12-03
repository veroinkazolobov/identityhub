import { TestBed } from '@angular/core/testing';
import {
  type ActivatedRouteSnapshot,
  provideRouter,
  type RouterStateSnapshot,
  UrlTree,
} from '@angular/router';
import { authGuard, guestGuard, safeReturnUrl } from './auth.guards';
import { AuthService } from './auth.service';

describe('safeReturnUrl', () => {
  it.each([
    ['/', '/'],
    ['/tickets?project=ABC', '/tickets?project=ABC'],
  ])('keeps the in-app path %s', (input, expected) => {
    expect(safeReturnUrl(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    42,
    '',
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    '/login',
    '/login?returnUrl=%2F',
  ])('replaces %p with /', (input) => {
    expect(safeReturnUrl(input)).toBe('/');
  });
});

describe('route guards', () => {
  const ensureLoaded = vi.fn();
  const route = {} as ActivatedRouteSnapshot;
  const state = (url: string) => ({ url }) as RouterStateSnapshot;
  const run = (guard: typeof authGuard, url = '/') =>
    TestBed.runInInjectionContext(() => guard(route, state(url))) as Promise<boolean | UrlTree>;

  beforeEach(() => {
    ensureLoaded.mockReset();
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AuthService, useValue: { ensureLoaded } }],
    });
  });

  it('authGuard lets a signed-in user through', async () => {
    ensureLoaded.mockResolvedValue({ user: {}, organization: {} });
    await expect(run(authGuard)).resolves.toBe(true);
  });

  it('authGuard sends a signed-out user to /login with the return URL', async () => {
    ensureLoaded.mockResolvedValue(null);
    const result = await run(authGuard, '/tickets?project=ABC');
    expect(result).toBeInstanceOf(UrlTree);
    expect(result.toString()).toBe('/login?returnUrl=%2Ftickets%3Fproject%3DABC');
  });

  it('guestGuard sends a signed-in user home', async () => {
    ensureLoaded.mockResolvedValue({ user: {}, organization: {} });
    const result = await run(guestGuard);
    expect(result.toString()).toBe('/');
  });

  it('guestGuard shows the login page to a signed-out user', async () => {
    ensureLoaded.mockResolvedValue(null);
    await expect(run(guestGuard)).resolves.toBe(true);
  });
});
