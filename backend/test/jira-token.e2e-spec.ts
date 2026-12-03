import { CapturingLogger } from '@nestjs/testing';
import { Clock } from '../src/common/clock';
import {
  AtlassianError,
  AtlassianOAuthClient,
} from '../src/jira/atlassian-oauth.client';
import { JiraConnectionRepository } from '../src/jira/jira-connection.repository';
import { JIRA_OAUTH_CONFIG } from '../src/jira/jira.tokens';
import { JiraTokenCodec } from '../src/jira/jira-token.codec';
import {
  MAX_REFRESH_ATTEMPTS,
  JiraTokenService,
} from '../src/jira/jira-token.service';
import {
  FakeAtlassian,
  FakeClock,
  MINUTE,
  SITE_A,
} from './helpers/fake-atlassian';
import { createTestApp, TEST_JIRA_ENV, type TestApp } from './helpers/test-app';

jest.setTimeout(120_000);

const STORED = {
  accessToken: 'stored-access-token',
  refreshToken: 'stored-refresh-token',
};

/** A promise the test settles by hand, to hold a refresh request open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('JiraTokenService: refresh with rotating tokens (real database)', () => {
  let t: TestApp;
  let acmeId: string;
  let globexId: string;
  const atlassian = new FakeAtlassian();
  const clock = new FakeClock();
  const logger = new CapturingLogger();
  const service = () => t.app.get(JiraTokenService);
  /** A freshly started process: no in-memory state, same database. */
  const restarted = () =>
    new JiraTokenService(
      t.app.get(JIRA_OAUTH_CONFIG),
      t.app.get(JiraConnectionRepository),
      t.app.get(JiraTokenCodec),
      atlassian as unknown as AtlassianOAuthClient,
      clock,
    );
  const row = () =>
    t.prisma.jiraConnection.findUniqueOrThrow({
      where: { organizationId: acmeId },
    });
  const storedTokens = async () =>
    t.app.get(JiraTokenCodec).decode(acmeId, (await row()).tokensEnc);

  /** Acme's connection, its access token expiring in `expiresInMs`. */
  async function connect(expiresInMs: number) {
    const alice = await t.prisma.user.findUniqueOrThrow({
      where: { email: 'alice@acme.test' },
    });
    await t.app.get(JiraConnectionRepository).saveConnected({
      organizationId: acmeId,
      connectedByUserId: alice.id,
      atlassianAccountId: 'atlassian-account-1',
      tokensEnc: t.app.get(JiraTokenCodec).encode(acmeId, STORED),
      accessTokenExpiresAt: new Date(clock.now().getTime() + expiresInMs),
      scopes: ['read:jira-work'],
      sites: [SITE_A],
      connectedAt: clock.now(),
    });
  }

  const expectReconnect = (promise: Promise<unknown>) =>
    expect(promise).rejects.toMatchObject({
      status: 409,
      errorCode: 'jira_reconnect_required',
    });
  const expectUnavailable = (promise: Promise<unknown>) =>
    expect(promise).rejects.toMatchObject({
      status: 503,
      errorCode: 'jira_unavailable',
    });

  beforeAll(async () => {
    t = await createTestApp({
      jira: true,
      override: (b) =>
        b
          .overrideProvider(AtlassianOAuthClient)
          .useValue(atlassian)
          .overrideProvider(Clock)
          .useValue(clock)
          .setLogger(logger),
    });
    const orgs = await t.prisma.organization.findMany();
    acmeId = orgs.find((o) => o.slug === 'acme')!.id;
    globexId = orgs.find((o) => o.slug === 'globex')!.id;
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    atlassian.reset();
    await t.prisma.jiraConnection.deleteMany();
  });

  describe('normal operation', () => {
    it('returns a token that is valid for more than 60 s without refreshing', async () => {
      await connect(61_000);
      await expect(service().getAccessToken(acmeId)).resolves.toBe(
        STORED.accessToken,
      );
      expect(atlassian.calls.refresh).toEqual([]);
    });

    it('refreshes within 60 s of expiry and stores both new tokens', async () => {
      await connect(60_000);
      const token = await service().getAccessToken(acmeId);
      expect(atlassian.calls.refresh).toEqual([STORED.refreshToken]);
      expect(token).toMatch(/^fake-access-token-\d+$/);
      expect(await storedTokens()).toEqual({
        accessToken: token,
        refreshToken: token.replace('access', 'refresh'),
      });
      expect(await row()).toMatchObject({
        refreshStartedAt: null,
        refreshAttempts: 0,
        status: 'ACTIVE',
        accessTokenExpiresAt: new Date(clock.now().getTime() + 3_600_000),
      });
      // The next call uses the stored token.
      await expect(service().getAccessToken(acmeId)).resolves.toBe(token);
      expect(atlassian.calls.refresh).toHaveLength(1);
    });

    it('10 concurrent requests send one refresh and share its token', async () => {
      await connect(0);
      const held = deferred<ReturnType<FakeAtlassian['issue']>>();
      atlassian.refreshQueue.push(() => held.promise);
      const requests = Array.from({ length: 10 }, () =>
        service().getAccessToken(acmeId),
      );
      await new Promise((r) => setTimeout(r, 50));
      held.resolve(atlassian.issue());
      const tokens = await Promise.all(requests);
      expect(new Set(tokens).size).toBe(1);
      expect(atlassian.calls.refresh).toHaveLength(1);
    });

    it('is scoped to the organization', async () => {
      await connect(3_600_000);
      await expect(service().getAccessToken(globexId)).rejects.toMatchObject({
        status: 409,
        errorCode: 'jira_not_connected',
      });
    });
  });

  describe('definite failures: NEEDS_RECONNECT', () => {
    it.each([
      ['invalid_grant', 'invalid_grant' as const],
      ['a 2xx without refresh_token', 'no-refresh-token' as const],
    ])('%s', async (_label, behaviour) => {
      await connect(0);
      atlassian.refreshQueue.push(behaviour);
      await expectReconnect(service().getAccessToken(acmeId));
      expect(await row()).toMatchObject({
        status: 'NEEDS_RECONNECT',
        refreshStartedAt: null,
      });
      await expectReconnect(service().getAccessToken(acmeId));
      expect(atlassian.calls.refresh).toHaveLength(1);
    });

    it('unreadable stored tokens (e.g. a changed key)', async () => {
      await connect(3_600_000);
      await t.prisma.jiraConnection.update({
        where: { organizationId: acmeId },
        // Valid ciphertext, but bound to another organization.
        data: {
          tokensEnc: t.app.get(JiraTokenCodec).encode(globexId, STORED),
        },
      });
      await expectReconnect(service().getAccessToken(acmeId));
      expect((await row()).status).toBe('NEEDS_RECONNECT');
    });
  });

  describe('unknown outcome (timeout, network error, 5xx)', () => {
    it('answers 503, keeps the tokens, records the first attempt', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      expect(await storedTokens()).toEqual(STORED);
      expect(await row()).toMatchObject({
        status: 'ACTIVE',
        refreshStartedAt: clock.now(),
        refreshAttempts: 1,
      });
      expect(atlassian.calls.refresh).toHaveLength(1); // no automatic retry
    });

    it('timeout, then a request at +4 min: one retry with the same token succeeds', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(4 * MINUTE);
      const token = await service().getAccessToken(acmeId);
      expect(atlassian.calls.refresh).toEqual([
        STORED.refreshToken,
        STORED.refreshToken,
      ]);
      expect(await storedTokens()).toMatchObject({ accessToken: token });
      expect(await row()).toMatchObject({
        status: 'ACTIVE',
        refreshStartedAt: null,
        refreshAttempts: 0,
      });
    });

    it.each([408, 500, 502, 503, 504])(
      'HTTP %i is an unknown outcome and uses up the attempt',
      async (status) => {
        await connect(0);
        atlassian.refreshQueue.push(
          new AtlassianError('unknown_outcome', status),
        );
        await expectUnavailable(service().getAccessToken(acmeId));
        expect(await row()).toMatchObject({
          status: 'ACTIVE',
          refreshAttempts: 1,
          refreshStartedAt: clock.now(),
        });
      },
    );

    it.each([5 * MINUTE, 6 * MINUTE, 60 * MINUTE])(
      'timeout, then a request %i ms later: NEEDS_RECONNECT without calling Atlassian',
      async (later) => {
        await connect(0);
        atlassian.refreshQueue.push('timeout');
        await expectUnavailable(service().getAccessToken(acmeId));
        clock.advance(later);
        await expectReconnect(service().getAccessToken(acmeId));
        expect(atlassian.calls.refresh).toHaveLength(1);
        expect((await row()).status).toBe('NEEDS_RECONNECT');
      },
    );

    it('two unknown outcomes: NEEDS_RECONNECT at once; repeated requests never refresh again', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout', 'timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(2 * MINUTE);
      await expectReconnect(service().getAccessToken(acmeId));
      expect((await row()).status).toBe('NEEDS_RECONNECT');
      for (let i = 0; i < 5; i += 1) {
        clock.advance(10_000);
        await expectReconnect(service().getAccessToken(acmeId));
        await expectReconnect(restarted().getAccessToken(acmeId));
      }
      expect(atlassian.calls.refresh).toHaveLength(MAX_REFRESH_ATTEMPTS);
    });

    it('the window counts from the first attempt, not the retry', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      const first = clock.now();
      clock.advance(4 * MINUTE);
      // The retry is claimed (attempt 2) but held open past the window.
      const held = deferred<ReturnType<FakeAtlassian['issue']>>();
      atlassian.refreshQueue.push(() => held.promise);
      const retry = service().getAccessToken(acmeId);
      await new Promise((r) => setTimeout(r, 50));
      expect(await row()).toMatchObject({
        refreshStartedAt: first,
        refreshAttempts: 2,
      });
      held.reject(new Error('socket hang up'));
      await expectReconnect(retry);
    });

    it('concurrent requests after an unknown outcome send exactly one retry', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(MINUTE);
      const held = deferred<ReturnType<FakeAtlassian['issue']>>();
      atlassian.refreshQueue.push(() => held.promise);
      const requests = Array.from({ length: 10 }, () =>
        service().getAccessToken(acmeId),
      );
      await new Promise((r) => setTimeout(r, 50));
      held.resolve(atlassian.issue());
      const tokens = await Promise.all(requests);
      expect(new Set(tokens).size).toBe(1);
      expect(atlassian.calls.refresh).toHaveLength(2);
    });

    it('concurrent requests in two processes: only one sends the retry', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(MINUTE);
      const held = deferred<ReturnType<FakeAtlassian['issue']>>();
      atlassian.refreshQueue.push(() => held.promise);
      const a = service().getAccessToken(acmeId);
      const b = restarted().getAccessToken(acmeId);
      const settled = Promise.allSettled([a, b]);
      await new Promise((r) => setTimeout(r, 50));
      held.resolve(atlassian.issue());
      const [ra, rb] = await settled;
      expect(atlassian.calls.refresh).toHaveLength(2);
      const outcomes = [ra, rb].map((r) => r.status).sort();
      expect(outcomes).toEqual(['fulfilled', 'rejected']);
      const rejected = [ra, rb].find((r) => r.status === 'rejected')!;
      expect(rejected.reason).toMatchObject({ status: 503 });
    });
  });

  describe('restarts and crashes (state lives in the database)', () => {
    it('after a restart, the one retry is still allowed within 5 minutes', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(MINUTE);
      const token = await restarted().getAccessToken(acmeId);
      expect(atlassian.calls.refresh).toHaveLength(2);
      expect(await storedTokens()).toMatchObject({ accessToken: token });
    });

    it('a crash during the first attempt: a restarted process may retry once', async () => {
      await connect(0);
      await t.prisma.jiraConnection.update({
        where: { organizationId: acmeId },
        data: { refreshStartedAt: clock.now(), refreshAttempts: 1 },
      });
      clock.advance(MINUTE);
      await expect(restarted().getAccessToken(acmeId)).resolves.toMatch(
        /^fake-access-token-/,
      );
      expect(atlassian.calls.refresh).toEqual([STORED.refreshToken]);
    });

    it('a crash during the retry: NEEDS_RECONNECT without calling Atlassian', async () => {
      await connect(0);
      await t.prisma.jiraConnection.update({
        where: { organizationId: acmeId },
        data: { refreshStartedAt: clock.now(), refreshAttempts: 2 },
      });
      clock.advance(MINUTE);
      await expectReconnect(restarted().getAccessToken(acmeId));
      expect(atlassian.calls.refresh).toEqual([]);
    });

    it('a pending refresh with a long-valid token: the token is used, the window still applies', async () => {
      await connect(30 * MINUTE);
      await t.prisma.jiraConnection.update({
        where: { organizationId: acmeId },
        data: { refreshStartedAt: clock.now(), refreshAttempts: 1 },
      });
      clock.advance(6 * MINUTE);
      await expect(restarted().getAccessToken(acmeId)).resolves.toBe(
        STORED.accessToken,
      );
      clock.advance(24 * MINUTE - 10_000); // 10 s left, 30 min after start
      await expectReconnect(restarted().getAccessToken(acmeId));
      expect(atlassian.calls.refresh).toEqual([]);
    });
  });

  describe('definite rejections (nothing rotated): the retry is not used up', () => {
    const invalidClient = () =>
      new AtlassianError('rejected', 401, 'invalid_client');

    it('invalid_client on every request: 503, never NEEDS_RECONNECT; fixed config then works', async () => {
      await connect(0);
      for (let i = 0; i < 10; i += 1) {
        atlassian.refreshQueue.push(invalidClient());
        await expectUnavailable(service().getAccessToken(acmeId));
        expect(await row()).toMatchObject({
          status: 'ACTIVE',
          refreshStartedAt: null,
          refreshAttempts: 0,
        });
        clock.advance(MINUTE);
      }
      expect(await storedTokens()).toEqual(STORED);
      expect(atlassian.calls.refresh).toEqual(
        Array(10).fill(STORED.refreshToken),
      );
      // Credentials fixed: the same stored refresh token still works.
      await expect(service().getAccessToken(acmeId)).resolves.toMatch(
        /^fake-access-token-/,
      );
    });

    it('429 from the rate limiter: 503, attempt taken back', async () => {
      await connect(0);
      for (let i = 0; i < 3; i += 1) {
        atlassian.refreshQueue.push(new AtlassianError('rejected', 429));
        await expectUnavailable(service().getAccessToken(acmeId));
        clock.advance(10 * MINUTE);
      }
      expect(await row()).toMatchObject({
        status: 'ACTIVE',
        refreshStartedAt: null,
        refreshAttempts: 0,
      });
      await expect(service().getAccessToken(acmeId)).resolves.toMatch(
        /^fake-access-token-/,
      );
    });

    it('unknown outcome, then invalid_client on the retry: the retry is still available', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout', invalidClient(), 'ok');
      await expectUnavailable(service().getAccessToken(acmeId));
      const first = clock.now();
      clock.advance(MINUTE);
      await expectUnavailable(service().getAccessToken(acmeId));
      expect(await row()).toMatchObject({
        status: 'ACTIVE',
        refreshStartedAt: first,
        refreshAttempts: 1,
      });
      clock.advance(MINUTE);
      const token = await service().getAccessToken(acmeId);
      expect(await storedTokens()).toMatchObject({ accessToken: token });
      expect(atlassian.calls.refresh).toEqual(
        Array(3).fill(STORED.refreshToken),
      );
    });

    it('unknown outcome, then invalid_client: still NEEDS_RECONNECT 5 minutes after the first attempt', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout', invalidClient());
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(MINUTE);
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(4 * MINUTE);
      await expectReconnect(service().getAccessToken(acmeId));
      expect(atlassian.calls.refresh).toHaveLength(2);
    });
  });

  describe('pending refresh: keep using a valid token, space out the retry', () => {
    it('uses the stored access token while it has more than 10 s left', async () => {
      await connect(60_000); // refresh is due
      atlassian.refreshQueue.push('timeout', 'ok');
      await expectUnavailable(service().getAccessToken(acmeId));
      for (const s of [service(), restarted()]) {
        await expect(s.getAccessToken(acmeId)).resolves.toBe(
          STORED.accessToken,
        );
      }
      clock.advance(49_000); // 11 s left
      await expect(service().getAccessToken(acmeId)).resolves.toBe(
        STORED.accessToken,
      );
      expect(atlassian.calls.refresh).toHaveLength(1);
      clock.advance(1_000); // 10 s left, 50 s after the first attempt
      await expect(service().getAccessToken(acmeId)).resolves.toMatch(
        /^fake-access-token-/,
      );
      expect(atlassian.calls.refresh).toHaveLength(2);
    });

    it('no retry before 30 s: 503 without calling Atlassian or using the retry', async () => {
      await connect(0);
      atlassian.refreshQueue.push('timeout', 'ok');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(29_999);
      await expectUnavailable(service().getAccessToken(acmeId));
      await expectUnavailable(restarted().getAccessToken(acmeId));
      expect(atlassian.calls.refresh).toHaveLength(1);
      expect((await row()).refreshAttempts).toBe(1);
      clock.advance(1);
      await expect(service().getAccessToken(acmeId)).resolves.toMatch(
        /^fake-access-token-/,
      );
      expect(atlassian.calls.refresh).toHaveLength(2);
    });

    it('an idle connection (token expired hours ago): a click 2 s after a timeout does not retry', async () => {
      await connect(-3 * 60 * MINUTE);
      atlassian.refreshQueue.push('timeout');
      await expectUnavailable(service().getAccessToken(acmeId));
      clock.advance(2_000);
      await expectUnavailable(service().getAccessToken(acmeId));
      expect(atlassian.calls.refresh).toHaveLength(1);
      expect((await row()).status).toBe('ACTIVE');
    });
  });

  describe('a reconnect or disconnect during a refresh', () => {
    it('reconnect: the refresh result is discarded, the new grant is kept', async () => {
      await connect(0);
      const held = deferred<ReturnType<FakeAtlassian['issue']>>();
      atlassian.refreshQueue.push(() => held.promise);
      const pending = service().getAccessToken(acmeId);
      await new Promise((r) => setTimeout(r, 50));

      const reconnected = {
        accessToken: 'reconnected-access',
        refreshToken: 'reconnected-refresh',
      };
      await t.prisma.jiraConnection.update({
        where: { organizationId: acmeId },
        data: {
          tokensEnc: t.app.get(JiraTokenCodec).encode(acmeId, reconnected),
          accessTokenExpiresAt: new Date(clock.now().getTime() + 3_600_000),
          refreshStartedAt: null,
          refreshAttempts: 0,
        },
      });
      held.resolve(atlassian.issue());
      await expectUnavailable(pending);
      expect(await storedTokens()).toEqual(reconnected);
      await expect(service().getAccessToken(acmeId)).resolves.toBe(
        reconnected.accessToken,
      );
    });

    it('disconnect: nothing is written back', async () => {
      await connect(0);
      const held = deferred<ReturnType<FakeAtlassian['issue']>>();
      atlassian.refreshQueue.push(() => held.promise);
      const pending = service().getAccessToken(acmeId);
      await new Promise((r) => setTimeout(r, 50));
      await t.app.get(JiraConnectionRepository).delete(acmeId);
      held.resolve(atlassian.issue());
      await expectUnavailable(pending);
      await expect(t.prisma.jiraConnection.count()).resolves.toBe(0);
    });
  });

  it('logs no tokens or secrets (runs last)', () => {
    const log = JSON.stringify(logger.entries);
    expect(log).toContain('unknown outcome');
    expect(log).toContain('needs reconnecting');
    expect(log).toContain('refused the token refresh');
    expect(log).toContain('invalid_client');
    for (const secret of [
      'stored-access-token',
      'stored-refresh-token',
      'fake-access-token',
      'fake-refresh-token',
      'reconnected-',
      'v1.',
      TEST_JIRA_ENV.JIRA_CLIENT_SECRET,
      TEST_JIRA_ENV.JIRA_TOKEN_ENCRYPTION_KEY,
    ]) {
      expect(log).not.toContain(secret);
    }
  });
});
