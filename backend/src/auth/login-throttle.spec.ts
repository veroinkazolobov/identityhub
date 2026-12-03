import { emailIpTracker, normalizeLoginEmail } from './login-throttle';

const req = (email: unknown, ip: string) => ({ body: { email }, ip });

describe('login throttle keys', () => {
  it('normalizes the email like the login schema', () => {
    expect(normalizeLoginEmail({ email: '  Alice@ACME.test ' })).toBe(
      'alice@acme.test',
    );
  });

  it('treats differently written forms of one email from one IP as one key', () => {
    expect(emailIpTracker(req('Alice@Acme.TEST', '10.0.0.1'))).toBe(
      emailIpTracker(req(' alice@acme.test', '10.0.0.1')),
    );
  });

  it('gives the same email from different IPs different keys (no global lockout)', () => {
    expect(emailIpTracker(req('alice@acme.test', '10.0.0.1'))).not.toBe(
      emailIpTracker(req('alice@acme.test', '10.0.0.2')),
    );
  });

  it('gives different emails from one IP different keys', () => {
    expect(emailIpTracker(req('alice@acme.test', '10.0.0.1'))).not.toBe(
      emailIpTracker(req('bob@acme.test', '10.0.0.1')),
    );
  });

  it.each([undefined, 42, { $ne: '' }, ['a@b.c']])(
    'falls back to the IP alone for a non-string email (%p)',
    (email) => {
      expect(emailIpTracker(req(email, '10.0.0.1'))).toBe('|10.0.0.1');
    },
  );

  it('survives a missing body', () => {
    expect(emailIpTracker({ ip: '10.0.0.1' })).toBe('|10.0.0.1');
  });
});
