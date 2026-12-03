import { SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ExecutionContext } from '@nestjs/common';
import type { AuthenticationRegistry } from '@nestjs/authentication';
import type { PrismaService } from '../database/prisma.service';
import { API_KEY_ROUTE, ApiKeyAuth } from './api-key.auth';
import { apiKeyTracker } from './api-key-throttle';

class Marked {
  @SetMetadata(API_KEY_ROUTE, true)
  handler() {}
}
class Unmarked {
  handler() {}
}

const USER = {
  id: 'user-1',
  email: 'alice@acme.test',
  displayName: 'Alice',
  organizationId: 'org-1',
  organization: { id: 'org-1', name: 'Acme', slug: 'acme' },
};

describe('ApiKeyAuth', () => {
  const findUnique = jest.fn();
  const registry = { registerProvider: jest.fn() };
  const auth = new ApiKeyAuth(
    { apiKey: { findUnique } } as unknown as PrismaService,
    new Reflector(),
    registry as unknown as AuthenticationRegistry,
  );
  const generated = auth.generate();

  const context = (authorization: string | undefined, marked = true) => {
    const target = marked ? Marked : Unmarked;
    const request = { headers: authorization ? { authorization } : {} };
    return {
      getHandler: () => target.prototype.handler,
      getClass: () => target,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  };
  const stored = (overrides: Record<string, unknown> = {}) => ({
    hash: generated.hash,
    organizationId: 'org-1',
    revokedAt: null,
    createdBy: USER,
    ...overrides,
  });

  beforeEach(() => findUnique.mockReset());

  it('registers after the session provider', () => {
    expect(registry.registerProvider).toHaveBeenCalledWith(auth, { order: 1 });
  });

  it('generates ihub_<16 hex>_<secret> keys and stores only a hash', () => {
    expect(generated.key).toMatch(/^ihub_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(generated.key.split('_')[1]).toBe(generated.id);
    expect(generated.hash).not.toContain(generated.key.slice(22));
  });

  it('authenticates a valid key on a marked route as its creator', async () => {
    findUnique.mockResolvedValue(stored());
    const result = await auth.authenticate(context(`Bearer ${generated.key}`));
    expect(result?.user).toEqual(USER);
    expect(result?.session).toEqual({ method: 'api-key', keyId: generated.id });
    expect(findUnique.mock.calls[0][0].where).toEqual({ id: generated.id });
  });

  it('ignores keys entirely on unmarked routes (session-only)', async () => {
    findUnique.mockResolvedValue(stored());
    await expect(
      auth.authenticate(context(`Bearer ${generated.key}`, false)),
    ).resolves.toBeNull();
    await expect(
      auth.authenticate(context('Bearer ihub_malformed', false)),
    ).resolves.toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
    expect(auth.challenge(context(undefined, false))).toBe('');
    expect(auth.challenge(context(undefined, true))).toContain('Bearer realm=');
  });

  it.each([
    ['an unknown id', null],
    ['a revoked key', stored({ revokedAt: new Date() })],
    [
      'a creator from another organization',
      stored({ organizationId: 'org-2' }),
    ],
  ])('rejects %s', async (_label, row) => {
    findUnique.mockResolvedValue(row);
    await expect(
      auth.authenticate(context(`Bearer ${generated.key}`)),
    ).rejects.toThrow();
  });

  it('rejects a wrong secret for a known id', async () => {
    findUnique.mockResolvedValue(stored());
    const wrong = `ihub_${generated.id}_${'A'.repeat(43)}`;
    await expect(
      auth.authenticate(context(`Bearer ${wrong}`)),
    ).rejects.toThrow();
  });

  it('rejects a malformed key without a lookup', async () => {
    await expect(
      auth.authenticate(context('Bearer ihub_nothex_short')),
    ).rejects.toThrow();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('leaves other credentials to other providers', async () => {
    await expect(auth.authenticate(context(undefined))).resolves.toBeNull();
    await expect(
      auth.authenticate(context('Bearer other_token')),
    ).resolves.toBeNull();
  });
});

describe('apiKeyTracker', () => {
  it('tracks by key id, never by the secret', () => {
    const tracker = apiKeyTracker({
      headers: { authorization: 'Bearer ihub_0123456789abcdef_SECRETPART' },
      ip: '1.2.3.4',
    });
    expect(tracker).toBe('key:0123456789abcdef');
  });

  it.each([
    'Bearer ihub_0123456789abcdef_SECRET',
    'bearer ihub_0123456789abcdef_SECRET',
    'BEARER ihub_0123456789abcdef_SECRET',
    '  Bearer   ihub_0123456789abcdef_SECRET  ',
    'bEaReR\tihub_0123456789abcdef_SECRET',
  ])('reads the key id from %j, as the authentication library does', (h) => {
    expect(
      apiKeyTracker({ headers: { authorization: h }, ip: '1.2.3.4' }),
    ).toBe('key:0123456789abcdef');
  });

  it.each([
    undefined,
    '',
    'Bearer',
    'Basic ihub_0123456789abcdef_SECRET',
    'Bearer ihub_0123456789abcdef_SECRET extra',
    'Bearer other_0123456789abcdef_SECRET',
    'Bearer xihub_0123456789abcdef_SECRET',
  ])('falls back to the IP for %j', (h) => {
    expect(
      apiKeyTracker({
        headers: h === undefined ? {} : { authorization: h },
        ip: '1.2.3.4',
      }),
    ).toBe('ip:1.2.3.4');
  });
});
