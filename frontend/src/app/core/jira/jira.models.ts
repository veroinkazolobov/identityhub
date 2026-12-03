/** A Jira site the organization's Atlassian grant covers. */
export interface JiraSite {
  cloudId: string;
  name: string;
  url: string;
}

/** A Jira project of the connected site. */
export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

/** GET /api/jira/projects. */
export interface JiraProjectSearch {
  projects: JiraProject[];
  /** More matches than listed: type more to narrow the search. */
  hasMore: boolean;
}

/** GET /api/jira/connection. Never contains tokens or account ids. */
export type JiraConnection =
  | { status: 'NOT_CONFIGURED' }
  | { status: 'NOT_CONNECTED' }
  | {
      status: 'ACTIVE' | 'SITE_REQUIRED' | 'NEEDS_RECONNECT';
      site: JiraSite | null;
      sites: JiraSite[];
      /** The organization's project for new issues (null: none chosen yet). */
      project: JiraProject | null;
      connectedBy: { displayName: string };
      connectedAt: string;
    };

/** The `result` the OAuth callback redirects back with. */
export type JiraConnectResult =
  | 'connected'
  | 'choose-site'
  | 'denied'
  | 'expired'
  | 'session-expired'
  | 'account-in-use'
  | 'no-site'
  | 'missing-scope'
  | 'error';
