import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Post,
  Put,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  Authenticate,
  CurrentSession,
  CurrentUser,
  type SessionRecord,
} from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user';
import { frontendOrigin } from '../config/app-url';
import type { Env } from '../config/env.schema';
import { JiraConnectionService } from './jira-connection.service';
import { JiraOAuthService } from './jira-oauth.service';
import {
  JiraProjectsService,
  projectKeySchema,
  projectQuerySchema,
} from './jira-projects.service';

const selectSiteSchema = z.strictObject({
  cloudId: z.string().trim().min(1).max(128),
});

const selectProjectSchema = z.strictObject({ projectKey: projectKeySchema });

/** The frontend page that shows the callback's result. */
export const JIRA_SETTINGS_PATH = '/settings/jira';

/**
 * The organization's Jira connection. Every route acts on the signed-in
 * user's organization only; no organization or URL comes from the client.
 */
@Controller('jira')
export class JiraController {
  private readonly frontend: string;

  constructor(
    private readonly oauth: JiraOAuthService,
    private readonly connection: JiraConnectionService,
    private readonly projects: JiraProjectsService,
    config: ConfigService<Env, true>,
  ) {
    this.frontend = frontendOrigin({
      APP_URL: config.get('APP_URL', { infer: true }),
      FRONTEND_URL: config.get('FRONTEND_URL', { infer: true }),
    });
  }

  @Get('connection')
  @Header('Cache-Control', 'no-store')
  view(@CurrentUser() user: AuthUser) {
    return this.connection.view(user.organizationId);
  }

  @Put('connection/site')
  @Header('Cache-Control', 'no-store')
  selectSite(
    @CurrentUser() user: AuthUser,
    @Body({ schema: selectSiteSchema }) body: z.infer<typeof selectSiteSchema>,
  ) {
    return this.connection.selectSite(user.organizationId, body.cloudId);
  }

  /** Projects of the connected site the account can create issues in. */
  @Get('projects')
  @Header('Cache-Control', 'no-store')
  searchProjects(
    @CurrentUser() user: AuthUser,
    @Query('query', { schema: projectQuerySchema }) query: string,
  ) {
    return this.projects.search(user.organizationId, query);
  }

  /** Chooses the organization's project by key, validated against Jira. */
  @Put('connection/project')
  @Header('Cache-Control', 'no-store')
  async selectProject(
    @CurrentUser() user: AuthUser,
    @Body({ schema: selectProjectSchema })
    body: z.infer<typeof selectProjectSchema>,
  ) {
    await this.projects.select(user.organizationId, body.projectKey);
    return this.connection.view(user.organizationId);
  }

  @Delete('connection')
  @HttpCode(204)
  async disconnect(@CurrentUser() user: AuthUser): Promise<void> {
    await this.connection.disconnect(user.organizationId);
  }

  /** 200 with the Atlassian consent URL for the browser to open. */
  @Post('oauth/start')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async start(
    @CurrentUser() user: AuthUser,
    @CurrentSession() session: SessionRecord | null,
  ) {
    if (!session) {
      throw new UnauthorizedException();
    }
    return { authorizeUrl: await this.oauth.start(user, session.id) };
  }

  /**
   * Atlassian redirects the browser here. Always a 302 to the settings page
   * with a fixed result code. The session is checked by the service rather
   * than the guard, so a signed-out browser gets that page, not a JSON 401.
   */
  @Get('oauth/callback')
  @Authenticate({ optional: true })
  async callback(
    @Query() query: unknown,
    @CurrentUser() user: AuthUser | null,
    @CurrentSession() session: SessionRecord | null,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.oauth.callback(
      query,
      user && session ? { user, sessionId: session.id } : null,
    );
    res
      .set('Cache-Control', 'no-store')
      .redirect(302, `${this.frontend}${JIRA_SETTINGS_PATH}?result=${result}`);
  }
}
