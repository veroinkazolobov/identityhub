import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/auth/auth.service';
import type { Finding, RecentFinding, Severity } from '../../core/findings/findings.models';
import { FindingsService } from '../../core/findings/findings.service';
import type { JiraConnection } from '../../core/jira/jira.models';
import { JiraService } from '../../core/jira/jira.service';
import { classifyFailure, type FailedSubmission, httpsUrl } from './finding-outcome';

type Outcome = { kind: 'created'; finding: Finding; url: string | null } | FailedSubmission;

/** Jira's issue search for the project's IdentityHub issues (as the server builds it). */
function checkUrlFor(connection: JiraConnection | null): string | null {
  if (connection?.status !== 'ACTIVE' || !connection.site || !connection.project) return null;
  const base = httpsUrl(connection.site.url);
  if (!base) return null;
  const url = new URL('/issues/', base);
  url.searchParams.set(
    'jql',
    `project = ${JSON.stringify(connection.project.id)} AND labels = identityhub ORDER BY created DESC`,
  );
  return url.href;
}

/** Start page: report a finding as a Jira issue. */
@Component({
  selector: 'app-home',
  imports: [DatePipe, FormsModule, RouterLink],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly jira = inject(JiraService);
  private readonly findings = inject(FindingsService);

  protected readonly session = this.auth.session;
  protected readonly loggingOut = signal(false);

  protected readonly severities: { value: Severity; label: string }[] = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'critical', label: 'Critical' },
  ];

  /** The Jira connection; null while loading or if it couldn't be loaded. */
  protected readonly connection = signal<JiraConnection | null>(null);
  /** Where issues go, when Jira is ready for it. */
  protected readonly target = computed(() => {
    const c = this.connection();
    return c?.status === 'ACTIVE' && c.site && c.project
      ? { site: c.site, project: c.project }
      : null;
  });
  /** Known not to be ready (loaded, but no usable project). */
  protected readonly notReady = computed(() => this.connection() !== null && !this.target());

  /** Recent tickets: null until first loaded. */
  protected readonly recent = signal<RecentFinding[] | null>(null);
  protected readonly recentLoading = signal(false);
  /** The last load failed (an earlier list, if any, stays and is marked stale). */
  protected readonly recentFailed = signal(false);
  /** A project is selected, whatever the connection's state. */
  protected readonly hasProject = computed(() => {
    const c = this.connection();
    return c !== null && 'project' in c && c.project !== null;
  });
  protected readonly severityLabel = (s: Severity) =>
    this.severities.find((x) => x.value === s)?.label ?? s;
  protected readonly safeUrl = httpsUrl;

  protected title = '';
  protected description = '';
  protected severity: Severity | '' = '';
  protected readonly submitting = signal(false);
  protected readonly outcome = signal<Outcome | null>(null);
  /** After an unknown outcome, sending again needs the user's confirmation. */
  protected readonly needsConfirmation = signal(false);
  protected confirmedNotCreated = false;

  constructor() {
    void this.loadConnection();
    void this.loadRecent();
  }

  /** Loads (or refreshes) the recent tickets; on failure keeps the last list. */
  protected async loadRecent(): Promise<void> {
    if (this.recentLoading()) return;
    this.recentLoading.set(true);
    try {
      this.recent.set(await this.findings.recent());
      this.recentFailed.set(false);
    } catch {
      this.recentFailed.set(true);
    } finally {
      this.recentLoading.set(false);
    }
  }

  protected canSubmit(): boolean {
    return (
      !this.submitting() &&
      !this.notReady() &&
      this.title.trim() !== '' &&
      this.description.trim() !== '' &&
      (!this.needsConfirmation() || this.confirmedNotCreated)
    );
  }

  protected async submit(): Promise<void> {
    if (!this.canSubmit()) return;
    this.submitting.set(true);
    this.outcome.set(null);
    try {
      const finding = await this.findings.create({
        title: this.title,
        description: this.description,
        ...(this.severity ? { severity: this.severity } : {}),
      });
      this.outcome.set({ kind: 'created', finding, url: httpsUrl(finding.jiraIssue.url) });
      this.clearForm();
      void this.loadRecent();
    } catch (error) {
      const failure = classifyFailure(error);
      if (failure.kind === 'unknown') {
        this.outcome.set({
          kind: 'unknown',
          checkUrl: failure.checkUrl ?? checkUrlFor(this.connection()),
        });
        // Keep the input; require a fresh confirmation for the next attempt.
        this.needsConfirmation.set(true);
        this.confirmedNotCreated = false;
      } else if (failure.kind === 'not-saved') {
        this.outcome.set(failure);
        this.clearForm();
      } else {
        // Definitely nothing created: keep the input for another try.
        this.outcome.set(failure);
        this.needsConfirmation.set(false);
      }
    } finally {
      this.submitting.set(false);
    }
  }

  protected async logout(): Promise<void> {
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

  private async loadConnection(): Promise<void> {
    try {
      this.connection.set(await this.jira.getConnection());
    } catch {
      // Unknown state: the form stays usable and the server decides.
      this.connection.set(null);
    }
  }

  private clearForm(): void {
    this.title = '';
    this.description = '';
    this.severity = '';
    this.needsConfirmation.set(false);
    this.confirmedNotCreated = false;
  }
}
