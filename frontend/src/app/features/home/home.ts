import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormControl, NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { Finding, RecentFinding, Severity } from '../../core/findings/findings.models';
import { FindingsService } from '../../core/findings/findings.service';
import type { JiraConnection } from '../../core/jira/jira.models';
import { JiraService } from '../../core/jira/jira.service';
import { ShortDatePipe } from '../../shared/short-date.pipe';
import { plainText, requiredText, singleLine } from './finding-fields';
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
  imports: [ReactiveFormsModule, RouterLink, ShortDatePipe],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  private readonly jira = inject(JiraService);
  private readonly findings = inject(FindingsService);

  protected readonly severities: { value: Severity; label: string }[] = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'critical', label: 'Critical' },
  ];

  /** The Jira connection; null while loading or if it couldn't be loaded. */
  protected readonly connection = signal<JiraConnection | null>(null);
  /** Until the connection has loaded (or failed to), neither section is shown. */
  protected readonly connectionLoading = signal(true);
  /** Where issues go, when Jira is ready for it. */
  protected readonly target = computed(() => {
    const c = this.connection();
    return c?.status === 'ACTIVE' && c.site && c.project
      ? { site: c.site, project: c.project }
      : null;
  });
  /** Known not to be ready (loaded, but no usable project). */
  protected readonly notReady = computed(() => this.connection() !== null && !this.target());
  /**
   * What the page shows. The form and recent tickets appear only when Jira is
   * ready, or when its state is unknown (the request failed: the server decides).
   */
  protected readonly view = computed(() => {
    if (this.connectionLoading()) return 'loading';
    const c = this.connection();
    if (c === null || this.target()) return 'ready';
    return c.status === 'NOT_CONFIGURED' ? 'not-configured' : 'not-ready';
  });
  /** What the organization must do in the Jira settings first (view 'not-ready'). */
  protected readonly setupStep = computed(() => {
    switch (this.connection()?.status) {
      case 'NEEDS_RECONNECT':
        return 'Jira must be reconnected: Atlassian no longer accepts the stored authorization. Reconnect Jira in';
      case 'SITE_REQUIRED':
        return 'Choose a Jira site and a project in';
      case 'ACTIVE':
        return 'Choose a Jira project in';
      default:
        return 'Connect Jira and choose a project in';
    }
  });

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

  protected readonly form = inject(NonNullableFormBuilder).group({
    title: ['', [requiredText, singleLine]],
    description: ['', [requiredText, plainText]],
    severity: ['' as Severity | ''],
  });
  protected readonly submitting = signal(false);
  protected readonly outcome = signal<Outcome | null>(null);
  /** After an unknown outcome, sending again needs the user's confirmation. */
  protected readonly needsConfirmation = signal(false);
  protected readonly confirmedNotCreated = new FormControl(false, { nonNullable: true });

  private readonly titleInput = viewChild.required<ElementRef<HTMLInputElement>>('titleInput');
  private readonly descriptionInput =
    viewChild.required<ElementRef<HTMLTextAreaElement>>('descriptionInput');
  private readonly confirmInput = viewChild<ElementRef<HTMLInputElement>>('confirmInput');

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
      this.form.valid &&
      (!this.needsConfirmation() || this.confirmedNotCreated.value)
    );
  }

  /**
   * A field's error, once the user has left the field (or tried to submit).
   * Control characters are reported while typing, since nothing else shows them.
   */
  protected fieldError(name: 'title' | 'description'): string | null {
    const control = this.form.controls[name];
    const errors = control.errors;
    if (!errors) return null;
    if (errors['required']) {
      if (!control.touched) return null;
      return name === 'title' ? 'Enter a title.' : 'Enter a description.';
    }
    if (!control.touched && !control.dirty) return null;
    return name === 'title'
      ? 'The title must be a single line without control characters.'
      : 'The description must not contain control characters.';
  }

  /**
   * Why the submit button is disabled, shown next to it from the start, so the
   * form explains itself before the user has touched it. Null when enabled.
   */
  protected submitHint(): string | null {
    if (this.submitting()) return null;
    if (this.notReady()) return 'Connect Jira and choose a project first.';
    const { title, description } = this.form.controls;
    const missing = [
      title.hasError('required') ? 'a title' : null,
      description.hasError('required') ? 'a description' : null,
    ].filter((m) => m !== null);
    if (missing.length) return `Add ${missing.join(' and ')} to create the Jira issue.`;
    if (this.form.invalid) return 'Fix the highlighted field to create the Jira issue.';
    if (this.needsConfirmation() && !this.confirmedNotCreated.value) {
      return 'Confirm that you checked Jira before trying again.';
    }
    return null;
  }

  /**
   * Enter in the title field. With the button disabled the browser would
   * ignore it; here it counts as an attempt, so the user learns what is missing.
   */
  protected onTitleEnter(event: Event): void {
    event.preventDefault();
    void this.submit();
  }

  protected async submit(): Promise<void> {
    if (this.submitting()) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      const first = this.form.controls.title.invalid ? this.titleInput() : this.descriptionInput();
      first.nativeElement.focus();
      return;
    }
    if (this.needsConfirmation() && !this.confirmedNotCreated.value) {
      this.confirmInput()?.nativeElement.focus();
      return;
    }
    if (!this.canSubmit()) return;
    this.submitting.set(true);
    this.outcome.set(null);
    const { title, description, severity } = this.form.getRawValue();
    try {
      const finding = await this.findings.create({
        title,
        description,
        ...(severity ? { severity } : {}),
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
        this.confirmedNotCreated.setValue(false);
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

  private async loadConnection(): Promise<void> {
    try {
      this.connection.set(await this.jira.getConnection());
    } catch {
      // Unknown state: the form stays usable and the server decides.
      this.connection.set(null);
    } finally {
      this.connectionLoading.set(false);
    }
  }

  private clearForm(): void {
    // reset() also makes the fields untouched: no "Enter a title." afterwards.
    this.form.reset();
    this.needsConfirmation.set(false);
    this.confirmedNotCreated.setValue(false);
  }
}
