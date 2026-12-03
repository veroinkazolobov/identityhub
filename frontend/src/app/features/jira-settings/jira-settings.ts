import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { JiraConnectResult, JiraConnection, JiraProject } from '../../core/jira/jira.models';
import { EXTERNAL_NAVIGATION, JiraService } from '../../core/jira/jira.service';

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

/** Connect, configure and disconnect the organization's Jira. */
@Component({
  selector: 'app-jira-settings',
  imports: [DatePipe, FormsModule, RouterLink],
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

  // Project picker (only while the connection is ACTIVE).
  protected readonly projects = signal<JiraProject[] | null>(null);
  protected readonly projectsHasMore = signal(false);
  protected readonly projectError = signal<string | null>(null);
  protected readonly searching = signal(false);
  protected projectQuery = '';
  protected manualKey = '';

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
      if (connection.status === 'ACTIVE' && this.projects() === null) {
        void this.searchProjects();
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
      // Projects belong to the site: list the new site's projects.
      this.projects.set(null);
      void this.searchProjects();
    });
  }

  /** Lists the site's projects matching the search text. */
  protected async searchProjects(): Promise<void> {
    if (this.searching()) return;
    this.searching.set(true);
    this.projectError.set(null);
    try {
      const result = await this.jira.searchProjects(this.projectQuery);
      this.projects.set(result.projects);
      this.projectsHasMore.set(result.hasMore);
    } catch (error) {
      this.projectError.set(actionErrorMessage(error));
    } finally {
      this.searching.set(false);
    }
  }

  /** A picked or typed key; the server validates it with Jira. */
  protected async selectProject(key: string): Promise<void> {
    if (!key.trim()) return;
    await this.run(async () => {
      const connection = await this.jira.selectProject(key.trim());
      this.connection.set(connection);
      this.manualKey = '';
      if (connection.status !== 'NOT_CONFIGURED' && connection.status !== 'NOT_CONNECTED') {
        const project = connection.project;
        this.notice.set({
          kind: 'success',
          text: project ? `Jira project saved: ${project.name} (${project.key}).` : 'Saved.',
        });
      }
    });
  }

  protected async disconnect(): Promise<void> {
    await this.run(async () => {
      await this.jira.disconnect();
      this.projects.set(null);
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
