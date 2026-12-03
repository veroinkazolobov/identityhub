import { Module } from '@nestjs/common';
import { Clock } from '../common/clock';
import { JiraModule } from '../jira/jira.module';
import { ExternalFindingsController } from './external-findings.controller';
import { FindingsController } from './findings.controller';
import { FindingsRepository } from './findings.repository';
import { FindingsService } from './findings.service';
import { IdempotencyService } from './idempotency.service';

@Module({
  imports: [JiraModule],
  controllers: [FindingsController, ExternalFindingsController],
  providers: [Clock, FindingsRepository, FindingsService, IdempotencyService],
})
export class FindingsModule {}
