import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { AuthSession } from './auth.models';

/**
 * Who is signed in. The session itself lives in an HttpOnly cookie the
 * browser sends with every same-origin request; this only mirrors what
 * GET /api/auth/me reports.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly state = signal<AuthSession | null>(null);
  /** The pending or finished /me lookup, so guards ask the server only once. */
  private loading: Promise<AuthSession | null> | null = null;

  readonly session = this.state.asReadonly();
  readonly isAuthenticated = computed(() => this.state() !== null);

  /** The current session, asking the server the first time. Never rejects. */
  ensureLoaded(): Promise<AuthSession | null> {
    this.loading ??= firstValueFrom(this.http.get<AuthSession>('/api/auth/me')).then(
      (session) => {
        this.state.set(session);
        return session;
      },
      () => {
        // 401, or the server is unreachable: treat as signed out, and ask
        // again on the next navigation.
        this.loading = null;
        this.state.set(null);
        return null;
      },
    );
    return this.loading;
  }

  /** Rejects with the HttpErrorResponse (401, 429, ...) for the caller to show. */
  async login(email: string, password: string): Promise<AuthSession> {
    const session = await firstValueFrom(
      this.http.post<AuthSession>('/api/auth/login', { email, password }),
    );
    this.state.set(session);
    this.loading = Promise.resolve(session);
    return session;
  }

  /** Ends the server session; local state is cleared even if the request fails. */
  async logout(): Promise<void> {
    try {
      await firstValueFrom(this.http.post<void>('/api/auth/logout', null));
    } finally {
      this.clear();
    }
  }

  /** Forgets the session locally (e.g. after a 401 from the API). */
  clear(): void {
    this.state.set(null);
    this.loading = Promise.resolve(null);
  }
}
