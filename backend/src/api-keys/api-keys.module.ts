import { Module } from '@nestjs/common';
import { Clock } from '../common/clock';
import { ApiKeyAuth } from './api-key.auth';
import { ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';

@Module({
  controllers: [ApiKeysController],
  providers: [ApiKeyAuth, ApiKeysService, Clock],
})
export class ApiKeysModule {}
