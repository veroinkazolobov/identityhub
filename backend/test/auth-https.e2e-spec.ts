import request from 'supertest';
import { createTestApp, type TestApp } from './helpers/test-app';

jest.setTimeout(120_000);

describe('Auth with APP_URL=https://identityhub.example', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ appUrl: 'https://identityhub.example' });
  });
  afterAll(() => t?.close());

  it('names the cookie __Host-sid and marks it Secure', async () => {
    const res = await request(t.app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: 'alice@acme.test', password: 'test-demo-password' })
      .expect(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
    expect(cookie).toMatch(/^__Host-sid=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
    await request(t.app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', cookie.split(';')[0])
      .expect(200);
    // The unprefixed name is not accepted.
    await request(t.app.getHttpServer())
      .get('/api/auth/me')
      .set('Cookie', cookie.split(';')[0].replace('__Host-sid', 'sid'))
      .expect(401);
  });

  it('sends HSTS and upgrade-insecure-requests', async () => {
    const res = await request(t.app.getHttpServer())
      .get('/api/health')
      .expect(200);
    expect(res.headers['strict-transport-security']).toBe(
      'max-age=31536000; includeSubDomains',
    );
    expect(res.headers['content-security-policy']).toContain(
      'upgrade-insecure-requests',
    );
  });

  it('clears the __Host-sid cookie on logout, also for a malformed one', async () => {
    const res = await request(t.app.getHttpServer())
      .post('/api/auth/logout')
      .set('Cookie', '__Host-sid=malformed')
      .expect(204);
    expect((res.headers['set-cookie'] as unknown as string[])[0]).toMatch(
      /^__Host-sid=; Max-Age=0;.*Secure/,
    );
  });
});
