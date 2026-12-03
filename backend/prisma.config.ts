import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'prisma/config';
import {
  BACKEND_ROOT,
  DEFAULT_DATABASE_URL,
  ENV_FILE,
  resolveDatabaseUrl,
} from './src/config/paths';

// Prisma 7 does not load .env by itself. Load backend/.env by absolute path;
// variables already set in the environment take precedence.
if (existsSync(ENV_FILE)) {
  process.loadEnvFile(ENV_FILE);
}

export default defineConfig({
  schema: join(BACKEND_ROOT, 'prisma', 'schema.prisma'),
  migrations: {
    path: join(BACKEND_ROOT, 'prisma', 'migrations'),
  },
  datasource: {
    url: resolveDatabaseUrl(process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL),
  },
});
