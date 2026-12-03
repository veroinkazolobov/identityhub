/**
 * Whether the app is served over HTTPS, judged from its public APP_URL.
 * Drives the Secure / __Host- session cookie, HSTS and the CSP
 * `upgrade-insecure-requests` directive, so local http://localhost keeps working.
 */
export const isHttps = (appUrl: string): boolean =>
  new URL(appUrl).protocol === 'https:';

/**
 * Origin the browser is sent back to after the Jira OAuth callback:
 * FRONTEND_URL when set (the Angular dev server), else APP_URL's origin.
 */
export const frontendOrigin = (env: {
  APP_URL: string;
  FRONTEND_URL?: string;
}): string => env.FRONTEND_URL ?? new URL(env.APP_URL).origin;
