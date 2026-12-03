import { randomBytes } from 'node:crypto';
import { TokenCipher, TokenDecryptionError } from './token-cipher';

describe('TokenCipher (AES-256-GCM)', () => {
  const key = randomBytes(32);
  const cipher = new TokenCipher(key);
  const secret = '{"accessToken":"at-secret","refreshToken":"rt-secret"}';
  const context = 'jira-connection:org-1';

  it('round-trips a value', () => {
    const payload = cipher.encrypt(secret, context);
    expect(cipher.decrypt(payload, context)).toBe(secret);
  });

  it('produces a versioned payload that does not contain the plaintext', () => {
    const payload = cipher.encrypt(secret, context);
    expect(payload).toMatch(
      /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/,
    );
    expect(payload).not.toContain('secret');
    expect(Buffer.from(payload, 'base64url').toString()).not.toContain(
      'secret',
    );
  });

  it('uses a fresh IV, so the same value encrypts differently each time', () => {
    const a = cipher.encrypt(secret, context);
    const b = cipher.encrypt(secret, context);
    expect(a).not.toBe(b);
    expect(a.split('.')[1]).not.toBe(b.split('.')[1]);
  });

  it('rejects a payload bound to another context (e.g. another organization)', () => {
    const payload = cipher.encrypt(secret, context);
    expect(() => cipher.decrypt(payload, 'jira-connection:org-2')).toThrow(
      TokenDecryptionError,
    );
  });

  it('rejects a payload encrypted with another key', () => {
    const payload = new TokenCipher(randomBytes(32)).encrypt(secret, context);
    expect(() => cipher.decrypt(payload, context)).toThrow(
      TokenDecryptionError,
    );
  });

  it.each([1, 2, 3])('rejects a payload with a modified part %i', (index) => {
    const parts = cipher.encrypt(secret, context).split('.');
    const bytes = Buffer.from(parts[index], 'base64url');
    bytes[0] ^= 0x01;
    parts[index] = bytes.toString('base64url');
    expect(() => cipher.decrypt(parts.join('.'), context)).toThrow(
      TokenDecryptionError,
    );
  });

  it.each([
    ['empty string', ''],
    ['unknown version', 'v2.aaaa.bbbb.cccc'],
    ['too few parts', 'v1.aaaa.bbbb'],
    ['truncated tag', 'v1.AAAAAAAAAAAAAAAA.YWJj.AAAA'],
    ['plain text', 'not encrypted'],
  ])('rejects a malformed payload (%s)', (_label, payload) => {
    expect(() => cipher.decrypt(payload, context)).toThrow(
      TokenDecryptionError,
    );
  });

  it('never puts details in the error message', () => {
    const payload = cipher.encrypt(secret, context);
    try {
      cipher.decrypt(payload, 'other');
      throw new Error('expected decryption to fail');
    } catch (error) {
      expect((error as Error).message).toBe(
        'Stored token could not be decrypted',
      );
    }
  });

  it.each([0, 16, 31, 33, 64])('refuses a %i-byte key', (length) => {
    expect(() => new TokenCipher(randomBytes(length))).toThrow(
      'Encryption key must be 32 bytes',
    );
  });
});
