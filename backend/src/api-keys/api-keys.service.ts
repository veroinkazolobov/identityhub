import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Clock } from '../common/clock';
import { PrismaService } from '../database/prisma.service';
import type { Actor } from '../findings/findings.service';
import { API_KEY_PREFIX, ApiKeyAuth } from './api-key.auth';

/** A key as lists show it: never the key or its hash. */
export interface ApiKeyView {
  id: string;
  name: string;
  /** Recognizes the key: its prefix and public id. */
  preview: string;
  createdAt: string;
  createdBy: { displayName: string };
  revokedAt: string | null;
}

const VIEW_FIELDS = {
  id: true,
  name: true,
  createdAt: true,
  revokedAt: true,
  createdBy: { select: { displayName: true } },
} as const;

const apiKeyNotFound = () =>
  new NotFoundException('No such active API key in your organization', {
    errorCode: 'api_key_not_found',
  });

/** The organization's API keys. Every query is scoped by organization. */
@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly keys: ApiKeyAuth,
    private readonly clock: Clock,
  ) {}

  async list(organizationId: string): Promise<ApiKeyView[]> {
    const rows = await this.prisma.apiKey.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: VIEW_FIELDS,
    });
    return rows.map(toView);
  }

  /** The whole key is returned here once, and stored only as its hash. */
  async create(
    actor: Actor,
    name: string,
  ): Promise<{ apiKey: ApiKeyView; key: string }> {
    const { key, id, hash } = this.keys.generate();
    const row = await this.prisma.apiKey.create({
      data: {
        id,
        organizationId: actor.organizationId,
        createdByUserId: actor.userId,
        name,
        hash,
        createdAt: this.clock.now(),
      },
      select: VIEW_FIELDS,
    });
    this.logger.log(
      `API key ${id} created by user ${actor.userId} for organization ${actor.organizationId}`,
    );
    return { apiKey: toView(row), key };
  }

  /** Revokes an active key of the organization; 404 otherwise. */
  async revoke(actor: Actor, id: string): Promise<void> {
    const { count } = await this.prisma.apiKey.updateMany({
      where: { id, organizationId: actor.organizationId, revokedAt: null },
      data: { revokedAt: this.clock.now() },
    });
    if (count !== 1) {
      throw apiKeyNotFound();
    }
    this.logger.log(
      `API key ${id} revoked by user ${actor.userId} for organization ${actor.organizationId}`,
    );
  }

  /** For an id that isn't even well-formed. */
  static notFound = apiKeyNotFound;
}

function toView(row: {
  id: string;
  name: string;
  createdAt: Date;
  revokedAt: Date | null;
  createdBy: { displayName: string };
}): ApiKeyView {
  return {
    id: row.id,
    name: row.name,
    preview: `${API_KEY_PREFIX}_${row.id}_…`,
    createdAt: row.createdAt.toISOString(),
    createdBy: { displayName: row.createdBy.displayName },
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}
