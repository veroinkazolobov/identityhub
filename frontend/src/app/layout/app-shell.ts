import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { UnsavedKey } from '../core/api-keys/unsaved-key';
import { AuthService } from '../core/auth/auth.service';

type Section = 'findings' | 'settings';

/** The path of a router URL, without query or fragment. */
const pathOf = (url: string) => url.split(/[?#]/)[0];

/**
 * Layout of every signed-in page: the header with navigation, the
 * organization and user, and logging out. Pages render below it.
 */
@Component({
  selector: 'app-shell',
  imports: [RouterLink, RouterOutlet],
  templateUrl: './app-shell.html',
  styleUrl: './app-shell.scss',
})
export class AppShell {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly unsavedKey = inject(UnsavedKey);

  protected readonly session = this.auth.session;
  protected readonly loggingOut = signal(false);

  private readonly path = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => pathOf(e.urlAfterRedirects)),
    ),
    { initialValue: pathOf(this.router.url) },
  );

  protected readonly section = computed<Section>(() =>
    this.path().startsWith('/settings') ? 'settings' : 'findings',
  );

  /**
   * aria-current for a link: "page" on its own page, "true" for the section
   * link while on another page of that section, else nothing.
   */
  protected current(target: string, section?: Section): 'page' | 'true' | null {
    if (this.path() === target) return 'page';
    return section && this.section() === section ? 'true' : null;
  }

  protected async logout(): Promise<void> {
    // Ask before the session ends: staying afterwards would leave a dead page.
    if (!this.unsavedKey.confirmLeave()) return;
    this.loggingOut.set(true);
    try {
      await this.auth.logout();
    } catch {
      // Local state is cleared either way; the login page is the right place.
    } finally {
      this.loggingOut.set(false);
      await this.router.navigateByUrl('/login');
    }
  }
}
