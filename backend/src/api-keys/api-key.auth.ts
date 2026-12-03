import { type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  type ApiKeyRecord,
  ApiKeyProvider,
  type ApiKeySession,
  type AuthenticationResult,
  AuthenticationRegistry,
} from '@nestjs/authentication';
import type { AuthUser } from '../auth/auth-user';
import { PrismaService } from '../database/prisma.service';

export const API_KEY_PREFIX = 'ihub';

/** Route metadata set by @ApiKeyOnly(). */
export const API_KEY_ROUTE = Symbol('api-key-route');

/**
 * Authenticates `Authorization: Bearer ihub_<id>_<secret>` on routes marked
 * with @ApiKeyOnly() only. The key acts as its creator, in the key's
 * organization; both are loaded fresh on every request.
 *
 * The base class hashes the presented key and compares it in constant time
 * with the stored hash, or with a dummy hash for an unknown or revoked id,
 * so those cost the same work as a wrong secret.
 */
@Injectable()
export class ApiKeyAuth extends ApiKeyProvider<AuthUser> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
    registry: AuthenticationRegistry,
  ) {
    super({ prefix: API_KEY_PREFIX, realm: 'identityhub-api' });
    registry.registerProvider(this, { order: 1 });
  }

  override authenticate(
    context: ExecutionContext,
  ): Promise<AuthenticationResult<AuthUser, ApiKeySession> | null> {
    // Elsewhere a key is no credential at all (the session decides).
    return this.isApiKeyRoute(context)
      ? super.authenticate(context)
      : Promise.resolve(null);
  }

  override challenge(context?: ExecutionContext): string {
    return context && this.isApiKeyRoute(context) ? super.challenge() : '';
  }

  protected async findKey(id: string): Promise<ApiKeyRecord<AuthUser> | null> {
    const key = await this.prisma.apiKey.findUnique({
      where: { id },
      select: {
        hash: true,
        organizationId: true,
        revokedAt: true,
        createdBy: {
          select: {
            id: true,
            email: true,
            displayName: true,
            organizationId: true,
            organization: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });
    if (
      !key ||
      key.revokedAt !== null ||
      key.createdBy.organizationId !== key.organizationId
    ) {
      return null;
    }
    return { hash: key.hash, user: key.createdBy };
  }

  private isApiKeyRoute(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean>(API_KEY_ROUTE, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }
}
