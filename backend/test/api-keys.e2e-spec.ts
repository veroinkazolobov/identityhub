import { CapturingLogger } from '@nestjs/testing';
import request from 'supertest';
import { Clock } from '../src/common/clock';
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

const SEC: JiraProject = { id: '10000', key: 'SEC', name: 'Security' };
const OPS: JiraProject = { id: '10001', key: 'OPS', name: 'Operations' };
const STORED = {
  accessToken: 'stored-access-token',
  refreshToken: 'stored-refresh-token',
};
/** The secret part: everything after `ihub_<16 hex>_` (it may contain "_"). */
const secretOf = (key: string) => key.slice('ihub_0123456789abcdef_'.length);
const idOf = (key: string) => key.slice(5, 21);

const BODY = {
  title: 'Stale Service Account: svc-deploy-prod',
  description: 'No sign-in for 180 days. LEAK-SENTINEL',
  severity: 'high',
};

describe('API keys and the external API', () => {
  let t: TestApp;
  const atlassian = new FakeAtlassian();
  const jira = new FakeJiraApi();
  const clock = new FakeClock();
  const logger = new CapturingLogger();
  const server = () => t.app.getHttpServer();
  const ids: Record<string, string> = {};
  const cookies: Record<string, string> = {};
  /** Every full key created, for the leak scan. */
  const issuedKeys: string[] = [];

  const signIn = async (email: string) => {
    const res = await request(server())
      .post('/api/auth/login')
      .send({ email, password: DEMO_PASSWORD })
      .expect(200);
    return (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
  };

  async function connect(
    slug: 'acme' | 'globex',
    site = SITE_A,
    project = SEC,
  ) {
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
    await repository.selectProject(
      ids[slug],
      site.cloudId,
      project,
      'type-task',
    );
  }

  const createKey = async (cookie: string, name = 'CI scanner') => {
    const res = await request(server())
      .post('/api/api-keys')
      .set('Cookie', cookie)
      .send({ name })
      .expect(201);
    issuedKeys.push(res.body.key as string);
    return res.body as { key: string; apiKey: { id: string } };
  };
  const external = (
    key: string | null,
    body: unknown = BODY,
    idem?: string,
  ) => {
    const r = request(server()).post('/api/v1/findings');
    if (key !== null) r.set('Authorization', `Bearer ${key}`);
    if (idem !== undefined) r.set('Idempotency-Key', idem);
    return r.send(body as object);
  };
  const findings = () =>
    t.prisma.finding.findMany({ orderBy: { createdAt: 'asc' } });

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
      ids[`${org.slug}-user2`] = org.users[1].id;
    }
    cookies.alice = await signIn('alice@acme.test');
    cookies.bob = await signIn('bob@acme.test');
    cookies.carol = await signIn('carol@globex.test');
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    atlassian.reset();
    jira.reset();
    jira.projects = [SEC, OPS];
    t.resetThrottling();
    await t.prisma.finding.deleteMany();
    await t.prisma.idempotencyKey.deleteMany();
    await t.prisma.apiKey.deleteMany();
    await t.prisma.jiraConnection.deleteMany();
  });

  describe('managing keys (session only)', () => {
    it('creates a key: the whole key once, only its hash stored', async () => {
      const { key, apiKey } = await createKey(cookies.alice, '  CI scanner  ');
      expect(key).toMatch(/^ihub_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
      expect(apiKey).toEqual({
        id: idOf(key),
        name: 'CI scanner',
        preview: `ihub_${idOf(key)}_…`,
        createdAt: clock.now().toISOString(),
        createdBy: { displayName: 'Alice Anders' },
        revokedAt: null,
      });
      const row = await t.prisma.apiKey.findUniqueOrThrow({
        where: { id: apiKey.id },
      });
      expect(row.organizationId).toBe(ids.acme);
      expect(row.createdByUserId).toBe(ids['acme-user']);
      expect(JSON.stringify(row)).not.toContain(secretOf(key));
      expect(row.hash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('lists keys without the key or its hash', async () => {
      const { key, apiKey } = await createKey(cookies.alice);
      const row = await t.prisma.apiKey.findUniqueOrThrow({
        where: { id: apiKey.id },
      });
      const res = await request(server())
        .get('/api/api-keys')
        .set('Cookie', cookies.bob)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.apiKeys).toEqual([apiKey]);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(key);
      expect(text).not.toContain(secretOf(key));
      expect(text).not.toContain(row.hash);
    });

    it.each([
      ['a missing name', {}],
      ['a blank name', { name: '  ' }],
      ['a 101-character name', { name: 'x'.repeat(101) }],
      ['a multi-line name', { name: 'a\nb' }],
      ['an organizationId', { name: 'x', organizationId: 'other' }],
    ])('400 for %s', async (_label, body) => {
      await request(server())
        .post('/api/api-keys')
        .set('Cookie', cookies.alice)
        .send(body)
        .expect(400);
      await expect(t.prisma.apiKey.count()).resolves.toBe(0);
    });

    it('revokes a key: it stops working at once', async () => {
      await connect('acme');
      const { key, apiKey } = await createKey(cookies.alice);
      await external(key).expect(201);
      await request(server())
        .delete(`/api/api-keys/${apiKey.id}`)
        .set('Cookie', cookies.bob)
        .expect(204);
      const res = await external(key).expect(401);
      expect(res.headers['www-authenticate']).toContain('Bearer');
      expect(jira.created).toHaveLength(1);
      const [listed] = (
        await request(server())
          .get('/api/api-keys')
          .set('Cookie', cookies.alice)
      ).body.apiKeys;
      expect(listed.revokedAt).toBe(clock.now().toISOString());
      // Revoking again: no such active key.
      await request(server())
        .delete(`/api/api-keys/${apiKey.id}`)
        .set('Cookie', cookies.alice)
        .expect(404);
    });

    it('401 without a session', async () => {
      await request(server()).get('/api/api-keys').expect(401);
      await request(server())
        .post('/api/api-keys')
        .send({ name: 'x' })
        .expect(401);
      await request(server())
        .delete('/api/api-keys/0123456789abcdef')
        .expect(401);
    });

    it('a cross-site request cannot create a key', async () => {
      await request(server())
        .post('/api/api-keys')
        .set('Cookie', cookies.alice)
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ name: 'x' })
        .expect(403);
      await expect(t.prisma.apiKey.count()).resolves.toBe(0);
    });

    it('404 for a malformed id', async () => {
      await request(server())
        .delete('/api/api-keys/not-a-key-id')
        .set('Cookie', cookies.alice)
        .expect(404);
    });
  });

  describe('keys work on the external endpoint only', () => {
    it.each([
      ['GET', '/api/api-keys'],
      ['POST', '/api/api-keys'],
      ['DELETE', '/api/api-keys/0123456789abcdef'],
      ['GET', '/api/findings'],
      ['POST', '/api/findings'],
      ['GET', '/api/jira/connection'],
      ['PUT', '/api/jira/connection/project'],
      ['DELETE', '/api/jira/connection'],
      ['POST', '/api/jira/oauth/start'],
      ['GET', '/api/auth/me'],
    ])('%s %s refuses a valid key: 401', async (method, path) => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      const res = await request(server())
        [method.toLowerCase() as 'get' | 'post' | 'put' | 'delete'](path)
        .set('Authorization', `Bearer ${key}`)
        .send({ name: 'x', title: 't', description: 'd', projectKey: 'OPS' });
      expect(res.status).toBe(401);
      // No key-based challenge on session routes.
      expect(String(res.headers['www-authenticate'] ?? '')).not.toContain(
        'identityhub-api',
      );
      await expect(t.prisma.apiKey.count()).resolves.toBe(1);
      await expect(t.prisma.jiraConnection.count()).resolves.toBe(1);
      expect(jira.calls).toEqual([]);
    });

    it('the external endpoint refuses a session cookie', async () => {
      await connect('acme');
      await request(server())
        .post('/api/v1/findings')
        .set('Cookie', cookies.alice)
        .send(BODY)
        .expect(401);
      expect(jira.calls).toEqual([]);
    });
  });

  describe('creating findings with a key', () => {
    it("creates the issue in the key's organization, as the key's creator", async () => {
      await connect('acme');
      const { key } = await createKey(cookies.bob);
      // No Origin, Sec-Fetch or CSRF headers: an API client.
      const res = await external(key).expect(201);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      expect(res.body.finding).toMatchObject({
        title: BODY.title,
        severity: 'high',
        jiraIssue: { key: 'SEC-1', url: `${SITE_A.url}/browse/SEC-1` },
      });
      expect(jira.created).toHaveLength(1);
      expect(jira.created[0]).toMatchObject({
        token: STORED.accessToken,
        cloudId: SITE_A.cloudId,
        issue: { projectId: SEC.id, labels: ['identityhub', 'severity-high'] },
      });
      const [row] = await findings();
      expect(row).toMatchObject({
        organizationId: ids.acme,
        createdByUserId: ids['acme-user2'],
      });
    });

    it.each([
      ['an organizationId', { ...BODY, organizationId: 'other' }],
      ['a userId', { ...BODY, userId: 'other' }],
      ['a missing title', { description: 'd' }],
      ['an unknown severity', { ...BODY, severity: 'urgent' }],
    ])('400 for %s, nothing sent to Jira', async (_label, body) => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      await external(key, body).expect(400);
      expect(jira.calls).toEqual([]);
    });

    it.each([
      ['no Authorization header', null],
      ['a malformed key', 'ihub_123_short'],
      ['another scheme', 'Basic abc'],
      [
        'a key with another prefix',
        'other_0123456789abcdef_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ],
      [
        'an unknown key id',
        'ihub_0123456789abcdef_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ],
    ])('401 for %s, with a Bearer challenge', async (_label, value) => {
      await connect('acme');
      const r = request(server()).post('/api/v1/findings');
      if (value)
        r.set(
          'Authorization',
          value.startsWith('Basic') ? value : `Bearer ${value}`,
        );
      const res = await r.send(BODY).expect(401);
      expect(res.headers['www-authenticate']).toContain(
        'Bearer realm="identityhub-api"',
      );
      expect(jira.calls).toEqual([]);
    });

    it('401 for a known key id with a wrong secret', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      await external(`ihub_${idOf(key)}_${'B'.repeat(43)}`).expect(401);
      expect(jira.calls).toEqual([]);
    });

    it("the flow's errors pass through with their codes", async () => {
      const { key } = await createKey(cookies.alice);
      const res = await external(key).expect(409);
      expect(res.body.errorCode).toBe('jira_not_connected');
    });
  });

  describe('tenant isolation', () => {
    it("each organization's key creates in its own project; lists stay apart", async () => {
      await connect('acme', SITE_A, SEC);
      await connect('globex', SITE_B, OPS);
      const acmeKey = await createKey(cookies.alice, 'acme key');
      const globexKey = await createKey(cookies.carol, 'globex key');

      await external(acmeKey.key, { title: 'acme', description: 'd' }).expect(
        201,
      );
      const g = await external(globexKey.key, {
        title: 'globex',
        description: 'd',
      }).expect(201);
      expect(g.body.finding.jiraIssue.url).toBe(`${SITE_B.url}/browse/OPS-2`);
      expect(jira.created.map((c) => [c.cloudId, c.issue.projectId])).toEqual([
        [SITE_A.cloudId, SEC.id],
        [SITE_B.cloudId, OPS.id],
      ]);
      expect(
        (await findings()).map((f) => [f.title, f.organizationId]),
      ).toEqual([
        ['acme', ids.acme],
        ['globex', ids.globex],
      ]);

      const acmeList = await request(server())
        .get('/api/api-keys')
        .set('Cookie', cookies.alice);
      expect(
        acmeList.body.apiKeys.map((k: { name: string }) => k.name),
      ).toEqual(['acme key']);
      const acmeRecent = await request(server())
        .get('/api/findings')
        .set('Cookie', cookies.alice);
      expect(
        acmeRecent.body.findings.map((f: { title: string }) => f.title),
      ).toEqual(['acme']);
    });

    it("an organization cannot revoke another organization's key", async () => {
      await connect('acme');
      const { key, apiKey } = await createKey(cookies.alice);
      await request(server())
        .delete(`/api/api-keys/${apiKey.id}`)
        .set('Cookie', cookies.carol)
        .expect(404);
      expect(
        (await t.prisma.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } }))
          .revokedAt,
      ).toBeNull();
      await external(key).expect(201);
    });

    it('the same Idempotency-Key in two organizations is independent', async () => {
      await connect('acme', SITE_A, SEC);
      await connect('globex', SITE_B, OPS);
      const a = await createKey(cookies.alice);
      const g = await createKey(cookies.carol);
      await external(a.key, BODY, 'same-key').expect(201);
      const res = await external(g.key, BODY, 'same-key').expect(201);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      expect(jira.created).toHaveLength(2);
    });

    it('the database refuses a key whose creator is in another organization', async () => {
      await expect(
        t.prisma.apiKey.create({
          data: {
            id: 'aaaaaaaaaaaaaaaa',
            organizationId: ids.acme,
            createdByUserId: ids['globex-user'],
            name: 'x',
            hash: 'h',
          },
        }),
      ).rejects.toThrow();
    });
  });

  describe('Idempotency-Key', () => {
    it('without it every request is a new attempt (duplicates possible)', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      await external(key).expect(201);
      await external(key).expect(201);
      expect(jira.created).toHaveLength(2);
    });

    it('a retry replays the first response: one Jira issue', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      const first = await external(key, BODY, 'scan-1').expect(201);
      const second = await external(key, BODY, 'scan-1').expect(201);
      expect(second.headers['idempotent-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect(jira.created).toHaveLength(1);
      expect(await findings()).toHaveLength(1);
    });

    it('the same key with another body: 422', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      await external(key, BODY, 'scan-1').expect(201);
      const res = await external(
        key,
        { ...BODY, title: 'other' },
        'scan-1',
      ).expect(422);
      expect(res.body.errorCode).toBe('idempotency_key_reused');
      expect(jira.created).toHaveLength(1);
    });

    it.each(['', 'has space', 'x'.repeat(256), 'ü'])(
      '400 for the header %j',
      async (value) => {
        await connect('acme');
        const { key } = await createKey(cookies.alice);
        const res = await external(key, BODY, value).expect(400);
        expect(res.body.errorCode).toBe('invalid_idempotency_key');
        expect(jira.calls).toEqual([]);
      },
    );

    it('concurrent requests: one creates, the other gets 409, nothing duplicated', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let entered!: () => void;
      const inJira = new Promise<void>((r) => (entered = r));
      jira.createAnswer = async () => {
        entered();
        await gate;
        return { id: '1', key: 'SEC-1' };
      };
      const first = external(key, BODY, 'concurrent').then((r) => r);
      await inJira;
      const second = await external(key, BODY, 'concurrent').expect(409);
      expect(second.body.errorCode).toBe('idempotency_request_in_progress');
      release();
      expect((await first).status).toBe(201);
      expect(jira.created).toHaveLength(1);
      const third = await external(key, BODY, 'concurrent').expect(201);
      expect(third.headers['idempotent-replayed']).toBe('true');
      expect(jira.created).toHaveLength(1);
    });

    it('many parallel requests with one key: exactly one reaches Jira', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      const results = await Promise.all(
        Array.from({ length: 6 }, () => external(key, BODY, 'burst')),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(jira.created).toHaveLength(1);
      expect(statuses.filter((s) => s === 201).length).toBeGreaterThanOrEqual(
        1,
      );
      expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
      expect(await findings()).toHaveLength(1);
    });

    it('an unknown outcome is stored and replayed, never sent again', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      jira.failCreate.push(new JiraApiError('unknown_outcome'));
      const first = await external(key, BODY, 'maybe').expect(502);
      expect(first.body.errorCode).toBe('jira_issue_outcome_unknown');
      expect(first.body.checkUrl).toContain(SITE_A.url);
      const again = await external(key, BODY, 'maybe').expect(502);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(again.body).toEqual(first.body);
      expect(jira.created).toHaveLength(1);
      // A new key is the client's explicit decision to try again.
      await external(key, BODY, 'maybe-2').expect(201);
      expect(jira.created).toHaveLength(2);
    });

    it('created but not saved: replayed with the issue key, never re-created', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      const { FindingsRepository } =
        await import('../src/findings/findings.repository.js');
      const spy = jest
        .spyOn(t.app.get(FindingsRepository), 'create')
        .mockRejectedValueOnce(
          Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' }),
        );
      try {
        const first = await external(key, BODY, 'notsaved').expect(500);
        expect(first.body.errorCode).toBe('finding_not_saved');
        const again = await external(key, BODY, 'notsaved').expect(500);
        expect(again.body).toEqual(first.body);
        expect(again.headers['idempotent-replayed']).toBe('true');
      } finally {
        spy.mockRestore();
      }
      expect(jira.created).toHaveLength(1);
    });

    it('a definite failure frees the key for another attempt', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      jira.failCreate.push(new JiraApiError('rate_limited', 429));
      const first = await external(key, BODY, 'retry-ok').expect(503);
      expect(first.body.errorCode).toBe('jira_unavailable');
      const second = await external(key, BODY, 'retry-ok').expect(201);
      expect(second.headers['idempotent-replayed']).toBeUndefined();
      expect(jira.created).toHaveLength(2);
      expect(await findings()).toHaveLength(1);
    });

    it('the one retry after a 401 still happens inside a single attempt', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      jira.failCreate.push(new JiraApiError('unauthorized', 401));
      await external(key, BODY, 'after-401').expect(201);
      expect(jira.created).toHaveLength(2);
      expect(atlassian.calls.refresh).toHaveLength(1);
      await external(key, BODY, 'after-401').expect(201);
      expect(jira.created).toHaveLength(2);
    });

    describe('a claim left in progress (e.g. the process died)', () => {
      const leftover = async (apiKeyId: string, ageMs: number) =>
        t.prisma.idempotencyKey.create({
          data: {
            apiKeyId,
            key: 'crashed',
            requestHash: (
              await import('../src/findings/idempotency.service.js')
            ).requestHash({
              title: BODY.title,
              description: BODY.description,
              severity: 'high',
            }),
            createdAt: new Date(clock.now().getTime() - ageMs),
            expiresAt: new Date(
              clock.now().getTime() - ageMs + 24 * 60 * MINUTE,
            ),
          },
        });

      it('under 2 minutes old: 409, nothing sent', async () => {
        await connect('acme');
        const { key, apiKey } = await createKey(cookies.alice);
        await leftover(apiKey.id, MINUTE);
        const res = await external(key, BODY, 'crashed').expect(409);
        expect(res.body.errorCode).toBe('idempotency_request_in_progress');
        expect(jira.calls).toEqual([]);
      });

      it('stale: becomes an unknown outcome, stored, never sent to Jira', async () => {
        await connect('acme');
        const { key, apiKey } = await createKey(cookies.alice);
        await leftover(apiKey.id, 3 * MINUTE);
        const first = await external(key, BODY, 'crashed').expect(502);
        expect(first.body).toEqual({
          statusCode: 502,
          message: 'Jira did not confirm whether the issue was created',
          errorCode: 'jira_issue_outcome_unknown',
          checkUrl: expect.stringContaining(`${SITE_A.url}/issues/?jql=`),
        });
        const again = await external(key, BODY, 'crashed').expect(502);
        expect(again.body).toEqual(first.body);
        expect(jira.calls).toEqual([]);
        const row = await t.prisma.idempotencyKey.findFirstOrThrow({
          where: { key: 'crashed' },
        });
        expect(row.responseStatus).toBe(502);
      });
    });

    it('after 24 hours the key can be used again', async () => {
      await connect('acme');
      const { key } = await createKey(cookies.alice);
      await external(key, BODY, 'daily').expect(201);
      clock.advance(24 * 60 * MINUTE + 1);
      await connect('acme'); // fresh token expiry for the moved clock
      const res = await external(key, BODY, 'daily').expect(201);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      expect(jira.created).toHaveLength(2);
    });
  });

  describe('rate limit', () => {
    it('30 requests per minute per key; other keys and login unaffected', async () => {
      await connect('acme');
      const a = await createKey(cookies.alice, 'a');
      const b = await createKey(cookies.alice, 'b');
      for (let i = 0; i < 30; i += 1) {
        await external(a.key, { title: 'x' }).expect(400); // counted, cheap
      }
      const limited = await external(a.key).expect(429);
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
      expect(jira.calls).toEqual([]);
      await external(b.key).expect(201);
      await signIn('dave@globex.test');
    });

    it('counts every accepted form of the Authorization header under the key', async () => {
      await connect('acme');
      const a = await createKey(cookies.alice, 'forms');
      const forms = [`Bearer ${a.key}`, `bearer ${a.key}`, `BEARER   ${a.key}`];
      for (let i = 0; i < 30; i += 1) {
        await request(server())
          .post('/api/v1/findings')
          .set('Authorization', forms[i % forms.length])
          .send({ title: 'x' })
          .expect(400); // authenticated and counted, cheap
      }
      for (const form of forms) {
        await request(server())
          .post('/api/v1/findings')
          .set('Authorization', form)
          .send(BODY)
          .expect(429);
      }
      expect(jira.calls).toEqual([]);
    });

    it('invalid keys are refused before counting', async () => {
      await connect('acme');
      const a = await createKey(cookies.alice);
      for (let i = 0; i < 35; i += 1) {
        await external(
          'ihub_0123456789abcdef_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        ).expect(401);
      }
      await external(a.key).expect(201);
    });
  });

  it('logs no keys, hashes, tokens or finding text (runs last)', async () => {
    const hashes = (await t.prisma.apiKey.findMany()).map((k) => k.hash);
    const log = JSON.stringify(logger.entries);
    expect(log).toContain('created through API key');
    expect(log).toContain('API key');
    expect(issuedKeys.length).toBeGreaterThan(10);
    for (const key of issuedKeys) {
      expect(log).not.toContain(key);
      expect(log).not.toContain(secretOf(key));
    }
    for (const secret of [
      ...hashes,
      STORED.accessToken,
      STORED.refreshToken,
      'fake-access-token',
      TEST_JIRA_ENV.JIRA_CLIENT_SECRET,
      'LEAK-SENTINEL',
    ]) {
      expect(log).not.toContain(secret);
    }
  });
});
