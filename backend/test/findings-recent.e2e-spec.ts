import request from 'supertest';
import { Clock } from '../src/common/clock';
import { AtlassianOAuthClient } from '../src/jira/atlassian-oauth.client';
import { JiraApiClient, type JiraProject } from '../src/jira/jira-api.client';
import { JiraConnectionRepository } from '../src/jira/jira-connection.repository';
import { JiraTokenCodec } from '../src/jira/jira-token.codec';
import {
  FakeAtlassian,
  FakeClock,
  FakeJiraApi,
  MINUTE,
  SITE_A,
  SITE_B,
} from './helpers/fake-atlassian';
import { createTestApp, DEMO_PASSWORD, type TestApp } from './helpers/test-app';

jest.setTimeout(120_000);

const SEC: JiraProject = { id: '10000', key: 'SEC', name: 'Security' };
const OPS: JiraProject = { id: '10001', key: 'OPS', name: 'Operations' };
const T0 = Date.parse('2026-12-03T10:00:00.000Z');

describe('Findings: recent tickets', () => {
  let t: TestApp;
  const atlassian = new FakeAtlassian();
  const jira = new FakeJiraApi();
  const clock = new FakeClock();
  const server = () => t.app.getHttpServer();
  const ids: Record<string, string> = {};
  let alice: string;
  let bob: string;
  let carol: string;
  let counter = 0;

  const signIn = async (email: string) => {
    const res = await request(server())
      .post('/api/auth/login')
      .send({ email, password: DEMO_PASSWORD })
      .expect(200);
    return (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
  };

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
      tokensEnc: t.app
        .get(JiraTokenCodec)
        .encode(ids[slug], { accessToken: 'a', refreshToken: 'r' }),
      accessTokenExpiresAt: new Date(clock.now().getTime() + 60 * MINUTE),
      scopes: ['read:jira-work', 'write:jira-work'],
      sites: [site],
      connectedAt: clock.now(),
    });
    const project = options.project === undefined ? SEC : options.project;
    if (project) {
      await selectProject(slug, site, project);
    }
  }
  const selectProject = (
    slug: string,
    site: typeof SITE_A,
    project: JiraProject,
  ) =>
    t.app
      .get(JiraConnectionRepository)
      .selectProject(ids[slug], site.cloudId, project, 'type-task');

  /** A stored finding, as a successful create would leave it. */
  async function finding(
    slug: 'acme' | 'globex',
    options: {
      title?: string;
      minutes?: number;
      project?: JiraProject;
      site?: typeof SITE_A;
      severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | null;
      id?: string;
    } = {},
  ) {
    counter += 1;
    const project = options.project ?? SEC;
    const site = options.site ?? SITE_A;
    const key = `${project.key}-${counter}`;
    return t.prisma.finding.create({
      data: {
        id: options.id ?? `finding-${String(counter).padStart(4, '0')}`,
        organizationId: ids[slug],
        createdByUserId: ids[`${slug}-user`],
        title: options.title ?? `${slug} finding ${counter}`,
        description: 'secret description text',
        severity: options.severity === undefined ? 'HIGH' : options.severity,
        jiraCloudId: site.cloudId,
        jiraIssueId: String(20000 + counter),
        jiraIssueKey: key,
        jiraIssueUrl: `${site.url}/browse/${key}`,
        jiraProjectId: project.id,
        jiraProjectKey: project.key,
        jiraProjectName: project.name,
        createdAt: new Date(T0 + (options.minutes ?? counter) * MINUTE),
      },
    });
  }

  const list = async (cookie: string, query?: Record<string, string>) => {
    const res = await request(server())
      .get('/api/findings')
      .query(query ?? {})
      .set('Cookie', cookie)
      .expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return res.body.findings as {
      id: string;
      title: string;
      jiraIssue: { key: string };
    }[];
  };
  const titles = async (cookie: string) =>
    (await list(cookie)).map((f) => f.title);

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
          .useValue(clock),
    });
    for (const org of await t.prisma.organization.findMany({
      include: { users: { orderBy: { email: 'asc' } } },
    })) {
      ids[org.slug] = org.id;
      ids[`${org.slug}-user`] = org.users[0].id;
      ids[`${org.slug}-user2`] = org.users[1].id;
    }
    alice = await signIn('alice@acme.test');
    bob = await signIn('bob@acme.test');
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

  it('401 without a session', async () => {
    await request(server()).get('/api/findings').expect(401);
  });

  it('empty without a Jira connection', async () => {
    await connect('acme');
    await finding('acme');
    await t.prisma.jiraConnection.deleteMany();
    expect(await list(alice)).toEqual([]);
  });

  it('empty while no project is selected (stored findings untouched)', async () => {
    await connect('acme', { project: null });
    await finding('acme');
    expect(await list(alice)).toEqual([]);
    await expect(t.prisma.finding.count()).resolves.toBe(1);
  });

  it('the 10 newest, newest first, with only the fields the list shows', async () => {
    await connect('acme');
    for (let i = 1; i <= 12; i += 1) {
      await finding('acme', {
        title: `F${i}`,
        minutes: i,
        severity: i === 12 ? null : 'CRITICAL',
      });
    }
    const items = await list(alice);
    expect(items.map((f) => f.title)).toEqual([
      'F12',
      'F11',
      'F10',
      'F9',
      'F8',
      'F7',
      'F6',
      'F5',
      'F4',
      'F3',
    ]);
    const [newest] = await t.prisma.finding.findMany({
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    expect(items[0]).toEqual({
      id: newest.id,
      title: 'F12',
      severity: null,
      createdAt: newest.createdAt.toISOString(),
      jiraIssue: { key: newest.jiraIssueKey, url: newest.jiraIssueUrl },
    });
    expect((items[1] as unknown as { severity: string }).severity).toBe(
      'critical',
    );
    const body = JSON.stringify(items);
    for (const hidden of [
      'secret description text',
      ids.acme,
      ids['acme-user'],
      'jiraCloudId',
      SITE_A.cloudId,
    ]) {
      expect(body).not.toContain(hidden);
    }
  });

  it('equal timestamps come back in a stable order', async () => {
    await connect('acme');
    await finding('acme', { id: 'b', title: 'B', minutes: 5 });
    await finding('acme', { id: 'c', title: 'C', minutes: 5 });
    await finding('acme', { id: 'a', title: 'A', minutes: 5 });
    expect(await titles(alice)).toEqual(['C', 'B', 'A']);
    expect(await titles(alice)).toEqual(['C', 'B', 'A']);
  });

  it('only the selected project; switching changes the list, never the findings', async () => {
    await connect('acme', { project: SEC });
    await finding('acme', { title: 'sec 1', project: SEC });
    await finding('acme', { title: 'ops 1', project: OPS });
    await finding('acme', { title: 'sec 2', project: SEC });
    const before = await t.prisma.finding.findMany({ orderBy: { id: 'asc' } });

    expect(await titles(alice)).toEqual(['sec 2', 'sec 1']);
    await selectProject('acme', SITE_A, OPS);
    expect(await titles(alice)).toEqual(['ops 1']);
    await selectProject('acme', SITE_A, SEC);
    expect(await titles(alice)).toEqual(['sec 2', 'sec 1']);

    expect(await t.prisma.finding.findMany({ orderBy: { id: 'asc' } })).toEqual(
      before,
    );
  });

  it('the same project id on another site is a different project', async () => {
    await connect('acme', { site: SITE_B, project: SEC });
    await finding('acme', { title: 'old site', site: SITE_A });
    await finding('acme', { title: 'this site', site: SITE_B });
    expect(await titles(alice)).toEqual(['this site']);
  });

  it('still listed while the connection needs reconnecting', async () => {
    await connect('acme');
    await finding('acme', { title: 'kept' });
    await t.prisma.jiraConnection.updateMany({
      data: { status: 'NEEDS_RECONNECT' },
    });
    expect(await titles(alice)).toEqual(['kept']);
  });

  it('never calls Jira', async () => {
    await connect('acme');
    await finding('acme');
    await list(alice);
    expect(jira.calls).toEqual([]);
    expect(atlassian.calls.refresh).toEqual([]);
  });

  it('a finding created through the API appears first', async () => {
    await connect('acme');
    await finding('acme', { title: 'older', minutes: -60 });
    await request(server())
      .post('/api/findings')
      .set('Cookie', alice)
      .send({ title: 'just created', description: 'd' })
      .expect(201);
    expect(await titles(alice)).toEqual(['just created', 'older']);
  });

  describe('tenant isolation', () => {
    it('two organizations on the same site and project see only their own', async () => {
      await connect('acme', { site: SITE_A, project: SEC });
      // Same site and project ids for Globex: only the organization separates them.
      await connect('globex', { site: SITE_A, project: SEC });
      await finding('acme', { title: 'acme A' });
      await finding('globex', { title: 'globex A' });
      await finding('acme', { title: 'acme B' });

      expect(await titles(alice)).toEqual(['acme B', 'acme A']);
      expect(await titles(bob)).toEqual(['acme B', 'acme A']);
      expect(await titles(carol)).toEqual(['globex A']);
    });

    it("an organization in the query is ignored; another organization's project isn't used", async () => {
      await connect('acme', { project: SEC });
      await finding('acme', { title: 'acme only' });
      // Globex has no connection: empty, even when asking for Acme.
      expect(await list(carol, { organizationId: ids.acme })).toEqual([]);
      expect(
        await list(carol, { organizationId: ids.acme, projectId: SEC.id }),
      ).toEqual([]);
      expect(await titles(alice)).toEqual(['acme only']);
    });
  });
});
