import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  SessionCookieProvider,
  type SessionRecord,
} from '@nestjs/authentication';
import type { AuthUser } from './auth-user';

/** Signs a browser in from its session cookie; the user is joined by the store. */
@Injectable()
export class SessionAuth extends SessionCookieProvider<AuthUser> {
  constructor(registry: AuthenticationRegistry) {
    super();
    registry.registerProvider(this);
  }

  protected validate(session: SessionRecord): AuthUser | null {
    return session.extra?.user ?? null;
  }
}
