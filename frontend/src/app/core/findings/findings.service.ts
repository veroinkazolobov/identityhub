import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { Finding, NewFinding, RecentFinding } from './findings.models';

/** Findings of the signed-in user's organization (same-origin /api). */
@Injectable({ providedIn: 'root' })
export class FindingsService {
  private readonly http = inject(HttpClient);

  /** The 10 newest findings in the organization's selected Jira project. */
  async recent(): Promise<RecentFinding[]> {
    const result = await firstValueFrom(
      this.http.get<{ findings: RecentFinding[] }>('/api/findings'),
    );
    return result.findings;
  }

  /** Creates the Jira issue and stores the finding. Never retried. */
  async create(finding: NewFinding): Promise<Finding> {
    const body: NewFinding = {
      title: finding.title,
      description: finding.description,
      ...(finding.severity ? { severity: finding.severity } : {}),
    };
    const result = await firstValueFrom(
      this.http.post<{ finding: Finding }>('/api/findings', body),
    );
    return result.finding;
  }
}
