import {
  randomBytes,
  scrypt,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';

/**
 * scrypt parameters (OWASP: N=2^17, r=8, p=1). Memory use is
 * 128 * N * r bytes = 128 MiB, above Node's default 32 MiB maxmem, so maxmem
 * is raised explicitly; without it Node throws ERR_CRYPTO_INVALID_SCRYPT_PARAMS.
 */
export const SCRYPT_PARAMS = {
  N: 2 ** 17,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
} as const satisfies ScryptOptions;

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const ALGORITHM = 'scrypt';

/** Upper bounds accepted when reading a stored hash (guards against bogus parameters). */
const MAX_LOG2_N = 20;
const MAX_R = 16;
const MAX_P = 4;

function deriveKey(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFC'), salt, keyLength, options, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/**
 * Hashes a password with a fresh random salt.
 * Format: scrypt$<log2 N>$<r>$<p>$<salt b64>$<key b64>, so parameters can be
 * raised later without breaking existing hashes.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await deriveKey(password, salt, KEY_LENGTH, SCRYPT_PARAMS);
  return [
    ALGORITHM,
    Math.log2(SCRYPT_PARAMS.N),
    SCRYPT_PARAMS.r,
    SCRYPT_PARAMS.p,
    salt.toString('base64'),
    key.toString('base64'),
  ].join('$');
}

/**
 * Checks a password against a stored hash in constant time.
 * Returns false (never throws) for a wrong password or a malformed hash.
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== ALGORITHM) {
    return false;
  }
  const [, log2N, r, p, saltB64, keyB64] = parts;
  const params = { log2N: Number(log2N), r: Number(r), p: Number(p) };
  if (
    !Number.isInteger(params.log2N) ||
    !Number.isInteger(params.r) ||
    !Number.isInteger(params.p) ||
    params.log2N < 1 ||
    params.log2N > MAX_LOG2_N ||
    params.r < 1 ||
    params.r > MAX_R ||
    params.p < 1 ||
    params.p > MAX_P
  ) {
    return false;
  }
  const salt = Buffer.from(saltB64, 'base64');
  const expected = Buffer.from(keyB64, 'base64');
  if (salt.length === 0 || expected.length === 0) {
    return false;
  }

  const actual = await deriveKey(password, salt, expected.length, {
    N: 2 ** params.log2N,
    r: params.r,
    p: params.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
  return timingSafeEqual(actual, expected);
}
