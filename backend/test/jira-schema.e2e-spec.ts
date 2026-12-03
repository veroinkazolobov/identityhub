import { PrismaLibSql } from '@prisma/adapter-libsql';
import { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { createTestDatabase, type TestDatabase } from './helpers/test-database';

const errorCode = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError ? e.code : String(e);

describe('Database: Jira OAuth tables', () => {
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
    await prisma.jiraConnection.deleteMany();
    await prisma.jiraOAuthAttempt.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.organization.deleteMany();
  });

  /** Two tenants with one user and one session each. */
  async function tenants() {
    const make = async (slug: string) => {
      const org = await prisma.organization.create({
        data: { name: slug, slug },
      });
      const user = await prisma.user.create({
        data: {
          organizationId: org.id,
          email: `${slug}@example.test`,
          displayName: slug,
          passwordHash: 'not-a-real-hash',
        },
      });
      const now = new Date();
      const session = await prisma.session.create({
        data: {
          id: `session-${slug}`,
          userId: user.id,
          createdAt: now,
          lastActiveAt: now,
          expiresAt: new Date(now.getTime() + 3_600_000),
        },
      });
      return { org, user, session };
    };
    return { acme: await make('acme'), globex: await make('globex') };
  }

  const attempt = (
    t: Awaited<ReturnType<typeof tenants>>['acme'],
    stateHash: string,
    organizationId = t.org.id,
  ) => ({
    stateHash,
    organizationId,
    userId: t.user.id,
    sessionId: t.session.id,
    expiresAt: new Date(Date.now() + 600_000),
  });

  const connection = (
    t: Awaited<ReturnType<typeof tenants>>['acme'],
    atlassianAccountId: string,
    organizationId = t.org.id,
  ) => ({
    organizationId,
    connectedByUserId: t.user.id,
    atlassianAccountId,
    tokensEnc: 'v1.iv.ciphertext.tag',
    accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    scopes: 'read:jira-work write:jira-work read:jira-user offline_access',
    sites: [{ cloudId: 'cloud-1', name: 'acme', url: 'https://acme.test' }],
  });

  describe('JiraOAuthAttempt', () => {
    it("rejects an attempt whose user is not in the attempt's organization", async () => {
      const { acme, globex } = await tenants();
      const error = await prisma.jiraOAuthAttempt
        .create({ data: attempt(acme, 'h1', globex.org.id) })
        .catch(errorCode);
      expect(error).toBe('P2003');
    });

    it('rejects a duplicate state hash', async () => {
      const { acme, globex } = await tenants();
      await prisma.jiraOAuthAttempt.create({ data: attempt(acme, 'same') });
      const error = await prisma.jiraOAuthAttempt
        .create({ data: attempt(globex, 'same') })
        .catch(errorCode);
      expect(error).toBe('P2002');
    });

    it('is deleted with its session (logout)', async () => {
      const { acme, globex } = await tenants();
      await prisma.jiraOAuthAttempt.create({ data: attempt(acme, 'a') });
      await prisma.jiraOAuthAttempt.create({ data: attempt(globex, 'g') });
      await prisma.session.delete({ where: { id: acme.session.id } });
      const left = await prisma.jiraOAuthAttempt.findMany();
      expect(left.map((a) => a.stateHash)).toEqual(['g']);
    });
  });

  describe('JiraConnection', () => {
    it('defaults to ACTIVE with no refresh in progress and no site chosen', async () => {
      const { acme } = await tenants();
      const row = await prisma.jiraConnection.create({
        data: connection(acme, 'account-1'),
      });
      expect(row).toMatchObject({
        status: 'ACTIVE',
        refreshStartedAt: null,
        cloudId: null,
      });
    });

    it('allows one connection per organization', async () => {
      const { acme } = await tenants();
      await prisma.jiraConnection.create({
        data: connection(acme, 'account-1'),
      });
      const error = await prisma.jiraConnection
        .create({ data: connection(acme, 'account-2') })
        .catch(errorCode);
      expect(error).toBe('P2002');
    });

    it('allows an Atlassian account in one organization only', async () => {
      const { acme, globex } = await tenants();
      await prisma.jiraConnection.create({
        data: connection(acme, 'shared-account'),
      });
      const error = await prisma.jiraConnection
        .create({ data: connection(globex, 'shared-account') })
        .catch(errorCode);
      expect(error).toBe('P2002');
    });

    it('rejects a connecting user from another organization', async () => {
      const { acme, globex } = await tenants();
      const error = await prisma.jiraConnection
        .create({ data: connection(acme, 'account-1', globex.org.id) })
        .catch(errorCode);
      expect(error).toBe('P2003');
    });

    it('blocks deleting the organization or the connecting user (Restrict)', async () => {
      const { acme } = await tenants();
      await prisma.jiraConnection.create({
        data: connection(acme, 'account-1'),
      });
      await prisma.session.deleteMany();
      await expect(
        prisma.user.delete({ where: { id: acme.user.id } }).catch(errorCode),
      ).resolves.toBe('P2003');
      await expect(
        prisma.organization
          .delete({ where: { id: acme.org.id } })
          .catch(errorCode),
      ).resolves.toBe('P2003');
    });
  });
});
