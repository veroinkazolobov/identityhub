import './auth-user';
import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PrismaSessionStore } from './prisma-session.store';
import { SessionAuth } from './session-auth.provider';

@Module({
  controllers: [AuthController],
  providers: [AuthService, PrismaSessionStore, SessionAuth],
})
export class AuthModule {}
