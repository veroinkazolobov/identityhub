import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/** Provides the one PrismaService to every module. */
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class DatabaseModule {}
