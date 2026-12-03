import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Thrown for any payload that can't be decrypted. Carries no details. */
export class TokenDecryptionError extends Error {
  constructor() {
    super('Stored token could not be decrypted');
    this.name = 'TokenDecryptionError';
  }
}

/**
 * Encrypts secrets at rest (the Jira OAuth tokens) with AES-256-GCM.
 *
 * Format: `v1.<iv>.<ciphertext>.<tag>`, each part base64url. A fresh random IV
 * per encryption. `context` is bound as additional authenticated data, so a
 * payload copied to another row (e.g. another organization's connection)
 * fails to decrypt instead of being accepted.
 */
export class TokenCipher {
  constructor(private readonly key: Buffer) {
    if (key.length !== KEY_BYTES) {
      throw new Error(`Encryption key must be ${KEY_BYTES} bytes`);
    }
  }

  encrypt(plaintext: string, context: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, {
      authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    return [VERSION, iv, ciphertext, cipher.getAuthTag()]
      .map((part) =>
        typeof part === 'string' ? part : part.toString('base64url'),
      )
      .join('.');
  }

  decrypt(payload: string, context: string): string {
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new TokenDecryptionError();
    }
    const [iv, ciphertext, tag] = parts
      .slice(1)
      .map((part) => Buffer.from(part, 'base64url'));
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
      throw new TokenDecryptionError();
    }
    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, iv, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new TokenDecryptionError();
    }
  }
}
