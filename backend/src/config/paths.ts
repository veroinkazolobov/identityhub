import { isAbsolute, join, resolve } from 'node:path';

/**
 * Absolute path of the backend package (the folder holding package.json).
 * Derived from this file's location, never from process.cwd(), so it is the
 * same whether code runs from src/ (tests, Prisma CLI) or dist/ (built app),
 * and whether commands start in the repository root or in backend/.
 */
export const BACKEND_ROOT = resolve(__dirname, '..', '..');

/** The only .env file the backend reads. */
export const ENV_FILE = join(BACKEND_ROOT, '.env');

/** Default SQLite database: backend/prisma/dev.db. */
export const DEFAULT_DATABASE_URL = 'file:./prisma/dev.db';

/**
 * Turns a relative SQLite URL (file:./x.db) into an absolute one, relative to
 * the backend folder. Absolute file: URLs and non-file URLs pass through.
 */
export function resolveDatabaseUrl(url: string): string {
  if (!url.startsWith('file:')) {
    return url;
  }
  const filePath = url.slice('file:'.length);
  return `file:${isAbsolute(filePath) ? filePath : resolve(BACKEND_ROOT, filePath)}`;
}
