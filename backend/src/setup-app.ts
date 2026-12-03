import {
  type INestApplication,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isHttps } from './config/app-url';
import type { Env } from './config/env.schema';

export const API_PREFIX = 'api';

/**
 * App-wide HTTP setup shared by main.ts and the e2e tests,
 * so tests exercise the same routes as the running app.
 */
export function setupApp(app: INestApplication): void {
  const https = isHttps(
    app
      .get<ConfigService<Env, true>>(ConfigService)
      .get('APP_URL', { infer: true }),
  );
  // Helmet 8's headers and defaults, built into Nest; also on static files and errors.
  app.useSecurityHeaders({
    // Over plain HTTP: no HSTS, and no upgrade of same-origin requests to https.
    strictTransportSecurity: https,
    contentSecurityPolicy: https
      ? true
      : { directives: { upgradeInsecureRequests: null } },
  });
  // Refuses state-changing requests from other origins (Sec-Fetch-Site / Origin).
  // Requests without browser headers (curl, API clients) are allowed.
  app.enableCsrfProtection();
  // Validates parameters declared with a schema: @Body({ schema }).
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.setGlobalPrefix(API_PREFIX);
}
