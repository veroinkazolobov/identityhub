import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule, FRONTEND_DIST, frontendBuildExists } from './app.module';
import type { Env } from './config/env.schema';
import { setupApp } from './setup-app';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  setupApp(app);
  app.enableShutdownHooks();

  if (!frontendBuildExists) {
    Logger.warn(
      `Frontend build not found at ${FRONTEND_DIST}; serving the API only. Run "npm run build" from the repository root.`,
      'Bootstrap',
    );
  }

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  await app.listen(config.get('PORT', { infer: true }));
}
void bootstrap();
