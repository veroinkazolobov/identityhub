import { createHash } from 'node:crypto';
import request from 'supertest';
import { createTestApp, DEMO_PASSWORD, type TestApp } from './helpers/test-app';

jest.setTimeout(120_000);

const cookieOf = (res: request.Response) => {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith('sid=') || c.startsWith('__Host-sid='));
};
const pair = (setCookie: string) => setCookie.split(';')[0];

describe('Auth over HTTP (APP_URL=http://localhost:3000)', () => {
  let t: TestApp;
  const server = () => t.app.getHttpServer();
  const login = (email: string, password = DEMO_PASSWORD, cookie?: string) => {
    const r = request(server())
      .post('/api/auth/login')
      .send({ email, password });
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const me = (cookie?: string) => {
    const r = request(server()).get('/api/auth/me');
    return cookie ? r.set('Cookie', cookie) : r;
  };
  const signIn = async (email: string) =>
    pair(cookieOf(await login(email).expect(200))!);

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());
  beforeEach(() => t.resetThrottling());

  it('logs in: 200, sid cookie without Secure, user and organization, no hash', async () => {
    const res = await login(' Alice@ACME.test ').expect(200);
    const cookie = cookieOf(res)!;
    expect(cookie).toMatch(/^sid=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=43200');
    expect(cookie).not.toContain('Secure');
    expect(cookie).not.toContain('Domain');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      user: {
        id: expect.any(String),
        email: 'alice@acme.test',
        displayName: 'Alice Anders',
      },
      organization: { id: expect.any(String), name: 'Acme Corp', slug: 'acme' },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/scrypt|passwordHash/);
  });

  it('stores only the SHA-256 of the token', async () => {
    const token = (await signIn('bob@acme.test')).split('=')[1];
    const rows = await t.prisma.session.findMany({ select: { id: true } });
    const hash = createHash('sha256').update(token).digest();
    const ids = rows.map((r) => r.id);
    expect(ids).not.toContain(token);
    expect(
      ids.some(
        (id) =>
          id === hash.toString('hex') || id === hash.toString('base64url'),
      ),
    ).toBe(true);
  });

  it('answers a wrong password and an unknown email identically', async () => {
    const wrong = await login('alice@acme.test', 'wrong-password').expect(401);
    const unknown = await login('nobody@acme.test', 'wrong-password').expect(
      401,
    );
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.message).toBe('Invalid email or password');
    expect(cookieOf(wrong)).toBeUndefined();
  });

  it.each([
    [{}],
    [{ email: 'alice@acme.test' }],
    [{ email: 'not-an-email', password: 'x' }],
    [{ email: 'alice@acme.test', password: '' }],
    [{ email: 'alice@acme.test', password: 'x', organizationId: 'evil' }],
    [{ email: { $ne: '' }, password: 'x' }],
  ])('rejects an invalid body with 400: %j', async (body) => {
    await request(server()).post('/api/auth/login').send(body).expect(400);
  });

  it('protects /me: 401 without a cookie or with a forged one', async () => {
    await me().expect(401);
    await me('sid=forged-token-value-that-does-not-exist').expect(401);
  });

  it('keeps concurrent users of two organizations apart', async () => {
    const alice = await signIn('alice@acme.test');
    const carol = await signIn('carol@globex.test');
    const orgIdOfGlobex = (await me(carol)).body.organization.id;
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        (i % 2 ? me(carol) : me(alice))
          .query({ organizationId: orgIdOfGlobex })
          .set('X-Organization-Id', orgIdOfGlobex)
          .then((r) => [i % 2 ? 'carol' : 'alice', r.body.organization.slug]),
      ),
    );
    for (const [who, slug] of results) {
      expect(slug).toBe(who === 'alice' ? 'acme' : 'globex');
    }
  });

  describe('logout (public, always 204)', () => {
    it('ends a valid session and clears the cookie', async () => {
      const cookie = await signIn('alice@acme.test');
      const res = await request(server())
        .post('/api/auth/logout')
        .set('Cookie', cookie)
        .expect(204);
      expect(cookieOf(res)).toMatch(/^sid=; Max-Age=0;/);
      await me(cookie).expect(401);
    });
    it('answers 204 with a stale cookie and clears it', async () => {
      const res = await request(server())
        .post('/api/auth/logout')
        .set('Cookie', 'sid=stale')
        .expect(204);
      expect(cookieOf(res)).toMatch(/^sid=; Max-Age=0;/);
    });
    it('answers 204 without a cookie', async () => {
      await request(server()).post('/api/auth/logout').expect(204);
    });
  });

  describe('CSRF', () => {
    it.each([
      ['Origin', 'https://evil.example'],
      ['Sec-Fetch-Site', 'cross-site'],
    ])(
      'refuses a cross-site logout (%s: %s) and keeps the session',
      async (h, v) => {
        const cookie = await signIn('alice@acme.test');
        await request(server())
          .post('/api/auth/logout')
          .set('Cookie', cookie)
          .set(h, v)
          .expect(403);
        await me(cookie).expect(200);
      },
    );
    it('refuses a cross-site login (login CSRF)', async () => {
      const res = await login('alice@acme.test')
        .set('Origin', 'https://evil.example')
        .expect(403);
      expect(cookieOf(res)).toBeUndefined();
    });
    it('allows a same-origin browser logout', async () => {
      const cookie = await signIn('alice@acme.test');
      await request(server())
        .post('/api/auth/logout')
        .set('Cookie', cookie)
        .set('Origin', 'http://127.0.0.1')
        .set('Sec-Fetch-Site', 'same-origin')
        .expect(204);
    });
  });

  it('replaces the session on login (fixation): the previous cookie stops working', async () => {
    const before = await signIn('alice@acme.test');
    const res = await login('alice@acme.test', DEMO_PASSWORD, before).expect(
      200,
    );
    expect(pair(cookieOf(res)!)).not.toBe(before);
    await me(before).expect(401);
  });

  it('expires sessions idle for more than 2 h', async () => {
    const cookie = await signIn('dave@globex.test');
    await t.prisma.session.updateMany({
      data: { lastActiveAt: new Date(Date.now() - 2 * 3600_000 - 1000) },
    });
    await me(cookie).expect(401);
  });

  it('expires sessions past their absolute lifetime', async () => {
    const cookie = await signIn('dave@globex.test');
    await t.prisma.session.updateMany({
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await me(cookie).expect(401);
  });

  it('ends the session of a deleted user', async () => {
    const cookie = await signIn('bob@acme.test');
    await t.prisma.user.delete({ where: { email: 'bob@acme.test' } });
    await me(cookie).expect(401);
  });

  it('sends security headers over HTTP without HSTS or upgrade-insecure-requests', async () => {
    const res = await request(server()).get('/api/health').expect(200);
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("script-src-attr 'none'");
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(res.headers['strict-transport-security']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-powered-by']).toBeUndefined();
    // Also on errors (401 from the guard).
    const unauth = await me().expect(401);
    expect(unauth.headers['content-security-policy']).toBeDefined();
  });
});
