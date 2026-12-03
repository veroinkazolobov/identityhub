import { inject } from '@angular/core';
import { type CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

/**
 * A return URL from the query string, only if it is a path inside this app.
 * Anything else (`https://…`, `//evil.example`, `/\evil.example`) becomes
 * `/`, so the login page can't be used as an open redirect.
 */
export function safeReturnUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/';
  if (value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (value === '/login' || value.startsWith('/login?')) return '/';
  return value;
}

/** Signed-in users only; others go to /login and come back afterwards. */
export const authGuard: CanActivateFn = async (_route, state) => {
  const router = inject(Router);
  const session = await inject(AuthService).ensureLoaded();
  return session
    ? true
    : router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
};

/** The login page is for signed-out users; others go home. */
export const guestGuard: CanActivateFn = async () => {
  const router = inject(Router);
  const session = await inject(AuthService).ensureLoaded();
  return session ? router.parseUrl('/') : true;
};
