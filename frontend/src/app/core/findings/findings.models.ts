export type Severity = 'low' | 'medium' | 'high' | 'critical';

/** POST /api/findings. */
export interface NewFinding {
  title: string;
  description: string;
  severity?: Severity;
}

/** A finding stored after Jira created its issue. */
export interface Finding {
  id: string;
  title: string;
  severity: Severity | null;
  createdAt: string;
  jiraIssue: {
    key: string;
    url: string;
    project: { key: string; name: string };
  };
}

/** GET /api/findings: a row of the recent-tickets list. */
export interface RecentFinding {
  id: string;
  title: string;
  severity: Severity | null;
  createdAt: string;
  jiraIssue: { key: string; url: string };
}
