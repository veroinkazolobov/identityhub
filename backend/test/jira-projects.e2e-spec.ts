import { CapturingLogger } from '@nestjs/testing';
import request from 'supertest';
import { Clock } from '../src/common/clock';
import { AtlassianOAuthClient } from '../src/jira/atlassian-oauth.client';
import { JiraApiClient, JiraApiError } from '../src/jira/jira-api.client';
import { JiraConnectionRepository } from '../src/jira/jira-connection.repository';
import { JiraTokenCodec } from '../src/jira/jira-token.codec';
import { JiraTokenService } from '../src/jira/jira-token.service';
import {
  FakeAtlassian,
  FakeClock,
  FakeJiraApi,
  MINUTE,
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
const SEC = { id: '10000', key: 'SEC', name: 'Security' };
const OPS = { id: '10001', key: 'OPS', name: 'Operations' };

describe('Jira projects (search, select, clear)', () => {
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

  /** A stored connection, as a successful consent would leave it. */
  async function connect(
    slug: 'acme' | 'globex',
    options: { sites?: (typeof SITE_A)[]; account?: string } = {},
  ) {
    const sites = options.sites ?? [SITE_A];
    await t.app.get(JiraConnectionRepository).saveConnected({
      organizationId: ids[slug],
      connectedByUserId: ids[`${slug}-user`],
      atlassianAccountId: options.account ?? `account-${slug}`,
      tokensEnc: t.app.get(JiraTokenCodec).encode(ids[slug], STORED),
      accessTokenExpiresAt: new Date(clock.now().getTime() + 60 * MINUTE),
      scopes: ['read:jira-work'],
      sites,
      connectedAt: clock.now(),
    });
  }

  const row = (slug = 'acme') =>
    t.prisma.jiraConnection.findUniqueOrThrow({
      where: { organizationId: ids[slug] },
    });
  const search = (cookie: string, query?: string | string[]) => {
    const r = request(server()).get('/api/jira/projects').set('Cookie', cookie);
    return query === undefined ? r : r.query({ query });
  };
  const select = (cookie: string, body: unknown) =>
    request(server())
      .put('/api/jira/connection/project')
      .set('Cookie', cookie)
      .send(body as object);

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
    await t.prisma.jiraConnection.deleteMany();
  });

  describe('preconditions', () => {
    it('401 without a session', async () => {
      await request(server()).get('/api/jira/projects').expect(401);
      await request(server())
        .put('/api/jira/connection/project')
        .send({ projectKey: 'SEC' })
        .expect(401);
    });

    it('409 jira_not_connected', async () => {
      const res = await search(alice).expect(409);
      expect(res.body.errorCode).toBe('jira_not_connected');
      await select(alice, { projectKey: 'SEC' }).expect(409);
      expect(jira.calls).toEqual([]);
    });

    it('409 jira_site_required while no site is chosen', async () => {
      await connect('acme', { sites: [SITE_A, SITE_B] });
      const res = await search(alice).expect(409);
      expect(res.body.errorCode).toBe('jira_site_required');
      expect(jira.calls).toEqual([]);
    });

    it('409 jira_reconnect_required', async () => {
      await connect('acme');
      await t.prisma.jiraConnection.updateMany({
        data: { status: 'NEEDS_RECONNECT' },
      });
      const res = await select(alice, { projectKey: 'SEC' }).expect(409);
      expect(res.body.errorCode).toBe('jira_reconnect_required');
      expect(jira.calls).toEqual([]);
    });
  });

  describe('GET /api/jira/projects', () => {
    it("lists the connected site's projects with the stored token", async () => {
      await connect('acme');
      const res = await search(alice).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body).toEqual({ projects: [SEC, OPS], hasMore: false });
      expect(jira.calls).toEqual([
        {
          method: 'searchProjects',
          token: STORED.accessToken,
          cloudId: SITE_A.cloudId,
        },
      ]);
    });

    it('passes the search text', async () => {
      await connect('acme');
      const res = await search(alice, ' oper ').expect(200);
      expect(res.body.projects).toEqual([OPS]);
    });

    it.each([
      ['too long', 'x'.repeat(101)],
      ['repeated', ['a', 'b']],
    ])('400 for a query that is %s', async (_label, query) => {
      await connect('acme');
      await search(alice, query).expect(400);
      expect(jira.calls).toEqual([]);
    });
  });

  describe('PUT /api/jira/connection/project', () => {
    it('normalizes the key, validates it with Jira and stores it', async () => {
      await connect('acme');
      const res = await select(alice, { projectKey: '  sec ' }).expect(200);
      expect(res.body).toMatchObject({ status: 'ACTIVE', project: SEC });
      expect(await row()).toMatchObject({
        projectId: SEC.id,
        projectKey: 'SEC',
        projectName: 'Security',
        issueTypeId: 'type-task',
      });
      expect(jira.calls.map((c) => [c.method, c.cloudId])).toEqual([
        ['getProject', SITE_A.cloudId],
        ['creatableIssueTypes', SITE_A.cloudId],
      ]);
      // Every user of the organization sees the same selection.
      const bob = await signIn('bob@acme.test');
      const view = await request(server())
        .get('/api/jira/connection')
        .set('Cookie', bob)
        .expect(200);
      expect(view.body.project).toEqual(SEC);
    });

    it('prefers the Task issue type, else the first non-subtask', async () => {
      await connect('acme');
      jira.issueTypes.set(SEC.id, [
        { id: 'sub', name: 'Sub-task', subtask: true },
        { id: 'bug', name: 'Bug', subtask: false },
        { id: 'task', name: 'Task', subtask: false },
      ]);
      jira.issueTypes.set(OPS.id, [
        { id: 'sub', name: 'Sub-task', subtask: true },
        { id: 'story', name: 'Story', subtask: false },
      ]);
      await select(alice, { projectKey: 'SEC' }).expect(200);
      expect((await row()).issueTypeId).toBe('task');
      await select(alice, { projectKey: 'OPS' }).expect(200);
      expect((await row()).issueTypeId).toBe('story');
    });

    it('400 jira_project_not_creatable when only sub-tasks can be created', async () => {
      await connect('acme');
      jira.issueTypes.set(SEC.id, [{ id: 's', name: 'Sub', subtask: true }]);
      const res = await select(alice, { projectKey: 'SEC' }).expect(400);
      expect(res.body.errorCode).toBe('jira_project_not_creatable');
      expect((await row()).projectKey).toBeNull();
    });

    it('400 jira_project_not_found for a key Jira does not know', async () => {
      await connect('acme');
      const res = await select(alice, { projectKey: 'NOPE' }).expect(400);
      expect(res.body.errorCode).toBe('jira_project_not_found');
      expect((await row()).projectKey).toBeNull();
    });

    it.each([
      ['an invalid key', { projectKey: 'A-B' }],
      ['a dot-dot key', { projectKey: '..' }],
      ['no key', {}],
      ['a site', { projectKey: 'SEC', cloudId: SITE_B.cloudId }],
      ['an organization', { projectKey: 'SEC', organizationId: 'other' }],
      ['a Jira URL', { projectKey: 'SEC', url: 'https://evil.example' }],
    ])('400 for a body with %s, without calling Jira', async (_l, body) => {
      await connect('acme');
      await select(alice, body).expect(400);
      expect(jira.calls).toEqual([]);
    });
  });

  describe('Jira errors (no automatic retries)', () => {
    it.each([
      [new JiraApiError('forbidden', 403), 403, 'jira_forbidden'],
      [new JiraApiError('not_found', 404), 409, 'jira_site_unavailable'],
      [new JiraApiError('rate_limited', 429), 503, 'jira_unavailable'],
      [new JiraApiError('unknown_outcome', 502), 503, 'jira_unavailable'],
      [new JiraApiError('unknown_outcome'), 503, 'jira_unavailable'],
      [new JiraApiError('rejected', 400), 502, 'jira_request_failed'],
      [new JiraApiError('invalid_response'), 502, 'jira_request_failed'],
    ])('search: %s → %i %s', async (error, status, errorCode) => {
      await connect('acme');
      jira.failNext.push(error);
      const res = await search(alice).expect(status);
      expect(res.body.errorCode).toBe(errorCode);
      expect(JSON.stringify(res.body)).not.toMatch(/HTTP|stored-/);
      expect(jira.calls).toHaveLength(1);
      expect((await row()).status).toBe('ACTIVE');
    });

    it('select: 403 on the issue types → 403 jira_forbidden, nothing stored', async () => {
      await connect('acme');
      jira.failNext.push(); // getProject succeeds
      jira.beforeIssueTypes = () => {
        jira.failNext.push(new JiraApiError('forbidden', 403));
        return Promise.resolve();
      };
      const res = await select(alice, { projectKey: 'SEC' }).expect(403);
      expect(res.body.errorCode).toBe('jira_forbidden');
      expect((await row()).projectKey).toBeNull();
    });
  });

  describe('Jira 401: deliberate refresh, one retry for reads', () => {
    it('refreshes a not-yet-expired token and retries once with the new one', async () => {
      await connect('acme');
      jira.failNext.push(new JiraApiError('unauthorized', 401));
      const res = await search(alice).expect(200);
      expect(res.body.projects).toEqual([SEC, OPS]);
      expect(atlassian.calls.refresh).toEqual([STORED.refreshToken]);
      const [first, second] = jira.calls.map((c) => c.token);
      expect(first).toBe(STORED.accessToken);
      expect(second).toMatch(/^fake-access-token-\d+$/);
      expect(
        t.app.get(JiraTokenCodec).decode(ids.acme, (await row()).tokensEnc)
          .accessToken,
      ).toBe(second);
      expect((await row()).status).toBe('ACTIVE');
    });

    it('a refreshed token refused too: NEEDS_RECONNECT, 409', async () => {
      await connect('acme');
      jira.failNext.push(
        new JiraApiError('unauthorized', 401),
        new JiraApiError('unauthorized', 401),
      );
      const res = await search(alice).expect(409);
      expect(res.body.errorCode).toBe('jira_reconnect_required');
      expect(jira.calls).toHaveLength(2);
      expect(atlassian.calls.refresh).toHaveLength(1);
      expect((await row()).status).toBe('NEEDS_RECONNECT');
    });

    it('the refresh after a 401 fails: no second Jira call', async () => {
      await connect('acme');
      jira.failNext.push(new JiraApiError('unauthorized', 401));
      atlassian.refreshQueue.push('invalid_grant');
      const res = await search(alice).expect(409);
      expect(res.body.errorCode).toBe('jira_reconnect_required');
      expect(jira.calls).toHaveLength(1);
    });

    it('marking a rejected token never touches a newer stored token', async () => {
      await connect('acme');
      const before = await row();
      const tokens = t.app.get(JiraTokenService);
      await expect(
        tokens.markAccessTokenRejected(ids.acme, 'an-older-access-token'),
      ).resolves.toBe(false);
      expect(await row()).toEqual(before);
      await expect(
        tokens.markAccessTokenRejected(ids.acme, STORED.accessToken),
      ).resolves.toBe(true);
      expect((await row()).accessTokenExpiresAt).toEqual(clock.now());
    });

    it('without the read retry (as for creating issues): 503, the next request refreshes', async () => {
      await connect('acme');
      const tokens = t.app.get(JiraTokenService);
      const used: string[] = [];
      await expect(
        tokens.withAccessToken(
          ids.acme,
          (token) => {
            used.push(token);
            return Promise.reject(new JiraApiError('unauthorized', 401));
          },
          { retryOnUnauthorized: false },
        ),
      ).rejects.toMatchObject({ status: 503 });
      expect(used).toEqual([STORED.accessToken]);
      expect(atlassian.calls.refresh).toEqual([]);
      await expect(tokens.getAccessToken(ids.acme)).resolves.toMatch(
        /^fake-access-token-/,
      );
      expect(atlassian.calls.refresh).toHaveLength(1);
    });
  });

  describe('when the site or connection changes', () => {
    beforeEach(async () => {
      await connect('acme', { sites: [SITE_A, SITE_B] });
      await t.app.get(JiraConnectionRepository).selectSite(ids.acme, SITE_A);
      await select(alice, { projectKey: 'SEC' }).expect(200);
    });

    const putSite = (cloudId: string) =>
      request(server())
        .put('/api/jira/connection/site')
        .set('Cookie', alice)
        .send({ cloudId })
        .expect(200);

    it('choosing the same site keeps the project', async () => {
      const res = await putSite(SITE_A.cloudId);
      expect(res.body.project).toEqual(SEC);
    });

    it('choosing another site clears the project', async () => {
      const res = await putSite(SITE_B.cloudId);
      expect(res.body).toMatchObject({ site: SITE_B, project: null });
      expect(await row()).toMatchObject({
        projectId: null,
        projectKey: null,
        projectName: null,
        issueTypeId: null,
      });
    });

    it('reconnecting keeps the project on the same site, clears it on another', async () => {
      await connect('acme', { sites: [SITE_A] });
      expect((await row()).projectKey).toBe('SEC');
      await connect('acme', { sites: [SITE_B] });
      expect(await row()).toMatchObject({
        cloudId: SITE_B.cloudId,
        projectKey: null,
      });
    });

    it('disconnecting removes it with the connection', async () => {
      await request(server())
        .delete('/api/jira/connection')
        .set('Cookie', alice)
        .expect(204);
      await search(alice).expect(409);
    });

    it('a site change while validating: 409, nothing stored for the old site', async () => {
      jira.beforeIssueTypes = async () => {
        await t.app.get(JiraConnectionRepository).selectSite(ids.acme, SITE_B);
      };
      const res = await select(alice, { projectKey: 'OPS' }).expect(409);
      expect(res.body.errorCode).toBe('jira_connection_changed');
      expect(await row()).toMatchObject({
        cloudId: SITE_B.cloudId,
        projectKey: null,
      });
    });
  });

  describe('isolation between organizations', () => {
    it("another organization can't list or change Acme's projects", async () => {
      await connect('acme');
      await select(alice, { projectKey: 'SEC' }).expect(200);
      jira.calls.length = 0;
      await search(carol).expect(409);
      await select(carol, { projectKey: 'OPS' }).expect(409);
      expect(jira.calls).toEqual([]);
      expect((await row()).projectKey).toBe('SEC');
    });

    it("each organization's calls use its own site, token and selection", async () => {
      await connect('acme', { sites: [SITE_A] });
      await connect('globex', { sites: [SITE_B] });
      await select(alice, { projectKey: 'SEC' }).expect(200);
      await select(carol, { projectKey: 'OPS' }).expect(200);
      expect(jira.calls.map((c) => c.cloudId)).toEqual([
        SITE_A.cloudId,
        SITE_A.cloudId,
        SITE_B.cloudId,
        SITE_B.cloudId,
      ]);
      expect((await row('acme')).projectKey).toBe('SEC');
      expect((await row('globex')).projectKey).toBe('OPS');
    });
  });

  it('logs no tokens or secrets (runs last)', () => {
    const log = JSON.stringify(logger.entries);
    expect(log).toContain('Jira project SEC selected');
    expect(log).toContain('HTTP 401');
    for (const secret of [
      'stored-access-token',
      'stored-refresh-token',
      'fake-access-token',
      'fake-refresh-token',
      'v1.',
      TEST_JIRA_ENV.JIRA_CLIENT_SECRET,
      TEST_JIRA_ENV.JIRA_TOKEN_ENCRYPTION_KEY,
    ]) {
      expect(log).not.toContain(secret);
    }
  });
});
