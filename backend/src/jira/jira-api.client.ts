import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ATLASSIAN_API_BASE } from './atlassian-oauth.client';

const TIMEOUT_MS = 10_000;
const PAGE_SIZE = 50;

/**
 * Why a Jira REST call failed. Carries no response body, token or URL.
 * - `unauthorized` (401): the access token was not accepted. Nothing was done.
 * - `forbidden` (403): the connected account lacks a Jira permission.
 * - `not_found` (404): the site, project or resource doesn't exist or isn't
 *   visible to the connected account.
 * - `rejected` (other 4xx): Jira refused the request as invalid.
 * - `rate_limited` (429): refused before processing.
 * - `unknown_outcome` (408, 5xx, timeout, network): may have been processed.
 * - `invalid_response`: a 2xx whose body is not the documented shape.
 */
export type JiraApiErrorKind =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'rate_limited'
  | 'unknown_outcome'
  | 'invalid_response';

export class JiraApiError extends Error {
  constructor(
    readonly kind: JiraApiErrorKind,
    readonly status?: number,
    /** For a 400: the names of the fields Jira refused (never its messages). */
    readonly fields: string[] = [],
  ) {
    super(
      `Jira request failed: ${kind}${status ? ` (HTTP ${status})` : ''}${fields.length ? ` [fields: ${fields.join(', ')}]` : ''}`,
    );
    this.name = 'JiraApiError';
  }
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

export interface JiraIssueType {
  id: string;
  name: string;
  subtask: boolean;
}

/** A field of an issue type's create screen. */
export interface JiraCreateField {
  fieldId: string;
  name: string;
  required: boolean;
  hasDefaultValue: boolean;
  /** How the field can be set (e.g. "set", "add"); absent if Jira omits it. */
  operations?: string[];
}

/** An Atlassian Document Format node (Jira API v3 rich text). */
export interface AdfNode {
  type: string;
  text?: string;
  marks?: { type: string }[];
  content?: AdfNode[];
}

/** An Atlassian Document Format document. */
export interface AdfDocument {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

/** The fields IdentityHub sets on a new issue. */
export interface NewJiraIssue {
  projectId: string;
  issueTypeId: string;
  summary: string;
  description: AdfDocument;
  labels: string[];
}

/** What Jira confirmed: the new issue's id and key. */
export interface CreatedJiraIssue {
  id: string;
  key: string;
}

const project = z.object({
  id: z.string().min(1).max(64),
  key: z.string().min(1).max(255),
  name: z.string().max(255),
});

const projectSearch = z.object({
  values: z.array(project),
  isLast: z.boolean().optional(),
});

const issueType = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(255),
  subtask: z.boolean(),
});

// Jira documents `issueTypes`; some responses page them as `values`.
const issueTypesPage = z
  .object({
    issueTypes: z.array(issueType).optional(),
    values: z.array(issueType).optional(),
  })
  .refine((page) => page.issueTypes ?? page.values);

const createField = z.object({
  fieldId: z.string().min(1).max(255),
  name: z.string().max(255),
  required: z.boolean(),
  hasDefaultValue: z.boolean().optional(),
  operations: z.array(z.string().max(64)).max(20).optional(),
});

// Jira documents `fields` (and `results` in its schema); paged responses may
// call them `values`. `total`, `startAt` and `maxResults` page the list.
const createFieldsPage = z
  .object({
    fields: z.array(createField).optional(),
    results: z.array(createField).optional(),
    values: z.array(createField).optional(),
    total: z.number().int().nonnegative().optional(),
    maxResults: z.number().int().positive().optional(),
  })
  .refine((page) => page.fields ?? page.results ?? page.values);

/** Jira's largest page of create-screen fields. */
const CREATE_FIELDS_PAGE_SIZE = 200;
/** No create screen has this many fields: a longer list is not believed. */
const CREATE_FIELDS_MAX_PAGES = 5;

const createdIssue = z.object({
  id: z.string().regex(/^\d{1,32}$/),
  key: z
    .string()
    .max(255)
    .regex(/^[\p{L}\p{N}_]+-\d{1,32}$/u),
});

// A 400's body: { errorMessages: [...], errors: { <field>: <message> } }.
const rejection = z.object({ errors: z.record(z.string(), z.unknown()) });
const FIELD_NAME = /^[\w.-]{1,100}$/;

/**
 * Jira Cloud REST API v3 through Atlassian's gateway, for one site:
 * https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/...
 * The cloudId always comes from the stored connection, never from a client.
 * No retries here: callers decide what is safe to repeat.
 */
@Injectable()
export class JiraApiClient {
  /** Projects the connected account can create issues in, by name. */
  async searchProjects(
    accessToken: string,
    cloudId: string,
    query: string,
  ): Promise<{ projects: JiraProject[]; hasMore: boolean }> {
    const params = new URLSearchParams({
      action: 'create',
      orderBy: 'name',
      maxResults: String(PAGE_SIZE),
    });
    if (query) {
      params.set('query', query);
    }
    const body = await this.get(
      accessToken,
      cloudId,
      `project/search?${params.toString()}`,
    );
    const page = parse(projectSearch, body);
    return {
      projects: page.values.map(({ id, key, name }) => ({ id, key, name })),
      hasMore: page.isLast === false,
    };
  }

  /** One project by key (already normalized by the caller). */
  async getProject(
    accessToken: string,
    cloudId: string,
    key: string,
  ): Promise<JiraProject> {
    const body = await this.get(
      accessToken,
      cloudId,
      `project/${encodeURIComponent(key)}`,
    );
    const { id, key: projectKey, name } = parse(project, body);
    return { id, key: projectKey, name };
  }

  /** Issue types the connected account can create in the project. */
  async creatableIssueTypes(
    accessToken: string,
    cloudId: string,
    projectId: string,
  ): Promise<JiraIssueType[]> {
    const body = await this.get(
      accessToken,
      cloudId,
      `issue/createmeta/${encodeURIComponent(projectId)}/issuetypes?maxResults=200`,
    );
    const page = parse(issueTypesPage, body);
    return (page.issueTypes ?? page.values ?? []).map(
      ({ id, name, subtask }) => ({ id, name, subtask }),
    );
  }

  /**
   * All create-screen fields of one issue type of the project, every page
   * of them: a field missing from the list is then really not on the screen.
   * A list that doesn't come to an end is an `invalid_response`.
   */
  async issueTypeFields(
    accessToken: string,
    cloudId: string,
    projectId: string,
    issueTypeId: string,
  ): Promise<JiraCreateField[]> {
    const fields: JiraCreateField[] = [];
    for (let page = 0; page < CREATE_FIELDS_MAX_PAGES; page += 1) {
      const params = new URLSearchParams({
        maxResults: String(CREATE_FIELDS_PAGE_SIZE),
      });
      if (fields.length > 0) {
        params.set('startAt', String(fields.length));
      }
      const body = parse(
        createFieldsPage,
        await this.get(
          accessToken,
          cloudId,
          `issue/createmeta/${encodeURIComponent(projectId)}/issuetypes/${encodeURIComponent(issueTypeId)}?${params.toString()}`,
        ),
      );
      const items = body.fields ?? body.results ?? body.values ?? [];
      fields.push(
        ...items.map((f) => ({
          fieldId: f.fieldId,
          name: f.name,
          required: f.required,
          hasDefaultValue: f.hasDefaultValue ?? false,
          ...(f.operations ? { operations: f.operations } : {}),
        })),
      );
      // The last page: nothing more, all of `total` read, or (without a
      // total) a page shorter than the page size Jira used.
      const last =
        items.length === 0 ||
        (body.total !== undefined
          ? fields.length >= body.total
          : items.length < (body.maxResults ?? CREATE_FIELDS_PAGE_SIZE));
      if (last) {
        return fields;
      }
    }
    throw new JiraApiError('invalid_response');
  }

  /**
   * Creates one issue. Sent exactly once: a caller must never repeat it
   * after an `unknown_outcome`, which includes a 2xx without a usable id and
   * key (Jira may have created the issue).
   */
  async createIssue(
    accessToken: string,
    cloudId: string,
    issue: NewJiraIssue,
  ): Promise<CreatedJiraIssue> {
    const body = await this.request(accessToken, cloudId, 'issue', {
      fields: {
        project: { id: issue.projectId },
        issuetype: { id: issue.issueTypeId },
        summary: issue.summary,
        description: issue.description,
        labels: issue.labels,
      },
    });
    const result = createdIssue.safeParse(body);
    if (!result.success) {
      throw new JiraApiError('unknown_outcome');
    }
    return { id: result.data.id, key: result.data.key };
  }

  private get(
    accessToken: string,
    cloudId: string,
    path: string,
  ): Promise<unknown> {
    return this.request(accessToken, cloudId, path);
  }

  /** GET, or POST with a JSON body. */
  private async request(
    accessToken: string,
    cloudId: string,
    path: string,
    json?: unknown,
  ): Promise<unknown> {
    const base = `${ATLASSIAN_API_BASE}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/`;
    // Values are URL-encoded into single segments; "." or ".." would still
    // be resolved by the URL parser, so they never get this far.
    const segments = path.split('?')[0].split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..')) {
      throw new JiraApiError('rejected');
    }
    const url = new URL(path, base);
    if (!url.href.startsWith(base)) {
      throw new JiraApiError('rejected');
    }
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(url, {
        ...(json === undefined
          ? {}
          : { method: 'POST', body: JSON.stringify(json) }),
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await response.text();
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        body = undefined;
      }
    } catch {
      throw new JiraApiError('unknown_outcome');
    }
    if (response.ok) {
      return body;
    }
    const kind = kindOf(response.status);
    throw new JiraApiError(
      kind,
      response.status,
      response.status === 400 ? refusedFields(body) : [],
    );
  }
}

function kindOf(status: number): JiraApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status === 408 || status >= 500) return 'unknown_outcome';
  return 'rejected';
}

/** The field names of a 400's `errors`; anything odd-looking is dropped. */
function refusedFields(body: unknown): string[] {
  const result = rejection.safeParse(body);
  return result.success
    ? Object.keys(result.data.errors)
        .filter((name) => FIELD_NAME.test(name))
        .slice(0, 20)
    : [];
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new JiraApiError('invalid_response');
  }
  return result.data;
}
