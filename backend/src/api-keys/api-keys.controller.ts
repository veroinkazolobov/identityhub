import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user';
import { apiKeyIdSchema, createApiKeySchema } from './api-keys.schema';
import { ApiKeysService } from './api-keys.service';

/**
 * Managing the organization's API keys. Session only: API keys are refused
 * here (they authenticate @ApiKeyOnly() routes only), so a leaked key can't
 * create or revoke keys.
 */
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeysService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentUser() user: AuthUser) {
    return { apiKeys: await this.apiKeys.list(user.organizationId) };
  }

  /** 201 with the whole key: the only time it is shown. */
  @Post()
  @Header('Cache-Control', 'no-store')
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createApiKeySchema })
    body: z.infer<typeof createApiKeySchema>,
  ) {
    return this.apiKeys.create(
      { userId: user.id, organizationId: user.organizationId },
      body.name,
    );
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ): Promise<void> {
    if (!apiKeyIdSchema.safeParse(id).success) {
      throw ApiKeysService.notFound();
    }
    await this.apiKeys.revoke(
      { userId: user.id, organizationId: user.organizationId },
      id,
    );
  }
}
