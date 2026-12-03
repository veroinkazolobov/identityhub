import { createHash } from 'node:crypto';
import { CapturingLogger } from '@nestjs/testing';
import request from 'supertest';
import { Clock } from '../src/common/clock';
import { AtlassianOAuthClient } from '../src/jira/atlassian-oauth.client';
import { JiraTokenCodec } from '../src/jira/jira-token.codec';
import {
  FakeAtlassian,
  FakeClock,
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

const FRONTEND = 'http://localhost:4200';
const sha256 = (v: string) =>
  createHash('sha256').update(v).digest('base64url');
const sidOf = (res: request.Response) =>
  (res.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith('sid='))!
    .split(';')[0];

describe('Jira OAuth (connect, callback, connection)', () => {
  let t: TestApp;
  const atlassian = new FakeAtlassian();
  const clock = new FakeClock();
  const server = () => t.app.getHttpServer();
  // Every log entry of every level, for the secrets scan.
  const logger = new CapturingLogger();

  const signIn = async (email: string) =>
    sidOf(
      await request(server())
        .post('/api/auth/login')
        .send({ email, password: DEMO_PASSWORD })
        .expect(200),
    );

  /** POST /start; returns the state from the authorize URL. */
  const start = async (cookie: string) => {
    const res = await request(server())
      .post('/api/jira/oauth/start')
      .set('Cookie', cookie)
      .expect(200);
    return new URL(res.body.authorizeUrl as string).searchParams.get('state')!;
  };

  /** GET /callback; returns the `result` of the redirect. */
  const callback = async (
    query: Record<string, string> | string,
    cookie?: string,
    headers: Record<string, string> = {},
  ) => {
    let r = request(server()).get('/api/jira/oauth/callback').query(query);
    if (cookie) r = r.set('Cookie', cookie);
    for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
    const res = await r.expect(302);
    const location = new URL(res.headers.location as string);
    expect(location.origin).toBe(FRONTEND);
    expect(location.pathname).toBe('/settings/jira');
    expect([...location.searchParams.keys()]).toEqual(['result']);
    expect(res.headers['cache-control']).toBe('no-store');
    return location.searchParams.get('result');
  };

  const connect = async (cookie: string) =>
    callback({ code: 'auth-code', state: await start(cookie) }, cookie);

  const view = async (cookie: string) =>
    (
      await request(server())
        .get('/api/jira/connection')
        .set('Cookie', cookie)
        .expect(200)
    ).body as Record<string, unknown>;

  const orgId = (slug: string) =>
    t.prisma.organization
      .findUniqueOrThrow({ where: { slug } })
      .then((o) => o.id);

  beforeAll(async () => {
    t = await createTestApp({
      jira: true,
      frontendUrl: FRONTEND,
      override: (b) =>
        b
          .overrideProvider(AtlassianOAuthClient)
          .useValue(atlassian)
          .overrideProvider(Clock)
          .useValue(clock)
          .setLogger(logger),
    });
  });

  afterAll(async () => {
    await t?.close();
  });

  beforeEach(async () => {
    t.resetThrottling();
    atlassian.reset();
    await t.prisma.jiraConnection.deleteMany();
    await t.prisma.jiraOAuthAttempt.deleteMany();
  });

  describe('POST /api/jira/oauth/start', () => {
    it('401 without a session', async () => {
      await request(server()).post('/api/jira/oauth/start').expect(401);
    });

    it('403 from another site (CSRF protection)', async () => {
      const alice = await signIn('alice@acme.test');
      await request(server())
        .post('/api/jira/oauth/start')
        .set('Cookie', alice)
        .set('Sec-Fetch-Site', 'cross-site')
        .set('Origin', 'https://evil.example')
        .expect(403);
      await expect(t.prisma.jiraOAuthAttempt.count()).resolves.toBe(0);
    });

    it('returns the Atlassian URL and stores only a hash of the state', async () => {
      const alice = await signIn('alice@acme.test');
      const res = await request(server())
        .post('/api/jira/oauth/start')
        .set('Cookie', alice)
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const url = new URL(res.body.authorizeUrl as string);
      expect(url.origin).toBe('https://auth.atlassian.com');
      const state = url.searchParams.get('state')!;
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const [attempt] = await t.prisma.jiraOAuthAttempt.findMany();
      expect(attempt.stateHash).toBe(sha256(state));
      expect(JSON.stringify(attempt)).not.toContain(state);
      expect(attempt.organizationId).toBe(await orgId('acme'));
      expect(attempt.expiresAt.getTime() - clock.now().getTime()).toBe(
        10 * MINUTE,
      );
    });

    it('keeps one pending attempt per session: a new start replaces the old', async () => {
      const alice = await signIn('alice@acme.test');
      const first = await start(alice);
      const second = await start(alice);
      await expect(t.prisma.jiraOAuthAttempt.count()).resolves.toBe(1);
      expect(await callback({ code: 'c', state: first }, alice)).toBe(
        'expired',
      );
      expect(await callback({ code: 'c', state: second }, alice)).toBe(
        'connected',
      );
    });
  });

  describe('GET /api/jira/oauth/callback: session and state', () => {
    it('connects a single-site grant: ACTIVE, tokens encrypted, attempt used', async () => {
      const alice = await signIn('alice@acme.test');
      expect(await connect(alice)).toBe('connected');

      const row = await t.prisma.jiraConnection.findUniqueOrThrow({
        where: { organizationId: await orgId('acme') },
      });
      expect(row).toMatchObject({
        status: 'ACTIVE',
        atlassianAccountId: 'atlassian-account-1',
        cloudId: SITE_A.cloudId,
        siteUrl: SITE_A.url,
        refreshStartedAt: null,
        refreshAttempts: 0,
      });
      expect(row.tokensEnc).toMatch(/^v1\./);
      expect(row.tokensEnc).not.toContain('fake-');
      expect(
        t.app.get(JiraTokenCodec).decode(row.organizationId, row.tokensEnc),
      ).toEqual({
        accessToken: expect.stringMatching(/^fake-access-token-\d+$/) as string,
        refreshToken: expect.stringMatching(
          /^fake-refresh-token-\d+$/,
        ) as string,
      });
      await expect(t.prisma.jiraOAuthAttempt.count()).resolves.toBe(0);
      expect(atlassian.calls.exchange).toEqual(['auth-code']);
    });

    it('refuses a replayed callback', async () => {
      const alice = await signIn('alice@acme.test');
      const state = await start(alice);
      expect(await callback({ code: 'c', state }, alice)).toBe('connected');
      expect(await callback({ code: 'c', state }, alice)).toBe('expired');
      expect(atlassian.calls.exchange).toHaveLength(1);
    });

    it('requires a signed-in session: session-expired, nothing exchanged', async () => {
      const alice = await signIn('alice@acme.test');
      const state = await start(alice);
      expect(await callback({ code: 'c', state })).toBe('session-expired');
      expect(
        await callback({ code: 'c', state }, 'sid=not-a-valid-session-token'),
      ).toBe('session-expired');
      expect(atlassian.calls.exchange).toEqual([]);
      // The attempt was not used up: the right browser can still finish.
      expect(await callback({ code: 'c', state }, alice)).toBe('connected');
    });

    it('refuses the state in another session of the same user', async () => {
      const alice1 = await signIn('alice@acme.test');
      const alice2 = await signIn('alice@acme.test');
      const state = await start(alice1);
      expect(await callback({ code: 'c', state }, alice2)).toBe('expired');
      expect(atlassian.calls.exchange).toEqual([]);
    });

    it('refuses the state in another user’s session, same or other organization', async () => {
      const alice = await signIn('alice@acme.test');
      const bob = await signIn('bob@acme.test');
      const carol = await signIn('carol@globex.test');
      const state = await start(alice);
      expect(await callback({ code: 'c', state }, bob)).toBe('expired');
      expect(await callback({ code: 'c', state }, carol)).toBe('expired');
      expect(atlassian.calls.exchange).toEqual([]);
      await expect(t.prisma.jiraConnection.count()).resolves.toBe(0);
    });

    it('logging out removes the attempt; a new login cannot use it', async () => {
      const alice = await signIn('alice@acme.test');
      const state = await start(alice);
      await request(server())
        .post('/api/auth/logout')
        .set('Cookie', alice)
        .expect(204);
      await expect(t.prisma.jiraOAuthAttempt.count()).resolves.toBe(0);
      const again = await signIn('alice@acme.test');
      expect(await callback({ code: 'c', state }, again)).toBe('expired');
      expect(atlassian.calls.exchange).toEqual([]);
    });

    it('refuses an attempt older than 10 minutes', async () => {
      const alice = await signIn('alice@acme.test');
      const state = await start(alice);
      clock.advance(10 * MINUTE);
      expect(await callback({ code: 'c', state }, alice)).toBe('expired');
      expect(atlassian.calls.exchange).toEqual([]);
    });

    it.each([
      ['an unknown state', { code: 'c', state: 'x'.repeat(43) }, 'expired'],
      ['no state', { code: 'c' }, 'error'],
      ['a repeated state', 'code=c&state=a&state=b', 'error'],
      ['an oversized code', { code: 'c'.repeat(5000), state: 's' }, 'error'],
    ])('answers %s with a fixed result', async (_label, query, result) => {
      const alice = await signIn('alice@acme.test');
      expect(await callback(query, alice)).toBe(result);
      expect(atlassian.calls.exchange).toEqual([]);
    });

    it('reports a denied consent and uses the attempt up', async () => {
      const alice = await signIn('alice@acme.test');
      const state = await start(alice);
      expect(await callback({ error: 'access_denied', state }, alice)).toBe(
        'denied',
      );
      await expect(t.prisma.jiraOAuthAttempt.count()).resolves.toBe(0);
      expect(atlassian.calls.exchange).toEqual([]);
    });

    it('accepts the cross-site redirect from Atlassian (a top-level GET)', async () => {
      const alice = await signIn('alice@acme.test');
      const state = await start(alice);
      expect(
        await callback({ code: 'c', state }, alice, {
          'Sec-Fetch-Site': 'cross-site',
          'Sec-Fetch-Mode': 'navigate',
          Referer: 'https://auth.atlassian.com/',
        }),
      ).toBe('connected');
    });
  });

  describe('GET /api/jira/oauth/callback: Atlassian outcomes', () => {
    it.each([
      [
        'missing-scope',
        () => (atlassian.scopes = ['read:jira-work', 'offline_access']),
      ],
      ['no-site', () => (atlassian.sites = [])],
      ['error', () => (atlassian.exchangeFails = true)],
    ])('%s stores nothing', async (result, arrange) => {
      arrange();
      const alice = await signIn('alice@acme.test');
      expect(await connect(alice)).toBe(result);
      await expect(t.prisma.jiraConnection.count()).resolves.toBe(0);
    });

    it('several sites: choose-site, then only a site of the grant can be chosen', async () => {
      atlassian.sites = [SITE_A, SITE_B];
      const alice = await signIn('alice@acme.test');
      expect(await connect(alice)).toBe('choose-site');
      expect(await view(alice)).toMatchObject({
        status: 'SITE_REQUIRED',
        site: null,
        sites: [SITE_A, SITE_B],
      });

      const put = (body: unknown) =>
        request(server())
          .put('/api/jira/connection/site')
          .set('Cookie', alice)
          .send(body as object);
      const bad = await put({ cloudId: 'someone-elses-cloud' }).expect(400);
      expect(bad.body.errorCode).toBe('unknown_jira_site');
      await put({
        cloudId: SITE_B.cloudId,
        url: 'https://evil.example',
      }).expect(400);
      await put({}).expect(400);

      const ok = await put({ cloudId: SITE_B.cloudId }).expect(200);
      expect(ok.body).toMatchObject({ status: 'ACTIVE', site: SITE_B });
    });

    it('one Atlassian account serves one organization: account-in-use', async () => {
      const alice = await signIn('alice@acme.test');
      expect(await connect(alice)).toBe('connected');
      const acmeBefore = await t.prisma.jiraConnection.findFirstOrThrow();

      const carol = await signIn('carol@globex.test');
      expect(await connect(carol)).toBe('account-in-use');
      await expect(t.prisma.jiraConnection.count()).resolves.toBe(1);
      expect(await t.prisma.jiraConnection.findFirstOrThrow()).toEqual(
        acmeBefore,
      );
      expect(await view(carol)).toEqual({ status: 'NOT_CONNECTED' });
    });

    it('reconnecting replaces the grant and clears NEEDS_RECONNECT', async () => {
      const alice = await signIn('alice@acme.test');
      expect(await connect(alice)).toBe('connected');
      await t.prisma.jiraConnection.updateMany({
        data: {
          status: 'NEEDS_RECONNECT',
          refreshStartedAt: clock.now(),
          refreshAttempts: 2,
        },
      });

      atlassian.accountIdValue = 'atlassian-account-2';
      const bob = await signIn('bob@acme.test');
      expect(await connect(bob)).toBe('connected');
      const row = await t.prisma.jiraConnection.findFirstOrThrow({
        include: { connectedBy: true },
      });
      expect(row).toMatchObject({
        status: 'ACTIVE',
        atlassianAccountId: 'atlassian-account-2',
        refreshStartedAt: null,
        refreshAttempts: 0,
      });
      expect(row.connectedBy.email).toBe('bob@acme.test');
    });
  });

  describe('/api/jira/connection', () => {
    it('shows the connection without tokens, account id or email', async () => {
      const alice = await signIn('alice@acme.test');
      expect(await view(alice)).toEqual({ status: 'NOT_CONNECTED' });
      await connect(alice);
      const body = await view(alice);
      expect(body).toEqual({
        status: 'ACTIVE',
        site: SITE_A,
        sites: [SITE_A],
        project: null,
        connectedBy: { displayName: 'Alice Anders' },
        connectedAt: clock.now().toISOString(),
      });
      expect(JSON.stringify(body)).not.toMatch(
        /fake-|atlassian-account|tokens|@/,
      );
    });

    it('401 without a session', async () => {
      await request(server()).get('/api/jira/connection').expect(401);
      await request(server()).delete('/api/jira/connection').expect(401);
      await request(server())
        .put('/api/jira/connection/site')
        .send({ cloudId: 'x' })
        .expect(401);
    });

    it("another organization can't see, change or delete it", async () => {
      atlassian.sites = [SITE_A, SITE_B];
      const alice = await signIn('alice@acme.test');
      await connect(alice);
      const before = await t.prisma.jiraConnection.findFirstOrThrow();

      const carol = await signIn('carol@globex.test');
      expect(await view(carol)).toEqual({ status: 'NOT_CONNECTED' });
      await request(server())
        .put('/api/jira/connection/site')
        .set('Cookie', carol)
        .send({ cloudId: SITE_A.cloudId })
        .expect(404);
      await request(server())
        .delete('/api/jira/connection')
        .set('Cookie', carol)
        .expect(204);
      expect(await t.prisma.jiraConnection.findFirstOrThrow()).toEqual(before);
    });

    it('any user of the organization can disconnect; 204 also when none', async () => {
      const alice = await signIn('alice@acme.test');
      await connect(alice);
      const bob = await signIn('bob@acme.test');
      for (let i = 0; i < 2; i += 1) {
        await request(server())
          .delete('/api/jira/connection')
          .set('Cookie', bob)
          .expect(204);
      }
      expect(await view(alice)).toEqual({ status: 'NOT_CONNECTED' });
    });

    it('a cross-site DELETE is refused', async () => {
      const alice = await signIn('alice@acme.test');
      await connect(alice);
      await request(server())
        .delete('/api/jira/connection')
        .set('Cookie', alice)
        .set('Sec-Fetch-Site', 'cross-site')
        .set('Origin', 'https://evil.example')
        .expect(403);
      await expect(t.prisma.jiraConnection.count()).resolves.toBe(1);
    });
  });

  it('logs no token, code, state, secret or email (runs last)', async () => {
    atlassian.sites = [SITE_A];
    const alice = await signIn('alice@acme.test');
    const state = await start(alice);
    await callback({ code: 'secret-auth-code', state }, alice);
    await callback({ code: 'secret-auth-code', state }, alice); // replay: warn
    await callback({ code: 'secret-auth-code', state }); // no session: warn
    const log = JSON.stringify(logger.entries);
    expect(log).toContain('Jira OAuth callback for organization');
    for (const secret of [
      'fake-access-token',
      'fake-refresh-token',
      'secret-auth-code',
      state,
      TEST_JIRA_ENV.JIRA_CLIENT_SECRET,
      TEST_JIRA_ENV.JIRA_TOKEN_ENCRYPTION_KEY,
      'v1.',
      '@acme.test',
    ]) {
      expect(log).not.toContain(secret);
    }
  });
});
