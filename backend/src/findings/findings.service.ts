import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { FindingSeverity } from '../generated/prisma/client';
import { JiraConnectionService } from '../jira/jira-connection.service';
import { JiraIssuesService } from '../jira/jira-issues.service';
import { findingNotSaved } from '../jira/jira.errors';
import { findingIssue } from './finding-issue';
import type { FindingInput, Severity } from './finding.schema';
import { FindingsRepository } from './findings.repository';

/** Who acts: always from the session (or, later, the API key). */
export interface Actor {
  userId: string;
  organizationId: string;
}

export interface FindingView {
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

/** A row of the recent-tickets list: only what the list shows. */
export interface RecentFinding {
  id: string;
  title: string;
  severity: Severity | null;
  createdAt: string;
  jiraIssue: { key: string; url: string };
}

const TO_DB: Record<Severity, FindingSeverity> = {
  low: FindingSeverity.LOW,
  medium: FindingSeverity.MEDIUM,
  high: FindingSeverity.HIGH,
  critical: FindingSeverity.CRITICAL,
};

const FROM_DB = Object.fromEntries(
  Object.entries(TO_DB).map(([api, db]) => [db, api]),
) as Record<FindingSeverity, Severity>;

@Injectable()
export class FindingsService {
  private readonly logger = new Logger(FindingsService.name);

  constructor(
    private readonly jiraIssues: JiraIssuesService,
    private readonly jiraConnection: JiraConnectionService,
    private readonly findings: FindingsRepository,
  ) {}

  /**
   * The 10 newest findings of the actor's organization in its currently
   * selected Jira project; none without a selected project. Read from our
   * database only: findings of earlier projects stay stored, just not listed.
   */
  async listRecent(actor: Actor): Promise<RecentFinding[]> {
    const project = await this.jiraConnection.selectedProject(
      actor.organizationId,
    );
    if (!project) {
      return [];
    }
    const rows = await this.findings.findRecent(
      actor.organizationId,
      project.cloudId,
      project.projectId,
    );
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      severity: row.severity ? FROM_DB[row.severity] : null,
      createdAt: row.createdAt.toISOString(),
      jiraIssue: { key: row.jiraIssueKey, url: row.jiraIssueUrl },
    }));
  }

  /**
   * Creates the Jira issue in the organization's project, then stores the
   * finding. Nothing is stored unless Jira confirmed the issue; the issue is
   * never created twice by this method.
   */
  async create(actor: Actor, input: FindingInput): Promise<FindingView> {
    const id = randomUUID();
    const issue = await this.jiraIssues.create(
      actor.organizationId,
      findingIssue(input),
    );
    let createdAt: Date;
    try {
      ({ createdAt } = await this.findings.create({
        id,
        organizationId: actor.organizationId,
        createdByUserId: actor.userId,
        title: input.title,
        description: input.description,
        severity: input.severity ? TO_DB[input.severity] : null,
        jiraCloudId: issue.cloudId,
        jiraIssueId: issue.id,
        jiraIssueKey: issue.key,
        jiraIssueUrl: issue.url,
        jiraProjectId: issue.project.id,
        jiraProjectKey: issue.project.key,
        jiraProjectName: issue.project.name,
      }));
    } catch (error) {
      // Error type and code only: a database message may quote the values.
      const code = (error as { code?: unknown } | null)?.code;
      this.logger.error(
        `Jira issue ${issue.key} (id ${issue.id}) was created for organization ${actor.organizationId}, but finding ${id} could not be saved (${error instanceof Error ? error.name : typeof error}${typeof code === 'string' ? ` ${code}` : ''}); not retried, the issue is kept`,
      );
      throw findingNotSaved({ key: issue.key, url: issue.url });
    }
    this.logger.log(
      `Finding ${id} created as Jira issue ${issue.key} for organization ${actor.organizationId}`,
    );
    return {
      id,
      title: input.title,
      severity: input.severity ?? null,
      createdAt: createdAt.toISOString(),
      jiraIssue: {
        key: issue.key,
        url: issue.url,
        project: { key: issue.project.key, name: issue.project.name },
      },
    };
  }
}
