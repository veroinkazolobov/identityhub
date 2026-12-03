import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock } from '../common/clock';
import type { Env } from '../config/env.schema';
import { AtlassianOAuthClient } from './atlassian-oauth.client';
import { JiraApiClient } from './jira-api.client';
import { JiraConnectionRepository } from './jira-connection.repository';
import { JiraConnectionService } from './jira-connection.service';
import { JiraIssuesService } from './jira-issues.service';
import { JiraController } from './jira.controller';
import { JIRA_OAUTH_CONFIG } from './jira.tokens';
import { jiraOAuthConfig } from './jira-oauth.config';
import { JiraOAuthService } from './jira-oauth.service';
import { JiraProjectsService } from './jira-projects.service';
import { JiraTokenCodec } from './jira-token.codec';
import { JiraTokenService } from './jira-token.service';

@Module({
  controllers: [JiraController],
  providers: [
    {
      provide: JIRA_OAUTH_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const jira = jiraOAuthConfig({
          APP_URL: config.get('APP_URL', { infer: true }),
          JIRA_CLIENT_ID: config.get('JIRA_CLIENT_ID', { infer: true }),
          JIRA_CLIENT_SECRET: config.get('JIRA_CLIENT_SECRET', { infer: true }),
          JIRA_TOKEN_ENCRYPTION_KEY: config.get('JIRA_TOKEN_ENCRYPTION_KEY', {
            infer: true,
          }),
        });
        if (!jira) {
          Logger.log(
            'Jira OAuth is not configured (JIRA_* variables unset): Jira features are off',
            'JiraModule',
          );
        }
        return jira;
      },
    },
    Clock,
    AtlassianOAuthClient,
    JiraApiClient,
    JiraTokenCodec,
    JiraConnectionRepository,
    JiraConnectionService,
    JiraIssuesService,
    JiraOAuthService,
    JiraProjectsService,
    JiraTokenService,
  ],
  // Findings create issues through JiraIssuesService and read the selected
  // project from JiraConnectionService.
  exports: [JiraConnectionService, JiraIssuesService],
})
export class JiraModule {}
