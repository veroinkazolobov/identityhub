import { randomUUID } from 'node:crypto';
import {
  AuthenticationStorage,
  type SessionRecord,
  type SessionStore,
} from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import type { ConfigService } from '@nestjs/config';
import { PrismaSessionStore } from '../src/auth/prisma-session.store';
import type { Env } from '../src/config/env.schema';
import { PrismaService } from '../src/database/prisma.service';
import { createTestDatabase, type TestDatabase } from './helpers/test-database';

jest.setTimeout(120_000);

let db: TestDatabase;
let prisma: PrismaService;
let organizationId: string;

beforeAll(async () => {
  db = createTestDatabase();
  prisma = new PrismaService({
    get: () => db.url,
  } as unknown as ConfigService<Env, true>);
  await prisma.$connect();
  ({ id: organizationId } = await prisma.organization.create({
    data: { name: 'Contract', slug: 'contract' },
  }));
});

afterAll(async () => {
  await prisma?.$disconnect();
  db?.cleanup();
});

function newStore(): PrismaSessionStore {
  return new PrismaSessionStore(prisma, new AuthenticationStorage());
}

/**
 * The contract uses random user ids. Sessions reference User with a real
 * foreign key, so the user row is created first; every store method under
 * test is the real one, unchanged.
 */
function withUsers(store: PrismaSessionStore): SessionStore {
  return {
    getSession: (id) => store.getSession(id),
    createSession: async (record) => {
      await prisma.user.upsert({
        where: { id: record.userId },
        create: {
          id: record.userId,
          organizationId,
          email: `${record.userId}@contract.test`,
          displayName: 'Contract user',
          passwordHash: 'unused',
        },
        update: {},
      });
      return store.createSession(record);
    },
    touchSession: (id, at) => store.touchSession(id, at),
    deleteSession: (id) => store.deleteSession(id),
    listUserSessions: (userId) => store.listUserSessions(userId),
    deleteUserSessions: (userId) => store.deleteUserSessions(userId),
  };
}

describe('PrismaSessionStore: @nestjs/authentication sessions contract', () => {
  const cases = authenticationStoreContract(
    () => ({ sessions: withUsers(newStore()) }),
    { contracts: ['sessions'], concurrent: true },
  );
  it('has contract cases', () => expect(cases.length).toBeGreaterThan(0));
  for (const c of cases) {
    it(c.name, () => c.run());
  }
});

describe('PrismaSessionStore: mfa and metadata on SQLite/libsql', () => {
  const at = (iso: string) => new Date(iso);
  async function roundTrip(extra: Partial<SessionRecord>) {
    const store = withUsers(newStore());
    const record: SessionRecord = {
      id: randomUUID(),
      userId: randomUUID(),
      createdAt: at('2026-12-02T10:00:00.123Z'),
      expiresAt: at('2099-12-02T22:00:00.456Z'),
      lastActiveAt: at('2026-12-02T10:00:00.123Z'),
      ...extra,
    };
    await store.createSession(record);
    const read = await store.getSession(record.id);
    const listed = await store.listUserSessions(record.userId);
    return { record, read, listed };
  }

  it.each(['pending', 'verified'] as const)('stores mfa=%s', async (mfa) => {
    const { record, read, listed } = await roundTrip({ mfa });
    expect(read?.mfa).toBe(mfa);
    const { extra: _e, ...withoutExtra } = read!;
    expect(withoutExtra).toEqual(record);
    expect(listed).toEqual([record]);
  });

  it('stores nested metadata exactly (types, unicode, nulls inside)', async () => {
    const metadata = {
      userAgent: 'Mozilla/5.0 (Macintosh) ü 😀 "quoted"',
      ip: '::1',
      count: 42,
      ratio: 0.5,
      flag: false,
      nothing: null,
      nested: { list: [1, 'two', null, { deep: true }] },
    };
    const { record, read, listed } = await roundTrip({ metadata });
    expect(read?.metadata).toEqual(metadata);
    expect(listed).toEqual([record]);
  });

  it('leaves mfa and metadata absent (not null) when unset', async () => {
    const { read, listed } = await roundTrip({});
    expect(read).toBeDefined();
    expect('mfa' in read!).toBe(false);
    expect('metadata' in read!).toBe(false);
    expect('mfa' in listed[0]).toBe(false);
    expect('metadata' in listed[0]).toBe(false);
  });

  it('keeps millisecond precision on dates', async () => {
    const { record, read } = await roundTrip({});
    expect(read?.createdAt.toISOString()).toBe(record.createdAt.toISOString());
    expect(read?.expiresAt.toISOString()).toBe(record.expiresAt.toISOString());
  });

  it('joins the user with its organization into extra, without the hash', async () => {
    const { read } = await roundTrip({});
    expect(read?.extra?.user).toEqual({
      id: read!.userId,
      email: `${read!.userId}@contract.test`,
      displayName: 'Contract user',
      organizationId,
      organization: { id: organizationId, name: 'Contract', slug: 'contract' },
    });
    expect(JSON.stringify(read?.extra)).not.toContain('passwordHash');
  });

  it('deletes the sessions of a deleted user (cascade)', async () => {
    const { record } = await roundTrip({});
    await prisma.user.delete({ where: { id: record.userId } });
    await expect(newStore().getSession(record.id)).resolves.toBeUndefined();
  });
});
