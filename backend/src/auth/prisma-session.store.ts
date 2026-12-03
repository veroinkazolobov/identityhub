import { Injectable } from '@nestjs/common';
import {
  AuthenticationStorage,
  type MfaState,
  type SessionRecord,
  type SessionStore,
} from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service';
import type { Prisma } from '../generated/prisma/client';
import type { AuthUser } from './auth-user';

const authUserSelect = {
  id: true,
  email: true,
  displayName: true,
  organizationId: true,
  organization: { select: { id: true, name: true, slug: true } },
} as const;

type SessionRow = Prisma.SessionGetPayload<object>;

/** Optional fields come back absent (`undefined`), never `null`. */
function toRecord(row: SessionRow): SessionRecord {
  const record: SessionRecord = {
    id: row.id,
    userId: row.userId,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastActiveAt: row.lastActiveAt,
  };
  if (row.mfa !== null) record.mfa = row.mfa as MfaState;
  if (row.metadata !== null)
    record.metadata = row.metadata as Record<string, unknown>;
  return record;
}

/**
 * Sessions in SQLite through Prisma. Every write that decides something is a
 * single conditional statement, as the SessionStore contract requires.
 */
@Injectable()
export class PrismaSessionStore implements SessionStore {
  constructor(
    private readonly prisma: PrismaService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ sessions: this });
  }

  async getSession(id: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.session.findUnique({
      where: { id },
      include: { user: { select: authUserSelect } },
    });
    if (!row) return undefined;
    const { user, ...session } = row;
    return { ...toRecord(session), extra: { user: user satisfies AuthUser } };
  }

  async createSession(record: SessionRecord): Promise<void> {
    await this.prisma.session.create({
      data: {
        id: record.id,
        userId: record.userId,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        lastActiveAt: record.lastActiveAt,
        mfa: record.mfa ?? null,
        metadata: (record.metadata as Prisma.InputJsonObject) ?? undefined,
      },
    });
    // Keeps the table bounded: drop sessions past their absolute expiry.
    await this.prisma.session.deleteMany({
      where: { expiresAt: { lte: record.createdAt } },
    });
  }

  async touchSession(id: string, lastActiveAt: Date): Promise<void> {
    // Conditional: a session deleted by a sign-out stays deleted; only forward.
    await this.prisma.session.updateMany({
      where: { id, lastActiveAt: { lt: lastActiveAt } },
      data: { lastActiveAt },
    });
  }

  async deleteSession(id: string): Promise<boolean> {
    const { count } = await this.prisma.session.deleteMany({ where: { id } });
    return count > 0;
  }

  async listUserSessions(userId: string): Promise<SessionRecord[]> {
    const rows = await this.prisma.session.findMany({ where: { userId } });
    return rows.map(toRecord);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { userId } });
  }
}
