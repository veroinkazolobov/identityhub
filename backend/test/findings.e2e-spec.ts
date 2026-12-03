import { CapturingLogger } from '@nestjs/testing';
import request from 'supertest';
import { Clock } from '../src/common/clock';
import { FindingsRepository } from '../src/findings/findings.repository';
import { AtlassianOAuthClient } from '../src/jira/atlassian-oauth.client';
import {
  JiraApiClient,
  JiraApiError,
  type JiraProject,
} from '../src/jira/jira-api.client';
import { JiraConnectionRepository } from '../src/jira/jira-connection.repository';
import { JiraTokenCodec } from '../src/jira/jira-token.codec';
import {
  FakeAtlassian,
  FakeClock,
  FakeJiraApi,
  field,
  MINUTE,
  SETTABLE_FIELDS,
  SITE_A,
  SITE_B,
} from './helpers/fake-atlassian';
import {
  createTestApp,
  DEMO_PASSWORD,
  TEST_JIRA_ENV,
  type TestApp,
} from './helpers/test-app';

jest.setTimeout(120_000);

const STORED = {
  accessToken: 'stored-access-token',
  refreshToken: 'stored-refresh-token',
};
const SEC: JiraProject = { id: '10000', key: 'SEC', name: 'Security' };
const OPS: JiraProject = { id: '10001', key: 'OPS', name: 'Operations' };
// Distinctive input, so the log scan can tell whether it was logged.
const TITLE = 'Stale-key-title-SENTINEL';
const DESCRIPTION = 'Unused for 180 days DESC-SENTINEL.\n\nOwner: platform';
const VALID = { title: TITLE, description: DESCRIPTION, severity: 'high' };

const checkUrlOf = (siteUrl: string, projectId: string) =>
  `${siteUrl}/issues/?jql=${new URLSearchParams({
    jql: `project = "${projectId}" AND labels = identityhub ORDER BY created DESC`,
  })
    .toString()
    .slice('jql='.length)}`;

describe('Findings: creating Jira issues', () => {
  let t: TestApp;
  const atlassian = new FakeAtlassian();
  const jira = new FakeJiraApi();
  const clock = new FakeClock();
  const logger = new CapturingLogger();
  const server = () => t.app.getHttpServer();
  const ids: Record<string, string> = {};
  let alice: string;
  let carol: string;

  const signIn = async (email: string) => {
    const res = await request(server())
      .post('/api/auth/login')
      .send({ email, password: DEMO_PASSWORD })
      .expect(200);
    return (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
  };

  /** A stored connection on one site, optionally with a chosen project. */
  async function connect(
    slug: 'acme' | 'globex',
    options: { site?: typeof SITE_A; project?: JiraProject | null } = {},
  ) {
    const site = options.site ?? SITE_A;
    const repository = t.app.get(JiraConnectionRepository);
    await repository.saveConnected({
      organizationId: ids[slug],
      connectedByUserId: ids[`${slug}-user`],
      atlassianAccountId: `account-${slug}`,
      tokensEnc: t.app.get(JiraTokenCodec).encode(ids[slug], STORED),
      accessTokenExpiresAt: new Date(clock.now().getTime() + 60 * MINUTE),
      scopes: ['read:jira-work', 'write:jira-work'],
      sites: [site],
      connectedAt: clock.now(),
    });
    const project = options.project === undefined ? SEC : options.project;
    if (project) {
      await repository.selectProject(
        ids[slug],
        site.cloudId,
        project,
        'type-task',
      );
    }
  }

  const connection = (slug = 'acme') =>
    t.prisma.jiraConnection.findUniqueOrThrow({
      where: { organizationId: ids[slug] },
    });
  const storedAccessToken = async (slug = 'acme') =>
    t.app
      .get(JiraTokenCodec)
      .decode(ids[slug], (await connection(slug)).tokensEnc).accessToken;
  const post = (cookie: string, body: unknown) =>
    request(server())
      .post('/api/findings')
      .set('Cookie', cookie)
      .send(body as object);
  const findings = () => t.prisma.finding.findMany();
  const methods = () => jira.calls.map((c) => c.method);

  beforeAll(async () => {
    t = await createTestApp({
      jira: true,
      override: (b) =>
        b
          .overrideProvider(AtlassianOAuthClient)
          .useValue(atlassian)
          .overrideProvider(JiraApiClient)
          .useValue(jira)
          .overrideProvider(Clock)
          .useValue(clock)
          .setLogger(logger),
    });
    for (const org of await t.prisma.organization.findMany({
      include: { users: { orderBy: { email: 'asc' } } },
    })) {
      ids[org.slug] = org.id;
      ids[`${org.slug}-user`] = org.users[0].id;
    }
    alice = await signIn('alice@acme.test');
    carol = await signIn('carol@globex.test');
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    atlassian.reset();
    jira.reset();
    jira.projects = [SEC, OPS];
    await t.prisma.finding.deleteMany();
    await t.prisma.jiraConnection.deleteMany();
  });

  describe('success', () => {
    it('creates the issue, stores the finding, answers 201', async () => {
      await connect('acme');
      const res = await post(alice, VALID).expect(201);

      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({
        finding: {
          id: expect.any(String),
          title: TITLE,
          severity: 'high',
          createdAt: expect.any(String),
          jiraIssue: {
            key: 'SEC-1',
            url: `${SITE_A.url}/browse/SEC-1`,
            project: { key: 'SEC', name: 'Security' },
          },
        },
      });
      expect(methods()).toEqual(['issueTypeFields', 'createIssue']);
      expect(jira.created).toHaveLength(1);
      const sent = jira.created[0];
      expect(sent.cloudId).toBe(SITE_A.cloudId);
      expect(sent.token).toBe(STORED.accessToken);
      expect(sent.issue).toEqual({
        projectId: SEC.id,
        issueTypeId: 'type-task',
        summary: TITLE,
        labels: ['identityhub', 'severity-high'],
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Severity: ',
                  marks: [{ type: 'strong' }],
                },
                { type: 'text', text: 'High' },
              ],
            },
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Unused for 180 days DESC-SENTINEL.' },
              ],
            },
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Owner: platform' }],
            },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'Reported via IdentityHub',
                  marks: [{ type: 'em' }],
                },
              ],
            },
          ],
        },
      });
      expect(await findings()).toEqual([
        {
          id: res.body.finding.id,
          organizationId: ids.acme,
          createdByUserId: ids['acme-user'],
          title: TITLE,
          description: DESCRIPTION,
          severity: 'HIGH',
          jiraCloudId: SITE_A.cloudId,
          jiraIssueId: '20001',
          jiraIssueKey: 'SEC-1',
          jiraIssueUrl: `${SITE_A.url}/browse/SEC-1`,
          jiraProjectId: SEC.id,
          jiraProjectKey: 'SEC',
          jiraProjectName: 'Security',
          createdAt: new Date(res.body.finding.createdAt),
        },
      ]);
    });

    it('without a severity: only the identityhub label; input is trimmed', async () => {
      await connect('acme');
      const res = await post(alice, {
        title: '  Plain  ',
        description: ' text ',
      }).expect(201);
      expect(res.body.finding.severity).toBeNull();
      expect(jira.created[0].issue.labels).toEqual(['identityhub']);
      expect(jira.created[0].issue.summary).toBe('Plain');
      const [row] = await findings();
      expect(row).toMatchObject({
        title: 'Plain',
        description: 'text',
        severity: null,
      });
    });

    it('the issue URL is built from the stored site and the key', async () => {
      await connect('acme', {
        site: { ...SITE_A, url: 'https://acme.atlassian.net/some/path' },
      });
      jira.createAnswer = () => Promise.resolve({ id: '777', key: 'SEC-777' });
      const res = await post(alice, VALID).expect(201);
      expect(res.body.finding.jiraIssue.url).toBe(
        'https://acme.atlassian.net/browse/SEC-777',
      );
    });

    it('a required field with a default value is fine', async () => {
      await connect('acme');
      jira.createFields.set('type-task', [
        ...SETTABLE_FIELDS,
        field('priority', 'Priority', true, true),
      ]);
      await post(alice, VALID).expect(201);
    });

    it('fields listed without operations are taken as settable', async () => {
      await connect('acme');
      jira.createFields.set(
        'type-task',
        SETTABLE_FIELDS.map((f) => ({ ...f, operations: undefined })),
      );
      await post(alice, VALID).expect(201);
    });
  });

  describe('validation (nothing sent to Jira)', () => {
    it.each([
      ['an empty body', {}],
      ['a missing title', { description: 'd' }],
      ['a blank title', { title: '  ', description: 'd' }],
      ['a 256-character title', { title: 'x'.repeat(256), description: 'd' }],
      ['a multi-line title', { title: 'a\nb', description: 'd' }],
      ['a missing description', { title: 't' }],
      [
        'a 10,001-character description',
        { title: 't', description: 'y'.repeat(10_001) },
      ],
      ['an unknown severity', { title: 't', description: 'd', severity: 'x' }],
      [
        'an organizationId',
        { title: 't', description: 'd', organizationId: 'other' },
      ],
      ['a projectKey', { title: 't', description: 'd', projectKey: 'OPS' }],
    ])('400 for %s', async (_label, body) => {
      await connect('acme');
      await post(alice, body).expect(400);
      expect(jira.calls).toEqual([]);
      expect(await findings()).toEqual([]);
    });

    it('accepts exactly 255 and 10,000 characters', async () => {
      await connect('acme');
      await post(alice, {
        title: 'x'.repeat(255),
        description: 'y'.repeat(10_000),
      }).expect(201);
    });
  });

  describe('authentication', () => {
    it('401 without a session', async () => {
      await connect('acme');
      await request(server()).post('/api/findings').send(VALID).expect(401);
      expect(jira.calls).toEqual([]);
    });

    it('403 for a cross-site request', async () => {
      await connect('acme');
      await post(alice, VALID).set('Sec-Fetch-Site', 'cross-site').expect(403);
      expect(jira.calls).toEqual([]);
      expect(await findings()).toEqual([]);
    });
  });

  describe('preconditions (definite, nothing sent)', () => {
    it.each([
      ['not connected', async () => {}, 'jira_not_connected'],
      [
        'waiting for a reconnect',
        async () => {
          await connect('acme');
          await t.prisma.jiraConnection.updateMany({
            data: { status: 'NEEDS_RECONNECT' },
          });
        },
        'jira_reconnect_required',
      ],
      [
        'without a site',
        async () => {
          await connect('acme', { project: null });
          await t.prisma.jiraConnection.updateMany({
            data: { cloudId: null, siteName: null, siteUrl: null },
          });
        },
        'jira_site_required',
      ],
      [
        'without a project',
        () => connect('acme', { project: null }),
        'jira_project_required',
      ],
    ])('409 when %s', async (_label, arrange, errorCode) => {
      await arrange();
      const res = await post(alice, VALID).expect(409);
      expect(res.body.errorCode).toBe(errorCode);
      expect(jira.calls).toEqual([]);
      expect(await findings()).toEqual([]);
    });
  });

  describe('issue type check before creating (definite)', () => {
    it('the stored issue type is gone: 409, choose the project again', async () => {
      await connect('acme');
      jira.issueTypes.set(SEC.id, [
        { id: 'type-bug', name: 'Bug', subtask: false },
      ]);
      const res = await post(alice, VALID).expect(409);
      expect(res.body.errorCode).toBe('jira_issue_type_unavailable');
      expect(methods()).toEqual(['issueTypeFields']);
      // The stored choice is not silently replaced.
      expect((await connection()).issueTypeId).toBe('type-task');
    });

    it('required fields IdentityHub does not fill: 409 with their names', async () => {
      await connect('acme');
      jira.createFields.set('type-task', [
        ...SETTABLE_FIELDS,
        field('reporter', 'Reporter', true),
        field('customfield_10020', 'Team', true),
        field('components', 'Components', true),
        field('customfield_10030', 'Optional', false),
      ]);
      const res = await post(alice, VALID).expect(409);
      expect(res.body).toEqual({
        statusCode: 409,
        message: 'The Jira project requires fields IdentityHub does not fill',
        errorCode: 'jira_project_requires_fields',
        fields: ['Team', 'Components'],
      });
      expect(methods()).toEqual(['issueTypeFields']);
    });

    it.each([
      ['Labels', ['summary', 'description']],
      ['Description', ['summary', 'labels']],
      ['Description, Labels', ['summary']],
      ['Summary, Description, Labels', []],
    ])(
      'create screen without %s: 409 with the names, no issue sent',
      async (names, present) => {
        await connect('acme');
        jira.createFields.set(
          'type-task',
          SETTABLE_FIELDS.filter((f) => present.includes(f.fieldId)),
        );
        const res = await post(alice, VALID).expect(409);
        expect(res.body).toEqual({
          statusCode: 409,
          message:
            "The Jira project's create screen is missing fields IdentityHub sets",
          errorCode: 'jira_project_fields_unavailable',
          fields: names.split(', '),
        });
        expect(methods()).toEqual(['issueTypeFields']);
        expect(await findings()).toEqual([]);
      },
    );

    it('a field on the screen that cannot be set counts as missing', async () => {
      await connect('acme');
      jira.createFields.set('type-task', [
        field('summary', 'Summary', true),
        field('description', 'Description', false),
        field('labels', 'Labels', false, false, ['add', 'remove']),
      ]);
      const res = await post(alice, VALID).expect(409);
      expect(res.body.errorCode).toBe('jira_project_fields_unavailable');
      expect(res.body.fields).toEqual(['Labels']);
      expect(methods()).toEqual(['issueTypeFields']);
    });

    it('missing fields are reported before required fields we do not fill', async () => {
      await connect('acme');
      jira.createFields.set('type-task', [
        field('summary', 'Summary', true),
        field('customfield_10020', 'Team', true),
      ]);
      const res = await post(alice, VALID).expect(409);
      expect(res.body.errorCode).toBe('jira_project_fields_unavailable');
    });

    it.each([
      [new JiraApiError('forbidden', 403), 403, 'jira_forbidden'],
      [new JiraApiError('not_found', 404), 409, 'jira_issue_type_unavailable'],
      [new JiraApiError('rejected', 400), 409, 'jira_issue_type_unavailable'],
      [new JiraApiError('rate_limited', 429), 503, 'jira_unavailable'],
      [new JiraApiError('unknown_outcome', 503), 503, 'jira_unavailable'],
      [new JiraApiError('unknown_outcome'), 503, 'jira_unavailable'],
      [new JiraApiError('invalid_response'), 502, 'jira_request_failed'],
    ])(
      '%s while checking: %i %s, no issue sent',
      async (error, status, code) => {
        await connect('acme');
        jira.failNext.push(error);
        const res = await post(alice, VALID).expect(status);
        expect(res.body.errorCode).toBe(code);
        expect(methods()).toEqual(['issueTypeFields']);
        expect(await findings()).toEqual([]);
      },
    );
  });

  describe('Jira refuses the issue (definite: sent once, nothing stored)', () => {
    it.each([
      [new JiraApiError('rejected', 400), 502, 'jira_issue_rejected'],
      [
        new JiraApiError('rejected', 400, ['customfield_1']),
        502,
        'jira_issue_rejected',
      ],
      [
        new JiraApiError('rejected', 400, ['issuetype']),
        409,
        'jira_issue_type_unavailable',
      ],
      [
        new JiraApiError('rejected', 400, ['project']),
        409,
        'jira_issue_type_unavailable',
      ],
      [new JiraApiError('rejected', 409), 502, 'jira_issue_rejected'],
      [new JiraApiError('forbidden', 403), 403, 'jira_forbidden'],
      [new JiraApiError('not_found', 404), 409, 'jira_issue_type_unavailable'],
      [new JiraApiError('rate_limited', 429), 503, 'jira_unavailable'],
    ])('%s: %i %s', async (error, status, code) => {
      await connect('acme');
      jira.failCreate.push(error);
      const res = await post(alice, VALID).expect(status);
      expect(res.body.errorCode).toBe(code);
      expect(res.body.checkUrl).toBeUndefined();
      expect(jira.created).toHaveLength(1);
      expect(atlassian.calls.refresh).toEqual([]);
      expect(await findings()).toEqual([]);
    });
  });

  describe('unknown outcome (never retried)', () => {
    it.each([
      ['HTTP 408', new JiraApiError('unknown_outcome', 408)],
      ['HTTP 500', new JiraApiError('unknown_outcome', 500)],
      ['HTTP 502', new JiraApiError('unknown_outcome', 502)],
      ['HTTP 503', new JiraApiError('unknown_outcome', 503)],
      ['a timeout or dropped connection', new JiraApiError('unknown_outcome')],
      ['an unexpected error', new TypeError('boom')],
    ])('%s: 502 with a link to check Jira, sent once', async (_l, error) => {
      await connect('acme');
      jira.failCreate.push(error);
      const res = await post(alice, VALID).expect(502);
      expect(res.body).toEqual({
        statusCode: 502,
        message: 'Jira did not confirm whether the issue was created',
        errorCode: 'jira_issue_outcome_unknown',
        checkUrl: checkUrlOf(SITE_A.url, SEC.id),
      });
      expect(jira.created).toHaveLength(1);
      expect(atlassian.calls.refresh).toEqual([]);
      expect(await storedAccessToken()).toBe(STORED.accessToken);
      expect(await findings()).toEqual([]);
    });

    it('the check link opens the project issues labelled identityhub', async () => {
      await connect('acme');
      jira.failCreate.push(new JiraApiError('unknown_outcome', 504));
      const res = await post(alice, VALID).expect(502);
      const url = new URL(res.body.checkUrl as string);
      expect(url.origin).toBe(SITE_A.url);
      expect(url.pathname).toBe('/issues/');
      expect(url.searchParams.get('jql')).toBe(
        'project = "10000" AND labels = identityhub ORDER BY created DESC',
      );
    });
  });

  describe('Jira 401 on create: one refresh, one retry', () => {
    it('refreshes and sends again once, with the new token', async () => {
      await connect('acme');
      jira.failCreate.push(new JiraApiError('unauthorized', 401));
      const res = await post(alice, VALID).expect(201);
      expect(atlassian.calls.refresh).toEqual([STORED.refreshToken]);
      expect(jira.created).toHaveLength(2);
      const [first, second] = jira.created.map((c) => c.token);
      expect(first).toBe(STORED.accessToken);
      expect(second).toMatch(/^fake-access-token-\d+$/);
      expect(await storedAccessToken()).toBe(second);
      expect(res.body.finding.jiraIssue.key).toBe('SEC-1');
      expect(await findings()).toHaveLength(1);
    });

    it('refused again: 409 jira_reconnect_required, nothing stored', async () => {
      await connect('acme');
      jira.failCreate.push(
        new JiraApiError('unauthorized', 401),
        new JiraApiError('unauthorized', 401),
      );
      const res = await post(alice, VALID).expect(409);
      expect(res.body.errorCode).toBe('jira_reconnect_required');
      expect(jira.created).toHaveLength(2);
      expect((await connection()).status).toBe('NEEDS_RECONNECT');
      expect(await findings()).toEqual([]);
    });

    it('the retry has an unknown outcome: reported as such, no third request', async () => {
      await connect('acme');
      jira.failCreate.push(
        new JiraApiError('unauthorized', 401),
        new JiraApiError('unknown_outcome'),
      );
      const res = await post(alice, VALID).expect(502);
      expect(res.body.errorCode).toBe('jira_issue_outcome_unknown');
      expect(jira.created).toHaveLength(2);
    });

    it('the refresh fails: 503, the issue is not sent again', async () => {
      await connect('acme');
      jira.failCreate.push(new JiraApiError('unauthorized', 401));
      atlassian.refreshQueue.push('server-error');
      const res = await post(alice, VALID).expect(503);
      expect(res.body.errorCode).toBe('jira_unavailable');
      expect(jira.created).toHaveLength(1);
      expect(await findings()).toEqual([]);
    });

    it('a newer token stored meanwhile is used, never overwritten', async () => {
      await connect('acme');
      const NEWER = {
        accessToken: 'newer-access',
        refreshToken: 'newer-refresh',
      };
      let attempt = 0;
      jira.createAnswer = async () => {
        attempt += 1;
        if (attempt === 1) {
          // Another request refreshed while this one was in flight.
          await t.prisma.jiraConnection.updateMany({
            where: { organizationId: ids.acme },
            data: {
              tokensEnc: t.app.get(JiraTokenCodec).encode(ids.acme, NEWER),
            },
          });
          throw new JiraApiError('unauthorized', 401);
        }
        return { id: '1', key: 'SEC-1' };
      };
      await post(alice, VALID).expect(201);
      expect(jira.created.map((c) => c.token)).toEqual([
        STORED.accessToken,
        NEWER.accessToken,
      ]);
      expect(atlassian.calls.refresh).toEqual([]);
      expect(await storedAccessToken()).toBe(NEWER.accessToken);
      expect(
        (await connection()).accessTokenExpiresAt.getTime(),
      ).toBeGreaterThan(clock.now().getTime());
    });
  });

  describe('issue created, finding not saved', () => {
    it('500 finding_not_saved with the issue; not re-created, not deleted', async () => {
      await connect('acme');
      const spy = jest
        .spyOn(t.app.get(FindingsRepository), 'create')
        .mockRejectedValueOnce(
          Object.assign(new Error(`disk full while saving ${TITLE}`), {
            code: 'SQLITE_FULL',
          }),
        );
      try {
        const res = await post(alice, VALID).expect(500);
        expect(res.body).toEqual({
          statusCode: 500,
          message:
            'The Jira issue was created, but IdentityHub could not save the finding',
          errorCode: 'finding_not_saved',
          jiraIssue: { key: 'SEC-1', url: `${SITE_A.url}/browse/SEC-1` },
        });
      } finally {
        spy.mockRestore();
      }
      expect(methods()).toEqual(['issueTypeFields', 'createIssue']);
      expect(await findings()).toEqual([]);
      const errors = JSON.stringify(
        logger.entries.filter((e) => e.level === 'error'),
      );
      expect(errors).toContain('Jira issue SEC-1 (id 20001) was created');
      expect(errors).toContain('SQLITE_FULL');
    });
  });

  describe('tenant isolation', () => {
    it("each organization's finding goes to its own site, project and token", async () => {
      await connect('acme', { site: SITE_A, project: SEC });
      await connect('globex', { site: SITE_B, project: OPS });
      await post(alice, VALID).expect(201);
      const res = await post(carol, { title: 'g', description: 'd' }).expect(
        201,
      );
      expect(res.body.finding.jiraIssue).toEqual({
        key: 'OPS-2',
        url: `${SITE_B.url}/browse/OPS-2`,
        project: { key: 'OPS', name: 'Operations' },
      });
      expect(jira.created.map((c) => [c.cloudId, c.issue.projectId])).toEqual([
        [SITE_A.cloudId, SEC.id],
        [SITE_B.cloudId, OPS.id],
      ]);
      const rows = await t.prisma.finding.findMany({
        orderBy: { title: 'asc' },
      });
      expect(rows.map((r) => [r.organizationId, r.createdByUserId])).toEqual([
        [ids.acme, ids['acme-user']],
        [ids.globex, ids['globex-user']],
      ]);
    });

    it("an organization without Jira can't use another organization's connection", async () => {
      await connect('acme');
      const before = await connection('acme');
      const res = await post(carol, VALID).expect(409);
      expect(res.body.errorCode).toBe('jira_not_connected');
      expect(jira.calls).toEqual([]);
      expect(await connection('acme')).toEqual(before);
      expect(await findings()).toEqual([]);
    });

    it('the database refuses a finding whose creator is in another organization', async () => {
      await expect(
        t.prisma.finding.create({
          data: {
            id: 'f-x',
            organizationId: ids.acme,
            createdByUserId: ids['globex-user'],
            title: 't',
            description: 'd',
            jiraCloudId: 'c',
            jiraIssueId: '1',
            jiraIssueKey: 'SEC-1',
            jiraIssueUrl: 'https://x/browse/SEC-1',
            jiraProjectId: '1',
            jiraProjectKey: 'SEC',
            jiraProjectName: 'S',
          },
        }),
      ).rejects.toThrow();
    });
  });

  it('logs no tokens, secrets or finding text (runs last)', () => {
    const log = JSON.stringify(logger.entries);
    expect(log).toContain('created as Jira issue SEC-1');
    expect(log).toContain('the issue may exist, not retried');
    for (const secret of [
      STORED.accessToken,
      STORED.refreshToken,
      'fake-access-token',
      'fake-refresh-token',
      'newer-access',
      'v1.',
      TEST_JIRA_ENV.JIRA_CLIENT_SECRET,
      TEST_JIRA_ENV.JIRA_TOKEN_ENCRYPTION_KEY,
      'SENTINEL',
    ]) {
      expect(log).not.toContain(secret);
    }
  });
});
