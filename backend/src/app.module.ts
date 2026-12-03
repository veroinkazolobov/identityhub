import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ThrottlerModule } from '@nestjs/throttler';
import { API_KEY_THROTTLER } from './api-keys/api-key-throttle';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { AuthModule } from './auth/auth.module';
import { LOGIN_THROTTLERS } from './auth/login-throttle';
import { isHttps } from './config/app-url';
import { type Env, envSchema } from './config/env.schema';
import { BACKEND_ROOT, ENV_FILE } from './config/paths';
import { DatabaseModule } from './database/database.module';
import { FindingsModule } from './findings/findings.module';
import { HealthModule } from './health/health.module';
import { JiraModule } from './jira/jira.module';

// Angular production build output (`ng build` → dist/<project>/browser).
export const FRONTEND_DIST = join(
  BACKEND_ROOT,
  '..',
  'frontend',
  'dist',
  'frontend',
  'browser',
);
export const frontendBuildExists = existsSync(
  join(FRONTEND_DIST, 'index.html'),
);

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Absolute path: never depends on the directory the process starts in.
      // Variables already set in the environment take precedence.
      envFilePath: ENV_FILE,
      validationSchema: envSchema,
    }),
    DatabaseModule,
    // Sessions only: no JWT, MFA, OIDC or magic links are configured. Its
    // global guard puts every API route behind sign-in unless @Public().
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        session: {
          absoluteTtl: config.get('SESSION_ABSOLUTE_TTL', { infer: true }),
          idleTtl: config.get('SESSION_IDLE_TTL', { infer: true }),
          touchInterval: '1m',
          // Secure (and the __Host- name) only over HTTPS; browsers would drop
          // a Secure cookie on plain http hosts other than localhost.
          cookie: { secure: isHttps(config.get('APP_URL', { infer: true })) },
        },
      }),
    }),
    // Login limits, and the external API's per-key limit. Each route that
    // uses ThrottlerGuard skips the others' limits.
    ThrottlerModule.forRoot([...LOGIN_THROTTLERS, API_KEY_THROTTLER]),
    AuthModule,
    JiraModule,
    FindingsModule,
    ApiKeysModule,
    // Serve the built Angular app on the same origin as the API.
    // Unknown non-API paths fall back to index.html (client-side routing);
    // /api and everything under it is excluded so API 404s stay JSON.
    ...(frontendBuildExists
      ? [
          ServeStaticModule.forRoot({
            rootPath: FRONTEND_DIST,
            exclude: ['/api{/*path}'],
          }),
        ]
      : []),
    HealthModule,
  ],
})
export class AppModule {}
