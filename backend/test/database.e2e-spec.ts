import { PrismaLibSql } from '@prisma/adapter-libsql';
import { verifyPassword } from '../src/common/crypto/password';
import { DEMO_ORGANIZATIONS, seedDatabase } from '../src/database/seed';
import { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { createTestDatabase, type TestDatabase } from './helpers/test-database';

// Seeding hashes passwords with production-strength scrypt (~250 ms each).
jest.setTimeout(60_000);

const errorCode = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError ? e.code : String(e);

describe('Database (migrations, constraints, seed)', () => {
  let db: TestDatabase;
  let prisma: PrismaClient;

  beforeAll(() => {
    db = createTestDatabase();
    prisma = new PrismaClient({ adapter: new PrismaLibSql({ url: db.url }) });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    db?.cleanup();
  });

  beforeEach(async () => {
    await prisma.user.deleteMany();
    await prisma.organization.deleteMany();
  });

  async function twoOrganizations() {
    const acme = await prisma.organization.create({
      data: { name: 'Acme', slug: 'acme' },
    });
    const globex = await prisma.organization.create({
      data: { name: 'Globex', slug: 'globex' },
    });
    return { acme, globex };
  }

  const userData = (organizationId: string, email: string) => ({
    organizationId,
    email,
    displayName: email,
    passwordHash: 'not-a-real-hash',
  });

  describe('migrations', () => {
    it('create the Organization and User tables', async () => {
      const tables = await prisma.$queryRaw<{ name: string }[]>`
        SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`;
      expect(tables.map((t) => t.name)).toEqual(
        expect.arrayContaining(['Organization', 'User', '_prisma_migrations']),
      );
    });

    it('enforce foreign keys', async () => {
      const [row] = await prisma.$queryRaw<{ foreign_keys: number | bigint }[]>`
        PRAGMA foreign_keys`;
      expect(Number(row.foreign_keys)).toBe(1);
    });
  });

  describe('constraints', () => {
    it('rejects a user whose organization does not exist (P2003)', async () => {
      const error = await prisma.user
        .create({ data: userData('no-such-org', 'x@example.test') })
        .catch(errorCode);
      expect(error).toBe('P2003');
    });

    it('rejects a duplicate email (P2002)', async () => {
      const { acme, globex } = await twoOrganizations();
      await prisma.user.create({ data: userData(acme.id, 'dup@example.test') });
      const error = await prisma.user
        .create({ data: userData(globex.id, 'dup@example.test') })
        .catch(errorCode);
      expect(error).toBe('P2002');
    });

    it('lets exactly one of many concurrent inserts with the same email win', async () => {
      const { acme } = await twoOrganizations();
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          prisma.user.create({ data: userData(acme.id, 'race@example.test') }),
        ),
      );
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const codes = results
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => errorCode(r.reason));
      expect(fulfilled).toHaveLength(1);
      expect(new Set(codes)).toEqual(new Set(['P2002']));
    });

    it('finds a user by (id, organizationId) only within its own tenant', async () => {
      const { acme, globex } = await twoOrganizations();
      const alice = await prisma.user.create({
        data: userData(acme.id, 'alice@example.test'),
      });
      const key = (organizationId: string) => ({
        id_organizationId: { id: alice.id, organizationId },
      });
      await expect(
        prisma.user.findUnique({ where: key(acme.id) }),
      ).resolves.toMatchObject({ id: alice.id });
      await expect(
        prisma.user.findUnique({ where: key(globex.id) }),
      ).resolves.toBeNull();
    });

    it('refuses to delete an organization that still has users (Restrict)', async () => {
      const { acme } = await twoOrganizations();
      await prisma.user.create({ data: userData(acme.id, 'a@example.test') });
      const error = await prisma.organization
        .delete({ where: { id: acme.id } })
        .catch(errorCode);
      expect(error).toBe('P2003');
    });
  });

  describe('seed', () => {
    it('is idempotent: two runs give 2 organizations and 4 users with stable ids', async () => {
      await seedDatabase(prisma, 'first-demo-password');
      const firstIds = (
        await prisma.user.findMany({ orderBy: { email: 'asc' } })
      ).map((u) => u.id);

      const result = await seedDatabase(prisma, 'first-demo-password');

      expect(result).toEqual({ organizations: 2, users: 4 });
      await expect(prisma.organization.count()).resolves.toBe(2);
      const users = await prisma.user.findMany({
        orderBy: { email: 'asc' },
        include: { organization: true },
      });
      expect(users.map((u) => u.id)).toEqual(firstIds);
      expect(users.map((u) => [u.email, u.organization.slug])).toEqual([
        ['alice@acme.test', 'acme'],
        ['bob@acme.test', 'acme'],
        ['carol@globex.test', 'globex'],
        ['dave@globex.test', 'globex'],
      ]);
      expect(
        DEMO_ORGANIZATIONS.reduce((count, org) => count + org.users.length, 0),
      ).toBe(4);
    });

    it('stores verifiable scrypt hashes for the configured demo password', async () => {
      await seedDatabase(prisma, 'first-demo-password');
      await seedDatabase(prisma, 'second-demo-password');
      const alice = await prisma.user.findUniqueOrThrow({
        where: { email: 'alice@acme.test' },
      });
      expect(alice.passwordHash).toMatch(/^scrypt\$/);
      await expect(
        verifyPassword('second-demo-password', alice.passwordHash),
      ).resolves.toBe(true);
      await expect(
        verifyPassword('first-demo-password', alice.passwordHash),
      ).resolves.toBe(false);
    });
  });
});
