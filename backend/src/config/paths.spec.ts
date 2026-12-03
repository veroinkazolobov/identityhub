import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envSchema } from './env.schema';
import { BACKEND_ROOT, ENV_FILE, resolveDatabaseUrl } from './paths';

describe('backend paths', () => {
  const originalCwd = process.cwd();
  afterEach(() => process.chdir(originalCwd));

  it('BACKEND_ROOT is the backend package folder', () => {
    const pkg = JSON.parse(
      readFileSync(join(BACKEND_ROOT, 'package.json'), 'utf8'),
    ) as { name: string };
    expect(pkg.name).toBe('backend');
    expect(ENV_FILE).toBe(join(BACKEND_ROOT, '.env'));
  });

  it.each([
    ['the repository root', join(BACKEND_ROOT, '..')],
    ['the backend folder', BACKEND_ROOT],
    ['an unrelated directory', tmpdir()],
  ])(
    'resolves a relative SQLite URL to backend/prisma from %s',
    (_label, cwd) => {
      process.chdir(cwd);
      expect(resolveDatabaseUrl('file:./prisma/dev.db')).toBe(
        `file:${join(BACKEND_ROOT, 'prisma', 'dev.db')}`,
      );
    },
  );

  it('leaves absolute file URLs and non-file URLs unchanged', () => {
    expect(resolveDatabaseUrl('file:/var/data/app.db')).toBe(
      'file:/var/data/app.db',
    );
    expect(resolveDatabaseUrl('libsql://example.turso.io')).toBe(
      'libsql://example.turso.io',
    );
  });

  it('env schema defaults DATABASE_URL to the absolute backend/prisma/dev.db', () => {
    process.chdir(tmpdir());
    const env = envSchema.parse({});
    expect(env.DATABASE_URL).toBe(
      `file:${join(BACKEND_ROOT, 'prisma', 'dev.db')}`,
    );
  });

  it('env schema rejects a non-SQLite DATABASE_URL', () => {
    expect(() =>
      envSchema.parse({ DATABASE_URL: 'postgres://localhost/db' }),
    ).toThrow(/SQLite file: URL/);
  });
});
