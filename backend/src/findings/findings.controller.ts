import { Body, Controller, Get, Header, Post } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthUser } from '../auth/auth-user';
import { type FindingInput, findingInputSchema } from './finding.schema';
import { FindingsService } from './findings.service';

/** Findings from the signed-in user's organization (session only). */
@Controller('findings')
export class FindingsController {
  constructor(private readonly findings: FindingsService) {}

  /** The recent-tickets list: 10 newest in the selected Jira project. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async listRecent(@CurrentUser() user: AuthUser) {
    const findings = await this.findings.listRecent({
      userId: user.id,
      organizationId: user.organizationId,
    });
    return { findings };
  }

  /** 201 once Jira created the issue and the finding is stored. */
  @Post()
  @Header('Cache-Control', 'no-store')
  async create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: findingInputSchema }) input: FindingInput,
  ) {
    const finding = await this.findings.create(
      { userId: user.id, organizationId: user.organizationId },
      input,
    );
    return { finding };
  }
}
