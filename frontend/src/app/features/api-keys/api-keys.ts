import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { ApiKey } from '../../core/api-keys/api-keys.models';
import { ApiKeysService } from '../../core/api-keys/api-keys.service';

type Notice = { kind: 'success' | 'info' | 'error'; text: string };

/** Managing the organization's API keys for the external API. */
@Component({
  selector: 'app-api-keys',
  imports: [DatePipe, FormsModule, RouterLink],
  templateUrl: './api-keys.html',
  styleUrl: './api-keys.scss',
})
export class ApiKeys {
  private readonly apiKeys = inject(ApiKeysService);

  /** null until loaded. */
  protected readonly keys = signal<ApiKey[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly notice = signal<Notice | null>(null);
  /** The whole new key: kept only in memory, shown once. */
  protected readonly newKey = signal<{ name: string; key: string } | null>(null);
  protected readonly copied = signal<'yes' | 'failed' | null>(null);
  /** The key awaiting a revoke confirmation. */
  protected readonly confirming = signal<string | null>(null);
  protected name = '';

  constructor() {
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.keys.set(await this.apiKeys.list());
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected async create(): Promise<void> {
    const name = this.name.trim();
    if (!name || this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    this.newKey.set(null);
    this.copied.set(null);
    try {
      const created = await this.apiKeys.create(name);
      this.newKey.set({ name: created.apiKey.name, key: created.key });
      this.name = '';
      await this.load();
    } catch (error) {
      this.notice.set({
        kind: 'error',
        text:
          error instanceof HttpErrorResponse && error.status === 400
            ? 'Enter a name: one line, at most 100 characters.'
            : 'The API key could not be created. Please try again.',
      });
    } finally {
      this.busy.set(false);
    }
  }

  protected async copy(key: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(key);
      this.copied.set('yes');
    } catch {
      this.copied.set('failed');
    }
  }

  /** Hides the key for good. */
  protected dismissKey(): void {
    this.newKey.set(null);
    this.copied.set(null);
  }

  protected async revoke(key: ApiKey): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    try {
      await this.apiKeys.revoke(key.id);
      this.notice.set({ kind: 'info', text: `API key "${key.name}" was revoked.` });
    } catch (error) {
      this.notice.set({
        kind: 'error',
        text:
          error instanceof HttpErrorResponse && error.status === 404
            ? 'This key was already revoked or no longer exists.'
            : 'The API key could not be revoked. Please try again.',
      });
    } finally {
      this.confirming.set(null);
      this.busy.set(false);
      await this.load();
    }
  }
}
