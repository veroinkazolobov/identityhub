import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKEND_ROOT } from '../../src/config/paths';

export interface TestDatabase {
  /** Absolute SQLite URL of a freshly migrated, empty database. */
  url: string;
  /** Deletes the database and its temporary directory. */
  cleanup(): void;
}

/**
 * Creates one throwaway SQLite database (one per test file: Jest runs files in
 * parallel) and applies the real migrations with the Prisma CLI.
 */
export function createTestDatabase(): TestDatabase {
  const dir = mkdtempSync(join(tmpdir(), 'identityhub-test-'));
  const url = `file:${join(dir, 'test.db')}`;
  execFileSync(
    process.execPath,
    [
      require.resolve('prisma/build/index.js'),
      'migrate',
      'deploy',
      '--config',
      join(BACKEND_ROOT, 'prisma.config.ts'),
    ],
    { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' },
  );
  return { url, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
