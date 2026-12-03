import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { hashPassword, verifyPassword } from '../common/crypto/password';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from './auth-user';

@Injectable()
export class AuthService {
  /** Hash of a random password, checked for unknown emails so timing reveals nothing. */
  private dummyHash?: Promise<string>;

  constructor(private readonly prisma: PrismaService) {}

  /** The user, or null when the email or the password is wrong. */
  async verifyCredentials(
    email: string,
    password: string,
  ): Promise<AuthUser | null> {
    const found = await this.prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        displayName: true,
        organizationId: true,
        passwordHash: true,
        organization: { select: { id: true, name: true, slug: true } },
      },
    });
    this.dummyHash ??= hashPassword(randomBytes(32).toString('base64url'));
    const valid = await verifyPassword(
      password,
      found?.passwordHash ?? (await this.dummyHash),
    );
    if (!found || !valid) return null;
    const { passwordHash: _omit, ...user } = found;
    return user;
  }
}
