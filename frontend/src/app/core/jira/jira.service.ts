import { HttpClient, HttpParams } from '@angular/common/http';
import { DOCUMENT, Injectable, InjectionToken, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { JiraConnection, JiraProjectSearch } from './jira.models';

/** The only place the browser may be sent to connect Jira. */
export const ATLASSIAN_AUTHORIZE_PREFIX = 'https://auth.atlassian.com/';

/** Leaves the app for another page (replaceable in tests). */
export const EXTERNAL_NAVIGATION = new InjectionToken<(url: string) => void>(
  'EXTERNAL_NAVIGATION',
  {
    providedIn: 'root',
    factory: () => {
      const document = inject(DOCUMENT);
      return (url: string) => document.location.assign(url);
    },
  },
);

/** Thrown when the server returns a consent URL outside Atlassian. */
export class UnexpectedAuthorizeUrlError extends Error {
  constructor() {
    super('Unexpected Jira authorization URL');
    this.name = 'UnexpectedAuthorizeUrlError';
  }
}

/** The organization's Jira connection (all calls are same-origin /api). */
@Injectable({ providedIn: 'root' })
export class JiraService {
  private readonly http = inject(HttpClient);

  getConnection(): Promise<JiraConnection> {
    return firstValueFrom(this.http.get<JiraConnection>('/api/jira/connection'));
  }

  /**
   * Starts "Connect Jira" and returns the Atlassian consent URL. Rejects any
   * other URL, so a compromised or misconfigured server can't use this page
   * to send users elsewhere.
   */
  async startConnect(): Promise<string> {
    const { authorizeUrl } = await firstValueFrom(
      this.http.post<{ authorizeUrl: string }>('/api/jira/oauth/start', null),
    );
    if (
      typeof authorizeUrl !== 'string' ||
      !authorizeUrl.startsWith(ATLASSIAN_AUTHORIZE_PREFIX) ||
      new URL(authorizeUrl).origin !== 'https://auth.atlassian.com'
    ) {
      throw new UnexpectedAuthorizeUrlError();
    }
    return authorizeUrl;
  }

  selectSite(cloudId: string): Promise<JiraConnection> {
    return firstValueFrom(this.http.put<JiraConnection>('/api/jira/connection/site', { cloudId }));
  }

  /** Projects of the connected site the account can create issues in. */
  searchProjects(query: string): Promise<JiraProjectSearch> {
    const params = query.trim() ? new HttpParams().set('query', query.trim()) : undefined;
    return firstValueFrom(this.http.get<JiraProjectSearch>('/api/jira/projects', { params }));
  }

  /** Chooses the organization's project; the server validates it with Jira. */
  selectProject(projectKey: string): Promise<JiraConnection> {
    return firstValueFrom(
      this.http.put<JiraConnection>('/api/jira/connection/project', { projectKey }),
    );
  }

  disconnect(): Promise<void> {
    return firstValueFrom(this.http.delete<void>('/api/jira/connection'));
  }
}
