import {
  Body,
  Controller,
  Header,
  Headers,
  Logger,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  type ApiKeySession,
  CurrentSession,
  CurrentUser,
} from '@nestjs/authentication';
import { SkipThrottle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { ApiKeyOnly } from '../api-keys/api-key-route';
import type { AuthUser } from '../auth/auth-user';
import { type FindingInput, findingInputSchema } from './finding.schema';
import { FindingsService } from './findings.service';
import {
  IdempotencyService,
  idempotencyKeySchema,
  invalidIdempotencyKey,
  requestHash,
} from './idempotency.service';

/**
 * The external API for scanners and pipelines. API key only (no session, no
 * CSRF token); the organization and user come from the key. Rate limited
 * per key.
 */
@Controller('v1/findings')
@ApiKeyOnly()
@UseGuards(ThrottlerGuard)
@SkipThrottle({ ip: true, 'email-ip': true })
export class ExternalFindingsController {
  private readonly logger = new Logger(ExternalFindingsController.name);

  constructor(
    private readonly findings: FindingsService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /**
   * Creates the Jira issue and stores the finding, like the UI. With an
   * Idempotency-Key, a retry gets the first attempt's response instead of
   * a second issue; without one, every request is a new attempt.
   */
  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @CurrentUser() user: AuthUser,
    @CurrentSession() session: ApiKeySession,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body({ schema: findingInputSchema }) input: FindingInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const actor = { userId: user.id, organizationId: user.organizationId };
    const run = async () => {
      const finding = await this.findings.create(actor, input);
      this.logger.log(
        `Finding ${finding.id} created through API key ${session.keyId}`,
      );
      return { status: 201, body: { finding } };
    };
    if (idempotencyKey === undefined) {
      return (await run()).body;
    }
    if (!idempotencyKeySchema.safeParse(idempotencyKey).success) {
      throw invalidIdempotencyKey();
    }
    const result = await this.idempotency.execute(
      {
        apiKeyId: session.keyId,
        organizationId: actor.organizationId,
        key: idempotencyKey,
        hash: requestHash(input),
      },
      run,
    );
    res.status(result.status);
    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return result.body;
  }
}
