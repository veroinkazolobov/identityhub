import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { App } from 'supertest/types';
import { PrismaService } from '../../src/database/prisma.service';
import { seedDatabase } from '../../src/database/seed';
import { setupApp } from '../../src/setup-app';
import { createTestDatabase, type TestDatabase } from './test-database';

export const DEMO_PASSWORD = 'test-demo-password';

/** Fake Jira OAuth app settings for tests (never real credentials). */
export const TEST_JIRA_ENV = {
  JIRA_CLIENT_ID: 'test-client-id',
  JIRA_CLIENT_SECRET: 'test-client-secret-do-not-log',
  JIRA_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
};

/** The real in-memory storage, replaceable between tests. */
class ResettableThrottlerStorage {
  private inner = new ThrottlerStorageService();
  increment(...args: Parameters<ThrottlerStorageService['increment']>) {
    return this.inner.increment(...args);
  }
  reset() {
    this.inner.onApplicationShutdown();
    this.inner = new ThrottlerStorageService();
  }
  onApplicationShutdown() {
    this.inner.onApplicationShutdown();
  }
}

export interface TestApp {
  app: INestApplication<App>;
  prisma: PrismaService;
  db: TestDatabase;
  resetThrottling(): void;
  close(): Promise<void>;
}

/** A fresh database (migrated and seeded) and the app as main.ts sets it up. */
export async function createTestApp(
  options: {
    appUrl?: string;
    trustProxy?: boolean;
    /** Configure Jira OAuth with TEST_JIRA_ENV (default: not configured). */
    jira?: boolean;
    frontendUrl?: string;
    /** Replace providers, e.g. the Atlassian client or the clock. */
    override?: (builder: TestingModuleBuilder) => TestingModuleBuilder;
  } = {},
): Promise<TestApp> {
  const db = createTestDatabase();
  // Must be set before AppModule is imported: ConfigModule reads them then.
  // Always set (empty means unset), so a developer's backend/.env with real
  // Jira credentials never reaches a test.
  process.env.DATABASE_URL = db.url;
  process.env.APP_URL = options.appUrl ?? 'http://localhost:3000';
  process.env.FRONTEND_URL = options.frontendUrl ?? '';
  for (const [key, value] of Object.entries(TEST_JIRA_ENV)) {
    process.env[key] = options.jira ? value : '';
  }
  const { AppModule } = await import('../../src/app.module.js');
  const throttlerStorage = new ResettableThrottlerStorage();
  let builder = Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(ThrottlerStorage)
    .useValue(throttlerStorage);
  builder = options.override?.(builder) ?? builder;
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  if (options.trustProxy) {
    // Only so tests can vary the client IP with X-Forwarded-For.
    (
      app.getHttpAdapter().getInstance() as { set(k: string, v: unknown): void }
    ).set('trust proxy', true);
  }
  setupApp(app);
  await app.init();
  const prisma = app.get(PrismaService);
  await seedDatabase(prisma, DEMO_PASSWORD);
  return {
    app,
    prisma,
    db,
    resetThrottling: () => throttlerStorage.reset(),
    close: async () => {
      await app.close();
      db.cleanup();
    },
  };
}
