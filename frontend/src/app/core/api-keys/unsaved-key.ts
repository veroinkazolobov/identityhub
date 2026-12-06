import { computed, inject, Injectable, signal } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';

/**
 * A newly created API key whose secret the user hasn't yet confirmed saving.
 * Holds only the key's name, never the secret, and only in memory.
 *
 * The API keys page sets it while the secret is shown. Leaving the page asks
 * first: in-app navigation through the route guard below, logging out through
 * the header (before the session ends), and reloading or closing the tab
 * through the browser's own beforeunload prompt (on the page).
 */
@Injectable({ providedIn: 'root' })
export class UnsavedKey {
  private readonly name = signal<string | null>(null);
  readonly pending = computed(() => this.name() !== null);

  hold(name: string): void {
    this.name.set(name);
  }

  release(): void {
    this.name.set(null);
  }

  /**
   * True if leaving is fine: no unsaved key, or the user chose to leave it.
   * Choosing to leave releases it, so the next guard doesn't ask again.
   */
  confirmLeave(): boolean {
    const name = this.name();
    if (name === null) return true;
    const leave = window.confirm(
      `You haven't confirmed that you saved the new API key "${name}". ` +
        "If you leave now, its secret is gone for good: IdentityHub can't show it again.\n\n" +
        'Leave this page? Choose Cancel to stay and copy the key.',
    );
    if (leave) this.release();
    return leave;
  }
}

/** Route guard of the API keys page. */
export const confirmLeaveUnsavedKey: CanDeactivateFn<unknown> = () =>
  inject(UnsavedKey).confirmLeave();
