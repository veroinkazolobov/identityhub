import { scrypt } from 'node:crypto';
import { hashPassword, SCRYPT_PARAMS, verifyPassword } from './password';

// Each scrypt call costs ~250 ms by design.
jest.setTimeout(20_000);

describe('password hashing (scrypt)', () => {
  it('uses OWASP parameters with maxmem of at least 256 MiB', () => {
    expect(SCRYPT_PARAMS).toMatchObject({ N: 2 ** 17, r: 8, p: 1 });
    expect(SCRYPT_PARAMS.maxmem).toBeGreaterThanOrEqual(256 * 1024 * 1024);
  });

  it("fails with Node's default maxmem, which is why maxmem is set", async () => {
    const { N, r, p } = SCRYPT_PARAMS;
    await expect(
      new Promise((resolve, reject) =>
        scrypt('pw', 'salt', 64, { N, r, p }, (err, key) =>
          err ? reject(err) : resolve(key),
        ),
      ),
    ).rejects.toMatchObject({ code: 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS' });
  });

  it('produces a self-describing hash that does not contain the password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(
      /^scrypt\$17\$8\$1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/,
    );
    expect(hash).not.toContain('correct horse');
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hashPassword('s3cret-Passw0rd');
    await expect(verifyPassword('s3cret-Passw0rd', hash)).resolves.toBe(true);
    await expect(verifyPassword('s3cret-passw0rd', hash)).resolves.toBe(false);
    await expect(verifyPassword('', hash)).resolves.toBe(false);
  });

  it('uses a fresh salt for every hash', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same'),
      hashPassword('same'),
    ]);
    expect(a).not.toEqual(b);
    await expect(verifyPassword('same', a)).resolves.toBe(true);
    await expect(verifyPassword('same', b)).resolves.toBe(true);
  });

  it('treats canonically equivalent Unicode passwords as equal (NFC)', async () => {
    const composed = 'café'; // é as one code point
    const decomposed = 'café'; // e + combining accent
    const hash = await hashPassword(composed);
    await expect(verifyPassword(decomposed, hash)).resolves.toBe(true);
  });

  it.each([
    ['empty string', ''],
    ['wrong algorithm', 'bcrypt$17$8$1$c2FsdA==$a2V5'],
    ['too few parts', 'scrypt$17$8$1$c2FsdA=='],
    ['non-numeric cost', 'scrypt$x$8$1$c2FsdA==$a2V5'],
    ['excessive cost', 'scrypt$40$8$1$c2FsdA==$a2V5'],
    ['empty salt', 'scrypt$17$8$1$$a2V5'],
  ])('returns false for a malformed hash (%s)', async (_label, stored) => {
    await expect(verifyPassword('anything', stored)).resolves.toBe(false);
  });
});
