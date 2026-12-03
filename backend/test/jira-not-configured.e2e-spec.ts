import request from 'supertest';
import { JiraTokenService } from '../src/jira/jira-token.service';
import { createTestApp, DEMO_PASSWORD, type TestApp } from './helpers/test-app';

jest.setTimeout(120_000);

describe('Jira OAuth not configured (no JIRA_* variables)', () => {
  let t: TestApp;
  let alice: string;
  const server = () => t.app.getHttpServer();

  beforeAll(async () => {
    t = await createTestApp(); // Jira off, FRONTEND_URL unset
    const res = await request(server())
      .post('/api/auth/login')
      .send({ email: 'alice@acme.test', password: DEMO_PASSWORD })
      .expect(200);
    alice = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
  });
  afterAll(() => t?.close());

  it('reports NOT_CONFIGURED', async () => {
    const res = await request(server())
      .get('/api/jira/connection')
      .set('Cookie', alice)
      .expect(200);
    expect(res.body).toEqual({ status: 'NOT_CONFIGURED' });
  });

  it('refuses to start: 503 jira_not_configured', async () => {
    const res = await request(server())
      .post('/api/jira/oauth/start')
      .set('Cookie', alice)
      .expect(503);
    expect(res.body.errorCode).toBe('jira_not_configured');
    await expect(t.prisma.jiraOAuthAttempt.count()).resolves.toBe(0);
  });

  it("redirects the callback to APP_URL's origin with result=error", async () => {
    const res = await request(server())
      .get('/api/jira/oauth/callback')
      .query({ code: 'c', state: 's' })
      .set('Cookie', alice)
      .expect(302);
    expect(res.headers.location).toBe(
      'http://localhost:3000/settings/jira?result=error',
    );
  });

  it('refuses access tokens: 503 jira_not_configured', async () => {
    await expect(
      t.app.get(JiraTokenService).getAccessToken('any-org'),
    ).rejects.toMatchObject({ status: 503, errorCode: 'jira_not_configured' });
  });

  it('refuses to create findings: 503 jira_not_configured, nothing stored', async () => {
    const res = await request(server())
      .post('/api/findings')
      .set('Cookie', alice)
      .send({ title: 't', description: 'd' })
      .expect(503);
    expect(res.body.errorCode).toBe('jira_not_configured');
    await expect(t.prisma.finding.count()).resolves.toBe(0);
  });

  it('lists no recent findings (and needs no Jira for it)', async () => {
    const res = await request(server())
      .get('/api/findings')
      .set('Cookie', alice)
      .expect(200);
    expect(res.body).toEqual({ findings: [] });
  });
});
