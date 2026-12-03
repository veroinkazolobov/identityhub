import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import type { FindingSeverity } from '../generated/prisma/client';

export const RECENT_LIMIT = 10;

export interface NewFinding {
  id: string;
  organizationId: string;
  createdByUserId: string;
  title: string;
  description: string;
  severity: FindingSeverity | null;
  jiraCloudId: string;
  jiraIssueId: string;
  jiraIssueKey: string;
  jiraIssueUrl: string;
  jiraProjectId: string;
  jiraProjectKey: string;
  jiraProjectName: string;
}

/** All access to Finding; every row carries its organization. */
@Injectable()
export class FindingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The organization's 10 newest findings in one Jira project, newest first
   * (id breaks ties). Only the fields the list shows.
   */
  findRecent(organizationId: string, cloudId: string, projectId: string) {
    return this.prisma.finding.findMany({
      where: { organizationId, jiraCloudId: cloudId, jiraProjectId: projectId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: RECENT_LIMIT,
      select: {
        id: true,
        title: true,
        severity: true,
        createdAt: true,
        jiraIssueKey: true,
        jiraIssueUrl: true,
      },
    });
  }

  /** One INSERT; no transaction (never held open during a Jira call). */
  create(data: NewFinding) {
    return this.prisma.finding.create({ data });
  }
}
