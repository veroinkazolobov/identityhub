import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { AuthService } from './auth.service';
import { safeReturnUrl } from './auth.guards';

/** Their 401s are expected answers, handled where they are made. */
const HANDLED_BY_CALLER = ['/api/auth/login', '/api/auth/me', '/api/auth/logout'];

/**
 * A 401 from any other API call means the session ended (expired, logged out
 * elsewhere, revoked): forget it and go to the login page, returning here after.
 */
export const unauthorizedInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  return next(req).pipe(
    catchError((error: unknown) => {
      const path = req.url.split('?')[0];
      if (
        error instanceof HttpErrorResponse &&
        error.status === 401 &&
        path.startsWith('/api/') &&
        !HANDLED_BY_CALLER.includes(path)
      ) {
        auth.clear();
        void router.navigate(['/login'], {
          queryParams: { returnUrl: safeReturnUrl(router.url) },
        });
      }
      return throwError(() => error);
    }),
  );
};
