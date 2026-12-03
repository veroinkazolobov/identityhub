import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../common/clock';
import { PrismaService } from '../database/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { JiraIssuesService } from '../jira/jira-issues.service';
import { jiraIssueOutcomeUnknown } from '../jira/jira.errors';
import type { FindingInput } from './finding.schema';

/** How long an Idempotency-Key is remembered. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60_000;
/**
 * An in-progress request older than this can't still be running (all Jira
 * calls time out well before): the process died or its result was lost.
 */
export const STALE_AFTER_MS = 2 * 60_000;

export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,255}$/);

/** Errors after which the issue may exist: kept, never sent to Jira again. */
const KEPT_ERRORS = new Set([
  'jira_issue_outcome_unknown',
  'finding_not_saved',
]);

export interface StoredResponse {
  status: number;
  body: unknown;
}

export const invalidIdempotencyKey = () =>
  new BadRequestException(
    'Idempotency-Key must be 1-255 characters of A-Z, a-z, 0-9, ".", "_", ":" or "-"',
    { errorCode: 'invalid_idempotency_key' },
  );

const keyReused = () =>
  new UnprocessableEntityException(
    'This Idempotency-Key was already used with a different request body',
    { errorCode: 'idempotency_key_reused' },
  );

const inProgress = () =>
  new ConflictException(
    'A request with this Idempotency-Key is still in progress; retry later',
    { errorCode: 'idempotency_request_in_progress' },
  );

/** SHA-256 of the validated input, so a reused key with another body is caught. */
export function requestHash(input: FindingInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify([input.title, input.description, input.severity ?? null]),
    )
    .digest('hex');
}

/**
 * Idempotency-Key handling for the external API, per API key.
 *
 * For one API key and Idempotency-Key, at most one attempt to create the
 * issue reaches Jira within 24 hours (the shared flow's single repeat after
 * an explicit 401 aside, which Jira refused before doing anything). This is
 * not exactly-once: after an unknown outcome the issue may or may not exist,
 * and the stored unknown outcome is replayed rather than tried again.
 *
 * Each step is one statement; nothing is held open during the Jira call.
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
    private readonly jiraIssues: JiraIssuesService,
  ) {}

  async execute(
    request: {
      apiKeyId: string;
      organizationId: string;
      key: string;
      hash: string;
    },
    run: () => Promise<StoredResponse>,
  ): Promise<StoredResponse & { replayed: boolean }> {
    const claim = await this.claim(request);
    if ('replay' in claim) {
      return { ...claim.replay, replayed: true };
    }
    let result: StoredResponse;
    try {
      result = await run();
    } catch (error) {
      const code =
        error instanceof HttpException
          ? (error.getResponse() as { errorCode?: unknown }).errorCode
          : undefined;
      if (typeof code === 'string' && KEPT_ERRORS.has(code)) {
        await this.finish(claim.id, {
          status: (error as HttpException).getStatus(),
          body: (error as HttpException).getResponse(),
        });
      } else if (error instanceof HttpException) {
        // A definite failure: nothing was created, the key may be used again.
        await this.release(claim.id);
      }
      // Anything else (a bug, not a Jira answer) stays in progress and
      // becomes an unknown outcome once stale.
      throw error;
    }
    await this.finish(claim.id, result);
    return { ...result, replayed: false };
  }

  /** Claims the key, or answers from what is already stored. */
  private async claim(request: {
    apiKeyId: string;
    organizationId: string;
    key: string;
    hash: string;
  }): Promise<{ id: string } | { replay: StoredResponse }> {
    const { apiKeyId, key, hash } = request;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const now = this.clock.now();
      // Lazy cleanup instead of a background job.
      await this.prisma.idempotencyKey.deleteMany({
        where: { apiKeyId, expiresAt: { lte: now } },
      });
      try {
        const row = await this.prisma.idempotencyKey.create({
          data: {
            apiKeyId,
            key,
            requestHash: hash,
            createdAt: now,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          },
          select: { id: true },
        });
        return row;
      } catch (error) {
        if (
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          error.code !== 'P2002'
        ) {
          throw error;
        }
      }
      const existing = await this.prisma.idempotencyKey.findUnique({
        where: { apiKeyId_key: { apiKeyId, key } },
      });
      if (!existing) {
        continue; // Released or expired meanwhile: claim again.
      }
      if (existing.expiresAt <= now) {
        await this.prisma.idempotencyKey.deleteMany({
          where: { id: existing.id, expiresAt: { lte: now } },
        });
        continue;
      }
      if (existing.requestHash !== hash) {
        throw keyReused();
      }
      if (existing.responseStatus !== null) {
        return {
          replay: {
            status: existing.responseStatus,
            body: existing.responseBody,
          },
        };
      }
      if (now.getTime() - existing.createdAt.getTime() < STALE_AFTER_MS) {
        throw inProgress();
      }
      // Stale: its outcome can't be known. Record that, once, and replay it.
      const unknown = jiraIssueOutcomeUnknown(
        await this.jiraIssues.checkUrlFor(request.organizationId),
      );
      const { count } = await this.prisma.idempotencyKey.updateMany({
        where: { id: existing.id, responseStatus: null },
        data: {
          responseStatus: unknown.getStatus(),
          responseBody: unknown.getResponse() as Prisma.InputJsonValue,
        },
      });
      if (count === 1) {
        this.logger.warn(
          `Idempotency-Key of API key ${apiKeyId} was left in progress; recorded as an unknown outcome, not retried`,
        );
      }
      // Re-read and replay what is stored now.
    }
    throw inProgress();
  }

  /** Stores the response to replay; a failure here only loses the replay. */
  private async finish(id: string, response: StoredResponse): Promise<void> {
    try {
      await this.prisma.idempotencyKey.updateMany({
        where: { id, responseStatus: null },
        data: {
          responseStatus: response.status,
          responseBody: response.body as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      // Left in progress: it becomes an unknown outcome, never a new attempt.
      this.logger.error(
        `Could not store the response for idempotency record ${id} (${error instanceof Error ? error.name : typeof error})`,
      );
    }
  }

  /** After a definite failure: frees the key for another attempt. */
  private async release(id: string): Promise<void> {
    try {
      await this.prisma.idempotencyKey.deleteMany({
        where: { id, responseStatus: null },
      });
    } catch (error) {
      this.logger.error(
        `Could not release idempotency record ${id} (${error instanceof Error ? error.name : typeof error})`,
      );
    }
  }
}
