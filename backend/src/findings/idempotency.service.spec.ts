import { idempotencyKeySchema, requestHash } from './idempotency.service';

describe('requestHash', () => {
  const base = { title: 't', description: 'd', severity: 'high' as const };

  it('is stable for the same input', () => {
    expect(requestHash(base)).toBe(requestHash({ ...base }));
    expect(requestHash(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    ['title', { ...base, title: 'T' }],
    ['description', { ...base, description: 'D' }],
    ['severity', { ...base, severity: 'low' as const }],
    ['no severity', { title: 't', description: 'd' }],
  ])('changes with the %s', (_label, other) => {
    expect(requestHash(other)).not.toBe(requestHash(base));
  });

  it('cannot be confused by moving text between fields', () => {
    expect(requestHash({ title: 'a', description: 'bc' })).not.toBe(
      requestHash({ title: 'ab', description: 'c' }),
    );
  });
});

describe('idempotencyKeySchema', () => {
  it.each(['a', 'scan-2026-12-03:svc_deploy.prod', 'x'.repeat(255)])(
    'accepts %j',
    (key) => expect(idempotencyKeySchema.safeParse(key).success).toBe(true),
  );

  it.each(['', 'x'.repeat(256), 'has space', 'ü', 'a/b', 'a\nb'])(
    'rejects %j',
    (key) => expect(idempotencyKeySchema.safeParse(key).success).toBe(false),
  );
});
