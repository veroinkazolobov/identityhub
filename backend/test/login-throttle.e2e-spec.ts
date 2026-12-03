import request from 'supertest';
import { createTestApp, type TestApp } from './helpers/test-app';

jest.setTimeout(120_000);

describe('Login rate limits (in memory)', () => {
  let t: TestApp;
  beforeAll(async () => {
    // trust proxy ONLY here, so X-Forwarded-For can stand in for client IPs.
    t = await createTestApp({ trustProxy: true });
  });
  afterAll(() => t?.close());
  beforeEach(() => t.resetThrottling());

  const attempt = (email: string, ip: string, password = 'wrong-password') =>
    request(t.app.getHttpServer())
      .post('/api/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ email, password });

  it('limits one email from one IP to 5 per 15 min, across spellings', async () => {
    const spellings = [
      'alice@acme.test',
      'ALICE@acme.test',
      ' Alice@Acme.Test ',
      'alice@ACME.TEST',
      'alice@acme.test',
    ];
    for (const email of spellings) await attempt(email, '10.0.0.1').expect(401);
    const blocked = await attempt(
      'alice@acme.test',
      '10.0.0.1',
      'test-demo-password',
    ).expect(429);
    // Named limits get a suffixed header (not the standard Retry-After).
    expect(Number(blocked.headers['retry-after-email-ip'])).toBeGreaterThan(0);
    expect(blocked.headers['retry-after']).toBeUndefined();
  });

  it('does not lock the email for other IPs', async () => {
    for (let i = 0; i < 5; i++)
      await attempt('alice@acme.test', '10.0.0.1').expect(401);
    await attempt('alice@acme.test', '10.0.0.1').expect(429);
    await attempt('alice@acme.test', '10.0.0.2', 'test-demo-password').expect(
      200,
    );
  });

  it('does not block other emails from the same IP under the per-IP limit', async () => {
    for (let i = 0; i < 5; i++)
      await attempt('alice@acme.test', '10.0.0.1').expect(401);
    await attempt('bob@acme.test', '10.0.0.1', 'test-demo-password').expect(
      200,
    );
  });

  it('limits one IP to 10 per minute across emails', async () => {
    for (let i = 0; i < 10; i++)
      await attempt(`user${i}@acme.test`, '10.0.0.9').expect(401);
    const blocked = await attempt(
      'carol@globex.test',
      '10.0.0.9',
      'test-demo-password',
    ).expect(429);
    expect(Number(blocked.headers['retry-after-ip'])).toBeGreaterThan(0);
    await attempt(
      'carol@globex.test',
      '10.0.0.10',
      'test-demo-password',
    ).expect(200);
  });
});
