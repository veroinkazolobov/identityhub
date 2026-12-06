import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ApiKey } from '../../core/api-keys/api-keys.models';
import { ApiKeysService } from '../../core/api-keys/api-keys.service';
import { UnsavedKey } from '../../core/api-keys/unsaved-key';
import { ShortDatePipe } from '../../shared/short-date.pipe';

type Notice = { kind: 'success' | 'info' | 'error'; text: string };

/** Keys per page of the list. */
export const PAGE_SIZE = 10;

/** Managing the organization's API keys for the external API. */
@Component({
  selector: 'app-api-keys',
  imports: [FormsModule, ShortDatePipe],
  templateUrl: './api-keys.html',
  styleUrl: './api-keys.scss',
  host: { '(window:beforeunload)': 'onBeforeUnload($event)' },
})
export class ApiKeys {
  private readonly apiKeys = inject(ApiKeysService);
  private readonly unsavedKey = inject(UnsavedKey);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** null until loaded. Newest first, as the server sends them. */
  protected readonly keys = signal<ApiKey[] | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly notice = signal<Notice | null>(null);
  /**
   * The whole new key: only in this component's memory (never stored or
   * logged), shown until the user confirms saving it, then dropped for good.
   */
  protected readonly newKey = signal<{ name: string; key: string } | null>(null);
  protected readonly copied = signal<'yes' | 'failed' | null>(null);
  /** The key awaiting a revoke confirmation. */
  protected readonly confirming = signal<string | null>(null);
  protected name = '';

  protected readonly PAGE_SIZE = PAGE_SIZE;
  /** The page of the list shown, from 0. */
  protected readonly page = signal(0);
  protected readonly pageCount = computed(() =>
    Math.max(1, Math.ceil((this.keys()?.length ?? 0) / PAGE_SIZE)),
  );
  protected readonly pageKeys = computed(() => {
    const start = this.page() * PAGE_SIZE;
    return (this.keys() ?? []).slice(start, start + PAGE_SIZE);
  });
  /** "11–20 of 23". */
  protected readonly range = computed(() => {
    const total = this.keys()?.length ?? 0;
    const start = this.page() * PAGE_SIZE;
    return `${start + 1}–${Math.min(start + PAGE_SIZE, total)} of ${total}`;
  });

  constructor() {
    void this.load();
    // Leaving the page drops the secret; nothing to protect any more.
    inject(DestroyRef).onDestroy(() => this.unsavedKey.release());
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      this.keys.set(await this.apiKeys.list());
      // Stay on the current page, unless it no longer exists.
      this.page.set(Math.min(this.page(), this.pageCount() - 1));
    } catch {
      this.loadFailed.set(true);
    }
  }

  protected async create(): Promise<void> {
    const name = this.name.trim();
    // While a secret awaits "I've saved this key", no other key is created.
    if (!name || this.busy() || this.newKey()) return;
    this.busy.set(true);
    this.notice.set(null);
    this.copied.set(null);
    try {
      const created = await this.apiKeys.create(name);
      this.newKey.set({ name: created.apiKey.name, key: created.key });
      this.unsavedKey.hold(created.apiKey.name);
      this.name = '';
      // The new key is the newest: first page.
      this.page.set(0);
      this.focusAfterRender('#new-key-heading');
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

  /** "I've saved this key": the secret is dropped for good, the form returns. */
  protected acknowledge(): void {
    this.newKey.set(null);
    this.copied.set(null);
    this.unsavedKey.release();
    this.focusAfterRender('#key-name');
  }

  /** Reloading or closing the tab with an unsaved secret: the browser asks. */
  protected onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.unsavedKey.pending()) return;
    event.preventDefault();
    // Older browsers need returnValue set; its text is not shown.
    event.returnValue = '';
  }

  protected goToPage(page: number): void {
    this.confirming.set(null);
    this.page.set(Math.min(Math.max(page, 0), this.pageCount() - 1));
  }

  protected startRevoke(key: ApiKey): void {
    this.confirming.set(key.id);
    this.focusAfterRender(`#cancel-revoke-${key.id}`);
  }

  protected cancelRevoke(key: ApiKey): void {
    this.confirming.set(null);
    this.focusAfterRender(`#revoke-${key.id}`);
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
      // The row's buttons are gone: keep focus on the outcome.
      this.focusAfterRender('#api-keys-notice');
    }
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }
}
