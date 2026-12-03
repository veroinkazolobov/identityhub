import { AtlassianError, AtlassianOAuthClient } from './atlassian-oauth.client';
import type { JiraOAuthConfig } from './jira-oauth.config';

const config: JiraOAuthConfig = {
  clientId: 'client-id',
  clientSecret: 'client-secret',
  encryptionKey: Buffer.alloc(32),
  callbackUrl: 'http://localhost:3000/api/jira/oauth/callback',
};

const tokenBody = {
  access_token: 'new-access',
  refresh_token: 'new-refresh',
  expires_in: 3600,
  token_type: 'Bearer',
  // Atlassian returns the scopes sorted, not in the requested order.
  scope: 'offline_access read:jira-user read:jira-work write:jira-work',
};

const respond = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
  });

describe('AtlassianOAuthClient', () => {
  const client = new AtlassianOAuthClient(config);
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  const lastRequest = () => {
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    return {
      url,
      init,
      body: init.body ? (JSON.parse(init.body as string) as object) : null,
    };
  };

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error('expected a failure');
      },
      (e: unknown) => e as AtlassianError,
    );

  it('builds the consent URL on auth.atlassian.com', () => {
    const url = new URL(client.authorizeUrl('the-state'));
    expect(url.origin + url.pathname).toBe(
      'https://auth.atlassian.com/authorize',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: 'api.atlassian.com',
      client_id: 'client-id',
      scope: 'read:jira-work write:jira-work read:jira-user offline_access',
      redirect_uri: 'http://localhost:3000/api/jira/oauth/callback',
      state: 'the-state',
      response_type: 'code',
      prompt: 'consent',
    });
    expect(url.toString()).not.toContain('client-secret');
  });

  it('exchanges a code: JSON POST with the secret in the body only', async () => {
    fetchMock.mockResolvedValue(respond(200, tokenBody));
    await expect(client.exchangeCode('the-code')).resolves.toEqual({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresIn: 3600,
      scopes: [
        'offline_access',
        'read:jira-user',
        'read:jira-work',
        'write:jira-work',
      ],
    });
    const { url, init, body } = lastRequest();
    expect(url).toBe('https://auth.atlassian.com/oauth/token');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(body).toEqual({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: config.callbackUrl,
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('refreshes with the refresh token', async () => {
    fetchMock.mockResolvedValue(respond(200, tokenBody));
    await client.refresh('old-refresh');
    expect(lastRequest().body).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'old-refresh',
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
  });

  it.each([
    ['no refresh_token', { ...tokenBody, refresh_token: undefined }],
    ['an empty refresh_token', { ...tokenBody, refresh_token: '' }],
    ['no access_token', { ...tokenBody, access_token: undefined }],
    ['a non-JSON body', '<html>ok</html>'],
  ])('a 2xx with %s is invalid_response', async (_label, body) => {
    fetchMock.mockResolvedValue(respond(200, body));
    expect((await failure(client.refresh('rt'))).kind).toBe('invalid_response');
  });

  describe('error classification (OAuth error code first, then status)', () => {
    it.each([
      // The refresh token or code is unusable.
      [403, { error: 'invalid_grant' }, 'invalid_grant'],
      [400, { error: 'invalid_grant' }, 'invalid_grant'],
      // Explicit OAuth errors: refused, nothing issued or rotated.
      [401, { error: 'invalid_client' }, 'rejected'],
      [400, { error: 'invalid_client' }, 'rejected'],
      [400, { error: 'invalid_request' }, 'rejected'],
      [400, { error: 'unauthorized_client' }, 'rejected'],
      [400, { error: 'unsupported_grant_type' }, 'rejected'],
      [400, { error: 'invalid_scope' }, 'rejected'],
      // The code decides even with an unusual status.
      [500, { error: 'invalid_client' }, 'rejected'],
      [503, { error: 'invalid_grant' }, 'invalid_grant'],
      // Atlassian's rate limiter: refused before processing.
      [429, {}, 'rejected'],
      [429, 'Too Many Requests', 'rejected'],
      // May have been processed.
      [408, {}, 'unknown_outcome'],
      [408, 'Request Timeout', 'unknown_outcome'],
      [500, {}, 'unknown_outcome'],
      [502, '<html>Bad Gateway</html>', 'unknown_outcome'],
      [503, 'Service Unavailable', 'unknown_outcome'],
      [504, {}, 'unknown_outcome'],
      [500, { error: 'server_error' }, 'unknown_outcome'],
      [503, { error: 'temporarily_unavailable' }, 'unknown_outcome'],
      // A 4xx without a known OAuth code (e.g. from an intermediary).
      [400, 'not json', 'unknown_outcome'],
      [401, {}, 'unknown_outcome'],
      [404, '<html>Not Found</html>', 'unknown_outcome'],
    ])('HTTP %i %j is %s', async (status, body, kind) => {
      fetchMock.mockResolvedValue(respond(status, body));
      const error = await failure(client.refresh('rt'));
      expect(error).toBeInstanceOf(AtlassianError);
      expect(error.kind).toBe(kind);
      expect(error.status).toBe(status);
    });

    it.each([
      ['a timeout', new DOMException('timed out', 'TimeoutError')],
      ['a network error', new TypeError('fetch failed')],
    ])('%s is an unknown outcome', async (_label, thrown) => {
      fetchMock.mockRejectedValue(thrown);
      expect((await failure(client.refresh('rt'))).kind).toBe(
        'unknown_outcome',
      );
    });
  });

  it('never puts the response body or an odd error code in the error', async () => {
    fetchMock.mockResolvedValue(
      respond(401, { error: 'Bad token: secret-xyz', detail: 'secret-xyz' }),
    );
    const error = await failure(client.refresh('secret-refresh'));
    expect(error.code).toBeUndefined();
    expect(error.message).toBe(
      'Atlassian request failed: unknown_outcome (HTTP 401)',
    );
    expect(JSON.stringify(error)).not.toMatch(/secret/);
  });

  it('lists only Jira sites (not Confluence), with origin URLs', async () => {
    fetchMock.mockResolvedValue(
      respond(200, [
        {
          id: 'cloud-1',
          name: 'acme',
          url: 'https://acme.atlassian.net',
          scopes: ['read:jira-user', 'read:jira-work', 'write:jira-work'],
          avatarUrl: 'https://x',
        },
        {
          id: 'cloud-2',
          name: 'wiki',
          url: 'https://acme.atlassian.net',
          scopes: ['read:confluence-content.all'],
          avatarUrl: 'https://x',
        },
      ]),
    );
    await expect(client.jiraSites('at')).resolves.toEqual([
      { cloudId: 'cloud-1', name: 'acme', url: 'https://acme.atlassian.net' },
    ]);
    const { url, init } = lastRequest();
    expect(url).toBe(
      'https://api.atlassian.com/oauth/token/accessible-resources',
    );
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer at' });
  });

  it.each([
    ['not a list', { id: 'x' }],
    ['an http site URL', [{ id: 'c', name: 'n', url: 'http://x', scopes: [] }]],
  ])('rejects a resources response that is %s', async (_label, body) => {
    fetchMock.mockResolvedValue(respond(200, body));
    expect((await failure(client.jiraSites('at'))).kind).toBe(
      'invalid_response',
    );
  });

  it("reads only the account id from Jira's /myself", async () => {
    fetchMock.mockResolvedValue(
      respond(200, {
        accountId: '5b9c0000000000000000abcd',
        emailAddress: 'person@example.com',
        displayName: 'Person',
      }),
    );
    await expect(client.accountId('at', 'cloud/1')).resolves.toBe(
      '5b9c0000000000000000abcd',
    );
    expect(lastRequest().url).toBe(
      'https://api.atlassian.com/ex/jira/cloud%2F1/rest/api/3/myself',
    );
  });

  it('refuses to run without configuration', () => {
    expect(() => new AtlassianOAuthClient(null).authorizeUrl('s')).toThrow(
      'Jira OAuth is not configured',
    );
  });
});
