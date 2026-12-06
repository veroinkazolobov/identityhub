import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import type {
  JiraConnectResult,
  JiraConnection,
  JiraProject,
  JiraProjectSearch,
} from '../../core/jira/jira.models';
import { EXTERNAL_NAVIGATION, JiraService } from '../../core/jira/jira.service';
import { ShortDatePipe } from '../../shared/short-date.pipe';

type Notice = { kind: 'success' | 'info' | 'error'; text: string };

/** What the OAuth callback's `?result=` means. Unknown values are ignored. */
export const RESULT_NOTICES: Record<JiraConnectResult, Notice> = {
  connected: { kind: 'success', text: 'Jira is connected.' },
  'choose-site': {
    kind: 'info',
    text: 'Jira is connected. Choose the Jira site to use.',
  },
  denied: { kind: 'info', text: 'Connecting was cancelled: access was not granted in Atlassian.' },
  expired: {
    kind: 'error',
    text: 'The connection attempt expired or was already used. Please try again.',
  },
  'session-expired': {
    kind: 'error',
    text: 'Your session ended while connecting. Please try again.',
  },
  'account-in-use': {
    kind: 'error',
    text: 'This Atlassian account is already connected to another IdentityHub organization. Connect with a different Atlassian account.',
  },
  'no-site': {
    kind: 'error',
    text: 'This Atlassian account has no Jira site the app can access.',
  },
  'missing-scope': {
    kind: 'error',
    text: 'Not all required Jira permissions were granted. Please connect again and accept all permissions.',
  },
  error: { kind: 'error', text: 'Connecting Jira failed. Please try again.' },
};

/** A message for a failed action; never echoes server details. */
export function actionErrorMessage(error: unknown): string {
  const code =
    error instanceof HttpErrorResponse
      ? (error.error as { errorCode?: string } | null)?.errorCode
      : undefined;
  switch (code) {
    case 'jira_not_configured':
      return 'Jira is not configured on this server.';
    case 'unknown_jira_site':
      return 'That Jira site is not available to this connection.';
    case 'jira_reconnect_required':
      return 'The Jira connection must be reconnected.';
    case 'jira_site_required':
      return 'Choose a Jira site first.';
    case 'jira_site_unavailable':
      return 'The Jira site is not reachable with this connection. Try reconnecting Jira.';
    case 'jira_forbidden':
      return 'The connected Atlassian account does not have permission for this in Jira.';
    case 'jira_project_not_found':
      return 'No such Jira project, or the connected account cannot see it.';
    case 'jira_project_not_creatable':
      return 'The connected account cannot create issues in that Jira project.';
    case 'jira_connection_changed':
      return 'The Jira connection changed meanwhile. Please try again.';
    case 'jira_unavailable':
      return 'Jira is temporarily unavailable. Please try again shortly.';
    case 'jira_request_failed':
      return 'Jira returned an unexpected response. Please try again.';
    default:
      return 'Something went wrong. Please try again.';
  }
}

/** Projects listed at first, and added by each "Show more". */
export const PROJECT_BATCH = 10;

/** Name or key contains the text, ignoring case. */
export function matchesProject(project: JiraProject, text: string): boolean {
  const q = text.trim().toLowerCase();
  return !q || project.name.toLowerCase().includes(q) || project.key.toLowerCase().includes(q);
}

/** Connect, configure and disconnect the organization's Jira. */
@Component({
  selector: 'app-jira-settings',
  imports: [FormsModule, ShortDatePipe],
  templateUrl: './jira-settings.html',
  styleUrl: './jira-settings.scss',
})
export class JiraSettings {
  private readonly jira = inject(JiraService);
  private readonly router = inject(Router);
  private readonly navigateAway = inject(EXTERNAL_NAVIGATION);

  protected readonly connection = signal<JiraConnection | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly busy = signal(false);
  protected readonly notice = signal<Notice | null>(null);
  protected selectedCloudId = '';

  // Project picker (only while the connection is ACTIVE). Opening it loads
  // the site's projects once (up to 50, the server's limit); typing filters
  // that list here. Only when the site has more than 50 does a search go to
  // Jira, and only on request (Enter or "Search all of Jira").
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /** Opened with "Change project". Without a project it is always open. */
  private readonly pickerOpened = signal(false);
  protected readonly project = computed(() => {
    const c = this.connection();
    return c?.status === 'ACTIVE' ? c.project : null;
  });
  protected readonly pickerVisible = computed(
    () => this.connection()?.status === 'ACTIVE' && (!this.project() || this.pickerOpened()),
  );
  /** The first answer, for an empty search: kept, so clearing the text needs no request. */
  private readonly allProjects = signal<JiraProjectSearch | null>(null);
  /** The list being filtered: all projects, or a search's answer from Jira. */
  private readonly listed = signal<JiraProjectSearch | null>(null);
  /** The text the listed projects were searched for in Jira (null: none). */
  protected readonly searchedFor = signal<string | null>(null);
  protected readonly query = signal('');
  protected readonly shown = signal(PROJECT_BATCH);
  protected readonly searching = signal(false);
  protected readonly projectError = signal<string | null>(null);
  /** Saving a project failed: the reason, shown in the picker. */
  protected readonly saveError = signal<string | null>(null);
  /** The key being saved. */
  protected readonly saving = signal<string | null>(null);
  protected manualKey = '';

  /** Jira's search answer is shown as it is; all projects are filtered here. */
  protected readonly matches = computed(() => {
    const projects = this.listed()?.projects ?? [];
    if (this.searchedFor() !== null) return projects;
    return projects.filter((p) => matchesProject(p, this.query()));
  });
  protected readonly visibleProjects = computed(() => this.matches().slice(0, this.shown()));
  protected readonly remaining = computed(
    () => this.matches().length - this.visibleProjects().length,
  );
  /** More projects exist than the server listed (it lists at most 50). */
  protected readonly truncated = computed(() => this.listed()?.hasMore ?? false);
  /** Offer searching Jira: typed text, and not all projects are listed. */
  protected readonly canSearchJira = computed(
    () =>
      this.query().trim() !== '' &&
      (this.allProjects()?.hasMore ?? false) &&
      this.searchedFor() !== this.query().trim(),
  );

  /** Under a list cut at the server's 50: what to do to see the rest. */
  protected readonly limitHint = computed(() => {
    if (!this.truncated() || this.remaining() > 0) return null;
    if (this.searchedFor() !== null) {
      return 'Only the first 50 matches are shown. Type more of the name or key to narrow them down.';
    }
    if (this.canSearchJira()) {
      return 'These are matches among the first 50 projects. Search all of Jira to look through the rest.';
    }
    return 'Only the first 50 projects are listed. Type a name or key to search all of them.';
  });

  /** One line for screen readers and sighted users: what the list shows. */
  protected readonly listStatus = computed(() => {
    const saving = this.saving();
    if (saving) return `Saving ${saving}…`;
    if (this.searching()) return 'Loading projects…';
    const listed = this.listed();
    if (!listed || this.projectError()) return '';
    const total = listed.projects.length;
    const q = this.query().trim();
    const count = (n: number) => `${n} project${n === 1 ? '' : 's'}`;
    const first50 = this.truncated() ? ' (the first 50)' : '';
    if (this.searchedFor() !== null) {
      return total === 0
        ? `No projects in Jira match "${this.searchedFor()}".`
        : `${count(total)} in Jira ${total === 1 ? 'matches' : 'match'} "${this.searchedFor()}"${first50}.`;
    }
    if (!q) return total === 0 ? '' : `${count(total)}${first50}.`;
    const found = this.matches().length;
    return found === 0 ? `No projects match "${q}".` : `${found} of ${count(total)} match "${q}".`;
  });

  constructor() {
    const result = inject(ActivatedRoute).snapshot.queryParamMap.get('result');
    if (result && Object.hasOwn(RESULT_NOTICES, result)) {
      this.notice.set(RESULT_NOTICES[result as JiraConnectResult]);
    }
    if (result !== null) {
      // Show the outcome once: a reload or bookmark shouldn't repeat it.
      void this.router.navigate([], { queryParams: {}, replaceUrl: true });
    }
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loadFailed.set(false);
    try {
      const connection = await this.jira.getConnection();
      this.connection.set(connection);
      if (connection.status === 'SITE_REQUIRED') {
        this.selectedCloudId = connection.sites[0]?.cloudId ?? '';
      }
      // Without a project the picker is open: list the projects for it.
      if (connection.status === 'ACTIVE' && !connection.project) {
        void this.loadProjects();
      }
    } catch {
      this.loadFailed.set(true);
    }
  }

  /** Leaves the app for Atlassian's consent page. */
  protected async connect(): Promise<void> {
    await this.run(async () => {
      const url = await this.jira.startConnect();
      this.navigateAway(url);
    }, true);
  }

  protected async selectSite(): Promise<void> {
    if (!this.selectedCloudId) return;
    await this.run(async () => {
      this.connection.set(await this.jira.selectSite(this.selectedCloudId));
      this.notice.set({ kind: 'success', text: 'Jira site saved.' });
      // Projects belong to the site: forget the old site's list.
      this.resetProjects();
      if (!this.project()) void this.loadProjects();
    });
  }

  /** "Change project": opens the picker and lists the projects (once). */
  protected openPicker(): void {
    this.pickerOpened.set(true);
    this.saveError.set(null);
    void this.loadProjects();
    this.focusAfterRender('#project-query');
  }

  /** Cancel: closes the picker; the current project stays as it is. */
  protected closePicker(): void {
    this.pickerOpened.set(false);
    this.query.set('');
    this.shown.set(PROJECT_BATCH);
    this.saveError.set(null);
    if (this.searchedFor() !== null) this.showAllProjects();
    this.focusAfterRender('#change-project');
  }

  /** Loads all projects (up to 50) unless already loaded. */
  protected async loadProjects(): Promise<void> {
    if (this.allProjects() || this.searching()) return;
    await this.fetchProjects('');
  }

  /** Typing filters the listed projects; nothing is requested. */
  protected onQuery(text: string): void {
    this.query.set(text);
    this.shown.set(PROJECT_BATCH);
    // A Jira search's answer was for other text: back to all projects.
    if (this.searchedFor() !== null && this.searchedFor() !== text.trim()) {
      this.showAllProjects();
    }
  }

  /** Enter in the search field, or "Search all of Jira". */
  protected async searchJira(): Promise<void> {
    if (!this.canSearchJira()) return;
    await this.fetchProjects(this.query().trim());
  }

  /** After a failed request: the same request again. */
  protected async retryProjects(): Promise<void> {
    await this.fetchProjects(this.searchedFor() ?? (this.allProjects() ? this.query().trim() : ''));
  }

  /** Shows the next batch; focus moves to its first project, where reading goes on. */
  protected showMore(): void {
    const first = this.visibleProjects().length + 1;
    this.shown.update((n) => n + PROJECT_BATCH);
    this.focusAfterRender(`ul.projects li:nth-child(${first}) .project-name`);
  }

  /** Escape in the picker: like Cancel, when there is a project to go back to. */
  protected onPickerEscape(): void {
    if (this.project() && !this.busy()) this.closePicker();
  }

  /**
   * Saves a picked or typed key; the server validates it with Jira. The
   * current project changes only with the server's answer. On failure the
   * picker stays open with the reason, to try again.
   */
  protected async selectProject(key: string): Promise<void> {
    const projectKey = key.trim();
    if (!projectKey || this.busy()) return;
    this.busy.set(true);
    this.saving.set(projectKey);
    this.saveError.set(null);
    this.notice.set(null);
    try {
      const connection = await this.jira.selectProject(projectKey);
      this.connection.set(connection);
      this.manualKey = '';
      const project = connection.status === 'ACTIVE' ? connection.project : null;
      this.notice.set({
        kind: 'success',
        text: project ? `Jira project saved: ${project.name} (${project.key}).` : 'Saved.',
      });
      this.pickerOpened.set(false);
      this.query.set('');
      this.shown.set(PROJECT_BATCH);
      if (this.searchedFor() !== null) this.showAllProjects();
      this.focusAfterRender('#change-project');
    } catch (error) {
      this.saveError.set(actionErrorMessage(error));
      // The connection itself may have changed (e.g. it must be reconnected).
      await this.refreshConnection();
      if (this.connection()?.status === 'ACTIVE') {
        this.focusAfterRender('#project-save-error');
      } else {
        // The picker is gone with the connection's state: say it on the page.
        this.notice.set({ kind: 'error', text: this.saveError()! });
      }
    } finally {
      this.saving.set(null);
      this.busy.set(false);
    }
  }

  private async fetchProjects(query: string): Promise<void> {
    this.searching.set(true);
    this.projectError.set(null);
    try {
      const result = await this.jira.searchProjects(query);
      if (query) {
        this.searchedFor.set(query);
      } else {
        this.allProjects.set(result);
        this.searchedFor.set(null);
      }
      this.listed.set(result);
      this.shown.set(PROJECT_BATCH);
    } catch (error) {
      this.projectError.set(actionErrorMessage(error));
    } finally {
      this.searching.set(false);
    }
  }

  private showAllProjects(): void {
    this.searchedFor.set(null);
    this.listed.set(this.allProjects());
  }

  private resetProjects(): void {
    this.allProjects.set(null);
    this.listed.set(null);
    this.searchedFor.set(null);
    this.query.set('');
    this.shown.set(PROJECT_BATCH);
    this.projectError.set(null);
  }

  /** Reloads the connection quietly (keeps the page as it is if that fails). */
  private async refreshConnection(): Promise<void> {
    try {
      this.connection.set(await this.jira.getConnection());
    } catch {
      // Keep what is shown.
    }
  }

  private focusAfterRender(selector: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(), {
      injector: this.injector,
    });
  }

  protected async disconnect(): Promise<void> {
    await this.run(async () => {
      await this.jira.disconnect();
      this.resetProjects();
      this.pickerOpened.set(false);
      this.notice.set({ kind: 'info', text: 'Jira was disconnected.' });
      await this.load();
    });
  }

  /** Runs one action at a time; on failure shows a message and reloads. */
  private async run(action: () => Promise<void>, keepBusy = false): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.notice.set(null);
    let leaving = false;
    try {
      await action();
      leaving = keepBusy;
    } catch (error) {
      this.notice.set({ kind: 'error', text: actionErrorMessage(error) });
      await this.load();
    } finally {
      // While the browser leaves for Atlassian, keep the buttons disabled.
      if (!leaving) this.busy.set(false);
    }
  }
}
