import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  TokenCipher,
  TokenDecryptionError,
} from '../common/crypto/token-cipher';
import { JIRA_OAUTH_CONFIG } from './jira.tokens';
import type { JiraOAuthConfig } from './jira-oauth.config';

export interface StoredJiraTokens {
  accessToken: string;
  refreshToken: string;
}

const stored = z.object({ a: z.string().min(1), r: z.string().min(1) });

/**
 * Encrypts a connection's two tokens into one value for `tokensEnc`, bound to
 * the organization: a value copied to another organization's row is refused.
 */
@Injectable()
export class JiraTokenCodec {
  private readonly cipher: TokenCipher | null;

  constructor(@Inject(JIRA_OAUTH_CONFIG) config: JiraOAuthConfig | null) {
    this.cipher = config ? new TokenCipher(config.encryptionKey) : null;
  }

  encode(organizationId: string, tokens: StoredJiraTokens): string {
    return this.requireCipher().encrypt(
      JSON.stringify({ a: tokens.accessToken, r: tokens.refreshToken }),
      context(organizationId),
    );
  }

  /** Throws TokenDecryptionError for any unreadable value. */
  decode(organizationId: string, tokensEnc: string): StoredJiraTokens {
    const plain = this.requireCipher().decrypt(
      tokensEnc,
      context(organizationId),
    );
    // JSON.parse messages quote their input: never let one escape.
    let parsed: z.infer<typeof stored>;
    try {
      parsed = stored.parse(JSON.parse(plain));
    } catch {
      throw new TokenDecryptionError();
    }
    return { accessToken: parsed.a, refreshToken: parsed.r };
  }

  private requireCipher(): TokenCipher {
    if (!this.cipher) {
      throw new Error('Jira OAuth is not configured');
    }
    return this.cipher;
  }
}

const context = (organizationId: string) => `jira-connection:${organizationId}`;
